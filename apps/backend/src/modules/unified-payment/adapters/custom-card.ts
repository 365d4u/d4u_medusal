import type { PaymentIntent } from '../../../adapters/custom-payment-gateway'
import { paymentCardPolicy } from '../../../lib/custom-payment-policy'
import { assertCardPaymentContact, assertSelfServeDepositRequest, formatCentsToMajorString, unifiedCardSummarySchema, paymentTargetId, type UnifiedCreate, type UnifiedResolve } from '../../../shared/contracts'
import { installmentItems } from '../../oceanpayment/installments'
import { allocate, correctGuestContact, prepareAllocation, validateSingle } from '../../../workflows/customization/intents'
import { cardRequest, prepareCard } from '../../../workflows/customization/card-allocation'
import { requestFingerprint } from '../../../workflows/customization/payment-allocation'
import { issueSelfServeDeposit } from '../../../workflows/customization/self-serve-deposit'
import { storedProvider } from '../../customization/payment-provider'
import { getProductSpecByProductId } from '../../customization/product-specs'
import { checkoutCard, progress } from '../../customization/queries'
import { getCard, getOrder, guestDepositCardPrefix, insert, isGuestDepositCard, ordersById, requireDirectPaymentAccess,
  update, type Connection, type CustomizationRuntime, type PaymentCard } from '../../customization/store'
import { cardContactFingerprint } from '../../payment-shared/payment-contact'
import { customKeys, lockTarget } from '../../payment-shared/target'
import { sha256 } from '../../payment-shared/security'
import { gatewayInput } from '../gateway'
import { intent } from '../store'
import { absent, changed, isPlan, PaymentError, provider, type FulfillmentAdapter, type Intent, type Quote } from '../types'

export class CustomCardAdapter implements FulfillmentAdapter {
  constructor(private rt:CustomizationRuntime,private actor?:string,private channels:string[]=[],private issuing=false) {}

  // Only the first submission issues a draft. Bind all local writes (including
  // the contact and intent) to one transaction, before any gateway request.
  async claimDeposit<T>(r:UnifiedCreate,preview:Quote,claim:(db:Connection,q:Quote)=>Promise<T>) {
    return this.rt.transaction(async tx=>{
      await lockTarget(tx,preview.resources)
      const bound:CustomizationRuntime={...this.rt,reader:{query:tx.query.bind(tx),snapshot:fn=>fn(tx)},transaction:fn=>fn(tx)}
      const q=await new CustomCardAdapter(bound,this.actor,this.channels,true).resolve(r,r)
      if (q.paid || q.id!==preview.id || q.revision!==preview.revision ||
          q.cents!==preview.cents || q.currency!==preview.currency) changed()
      return claim(tx,q)
    })
  }

