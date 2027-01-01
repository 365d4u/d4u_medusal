import type { InspectTrace } from '../oceanpayment/order-api'
import type { StartTrace } from '../payment-shared/start-trace'
import { createCustomPaymentGateway, type PaymentIntent } from '../../adapters/custom-payment-gateway'
import { checkoutProviderId, paymentCardPolicy } from '../../lib/custom-payment-policy'
import { formatCentsToMajorString, storePaymentMethodByCardProvider, unifiedPaymentChannelSchema, unifiedPaymentNextActionSchema,
  type PaymentCardPolicy, type UnifiedChannelLabels, type UnifiedPaymentChannel } from '../../shared/contracts'
import { CustomizationError } from '../customization/store'
import type { Observation as LegacyObservation } from '../customization/card-recovery'
import { isOceanAdjustment, isPayPalAdjustment } from '../payment-shared/external-notices'
import { installmentApproved, isOceanCustomerCancellation } from '../payment-shared/ocean-finality'
import { denyAutomaticRefund } from '../payment-shared/refund-guard'
import { baseOrderNoFromGateway } from './order-ref'
import { isPlan, provider, type Intent, type Observation, type Psp, type Quote } from './types'

export function eligible(q:Quote,ch:UnifiedPaymentChannel) {
  const us=(side:string|undefined)=>side?.toUpperCase()==='US'
  const billing=q.contact?.billing_address?.country_code??q.contact?.shipping_address?.country_code??
    q.market?.billing_country??q.market?.shipping_country
  return (!q.available || q.available.includes(checkoutProviderId(provider(ch)))) &&
    (!isPlan(ch) || (q.currency.toLowerCase()==='usd' && us(billing)))
}

// Translate the frozen inputs into the protocol client's existing request shape.
// No session fields or merchant details are accepted from a caller.
export function gatewayInput(i:Intent):PaymentIntent {
  const plan=i.plan_json
  const oceanOrderNumber=i.gateway_order_no ?? i.intent_no
  const paypalInvoiceNumber=baseOrderNoFromGateway(i.gateway_order_no) ??
    (i.target_type==='invoice'?i.target_display_ref:undefined)
  return {
    ...i,oceanOrderNumber,paypalInvoiceNumber,
    target_type:i.target_type==='custom_order'?'custom_order':'payment_card',
    payment_card_id:i.target_type==='custom_order'?null:i.target_id,
    custom_order_id:i.target_type==='custom_order'?i.target_id:null,
    payment_provider:provider(i.channel),payment_method:provider(i.channel),
    payment_mode:isPlan(i.channel)?'installment':'partial',amount_cents:Number(i.amount_cents),
    selected_order_ids_json:plan.selected??[],order_versions_json:plan.versions??{},amount_overrides_json:{},
    customer_email:i.payer_email,customer_id:i.customer_id??'',source_intent_no:null,return_path:'/',
    status:i.status==='settled'?'settled':'pending_gateway',
  }
}

