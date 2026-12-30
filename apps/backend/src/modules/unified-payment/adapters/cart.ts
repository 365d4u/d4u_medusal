import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, completeCartWorkflowId } from '@medusajs/medusa/core-flows'
import type { Pool } from 'pg'
import type { UnifiedResolve } from '../../../shared/contracts'
import type { Connection } from '../../customization/store'
import { installmentItems } from '../../oceanpayment/installments'
import { minorUnits } from '../../payment-shared/money-amount'
import { cartRevision, checkoutNative } from '../../storefront-checkout/cart'
import { CheckoutError } from '../../storefront-checkout/database'
import { reserveSales, settleCapturedHolds } from '../../storefront-checkout/holds'
import { postingFact } from '../payment-fact'
import { baseOrderNoFromGateway } from '../order-ref'
import { cartKey } from '../../payment-shared/target'
import { postLocally, retireCartSessions } from '../posting'
import { transaction } from '../store'
import { absent, changed, PaymentError, type FulfillmentAdapter, type Intent, type Quote } from '../types'

export class CartCheckoutAdapter implements FulfillmentAdapter {
  constructor(private scope:MedusaContainer,private pool:Pool,private access:(id:string)=>Promise<void>,
    private native=checkoutNative(scope)) {}

  async resolve({target}:UnifiedResolve):Promise<Quote> {
    if (target.kind!=='cart') absent()
    await this.access(target.cart_id)
    const cart=await this.native.cart(target.cart_id,false)
    if (!cart.completed_at) await this.native.validate(cart)
    const {data}=await this.scope.resolve('query').graph({entity:'region_payment_provider',
      filters:{region_id:cart.region_id},fields:['payment_provider.id','payment_provider.is_enabled']})
    return {type:'cart',id:cart.id,display:cart.id,revision:cartRevision(cart),cents:Number(minorUnits(cart.total)),
      currency:cart.currency_code.toLowerCase(),resources:[cartKey(cart.id)],owner:cart.email,customer:cart.customer_id,
      contact:{email:cart.email,shipping_address:cart.shipping_address,billing_address:cart.billing_address,same_address:false},
      available:data.flatMap(p=>p.payment_provider?.is_enabled?[p.payment_provider.id]:[]),
      items:installmentItems(cart,true),plan:{actor:cart.customer?.has_account?cart.customer_id:null},cart,paid:!!cart.completed_at}
  }
  retireSessions(sessions:import('../../customization/store').Row[]) {return retireCartSessions(this.scope,sessions)}
  async reserve(db:Connection,q:Quote,i:Intent) {await reserveSales(db,q.cart,i.id,i.expires_at)}
  async validate(i:Intent,posting=false) {
    const cart=await this.native.cart(i.target_id,posting).catch(error=>{
      if (error instanceof CheckoutError && error.status<500) changed()
      throw error
    })
    if (cart.completed_at || cartRevision(cart)!==i.target_revision || minorUnits(cart.total)!==BigInt(i.amount_cents)) changed()
    const {rows}=await this.pool.query(`SELECT variant_id,quantity FROM d4u_catalog_sale_hold WHERE attempt_id=$1 AND cart_id=$2
      AND deleted_at IS NULL AND ((status='held' AND expires_at>now()) OR (status='converted' AND updated_at<=expires_at))`,
      [i.id,cart.id])
    const locked=new Set<string>()
    for (const h of rows) {
      const quantity=cart.items.filter(line=>line.variant_id===h.variant_id).reduce((n,item)=>n+Number(item.quantity),0)
      if (quantity!==h.quantity) changed()
      locked.add(h.variant_id)
    }
    try {await this.native.validate(cart,locked)}
    catch (error) {if (error instanceof CheckoutError && error.status<500) changed();throw error}
    return cart
  }
  async fulfill(i:Intent) {
    let order=await this.native.order(i.target_id)
    let collection=i.posting_collection_id
    if (!order) {
      const cart=await this.validate(i,true)
      await transaction(this.pool,async db=>{
        await db.query(`SELECT id FROM product WHERE id IN (SELECT product_id FROM d4u_catalog_sale_hold
          WHERE attempt_id=$1 AND deleted_at IS NULL) ORDER BY id FOR UPDATE`,[i.id])
        if (!await settleCapturedHolds(db,i.id)) throw new PaymentError('SALE_HOLD_LOST')
      })
      collection=await this.native.collection(cart)
      await postLocally(this.scope,this.pool,i,collection,async()=>{
        const result=await this.scope.resolve(Modules.WORKFLOW_ENGINE).run(completeCartWorkflowId,
          {input:{id:i.target_id},throwOnError:false})
        if (result.errors?.length) throw new Error('Cart posting incomplete')
      })
      order=await this.native.order(i.target_id)
    }
    if (!order) throw new Error('Order not visible')
    if (['canceled','cancelled'].includes(order.status) || minorUnits(order.total)!==BigInt(i.amount_cents) ||
        order.currency_code!==i.currency_code) changed()
    if (!collection) throw new PaymentError('POSTING_SESSION_CONFLICT')
    const orderId=order.id
    await postLocally(this.scope,this.pool,i,collection,async session=>{
      const {payment}=await this.scope.resolve(Modules.PAYMENT).retrievePaymentSession(session,{relations:['payment']})
      if (!payment || payment.canceled_at) throw new Error('Order missing authorization')
      if (!payment.captured_at) await capturePaymentWorkflow(this.scope).run({input:{payment_id:payment.id}})
      if (!await postingFact(this.pool,session,orderId)) throw new Error('Order missing verified posting')
    })
    if (i.gateway_order_no) {
      const base = baseOrderNoFromGateway(i.gateway_order_no)
      try {
        const orderService = this.scope.resolve(Modules.ORDER)
        const liveOrder = await orderService.retrieveOrder(order.id)
        const existing = (liveOrder?.metadata ?? {}) as Record<string, unknown>
        if (existing.gateway_order_no !== i.gateway_order_no) {
          await orderService.updateOrders(order.id, {
            metadata: {
              ...existing,
              gateway_order_no: i.gateway_order_no,
              ...(base ? { gateway_base_order_no: base } : {}),
            },
          })
        }
      } catch (error) {
        console.warn('Cart order gateway_order_no metadata write deferred', order.id,
          error instanceof Error ? error.message : 'error')
      }
    }
    return {orderId:order.id,display:String(order.display_id)}
  }
}
