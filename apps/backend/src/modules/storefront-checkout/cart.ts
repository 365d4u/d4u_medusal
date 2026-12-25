import { oceanHostedBillingFields } from '../oceanpayment/session'
import { installmentItems, installmentProvider } from '../oceanpayment/installments'
import { storefrontCartRevisionPayload } from '../../shared/contracts'
import type { MedusaContainer } from '@medusajs/framework/types'
import { QueryContext, getVariantAvailability } from '@medusajs/framework/utils'
import { createPaymentCollectionForCartWorkflow, createPaymentSessionsWorkflow, completeCartWorkflowId } from '@medusajs/medusa/core-flows'
import { Modules } from '@medusajs/framework/utils'
import { decimal, seal, sha256 } from '../payment-shared/security'
import { checkoutPaymentSettings, managementDb } from '../../lib/store-management'
import { CheckoutError } from './database'
import { requirePaymentDetails } from './payment-details'
import { checkStandardItem } from './holds'
import { readStorefrontPayPalEvidence } from '../paypal/service'
import { checkoutPricing } from '../../lib/storefront-categories'

const fields = ['id','region_id','email','sales_channel_id','currency_code','customer_id','metadata','customer.has_account','customer.groups.id',
  'shipping_address.*','billing_address.*','total','completed_at','promotions.code','items.id','items.product_id','items.variant_id','items.quantity',
  'items.title','items.total','items.tax_total','items.variant_sku','shipping_total','shipping_tax_total',
  'items.unit_price','items.variant.metadata','items.product.id','items.product.metadata','items.product.status','items.product.options.id','items.product.options.title',
  'shipping_methods.id','shipping_methods.shipping_option_id','shipping_methods.amount','payment_collection.id','payment_collection.amount',
  'payment_collection.payment_sessions.id','payment_collection.payment_sessions.provider_id']

export function cartRevision(cart: any) { return sha256(storefrontCartRevisionPayload(cart)) }

export async function checkoutVariants(scope: MedusaContainer, cart: any, ids: string[]) {
  const query = scope.resolve('query')
  const {data} = await query.graph({entity:'variant',filters:{id:ids},fields:['id','product_id','title','sku','metadata','calculated_price.*','manage_inventory',
    'allow_backorder','options.value','options.option_id','product.sales_channels.id','product.id','product.metadata','product.status',
    'product.options.id','product.options.title'],pagination:{take:ids.length},
    context:{calculated_price:QueryContext({currency_code:cart.currency_code,region_id:cart.region_id,
      customer:{groups:cart.customer?.groups ?? []}})}})
  const managed = data.filter(v=>v.manage_inventory && !v.allow_backorder).map(v=>v.id)
  const stock = managed.length ? await getVariantAvailability(query,{sales_channel_id:cart.sales_channel_id,variant_ids:managed}) : {}
  return {variants:new Map(data.map(v=>[v.id,v])),stock,managed}
}