  private async deposit(target:Extract<UnifiedResolve['target'],{kind:'self_serve_deposit'}>,create?:UnifiedCreate) {
    const {reader}=this.rt
    const {rows:[product]}=await reader.query(`SELECT p.id,p.title,p.thumbnail FROM product p JOIN product_sales_channel sc ON sc.product_id=p.id
      AND sc.deleted_at IS NULL JOIN sales_channel c ON c.id=sc.sales_channel_id AND NOT c.is_disabled AND c.deleted_at IS NULL
      WHERE p.handle=$1 AND p.deleted_at IS NULL AND p.status='published' AND c.id=ANY($2::text[]) LIMIT 1`,
      [target.handle,this.channels])
    if (!product) absent()
    const spec=await getProductSpecByProductId(reader,product.id)
    if (!spec?.self_serve_deposit_enabled || !spec.deposit_cents || spec.pricing_mode!=='custom_quote') absent()
    const ref=target.deposit_ref
    const id=this.actor?'cc_ss_'+requestFingerprint({customer_id:this.actor,product_id:product.id,idempotency_key:ref}):
      guestDepositCardPrefix+requestFingerprint({session:ref,idempotency_key:ref})
    const revision=sha256(JSON.stringify([id,product.id,spec.deposit_cents,spec.currency_code]))
    if (target.existing_card_token) {
      const card=await getCard(reader,target.existing_card_token,true)
      if (card.id!==id) absent()
    }
    const exists=(await reader.query('SELECT 1 FROM d4u_custom_payment_card WHERE id=$1',[id])).rows.length
    if (!exists && create && this.issuing) {
      if (!create.contact || create.amount_cents!==spec.deposit_cents || create.currency_code!==spec.currency_code ||
          create.target_revision!==revision) changed()
      await issueSelfServeDeposit(this.rt,assertSelfServeDepositRequest({...target.brief,product_id:product.id,idempotency_key:ref}),
        this.actor?{customer_id:this.actor}:{email:create.contact.email,session:ref},this.channels)
    }
    if (exists || (create && this.issuing)) {
      const card=await getCard(reader,id)
      const item=card.items_json[0]
      if (item?.item_kind!=='new_draft_deposit' || card.source!=='storefront_self_serve' ||
          !(await reader.query(`SELECT 1 FROM d4u_custom_order WHERE id=$1 AND spec_json->>'product_handle'=$2
            AND deleted_at IS NULL`,[item.custom_order_id,target.handle])).rows.length) absent()
      return {card,revision}
    }
    return {id,revision,product,cents:spec.deposit_cents,currency:spec.currency_code}
  }
  async resolve({target,contact}:UnifiedResolve,create?:UnifiedCreate):Promise<Quote> {
    const {rt}=this
    const sandbox=create?false:(await paymentCardPolicy()).ocean_embedded?.sandbox??false
    const method=create?provider(create.channel):'paypal_ppcp'
    const payer=contact && assertCardPaymentContact({...contact,contact_version:1,same_address:!contact.billing_address},method)
    const fields={payment_provider:method,payment_mode:create && isPlan(create.channel)?'installment':'partial',
      idempotency_key:'unified-quote'}
    if (target.kind==='custom_order') {
      if (!this.actor) absent()
      const order=await getOrder(rt.reader,target.custom_order_id)
      requireDirectPaymentAccess(order,{type:'customer',id:this.actor})
      const remaining=(await progress(rt.reader,order)).remaining_balance_cents
      const cents=target.amount_cents??remaining
      await validateSingle(rt,rt.reader,order,{...fields,amount_cents:cents})
      const items=installmentItems({items:[{id:order.order_no,title:order.title||'Custom jewelry',
        quantity:1,unit_price:formatCentsToMajorString(cents)}]})
      return {type:'custom_order',id:order.id,display:order.order_no,cents,currency:order.currency_code,
        owner:order.customer_email,customer:order.customer_id,contact:payer,items,
        revision:sha256(JSON.stringify([order.id,order.version,cents,remaining,order.currency_code])),
        resources:customKeys(null,[order.id]),plan:{selected:[order.id],versions:{[order.id]:order.version}}}
    }
    let card:PaymentCard, depositRevision:string|undefined
    if (target.kind==='self_serve_deposit') {
      const deposit=await this.deposit(target,create)
      if (!deposit.card) return {type:'payment_card',id:deposit.id,display:target.handle,cents:deposit.cents,
        currency:deposit.currency,revision:deposit.revision,resources:customKeys(deposit.id,[]),plan:{unissued:true},contact:payer,
        card:unifiedCardSummarySchema.parse({unissued:true,card_no:'',status:'open',effective_status:'open',expires_at:null,
          currency_code:deposit.currency,total_amount_cents:deposit.cents,suggested_total_cents:deposit.cents,
          ocean_over_limit:false,ocean_exempt:false,ocean_sandbox:sandbox,
          items:[{custom_order_id:'pending',custom_order_no:'',label:deposit.product.title,thumbnail:deposit.product.thumbnail??undefined,
            amount_cents:deposit.cents,suggested_amount_cents:deposit.cents,item_kind:'new_draft_deposit',
            target_type:'custom_draft',allow_amount_edit:false,allow_customer_deselect:false}]})}
      card=deposit.card
      depositRevision=deposit.revision
    } else if (target.kind==='payment_card') card=await getCard(rt.reader,target.token,true)
    else absent()
    const selected=[...(target.kind==='payment_card' && target.selected_order_ids || card.items_json.map(paymentTargetId))].sort()
    const base={type:'payment_card' as const,id:card.id,display:card.card_no,currency:card.currency_code,
      resources:customKeys(card.id,selected),contact:payer,
      ...(!create && {card:unifiedCardSummarySchema.parse({...await checkoutCard(rt.reader,card),ocean_sandbox:sandbox})}),
      ...(create && depositRevision && {depositCardToken:card.access_token})}
    if (card.status==='paid'||base.card && base.card.effective_status!=='open') return {...base,plan:{},available:[],paid:card.status==='paid',cents:card.total_amount_cents,revision:sha256(card.id)}
    const {orders,plan}=await prepareCard(rt,rt.reader,card,cardRequest(card,{...fields,selected_order_ids:selected}),false)
    const versions=Object.fromEntries(orders.filter(o=>selected.includes(o.id)).map(o=>[o.id,o.version]))
    const revision=depositRevision??sha256(JSON.stringify([card.id,card.version,card.items_json,selected,versions,plan.total_charged_cents]))
    const edit=isGuestDepositCard(card) && payer && payer.email!==card.customer_email.trim().toLowerCase()
    if (edit) for (const id of Object.keys(versions)) versions[id]++
    const fingerprint=payer && cardContactFingerprint(card.id,method,fields.payment_mode,selected,card.currency_code,'/',payer)
    const selectedItems=card.items_json.filter(item=>selected.includes(paymentTargetId(item)))
    const items=selectedItems.length?installmentItems({items:selectedItems.map(item=>({
      ...(item.item_type==='flow_order_milestone'
        ? {id:item.physical_sku||item.order_no,title:'Custom jewelry'}
        : {id:item.item_type==='shipping_fee_bill'?item.bill_no:(item.physical_anchor?.physical_sku||item.custom_order_no),
          title:item.label||'Custom jewelry'}),
      quantity:1,unit_price:formatCentsToMajorString(item.suggested_amount_cents),
    }))}):undefined
    return {...base,cents:plan.total_charged_cents,revision,owner:edit?payer.email:card.customer_email,
      customer:edit?card.id:card.customer_id,expires:card.expires_at?new Date(card.expires_at):undefined,items,
      plan:{selected,versions,fingerprint,edit:!!edit,cardVersion:card.version+(edit?1:0),exempt:!!card.ocean_exempt_by_staff_id}}
  }
  async reserve(db:Connection,q:Quote,i:Intent) {
    if (!q.plan.edit) return
    const card=await getCard(db,q.id,false,true)
    await correctGuestContact(db,card,await ordersById(db,i.plan_json.selected,true),i.payer_email)
  }
  private allocation(i:Intent):PaymentIntent {
    return {...gatewayInput(i),idempotency_key:i.id,customer_email:i.owner_email!,
      request_fingerprint:i.plan_json.fingerprint??i.request_fingerprint,
      status:i.captured_at?'captured_pending_allocation':'pending_gateway'}
  }
  async validate(i:Intent) {
    await this.rt.transaction(async tx=>{
      const prepared=await prepareAllocation(this.rt,tx,this.allocation(i))
      const orders=prepared.kind==='card'?prepared.prepared.orders:[prepared.order]
      if ((prepared.kind==='card' && prepared.card.version!==i.plan_json.cardVersion) ||
          orders.some(o=>i.plan_json.selected.includes(o.id) && o.version!==i.plan_json.versions[o.id])) changed()
    })
  }
  async fulfill(i:Intent) {
    return this.rt.transaction(async tx=>{
      const live=await intent(tx,i.id,true)
      if (live.recovery_lease_token!==i.recovery_lease_token || live.status!=='captured_pending_fulfillment')
        throw new Error('Allocation lease lost')
      const {rows:[prior]}=await tx.query('SELECT status,provider_payment_id FROM d4u_custom_payment_intent WHERE id=$1',[i.id])
      if (prior) {
        if (prior.status!=='settled'||prior.provider_payment_id!==i.provider_payment_id) throw new PaymentError('ALLOCATION_CONFLICT')
        return {display:i.target_display_ref}
      }
      const a=this.allocation(i)
      if (a.payment_card_id && (await getCard(tx,a.payment_card_id,false,true)).version!==i.plan_json.cardVersion) changed()
      // A settled-only compatibility row keeps existing tranche, progress,
      // receipt and reconciliation readers intact. The intermediate status
      // is transaction-local and cannot be picked up by legacy recovery.
      await insert(tx,'payment_intent',{
        id:a.id,intent_no:a.intent_no,target_type:a.target_type,customer_id:a.customer_id,customer_email:a.customer_email,
        custom_order_id:a.custom_order_id,payment_card_id:a.payment_card_id,currency_code:a.currency_code,
        amount_cents:a.amount_cents,raw_amount_cents:{value:String(a.amount_cents),precision:20},
        payment_provider:storedProvider(a.payment_provider),payment_method:a.payment_method,payment_mode:a.payment_mode,
        selected_order_ids_json:a.selected_order_ids_json,order_versions_json:a.order_versions_json,amount_overrides_json:{},
        idempotency_key:a.id,return_path:'/',request_fingerprint:a.request_fingerprint,payment_config_version:a.payment_config_version,
        provider_payment_id:a.provider_payment_id,verified_capture_json:a.verified_capture_json,captured_at:a.captured_at,
        status:'captured_pending_allocation',expires_at:a.expires_at,
      })
      const receipt=await allocate(this.rt,tx,a)
      await update(tx,'payment_intent',i.id,{status:'settled',settled_at:new Date(),settlement_receipt_json:receipt})
      return {display:i.target_display_ref}
    })
  }
}
