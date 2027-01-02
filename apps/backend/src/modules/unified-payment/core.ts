import { StartRejected, type StartTrace } from '../payment-shared/start-trace'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { GatewayNotification, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import type { TrackingClient } from '../tracking/service'
import { checkoutProviderId } from '../../lib/custom-payment-policy'
import { paymentAlert } from '../../lib/payment-alerts'
import { notifyInvoiceHold } from '../../lib/invoice-hold-email'
import { hasD4uInvoiceByDisplayId } from '../../lib/invoice-pg'
import { notifyInstallmentChange } from '../../lib/klarna-notifications'
import { buildOrderNotificationConsentRecord, ContractValidationError, formatCentsToMajorString, parseUnifiedInvoiceDisplayId, unifiedPaymentIntentResponseSchema, unifiedResolveResponseSchema,
  type UnifiedConfirm, type UnifiedCreate, type UnifiedPaymentIntentResponse, type UnifiedResolve, type UnifiedTargetType } from '../../shared/contracts'
import { open, seal } from '../customer-account/cipher'
import { CustomizationError, type Connection } from '../customization/store'
import { PayPalAuthenticationError, PayPalDuplicateInvoice, PayPalRequestError } from '../paypal/client'
import { businessEnvironment } from '../payment-shared/environment'
import { recordCheckoutSmsConsentAudit } from '../payment-shared/order-notification-consent'
import { recordEvidence } from '../payment-shared/evidence'
import { recordExternalNotice } from '../payment-shared/external-notices'
import { equal, sha256 } from '../payment-shared/security'
import { absent, changed, enabled, isCustom, isPlan, PaymentError, provider, retryable,
  type FulfillmentAdapter, type Intent, type Observation, type Psp, type Quote } from './types'
import { lockPaymentTargets } from '../payment-shared/cart-protection'
import { hasUnifiedPayments, lockTarget } from '../payment-shared/target'
import { proveUnpaid, type LegacyBatch } from './legacy-retirement'
import { allocateGatewayOrderNo, baseOrderNoFromGateway } from './order-ref'
import { current, freeze, guardLegacy, intent, retire, transaction } from './store'

type AdapterFor=(type:Intent['target_type'])=>FulfillmentAdapter
type Context={pool:Pool; cartAccess?:(id:string)=>Promise<void>; secret:string; payerClient?:TrackingClient; clientIp?:string; userAgent?:string; gateway:Psp; adapter:AdapterFor; publish:(i:Intent)=>Promise<void>}
const final=(i:Intent)=>['settled','captured_pending_fulfillment','manual_review_required'].includes(i.status)
const same=(i:Intent,q:Quote)=>i.target_type===q.type && i.target_id===q.id
const adapterType=(r:UnifiedResolve)=>r.target.kind==='legacy_invoice'?'invoice':
  r.target.kind==='self_serve_deposit'?'payment_card':r.target.kind
const details=(i:Intent)=>({ref:i.target_display_ref,session:i.intent_no,transaction:i.provider_payment_id??undefined,
  channel:i.provider_id,amount:formatCentsToMajorString(Number(i.amount_cents)),currency:i.currency_code})
class LostLease extends Error {}
function invalidTarget(error:unknown) {
  return error instanceof ContractValidationError || (error instanceof CustomizationError &&
    error.httpStatus>=400 && error.httpStatus<500 && error.httpStatus!==429)
}
function transientInspectError(error:unknown) {
  if (error instanceof CustomizationError) return false
  if (error instanceof PayPalAuthenticationError) return true
  if (error instanceof PayPalRequestError) return error.status>=500 || error.status===429
  if (error instanceof Error) {
    return ['TimeoutError','AbortError','TypeError'].includes(error.name) ||
      error.message==='Oceanpayment request failed'
  }
  return false
}

export class UnifiedPaymentCore {
  private readonly env=businessEnvironment()
  constructor(private ctx:Context) {
    if (!ctx.secret) throw new Error('Payment capability secret unavailable')
  }
  private token(id:string,prefix:'urt'|'upc') {
    return prefix+'_'+createHmac('sha256',this.ctx.secret).update([this.env,'unified-v1',prefix,id].join(':')).digest('base64url')
  }
  private view(i:Intent,issue=false):UnifiedPaymentIntentResponse {
    const active=issue && i.status==='awaiting_customer' && i.expires_at.getTime()>Date.now()
    return unifiedPaymentIntentResponseSchema.parse({
      version:1,ref:i.id,status:i.status,channel:i.channel,target_type:i.target_type,platform:i.platform,
      amount_cents:Number(i.amount_cents),currency_code:i.currency_code,safe_to_retry:retryable(i),
      expires_at:i.expires_at.toISOString(),clearing_kind:i.clearing_kind,receipt:i.settlement_receipt_json,
      error:i.failure_code?{code:i.failure_code}:null,
      ...(issue && {capability_token:this.token(i.id,'upc'),return_token:this.token(i.id,'urt')}),
      ...(issue && i.cancel_path && {cancel_path:i.cancel_path}),
      next_action:active && i.action_ciphertext?open(this.ctx.secret,'unified:'+i.id,i.action_ciphertext):{type:'none'},
    })
  }
  // Access is checked by the cart status route. No quote, PSP query or
  // entry flag is needed for a rollback, incomplete address or changed price.
  async cartStatus(id:string) {
    const {pool}=this.ctx
    await this.ctx.cartAccess?.(id)
    if (!await hasUnifiedPayments(pool)) return null
    const {rows:[row]}=await pool.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE business_env=$1
      AND target_type='cart' AND target_id=$2 AND status NOT IN ('failed','expired','cancelled')
      ORDER BY (status='settled') DESC, (status NOT IN ('created','awaiting_customer')) DESC, created_at DESC LIMIT 1`,
      [this.env,id])
    return row?this.view(row):null
  }
  private async targetEnabled(target: UnifiedResolve['target']): Promise<boolean> {
    if (enabled(target.kind)) return true
    // Carbon P0-02: Any link hitting d4u_invoice MUST stay on the unified payment
    // flow even if UNIFIED_PAYMENT_INVOICE_ENABLED is misconfigured to false.
    if (target.kind === 'invoice' || target.kind === 'legacy_invoice') {
      const displayId = target.kind === 'legacy_invoice'
        ? target.number
        : parseUnifiedInvoiceDisplayId(target.token)
      if (displayId !== null && await hasD4uInvoiceByDisplayId(this.ctx.pool, displayId, this.env)) {
        return true
      }
    }
    return false
  }
  async resolve(r:UnifiedResolve) {
    if (!await this.targetEnabled(r.target)) absent()
    const q=await this.ctx.adapter(adapterType(r)).resolve(r)
    // A market hint only affects the preview. Creation uses the validated payer addresses.
    if (isCustom(q.type)) q.market=r.market??{shipping_country:'us',billing_country:'us'}
    if (q.invoice) {
      const country=q.invoice.shipping_address?.country_code||'us'
      q.market=r.market??{shipping_country:country,billing_country:q.invoice.billing_address?.country_code||country}
    }
    const row=await current(this.ctx.pool,q)
    if (row && !same(row,q)) throw new PaymentError('PAYMENT_IN_PROGRESS')
    const resolvedChannels=q.paid||row&&!retryable(row)
      ? {channels:[] as Awaited<ReturnType<Psp['channels']>>,channel_labels:undefined}
      : this.ctx.gateway.resolveChannels
        ? await this.ctx.gateway.resolveChannels(q)
        : {
            channels:await this.ctx.gateway.channels(q),
            channel_labels:this.ctx.gateway.channelLabels ? await this.ctx.gateway.channelLabels() : undefined,
          }
    const labels=resolvedChannels.channel_labels && Object.keys(resolvedChannels.channel_labels).length
      ? resolvedChannels.channel_labels
      : undefined
    return unifiedResolveResponseSchema.parse({version:1,target_type:q.type,target_revision:q.revision,display_ref:q.display,
      amount_cents:q.cents,currency_code:q.currency,channels:resolvedChannels.channels,
      ...(labels && {channel_labels:labels}),
      ...(q.card && {card:q.card}),...(q.invoice && {invoice:q.invoice}),current:row?this.view(row):null})
  }
  async create(r:UnifiedCreate,key:string):Promise<UnifiedPaymentIntentResponse> {
    if (!await this.targetEnabled(r.target)) absent()
    if (!/^[\x21-\x7e]{1,200}$/.test(key)) throw new PaymentError('IDEMPOTENCY_KEY_REQUIRED',400)
    const started=performance.now()
    const {pool,gateway}=this.ctx
    const adapter=this.ctx.adapter(adapterType(r))
    let q=await adapter.resolve(r,r)
    const issuedView=(i:Intent)=>({
      ...this.view(i,true),...(q.depositCardToken && {deposit_card_token:q.depositCardToken}),
    })
    const fingerprint=sha256(JSON.stringify(r))
    const replay=async(i:Intent)=>{
      if (!same(i,q)) throw new PaymentError('PAYMENT_IN_PROGRESS')
      if (i.idempotency_key===key && i.request_fingerprint!==fingerprint) throw new PaymentError('IDEMPOTENCY_CONFLICT')
      // Replaying the original key must never issue another external order.
      // An abandoned create still needs the same proof of absence as a new key.
      if (i.idempotency_key===key && i.status==='created') i=await this.advance(i,'recover')
      if (i.status==='created' && i.expires_at.getTime()<=Date.now()) throw new PaymentError('PAYMENT_IN_PROGRESS')
      if (i.idempotency_key===key && i.status==='awaiting_customer') {
        i=await transaction(pool,async db=>{
          await lockTarget(db,i.resource_keys)
          const live=await intent(db,i.id)
          if (live.status==='awaiting_customer')
            await guardLegacy(db,{type:live.target_type,id:live.target_id,plan:live.plan_json})
          return live
        })
      }
      return i.idempotency_key===key?issuedView(i):this.view(i)
    }
    const prior=await current(pool,q,key)
    if (prior && (prior.idempotency_key===key || final(prior) || prior.status==='awaiting_clearing')) return replay(prior)
    if (q.paid || r.amount_cents!==q.cents || r.currency_code!==q.currency || r.target_revision!==q.revision) changed()
    if (!q.contact) throw new PaymentError('CONTACT_REQUIRED',422)
    if (!(await gateway.channels(q)).includes(r.channel)) throw new PaymentError('CHANNEL_UNAVAILABLE',422)
    const consentGranted=typeof r.order_notification_consent==='boolean'
      ? r.order_notification_consent
      : q.type==='cart' && typeof q.cart?.metadata?.order_notification_consent?.granted==='boolean'
        ? q.cart.metadata.order_notification_consent.granted
        : undefined
    const consentSourcePath=r.target.kind==='cart'?'/checkout':r.target.kind==='self_serve_deposit'?'/pay/deposit':'/pay'
    const consentRecord=typeof consentGranted==='boolean'
      ? buildOrderNotificationConsentRecord(consentGranted,{sourcePath:consentSourcePath})
      : undefined
    const config=await gateway.config(r.channel)
    for (let attempt=0;attempt<3;attempt++) {
      const acquire=async(db:Connection,proof?:LegacyBatch):Promise<{old?:Intent;row?:Intent;probe?:LegacyBatch}>=>{
        await lockPaymentTargets(db,q.resources)
        const old=await current(db,q,key)
        if (old) return {old}
        const probe=await guardLegacy(db,q,{retireSessions:adapter.retireSessions?.bind(adapter),started,proof})
        if (probe) return {probe}
        const id='upi_'+randomBytes(18).toString('base64url')
        const no='d4u_pi_'+randomBytes(14).toString('hex')
        const allocated=await allocateGatewayOrderNo(db,this.env,q)
        const gatewayOrderNo=allocated?.gatewayOrderNo??null
        const expires=new Date(Math.min(q.expires?.getTime()??Infinity,Date.now()+(q.type==='cart'?15:30)*60000))
        const {rows:[row]}=await db.query<Intent>(`INSERT INTO d4u_payment_intent
          (id,business_env,intent_no,target_type,target_id,target_display_ref,target_revision,resource_keys,plan_json,
           customer_id,owner_email,payer_email,channel,provider_id,amount_cents,currency_code,idempotency_key,request_fingerprint,
           payment_config_version,environment_config_json,return_token_hash,return_until,capability_hash,platform,cancel_path,
           expires_at,gateway_order_no,next_recovery_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,now()+interval '2 hours',
            $22,$23,$24,$25,$26,now()+interval '30 seconds') RETURNING *`,
          [id,this.env,no,q.type,q.id,q.display,q.revision,q.resources,q.plan,q.customer,q.owner,q.contact!.email,r.channel,
           checkoutProviderId(provider(r.channel)),q.cents,q.currency,key,fingerprint,config.version,
           config.environmentSnapshot==null?null:JSON.stringify(config.environmentSnapshot),sha256(this.token(id,'urt')),
           sha256(this.token(id,'upc')),r.platform,r.cancel_path,expires,gatewayOrderNo])
        await adapter.reserve?.(db,q,row)
        await freeze(db,q,row,this.ctx.payerClient,consentRecord)
        return {row}
      }
      let claim=q.plan.unissued && adapter.claimDeposit
        ?await adapter.claimDeposit(r,q,(tx,issued)=>{q=issued;return acquire(tx)})
        :await transaction(pool,acquire)
      // Do not query or close a PSP trade with a transaction or advisory
      // lock open. The second acquire rechecks both generations and the
      // complete legacy snapshot before retiring anything or issuing a PSP action.
      if (claim.probe) {
        const proof=await proveUnpaid(claim.probe)
        claim=await transaction(pool,tx=>acquire(tx,proof))
      }
      if (claim.old) {
        const old=claim.old
        if (!same(old,q)||old.idempotency_key===key || !retryable(old)) return replay(old)
        // Recover an abandoned lease through the same request id. Never
        // retire it on elapsed time alone or start a second PSP session.
        const checked=await this.advance(old,old.status==='capturing'?'recover':'cancel')
        if (!['cancelled','expired','failed'].includes(checked.status)) return replay(checked)
        continue
      }
      const i=claim.row!
      if (consentGranted===true) {
        const contactAddr=q.contact!.shipping_address??q.contact!.billing_address
        await recordCheckoutSmsConsentAudit(pool,{
          first_name:contactAddr?.first_name,
          last_name:contactAddr?.last_name,
          email:q.contact!.email,
          phone:contactAddr?.phone??q.contact!.billing_address?.phone,
          source_url:consentSourcePath,
          ip_address:this.ctx.clientIp??this.ctx.payerClient?.client_ip_address,
          user_agent:this.ctx.userAgent??this.ctx.payerClient?.client_user_agent,
        })
      }
      try {
        await adapter.validate(i)
      } catch (error) {
        if (!(error instanceof PaymentError) && !invalidTarget(error)) throw error
        return this.view(await transaction(pool,db=>retire(db,i,'cancelled','TARGET_AMOUNT_CHANGED')))
      }
      const trace:StartTrace={stage:'start'}
      try {
        const {action,session}=await gateway.start(i,q,this.token(i.id,'urt'),trace)
        trace.stage='persist'
        const {rows:[updated]}=await pool.query<Intent>(`UPDATE d4u_payment_intent SET provider_session_id=$2,gateway_session_json=$3,
          action_ciphertext=$4,status='awaiting_customer',version=version+1,updated_at=now(),next_recovery_at=now()+interval '2 minutes'
          WHERE id=$1 AND status='created' RETURNING *`,[i.id,session.id,session,seal(this.ctx.secret,'unified:'+i.id,action)])
        return issuedView(updated??await intent(pool,i.id))
      } catch (error) {
        const paypal=error instanceof PayPalRequestError || error instanceof PayPalAuthenticationError
        const hasPayPalInvoice=i.target_type==='invoice' || Boolean(baseOrderNoFromGateway(i.gateway_order_no))
        const duplicate=error instanceof PayPalDuplicateInvoice && hasPayPalInvoice
        const local=trace.stage==='configuration' || trace.stage==='prepare' || trace.stage==='paypal_oauth'
        const rejected=error instanceof StartRejected || (trace.stage==='paypal_create' && paypal &&
          [400,401,403,404,405,415,422].includes(error.status))
        const failure=duplicate?'DUPLICATE_INVOICE_ID':local?'SESSION_LOCAL_FAILED':rejected?'PAYMENT_START_REJECTED':null
        // Error names and messages can contain arbitrary provider/customer data.
        console.warn(JSON.stringify({event:'unified_payment_start_failed',intent_prefix:i.id.slice(0,12),
          target_type:i.target_type,channel:i.channel,provider_id:i.provider_id,environment:trace.environment??null,
          stage:trace.stage,http_status:paypal?error.status:trace.httpStatus??null,
          error_name:trace.reason??(paypal?'paypal_error':error instanceof Error &&
            ['AbortError','TimeoutError','TypeError','ZodError'].includes(error.name)?error.name:'Error'),
          upstream_code:trace.upstreamCode??null,has_payment_id:trace.hasPaymentId??null,failure_code:failure}))
        if (duplicate) return issuedView(await this.duplicateInvoice(i))
        if (failure) return issuedView(await transaction(pool,db=>retire(db,i,'failed',failure)))
        // A timeout is not proof of non-payment. No action is exposed until the
        // binding has committed. Recovery probes the merchant reference.
        return issuedView(await intent(pool,i.id))
      }
    }
    throw new PaymentError('PAYMENT_IN_PROGRESS')
  }
  private async authorized(id:string,capability:string) {
    const i=await intent(this.ctx.pool,id)
    if (!equal(i.capability_hash,sha256(capability))) absent()
    if (i.target_type==='cart') await this.ctx.cartAccess?.(i.target_id)
    return i
  }
  async read(id:string,capability:string) {return this.view(await this.authorized(id,capability))}
  async verify(id:string,capability:string) {
    const i=await this.authorized(id,capability)
    if (final(i) || !i.provider_session_id || ['failed','expired','cancelled'].includes(i.status)) return this.view(i)
    // A capability allows a status probe only. Do not capture, close a trade,
    // create an order or present an uncommitted observation as settlement.
    const observed=await this.ctx.gateway.inspect(i,{})
    return {...this.view(await intent(this.ctx.pool,id)),verification:observed.kind}
  }
  async cancel(id:string,capability:string) {
    return this.view(await this.advance(await this.authorized(id,capability),'cancel'))
  }
  async retireRollback(id:string) {
    const row=await intent(this.ctx.pool,id)
    if (!['created','awaiting_customer'].includes(row.status) || row.authorized_trade!==null ||
        row.provider_payment_id!==null || row.verified_capture_json!==null || row.captured_at!==null) return row
    return this.advance(row,'cancel')
  }
  async confirm(r:UnifiedConfirm) {
    const {rows:[i]}=await this.ctx.pool.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE business_env=$1
      AND return_token_hash=$2 AND return_until>now()`,[this.env,sha256(r.return_token)])
    if (!i || (r.intent_id && r.intent_id!==i.id) || i.platform!==r.platform || (r.provider_order_id && r.provider_order_id!==i.provider_session_id)) absent()
    const row=await this.advance(i,r.cancelled?'cancel':'return')
    return {...this.view(row),...(row.cancel_path && row.status==='cancelled' && {cancel_path:row.cancel_path})}
  }
  async handleOceanWebhook(notice:GatewayNotification) {
    return this.webhook('ocean',notice.body.order_number,notice)
  }
  async handlePayPalWebhook(no:string,notice:GatewayNotification) {return this.webhook('paypal',no,notice)}
  private async webhook(family:string,no:string,notice:GatewayNotification) {
    const {rows:[i]}=await this.ctx.pool.query<Intent>(
      family==='ocean'
        ? "SELECT * FROM d4u_payment_intent WHERE business_env=$1 AND channel<>'paypal' AND (gateway_order_no=$2 OR intent_no=$2)"
        : 'SELECT * FROM d4u_payment_intent WHERE business_env=$1 AND intent_no=$2',
      [this.env,no])
    if (!i || (i.channel==='paypal')!==(family==='paypal')) absent()
    if (i.status==='created' && (isPlan(i.channel)||i.channel==='paypal')) throw new PaymentError('SESSION_NOT_READY',503)
    return this.view(await this.advance(i,'webhook',notice))
  }
  private async beginCapture(i:Intent) {
    const {pool,adapter}=this.ctx
    const leased=await transaction(pool,async db=>{
      await lockPaymentTargets(db,i.resource_keys)
      const {rows}=await db.query<Intent>(`UPDATE d4u_payment_intent SET status='capturing',
      capture_lease_token=$2,capture_lease_until=now()+interval '60 seconds',next_recovery_at=now()+interval '60 seconds',
      updated_at=now(),version=version+1 WHERE id=$1 AND version=$3 AND channel='paypal' AND
      (status='awaiting_customer' OR (status='capturing' AND capture_lease_until<=now())) RETURNING *`,
      [i.id,randomUUID(),i.version])
      return rows[0]
    })
    if (!leased) throw new LostLease()
    try {
      await adapter(i.target_type).validate(leased)
      await transaction(pool,async db=>{
        await lockTarget(db,i.resource_keys)
        await guardLegacy(db,{type:i.target_type,id:i.target_id,plan:i.plan_json})
      })
    } catch (error) {
      if ((error as { retryable?: boolean } | null)?.retryable === true) {
        await transaction(pool, async db => {
          const live = await intent(db, leased.id, true)
          if (live.capture_lease_token !== leased.capture_lease_token || live.status !== 'capturing') return
          await db.query(
            `UPDATE d4u_payment_intent
                SET status = $2,
                    capture_lease_token = NULL,
                    capture_lease_until = NULL,
                    next_recovery_at = now(),
                    updated_at = now()
              WHERE id = $1`,
            [leased.id, i.status],
          )
        })
        throw error
      }
      if (error instanceof PaymentError || invalidTarget(error)) {
        await transaction(pool,db=>retire(db,leased,'cancelled',error instanceof PaymentError?error.code:'TARGET_AMOUNT_CHANGED'))
        throw new LostLease()
      }
      throw error
    }
    const valid=await pool.query(`SELECT 1 FROM d4u_payment_intent i WHERE id=$1 AND capture_lease_token=$2
      AND status='capturing' AND capture_lease_until>now() AND NOT EXISTS (
        SELECT 1 FROM d4u_payment_intent other WHERE other.business_env=i.business_env AND other.id<>i.id
        AND other.resource_keys && i.resource_keys AND other.status IN
          ('awaiting_clearing','captured_pending_fulfillment','manual_review_required'))`,[i.id,leased.capture_lease_token])
    if (!valid.rowCount) throw new LostLease()
    return leased
  }
  // All five starts require customer action. Only a committed awaiting_customer
  // update can expose that action. Serialize with capture/evidence and recheck
  // the row after the network call, including a concurrently completed start.
  private async expireUnissued(i:Intent,requireExpiry=true) {
    return transaction(this.ctx.pool,async db=>{
      await lockPaymentTargets(db,i.resource_keys)
      const live=await intent(db,i.id,true)
      if (live.status!=='created' || live.provider_session_id!==null || live.action_ciphertext!==null ||
          live.gateway_session_json!==null || live.provider_payment_id!==null || live.authorized_trade!==null ||
          live.verified_capture_json!==null || live.captured_at!==null ||
          (requireExpiry && live.expires_at.getTime()>Date.now())) return live
      const evidence=await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence
        WHERE business_env=$1 AND session_id=$2 LIMIT 1`,[live.business_env,live.intent_no])
      return evidence.rows.length ? live : retire(db,live,'expired')
    })
  }
  // Best-effort cancellation of an unpaid awaiting_customer intent when the
  // gateway reports no authorization/capture (e.g. Ocean 40016 + -1/auth_status=0
  // or empty response) or transient outage on customer cancel. Always recheck
  // local state and gateway evidence under target lock; late debits still post
  // or isolate via recordEvidence.
  private async retireUnconfirmed(i:Intent,mode:'cancel'|'expiry',reason:string) {
    console.warn(JSON.stringify({event:'unified_payment_cancel_unconfirmed_retired',intent_prefix:i.id.slice(0,12),
      channel:i.channel,target_type:i.target_type,mode,reason}))
    return transaction(this.ctx.pool,async db=>{
      if (i.resource_keys?.length) await lockPaymentTargets(db,i.resource_keys)
      const live=await intent(db,i.id,true)
      if (live.status!=='awaiting_customer' || live.authorized_trade!==null || live.provider_payment_id!==null ||
          live.captured_at!==null || live.verified_capture_json!==null ||
          (mode==='expiry' && live.expires_at.getTime()>Date.now())) return live
      const evidence=await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence
        WHERE business_env=$1 AND session_id=$2 LIMIT 1`,[live.business_env,live.intent_no])
      return evidence.rows.length ? live : retire(db,live,mode==='expiry'?'expired':'cancelled')
    })
  }
  private async advance(original:Intent,mode:'return'|'cancel'|'webhook'|'recover'|'expiry',notice?:GatewayNotification) {
    const {pool,gateway}=this.ctx
    let i=original
    const retiring=['return','cancel','expiry'].includes(mode)
    if (!notice && (final(i) || ['failed','expired','cancelled'].includes(i.status))) return i
    if (!notice && i.status==='capturing' && !retryable(i)) return i
    const createdAge=i.created_at?Date.now()-i.created_at.getTime():0
    const expired=i.expires_at.getTime()<=Date.now()
    if (!notice && i.status==='created') {
      if (isPlan(i.channel)) {
        if (createdAge<15000 && !expired) return i
      } else {
        // PayPal has no check/normal equivalent without an order ID. Ocean
        // hosted/embedded fields are generated locally. Allow release after a
        // short grace window once the row is verified unissued under lock.
        if (createdAge<30000 && !expired) return i
        if (i.channel==='paypal') return this.expireUnissued(i,false)
      }
    }
    let tradeObserved=false
    const uncertain=()=>!notice && !tradeObserved && i.status==='created' &&
      (expired || createdAge>=(isPlan(i.channel)?60000:30000))
      ? this.expireUnissued(i,false) : intent(pool,i.id)
    let observation:Observation
    try {
      const allowCapture=i.channel==='paypal' && (mode==='return'||mode==='recover'||
        notice?.body.event_type==='CHECKOUT.ORDER.APPROVED') && ['awaiting_customer','capturing'].includes(i.status)
      observation=await gateway.inspect(i,{notice,onTradeObserved:()=>{tradeObserved=true},close:retiring && i.status==='awaiting_customer',
        beforeCapture:allowCapture?async()=>{i=await this.beginCapture(i)}:undefined})
    } catch (error) {
      if (error instanceof PayPalDuplicateInvoice && (i.target_type==='invoice' || Boolean(baseOrderNoFromGateway(i.gateway_order_no))))
        return this.duplicateInvoice(i)
      if (error instanceof LostLease) return intent(pool,i.id)
      if (notice) throw error
      if (mode==='cancel' && i.status==='awaiting_customer' && transientInspectError(error))
        return this.retireUnconfirmed(i,'cancel','transient_inspect_error')
      return uncertain()
    }
    if (observation.kind==='unconfirmed_unpaid') {
      if (!notice && i.status==='awaiting_customer' && (mode==='cancel' || (mode==='expiry' && expired)))
        return this.retireUnconfirmed(i,mode==='expiry'?'expiry':'cancel',observation.reason)
      return uncertain()
    }
    if (observation.kind==='unknown') return uncertain()
    if (!notice && i.status==='created' && observation.kind==='unpaid') return this.expireUnissued(i,false)
    if (observation.kind==='adjustment' && notice)
      await recordExternalNotice(pool,i.channel==='paypal'?'paypal':'ocean',notice.body,i.intent_no)
    if (observation.kind==='captured') return this.captured(i,observation.capture)
    if (final(i)) return i
    if (observation.kind==='pending') return this.pending(i,observation.trade)
    const retiringDecline=observation.kind==='declined'
    const retiringCancel=observation.kind==='cancelled' ||
      (observation.kind==='unpaid' && (retiring||i.status==='created') && ['created','awaiting_customer'].includes(i.status))
    if (retiringDecline || retiringCancel) {
      const result=await transaction(pool,async db=>{
        if (i.resource_keys?.length) await lockPaymentTargets(db,i.resource_keys)
        // Always lock and re-read latest state so a concurrent 80000/clearing approval
        // or capture can never be downgraded by a stale browser return, cancel or expiry.
        const latest=await intent(db,i.id,true)
        if (final(latest) || ['failed','expired','cancelled'].includes(latest.status)) return latest
        if (latest.status==='awaiting_clearing') {
          // A browser return, cancel, or expiry must never overwrite awaiting_clearing
          // (especially ocean_80000 with an authorized_trade) into cancelled or clear
          // next_recovery_at. Only a verified gateway terminal webhook matching the
          // authorized_trade or a recovery check confirming Void/decline may end it,
          // and always explicitly as failed with PAYMENT_FAILED.
          const webhookTerminal=mode==='webhook' && Boolean(notice) &&
            (observation.kind==='declined' || observation.kind==='cancelled') &&
            (latest.channel==='paypal'
              ? !(latest.authorized_trade && notice?.body.payment_id && notice.body.payment_id!==latest.authorized_trade)
              : !latest.authorized_trade || (Boolean(notice?.body.payment_id) && notice!.body.payment_id===latest.authorized_trade))
          const recoveryTerminal=mode==='recover' && observation.kind==='declined'
          if (!webhookTerminal && !recoveryTerminal) return latest
          const evidence=await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence
            WHERE business_env=$1 AND session_id=$2 LIMIT 1`,[latest.business_env,latest.intent_no])
          if (evidence.rows.length) return latest
          return retire(db,latest,'failed','PAYMENT_FAILED')
        }
        // Never stamp PAYMENT_FAILED onto a customer-initiated cancel/switch/back,
        // an expiry sweep, or an Ocean hosted/installment return where check/normal
        // omits payment_details and cannot distinguish customer cancel from decline.
        const markFailed=retiringDecline && (
          Boolean(notice) ||
          (mode==='return' && (latest.channel==='ocean_card' || latest.channel==='paypal'))
        )
        const nextStatus:'failed'|'expired'|'cancelled'=markFailed?'failed':mode==='expiry'||latest.status==='created'?'expired':'cancelled'
        const needsCheck=retiringDecline || observation.kind==='cancelled'
        if (needsCheck && latest.authorized_trade && notice?.body.payment_id &&
            notice.body.payment_id!==latest.authorized_trade) return latest
        if (needsCheck) {
          const evidence=await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence
            WHERE business_env=$1 AND session_id=$2 LIMIT 1`,[latest.business_env,latest.intent_no])
          if (evidence.rows.length) return latest
        }
        return retire(db,latest,nextStatus,markFailed?'PAYMENT_FAILED':undefined)
      })
      if (result.status==='failed' && result.clearing_kind==='ocean_80000') await notifyInstallmentChange(pool,i.intent_no)
      return result
    }
    return intent(pool,i.id)
  }
  private async pending(i:Intent,trade:string) {
    const {pool}=this.ctx
    const row=await transaction(pool,async db=>{
      await lockPaymentTargets(db,i.resource_keys)
      const saved=await intent(db,i.id,true)
      if (final(saved)||saved.status==='awaiting_clearing'||saved.status==='failed') return saved
      if (saved.provider_session_id!==i.provider_session_id) throw new LostLease()
      if (saved.status==='cancelled' || saved.status==='expired') {
        const conflict=await db.query(`SELECT 1 FROM d4u_payment_intent other
          WHERE other.business_env=$1 AND other.id<>$2 AND other.resource_keys && $3::text[]
            AND other.status IN ('awaiting_clearing','captured_pending_fulfillment','settled','manual_review_required')
          LIMIT 1`,[saved.business_env,saved.id,saved.resource_keys])
        if (conflict.rows.length) return this.review(db,saved,'CONCURRENT_APPROVAL')
      }
      const clearingKind = i.channel==='paypal'?'paypal_pending':'ocean_80000'
      const clearingHours = clearingKind==='ocean_80000'?12:6
      const {rows:[updated]}=await db.query<Intent>(`UPDATE d4u_payment_intent SET status='awaiting_clearing',
        authorized_trade=$2,authorized_at=now(),clearing_kind=$3,clearing_until=now()+$4*interval '1 hour',
        capture_lease_until=NULL,capture_lease_token=NULL,action_ciphertext=NULL,
        next_recovery_at=now()+interval '2 minutes',failure_code=NULL,version=version+1,updated_at=now()
        WHERE id=$1 RETURNING *`,[i.id,trade,clearingKind,clearingHours])
      if (i.target_type==='cart') await db.query(`UPDATE d4u_catalog_sale_hold SET expires_at=greatest(expires_at,$2),
        updated_at=now() WHERE attempt_id=$1 AND status='held' AND expires_at>now() AND deleted_at IS NULL`,
        [i.id,updated.clearing_until])
      return updated
    })
    if (row.status==='manual_review_required') {
      paymentAlert('manual_resolution_required',row.id,details(row))
      return row
    }
    if (isPlan(i.channel)) await notifyInstallmentChange(pool,i.intent_no)
    else if (i.target_type==='invoice' && row.clearing_kind==='paypal_pending') await notifyInvoiceHold(pool,row.intent_no)
    return row
  }
  private async captured(source:Intent,c:VerifiedCapture) {
    const {pool}=this.ctx
    const row=await transaction(pool,async db=>{
      await lockPaymentTargets(db,source.resource_keys)
      const i=await intent(db,source.id,true)
      if (i.provider_payment_id===c.provider_payment_id && final(i)) return i
      const custom=isCustom(i.target_type)?{id:i.id,card:i.target_type==='payment_card'?i.target_id:null,
        selected:i.plan_json.selected,versions:i.plan_json.versions,started:i.created_at}:undefined
      let result:string
      try {
        result=await recordEvidence(db,{family:i.channel==='paypal'?'paypal':'ocean',id:c.provider_payment_id,
          targetType:isCustom(i.target_type)?'custom_order':i.target_type==='invoice'?'invoice':'storefront_checkout',
          targetRef:i.target_id,session:i.intent_no,amount:BigInt(c.captured_amount_cents),currency:c.currency_code,
          extra:!!i.provider_payment_id,custom})
      } catch (error) {
        if (!(error instanceof Error && error.message==='Gateway transaction already assigned')) throw error
        result='transaction_conflict'
      }
      if (i.provider_payment_id) return i
      const mismatch=Number(i.amount_cents)!==c.captured_amount_cents || i.currency_code!==c.currency_code ||
        (i.authorized_trade && i.authorized_trade!==c.provider_payment_id)
      const issue=result!=='allocated'?result:mismatch?'CAPTURE_MISMATCH':null
      const {rows:[saved]}=await db.query<Intent>(`UPDATE d4u_payment_intent SET provider_payment_id=$2,verified_capture_json=$3,
        captured_at=coalesce($4::timestamptz,now()),status=$5,action_ciphertext=NULL,
        capture_lease_until=NULL,capture_lease_token=NULL,recovery_status='pending',next_recovery_at=now(),
        failure_code=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [i.id,c.provider_payment_id,c,c.captured_at&&Number.isFinite(Date.parse(c.captured_at))?c.captured_at:null,
          issue?'manual_review_required':'captured_pending_fulfillment'])
      return issue?this.review(db,saved,issue):saved
    })
    if (row.status==='manual_review_required') {
      if (row.failure_code!=='unallocated_extra_capture') paymentAlert('manual_resolution_required',row.id,details(row))
      return row
    }
    if (row.status!=='captured_pending_fulfillment') return row
    paymentAlert('captured_order_pending',row.id,details(row))
    return this.fulfill(row)
  }
  private async duplicateInvoice(i:Intent) {
    // Keep the resource reserved until finance reconciles the other PayPal order.
    const row=await transaction(this.ctx.pool,async db=>{
      const live=await intent(db,i.id,true)
      if (live.version!==i.version || !['created','capturing'].includes(live.status)) return live
      return this.review(db,live,'DUPLICATE_INVOICE_ID')
    })
    if (row.failure_code==='DUPLICATE_INVOICE_ID') paymentAlert('manual_resolution_required',row.id,details(row))
    return row
  }
  private async review(db:Connection,i:Intent,code:string) {
    if (code!=='unallocated_extra_capture') await db.query(`UPDATE d4u_payment_gateway_evidence
      SET allocation_status='manual_resolution_required',note=$3,updated_at=now()
      WHERE business_env=$1 AND session_id IN ($2,$4) AND allocation_status='allocated'`,
      [this.env,i.intent_no,code,i.posting_session_id])
    return (await db.query<Intent>(`UPDATE d4u_payment_intent SET status='manual_review_required',
      failure_code=$2,recovery_status='manual_required',next_recovery_at=NULL,recovery_lease_until=NULL,
      recovery_lease_token=NULL,updated_at=now(),version=version+1 WHERE id=$1 RETURNING *`,[i.id,code])).rows[0]
  }
  private async fulfill(source:Intent) {
    const {pool,adapter,publish}=this.ctx
    const {rows:[i]}=await pool.query<Intent>(`UPDATE d4u_payment_intent SET recovery_status='retrying',
      recovery_lease_token=$2,recovery_lease_until=now()+interval '2 minutes',recovery_attempts=recovery_attempts+1
      WHERE id=$1 AND status='captured_pending_fulfillment' AND (recovery_lease_until IS NULL OR recovery_lease_until<=now())
      AND next_recovery_at<=now() RETURNING *`,[source.id,randomUUID()])
    if (!i) return intent(pool,source.id)
    let settled:Intent
    try {
      const result=await adapter(i.target_type).fulfill(i)
      const receipt={order_id:result.orderId,display_ref:result.display,paid_at:i.captured_at!.toISOString(),
        ...(i.target_type==='cart' && {cart_hash:sha256(i.target_id)})}
      const {rows}=await pool.query<Intent>(`UPDATE d4u_payment_intent SET status='settled',settled_at=now(),fulfilled_order_id=$3,
        settlement_receipt_json=$4,recovery_status='completed',last_recovery_error=NULL,next_recovery_at=NULL,
        recovery_lease_until=NULL,recovery_lease_token=NULL,updated_at=now(),version=version+1
        WHERE id=$1 AND recovery_lease_token=$2 AND status='captured_pending_fulfillment' RETURNING *`,
        [i.id,i.recovery_lease_token,result.orderId,receipt])
      if (!rows.length) return intent(pool,i.id)
      settled=rows[0]
    } catch (error) {
      if ((error as { retryable?: boolean } | null)?.retryable === true) {
        return transaction(pool, async db => {
          const live = await intent(db, i.id, true)
          if (live.recovery_lease_token !== i.recovery_lease_token) return live
          return (
            await db.query<Intent>(
              `UPDATE d4u_payment_intent SET recovery_status='pending',
                recovery_attempts=greatest(recovery_attempts-1,0),
                recovery_lease_token=NULL,recovery_lease_until=NULL,next_recovery_at=now(),
                updated_at=now() WHERE id=$1 RETURNING *`,
              [i.id],
            )
          ).rows[0]
        })
      }
      const code=error instanceof PaymentError?error.code:'POSTING_FAILED'
      const failed=await transaction(pool,async db=>{
        const live=await intent(db,i.id,true)
        if (live.recovery_lease_token!==i.recovery_lease_token) return live
        if (i.recovery_attempts>=6 || error instanceof PaymentError ||
            invalidTarget(error)) return this.review(db,live,code)
        return (await db.query<Intent>(`UPDATE d4u_payment_intent SET last_recovery_error=$2,recovery_status='pending',
          recovery_lease_token=NULL,recovery_lease_until=NULL,next_recovery_at=now()+$3*interval '1 minute',
          version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,[i.id,code,2**(i.recovery_attempts-1)])).rows[0]
      })
      if (failed.status==='manual_review_required') paymentAlert('manual_resolution_required',i.id,details(failed))
      return failed
    }
    try {await publish(settled)} catch {console.warn('Unified payment projection deferred',settled.id)}
    return settled
  }
  async sweep(
    expiry=false,
    options?: {
      targetTypes?: readonly UnifiedTargetType[]
      excludeLegacyPostLocallyInvoices?: boolean
      excludePostedLegacyInvoices?: boolean
      excludeDraftCustomIntents?: boolean
      onlyContainerBound?: {
        includeLegacyPostLocallyInvoices?: boolean
        includeDraftCustomIntents?: boolean
      }
    },
  ) {
    const {pool}=this.ctx
    const draftCustomPredicate = `(
      target_type IN ('payment_card','custom_order')
      AND (
        (target_type='custom_order' AND EXISTS (
          SELECT 1 FROM d4u_custom_order o WHERE o.id=target_id AND o.status='draft' AND o.deleted_at IS NULL
        ))
        OR (target_type='payment_card' AND EXISTS (
          SELECT 1 FROM d4u_custom_order o
          WHERE o.status='draft' AND o.deleted_at IS NULL
            AND (
              (jsonb_typeof(plan_json->'selected')='array' AND plan_json->'selected' ? o.id)
              OR EXISTS (
                SELECT 1 FROM d4u_custom_payment_card c
                WHERE c.id=target_id AND c.items_json @> jsonb_build_array(jsonb_build_object('custom_order_id',o.id))
              )
            )
        ))
      )
    )`
    const params: unknown[] = [this.env]
    const filters: string[] = []
    if (options?.targetTypes) {
      if (!options.targetTypes.length) return
      params.push([...options.targetTypes])
      filters.push(`AND target_type = ANY($${params.length}::text[])`)
    }
    if (options?.excludePostedLegacyInvoices) {
      filters.push(`AND NOT (target_type = 'invoice' AND posting_session_id IS NOT NULL)`)
    }
    if (options?.excludeLegacyPostLocallyInvoices) {
      filters.push(`AND NOT (target_type = 'invoice' AND NOT starts_with(target_id, 'inv_'))`)
    }
    if (options?.excludeDraftCustomIntents) {
      filters.push(`AND NOT ${draftCustomPredicate}`)
    }
    if (options?.onlyContainerBound) {
      // Any invoice intent that already persisted a Medusa posting_session_id
      // stays permanently pinned to the 165 container until settled.
      const branches = [
        `target_type = 'cart'`,
        `(target_type = 'invoice' AND posting_session_id IS NOT NULL)`,
      ]
      if (options.onlyContainerBound.includeLegacyPostLocallyInvoices) {
        branches.push(`(target_type = 'invoice' AND NOT starts_with(target_id, 'inv_'))`)
      }
      if (options.onlyContainerBound.includeDraftCustomIntents) {
        branches.push(draftCustomPredicate)
      }
      filters.push(`AND (${branches.join(' OR ')})`)
    }
    const due=await pool.query<Intent>(`WITH batch AS (
      SELECT id FROM d4u_payment_intent WHERE business_env=$1 ${filters.join(' ')} AND
      (recovery_lease_until IS NULL OR recovery_lease_until<=now()) AND
      ${expiry?"((status='awaiting_customer' AND expires_at<=now()) OR (status='created' AND (expires_at<=now() OR (provider_session_id IS NULL AND action_ciphertext IS NULL AND created_at<=now()-interval '30 seconds'))))":
        "status IN ('capturing','created','awaiting_customer','awaiting_clearing','captured_pending_fulfillment') AND next_recovery_at<=now()"}
      ORDER BY ${expiry?'coalesce(next_recovery_at,expires_at),expires_at':'next_recovery_at'} LIMIT 25 FOR UPDATE SKIP LOCKED)
      UPDATE d4u_payment_intent i SET next_recovery_at=CASE
        WHEN status='captured_pending_fulfillment' THEN next_recovery_at
        WHEN status='awaiting_clearing' AND clearing_kind='ocean_80000'
          AND coalesce(authorized_at, created_at) <= now() - interval '1 hour'
          THEN now()+interval '10 minutes'
        ELSE now()+interval '2 minutes' END FROM batch b WHERE i.id=b.id RETURNING i.*`,params)
    for (const i of due.rows) {
      try {
        if (i.status==='captured_pending_fulfillment') {
          paymentAlert('captured_order_pending',i.id,details(i))
          await this.fulfill(i)
        } else {
          if (i.clearing_until && i.clearing_until.getTime()<Date.now()) paymentAlert('manual_review',i.id,details(i))
          await this.advance(i,expiry?'expiry':'recover')
        }
      } catch {console.warn('Unified payment reconciliation deferred',i.id)}
    }
  }
}