export function checkoutNative(scope: MedusaContainer) {
  const query = scope.resolve('query')
  return {
    async cart(id: string) {
      const {data:[row]} = await query.graph({entity:'cart',filters:{id},fields})
      if (!row) throw new CheckoutError(404,'CART_NOT_FOUND')
      if (row.metadata?.d4u_cart_merge_pending) throw new CheckoutError(409,'CART_REFRESH_REQUIRED')
      return row as any
    },
    async validate(cart: any) {
      requirePaymentDetails(cart)
      if (!(Number(cart.total)>0) || !cart.items.length)
        throw new CheckoutError(409,'CART_INCOMPLETE')
      const ids = cart.items.map(i=>i.variant_id)
      const {variants,stock,managed} = await checkoutVariants(scope,cart,ids)
      const pricing = await checkoutPricing(managementDb(),cart.items.map(i=>i.product_id))
      const quantity = new Map<string,number>()
      for (const item of cart.items) {
        const v = variants.get(item.variant_id)
        if (!v || v.product_id !== item.product_id || !v.product?.sales_channels?.some(c=>c?.id === cart.sales_channel_id))
          throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
        item.variant = v
        if (item.product) Object.assign(item.product,pricing.get(item.product_id))
        checkStandardItem(item,cart.currency_code)
        const n = (quantity.get(v.id) ?? 0)+Number(item.quantity)
        quantity.set(v.id,n)
        if (managed.includes(v.id) && n > Number(stock[v.id]?.availability ?? 0)) throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
      }
    },
    async policy(cart: any, provider: string, ip: string) {
      if (installmentProvider(provider) && (cart.currency_code.toLowerCase()!=='usd' ||
          (cart.billing_address ?? cart.shipping_address)?.country_code?.toUpperCase()!=='US'))
        throw new CheckoutError(409,'PROVIDER_UNAVAILABLE')
      if (provider.startsWith('pp_oceanpayment') && !oceanHostedBillingFields(cart.billing_address ?? cart.shipping_address,cart.email,ip))
        throw new CheckoutError(409,'BILLING_DETAILS_REQUIRED')
      const policy = await checkoutPaymentSettings()
      const {data} = await query.graph({entity:'region_payment_provider',filters:{region_id:cart.region_id},
        fields:['payment_provider.id','payment_provider.is_enabled']})
      if (!data.some(row=>row.payment_provider?.id===provider && row.payment_provider.is_enabled) ||
          !policy.methods.some(m=>m.id===provider && m.enabled))
        throw new CheckoutError(409,'PROVIDER_UNAVAILABLE')
    },
    async collection(cart: any) {
      if (cart.payment_collection) {
        if (decimal(cart.payment_collection.amount) !== decimal(cart.total)) throw new CheckoutError(409,'CART_CHANGED',cartRevision(cart))
        return cart.payment_collection.id as string
      }
      const {result} = await createPaymentCollectionForCartWorkflow(scope).run({input:{cart_id:cart.id}})
      return result.id
    },
    async initiate(cart: any, attempt: any, ip: string, secret: string) {
      const profile = {attempt_ref:attempt.attempt_ref,payment_collection_id:attempt.payment_collection_id,provider_id:attempt.provider_id}
      await createPaymentSessionsWorkflow(scope).run({input:{provider_id:attempt.provider_id,payment_collection_id:attempt.payment_collection_id,
        ...(cart.customer?.has_account && {customer_id:cart.customer_id}),
        data:{...profile,return_profile:'next_storefront',profile_proof:seal(profile,secret),email:cart.email,
          shipping_address:cart.shipping_address,installment_items:installmentItems(cart,true),
          ip_address:ip,billing_address:cart.billing_address ?? cart.shipping_address}}})
    },
    async restoreCapturedSession(attempt:any) {
      const posting={attempt_ref:attempt.attempt_ref,session_id:attempt.payment_session_id}
      await createPaymentSessionsWorkflow(scope).run({input:{provider_id:attempt.provider_id,
        payment_collection_id:attempt.payment_collection_id,
        data:{posting,posting_proof:seal(posting,process.env.COOKIE_SECRET!)}}})
    },
    async finish(id: string) {
      await scope.resolve(Modules.WORKFLOW_ENGINE).run(completeCartWorkflowId,{input:{id},throwOnError:false})
    },
    async order(cartId: string) {
      const {data:[link]} = await query.graph({entity:'order_cart',filters:{cart_id:cartId},fields:['order_id']})
      if (!link?.order_id) return undefined
      const {data:[order]} = await query.graph({entity:'order',filters:{id:link.order_id},fields:['id','display_id','status','currency_code','total']})
      if (!order) throw new CheckoutError(503,'ORDER_UNAVAILABLE')
      return {id:order.id,display_id:String(order.display_id),total:decimal(order.total),currency_code:order.currency_code,status:order.status}
    },
    paypalEvidence: readStorefrontPayPalEvidence,
  }
}
export type CheckoutNative = ReturnType<typeof checkoutNative>