export class UnifiedPspGateway implements Psp {
  constructor(private ip?:string, private client=createCustomPaymentGateway()) {}
  private orderedChannels(policy:PaymentCardPolicy):UnifiedPaymentChannel[] {
    const ordered:UnifiedPaymentChannel[]=[]
    for (const cardProvider of policy.order??[]) {
      const ch=storePaymentMethodByCardProvider(cardProvider)?.channel
      if (ch && !ordered.includes(ch)) ordered.push(ch)
    }
    for (const ch of unifiedPaymentChannelSchema.options) {
      if (!ordered.includes(ch)) ordered.push(ch)
    }
    return ordered
  }
  private filterChannels(q:Quote,policy:PaymentCardPolicy):UnifiedPaymentChannel[] {
    return this.orderedChannels(policy).filter(ch=>eligible(q,ch) && policy.methods[provider(ch)].enabled &&
      (ch!=='ocean_card'||policy.ocean_embedded?.enabled))
  }
  private mapLabels(policy:PaymentCardPolicy,channels?:readonly UnifiedPaymentChannel[]):UnifiedChannelLabels {
    const result:UnifiedChannelLabels={}
    const list=channels ?? this.orderedChannels(policy)
    for (const ch of list) {
      const raw=policy.labels?.[provider(ch)]
      const label=typeof raw==='string'?raw.trim().slice(0,80):''
      if (label) result[ch]=label
    }
    return result
  }
  async channels(q:Quote) {
    const policy=await paymentCardPolicy()
    return this.filterChannels(q,policy)
  }
  async channelLabels() {
    const policy=await paymentCardPolicy()
    return this.mapLabels(policy)
  }
  async resolveChannels(q:Quote) {
    const policy=await paymentCardPolicy()
    const channels=this.filterChannels(q,policy)
    const channel_labels=channels.length?this.mapLabels(policy,channels):undefined
    return {channels,...(channel_labels && Object.keys(channel_labels).length ? {channel_labels} : {})}
  }
  config(ch:UnifiedPaymentChannel) {return this.client.lockConfig(provider(ch))}
  async start(i:Intent,q:Quote,token:string,trace?:StartTrace) {
    const request=gatewayInput(i)
    // Hosted and embedded fields reach the browser. Web carts resume these
    // through the per-intent HttpOnly cookie, never a token inside backUrl.
    const clientFields=i.platform==='web' && i.target_type==='cart' && (i.channel==='applepay_hosted'||i.channel==='ocean_card')
    request.return_path='/pay/callback?target=unified&ref='+i.id+
      (clientFields?'&cart=1':'&rt='+token)+'&platform='+i.platform
    const c=q.contact!
    const raw=await this.client.createSession(request,{...c.billing_address,email:c.email},this.ip,q.items,
      c.shipping_address,{mode:i.channel==='ocean_card'?'embedded':'hosted',defaultReturn:false,trace})
    if (trace) trace.stage='action'
    const a=raw.checkout
    const action=unifiedPaymentNextActionSchema.parse(a.mode==='embedded'
      ? {type:'ocean_embedded',environment:a.sandbox?'sandbox':'live',fields:a.fields}
      : a.mode==='hosted'?{type:'ocean_hosted_post',url:a.action_url,fields:a.fields}
      : {type:'redirect_url',url:a.approval_url,provider_order_id:raw.id})
    // Only retain the fields needed to re-verify the provider binding.
    const session={...raw,checkout:{mode:a.mode,method:a.method,order_id:a.order_id,
      fields:a.fields && {order_number:a.fields.order_number}}}
    return {action,session}
  }
  async inspect(i:Intent,options:Parameters<Psp['inspect']>[1]):Promise<Observation> {
    const trace:InspectTrace={stage:'configuration',onTradeObserved:options.onTradeObserved}
    const uncertain=(reason:string,error?:unknown)=>{
      const name=error instanceof Error && ['TypeError','TimeoutError','AbortError'].includes(error.name)
        ? error.name : error instanceof CustomizationError ? 'CustomizationError' : error?'Error':null
      console.warn(JSON.stringify({event:'unified_payment_inspect_uncertain',intent_prefix:i.id.slice(0,12),
        channel:i.channel,environment:trace.environment??null,stage:trace.stage,http_status:trace.httpStatus??null,
        error_name:name,upstream_code:trace.upstreamCode??null,has_payment_id:trace.hasPaymentId??null,reason}))
    }
    try {
      return await this.observe(i,options,trace,uncertain)
    } catch (error) {
      uncertain('inspect_failed',error)
      throw error
    }
  }
  private async observe(i:Intent,{notice,beforeCapture,close}:Parameters<Psp['inspect']>[1],
    inspectTrace:InspectTrace,uncertain:(reason:string)=>void):Promise<Observation> {
    const req=gatewayInput(i)
    const paypal=i.channel==='paypal'
    let observed:LegacyObservation|undefined
    let pending:string|undefined, approved=false
    const data=notice?.body
    try {
      const capture=await this.client.capture(req,{
        notification:notice,inspectTrace,reportMismatchedCapture:true,allowSandboxClose:true,
        unissuedPlan:isPlan(i.channel) && i.status==='created' && !i.provider_session_id && !i.action_ciphertext,
        observe:o=>{observed=o},onPendingCapture:id=>{pending=id},onApprovedOrder:()=>{approved=true},
        authorizeCapture:paypal?beforeCapture:undefined,captureRequestId:i.intent_no+':cap:'+i.capture_seq,
      })
      if (capture) return {kind:'captured',capture}
      if (data && (paypal?isPayPalAdjustment(data):isOceanAdjustment(data))) return {kind:'adjustment'}
      if (pending) return {kind:'pending',trade:pending}
      if (approved) return {kind:'approved'}
      if (observed?.classification==='confirmed_failed_or_closed') return {kind:observed.declined?'declined':'cancelled'}
      if (['unapproved','paypal_not_found','signed_no_order'].includes(observed?.classification??'')) return {kind:'unpaid'}
      if (observed?.classification==='incomplete_or_empty' && !observed.authorized) {
        uncertain('incomplete_or_empty')
        return {kind:'unconfirmed_unpaid',reason:'incomplete_or_empty'}
      }
      if (close && observed?.closableTrade && !observed.authorized) {
        inspectTrace.stage='close'
        if (await this.client.closeTrade(req,observed.closableTrade,true)) return {kind:'unpaid'}
        // A concurrent natural closure or alternate close code can leave the
        // trade closed on Ocean. Confirm once via read-only check/normal.
        let recheck:LegacyObservation|undefined
        try {
          const followUp=await this.client.capture(req,{
            inspectTrace:{stage:'configuration'},reportMismatchedCapture:true,allowSandboxClose:true,observe:o=>{recheck=o},
          })
          if (followUp) return {kind:'captured',capture:followUp}
          if (recheck?.classification==='signed_no_order') return {kind:'unpaid'}
          if (recheck?.classification==='confirmed_failed_or_closed')
            return {kind:recheck.declined?'declined':'cancelled'}
          if (recheck && !recheck.authorized && (recheck.classification==='incomplete_or_empty' ||
              (recheck.classification==='in_flight_or_authorized' && !!recheck.closableTrade))) {
            uncertain(recheck.classification)
            return {kind:'unconfirmed_unpaid',reason:recheck.classification}
          }
          if (recheck?.authorized) {
            uncertain(recheck.classification)
            return {kind:'unknown'}
          }
        } catch {
          // Stay fail-closed on follow-up transport/verification failure.
        }
      }
    } catch (error) {
      if (!(error instanceof CustomizationError)) throw error
      if (error.code==='PAYMENT_FAILED') {
        if (!paypal && data && String(data.payment_status)==='0') {
          const customerCancel=isOceanCustomerCancellation(data)
          const classified=customerCancel?'cancelled':'declined'
          const codeMatch=typeof data.payment_details==='string'?data.payment_details.trim().match(/^([A-Za-z0-9_-]{1,24})\s*:/):null
          console.warn(JSON.stringify({
            event:'unified_payment_ocean_non_success_webhook',
            intent_prefix:i.id.slice(0,12),
            channel:i.channel,
            environment:inspectTrace.environment??null,
            payment_status:'0',
            ocean_code:codeMatch?codeMatch[1]:null,
            is_customer_cancel:customerCancel,
            classified,
          }))
          if (customerCancel) return {kind:'cancelled'}
        }
        return {kind:'declined'}
      }
      if (error.code!=='PAYMENT_PENDING') throw error
      // The shared client raises PAYMENT_PENDING only after checking the original
      // merchant, signature, payment id, plan, amount and currency.
      if (data && isPlan(i.channel) && data.payment_status==='-1' && installmentApproved(i.intent_no,i.provider_id,{
        session_id:i.intent_no,order_number:i.gateway_order_no??i.intent_no,trade_id:i.provider_session_id,method:i.gateway_session_json?.checkout.method,
        currency:i.currency_code.toUpperCase(),amount:formatCentsToMajorString(Number(i.amount_cents)),
      },data)) return {kind:'pending',trade:data.payment_id}
    }
    uncertain(observed?.classification??'no_final_result')
    return {kind:'unknown'}
  }
  refundPayment():never {return denyAutomaticRefund()}
}
