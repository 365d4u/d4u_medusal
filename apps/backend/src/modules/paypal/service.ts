import { checkoutInitialization, type CheckoutInitialization } from './initialization'
import { businessEnvironment } from '../payment-shared/environment'
import { assertNativeSessionAvailable } from '../payment-shared/target'
import { localPosting, localRetirement } from '../unified-payment/posting'
import { postingEvidence } from '../storefront-checkout/posting'
import { paypalEventCapture, paypalException, recordPaypalException } from './events'
import { denyAutomaticRefund } from '../payment-shared/refund-guard'
import { notifyInvoiceHold } from '../../lib/invoice-hold-email'
import { managedInvoice } from '../payment-shared/invoice-reference'
import { paymentCurrency } from '../payment-shared/money-amount'
import { recordNativeCapture } from '../payment-shared/native-receipts'
import { paypalShipping } from './shipping'
import { beginStorefrontCapture, recordCheckoutReceipt } from '../storefront-checkout/receipts'
import { PayPalCaptureDeclined, PayPalClient, webhookVerification } from './client'
import {assertMethodEnabled} from '../../lib/store-management'
import {assertCatalogSession} from '../../lib/catalog-checkout'
import { AbstractPaymentProvider, BigNumber, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput, CapturePaymentInput, CapturePaymentOutput, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, CancelPaymentInput, CancelPaymentOutput, DeletePaymentInput, DeletePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { database, decimal, equal, seal, sha256, verifySession, paymentReturnUrl, bindStorefrontProfile, saveStorefrontAction } from "../payment-shared/security"
import { configuredPaymentOptions } from '../../lib/payment-connections'
type Options = { client_id: string; client_secret: string; webhook_id: string; environment: "sandbox" | "production"; storefront_url: string; session_secret: string; database_url: string; runtime_config?: boolean; config_revision?: string }
const failedCapture = (status: string) => ['DENIED', 'DECLINED', 'FAILED'].includes(status)
const captureEvents = new Set(['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.PENDING', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.DECLINED'])

// PayPalClient caches OAuth tokens by environment, client ID and configuration revision.
const paypalClient = new PayPalClient()

export default class PayPalProvider extends AbstractPaymentProvider<Options> {
  static identifier = "paypal"
  private options: Options
  constructor(container: Record<string, unknown>, options: Options) { super(container, options); this.options = options }
  static validateOptions(options: Record<string, unknown>) { for (const key of [...(options.runtime_config ? [] : ["client_id","client_secret","webhook_id"]),"storefront_url","session_secret","database_url"]) if (!options[key]) throw new Error(`PayPal ${key} is required`) }
  private request(route: string, method = 'GET', body?: unknown, requestId?: string, options = this.options, signal?: AbortSignal): Promise<any> {
    return paypalClient.request(options, route, method, body, requestId, signal)
  }
  private binding(data: Record<string, unknown> = {}) {
    const binding = data.binding as Record<string,string>
    if (!binding || !equal(String(data.seal || ""), seal(binding, this.options.session_secret))) throw new Error("Invalid PayPal session binding")
    return binding
  }
  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,'pp_paypal_paypal','init',input.amount,input.currency_code)
    if (input.data?.posting) {
      const data=await postingEvidence(this.options.database_url,this.options.session_secret,'pp_paypal_paypal',input.data,input.amount,input.currency_code)
      return {id:String(data.session_id),status:PaymentSessionStatus.PENDING,data}
    }
    await assertMethodEnabled('pp_paypal_paypal',this.options.database_url)
    const options = await configuredPaymentOptions('paypal', this.options, undefined, true)
    const sessionId = String(input.data?.session_id || input.context?.idempotency_key || "")
    if (!sessionId.startsWith("payses_")) throw new Error("Medusa session ID is required")
    const current = checkoutInitialization.getStore()
    const trace = current && current.ref===input.data?.attempt_ref && input.data?.return_profile==='next_storefront' ? current : undefined
    if (trace) {
      if (trace.session) trace.repeated=true
      trace.session=sessionId
      trace.stage='bind'
      trace.unissuedSession=undefined
    }
    try {
      return await this.createOrder(input,options,sessionId,trace)
    } catch (error) {
      trace?.providerFailed(error)
      throw error
    }
  }
  private async createOrder(input: InitiatePaymentInput, options: Options, sessionId: string, trace?: CheckoutInitialization): Promise<InitiatePaymentOutput> {
    const profile = await bindStorefrontProfile(this.options.database_url,this.options.session_secret,sessionId,input.data)
    if (trace) trace.stage='catalog'
    await assertCatalogSession(this.options.database_url,sessionId,!!profile,true)
    if (trace) trace.stage='payload'
    const amount = decimal(input.amount), currency = paymentCurrency(input.currency_code)
    const invoice = profile ? null : await managedInvoice(this.options.database_url,sessionId,'pp_paypal_paypal',input.data)
    const reference = invoice ? {invoice_id:invoice.number} : {}
    const shipping = paypalShipping(input.data?.shipping_address)
    if (trace) trace.stage='create_order'
    const order = await this.request("/v2/checkout/orders", "POST", { intent: "CAPTURE", purchase_units: [{ custom_id: sessionId, ...shipping.unit, ...reference, amount: { currency_code: currency, value: amount } }], payment_source: { paypal: { experience_context: { brand_name: "365D4U", shipping_preference:shipping.shipping_preference, user_action: "PAY_NOW", return_url: profile?.success ?? paymentReturnUrl(this.options.storefront_url,input.data?.return_path,"/payment/return/"), cancel_url: profile?.cancel ?? paymentReturnUrl(this.options.storefront_url,input.data?.cancel_path,"/checkout/") } } } }, sessionId, options)
    if (trace) trace.stage='approval_url'
    const binding = { session_id: sessionId, order_id: order.id, ...reference, ...(profile && {attempt_ref:profile.ref}), amount, currency, ...(options.config_revision !== undefined ? { config_revision: options.config_revision } : {}) }
    const approval_url = order.links?.find((link: any) => ["payer-action","approve"].includes(link.rel))?.href
    if (profile) {
      const approval = new URL(approval_url)
      if (approval.protocol !== 'https:' || !['www.paypal.com','www.sandbox.paypal.com','paypal.com','sandbox.paypal.com'].includes(approval.host) || approval.username || approval.password)
        throw new Error('Invalid PayPal approval URL')
      if (trace) trace.stage='save_action'
      await saveStorefrontAction(this.options.database_url,this.options.session_secret,profile.ref,sessionId,{kind:'paypal_redirect',approval_url},binding)
    }
    if (trace) trace.stage='workflow'
    return { id: order.id, status: PaymentSessionStatus.PENDING, data: { binding, seal: seal(binding, this.options.session_secret), approval_url } }
  }
  private async order(data?: Record<string,unknown>, evidence = false) {
    const binding = this.binding(data), options = await configuredPaymentOptions('paypal', this.options, data)
    const path = '/v2/checkout/orders/' + encodeURIComponent(binding.order_id)
    const order = await this.request(path,'GET',undefined,undefined,options,evidence ? AbortSignal.timeout(7000) : undefined)
    const unit = order.purchase_units?.[0]
    if (binding.invoice_id && unit?.invoice_id && unit.invoice_id !== binding.invoice_id) throw new Error("PayPal invoice mismatch")
    if (((evidence || order.id) && order.id !== binding.order_id) || order.purchase_units?.length !== 1 || unit.custom_id !== binding.session_id || decimal(unit.amount.value) !== binding.amount || paymentCurrency(unit.amount.currency_code) !== binding.currency) throw new Error("PayPal order does not match the saved session")
    return { binding, order, options }
  }
  private async confirmedCaptures(order: any, binding: Record<string,string>) {
    if ((order.id && order.id!==binding.order_id) || order.purchase_units?.length!==1 ||
        (order.purchase_units[0].custom_id && order.purchase_units[0].custom_id!==binding.session_id))
      throw new Error('PayPal capture order mismatch')
    const captures = order.purchase_units[0].payments?.captures ?? []
    const allocated: any[] = []
    for (const capture of captures) {
      if (capture.status!=='COMPLETED') continue
      if (decimal(capture.amount?.value)!==binding.amount || paymentCurrency(capture.amount.currency_code)!==binding.currency)
        throw new Error('PayPal capture amount mismatch')
      if (await recordNativeCapture(this.options.database_url,binding,'paypal',capture.id)) allocated.push(capture)
    }
    return allocated
  }
  async checkoutEvidence(data: Record<string,unknown>, sessionId: string, source: 'checkout' | 'invoice' = 'checkout') {
    const {binding,order} = await this.order(data,source==='checkout')
    if (binding.session_id !== sessionId) throw new Error('Payment session mismatch')
    const payments = order.purchase_units[0].payments
    if (payments !== undefined && (!payments || typeof payments !== 'object' || Array.isArray(payments) ||
        (payments.captures !== undefined && !Array.isArray(payments.captures)) ||
        (payments.authorizations !== undefined && !Array.isArray(payments.authorizations)))) return 'unknown' as const
    const captures = payments?.captures ?? []
    if (captures.some(c=>c.status==='COMPLETED')) {
      const allocated = await this.confirmedCaptures(order,binding)
      return allocated.length ? 'captured' as const : source === 'checkout' ? 'processing' as const : 'unknown' as const
    }
    // A contradictory or incomplete payment record cannot prove non-payment.
    if (payments?.authorizations?.length || captures.some(c=>!failedCapture(c.status))) return 'processing' as const
    if (source === 'invoice' && order.status === 'APPROVED') return 'approved' as const
    if (order.status === 'COMPLETED' || order.status === 'CAPTURED') return 'completed' as const
    if (order.status === 'VOIDED' || order.status === 'EXPIRED') return 'cancelled' as const
    if (captures.length && captures.every(c=>c.status === 'DECLINED' || c.status === 'DENIED')) return 'declined' as const
    if (!captures.length && order.status === 'APPROVED') return 'approved' as const
    if (order.status === 'APPROVED') return 'processing' as const
    if (!captures.length && ['CREATED','SAVED','PAYER_ACTION_REQUIRED'].includes(order.status)) return 'pending' as const
    return 'unknown' as const
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,'pp_paypal_paypal','authorize')
    if (input.data?.posting) {
      await postingEvidence(this.options.database_url,this.options.session_secret,'pp_paypal_paypal',input.data)
      return {status:PaymentSessionStatus.CAPTURED}
    }
    const { order, binding } = await this.order(input.data)
    const captures = order.purchase_units[0].payments?.captures ?? []
    if ((await this.confirmedCaptures(order,binding)).length ||
        (input.data?.invoice_number && captures.some((capture: any) => ['PARTIALLY_REFUNDED', 'REFUNDED'].includes(capture.status))))
      return { status: PaymentSessionStatus.CAPTURED }
    if (input.data?.invoice_number && captures.some((capture: any) => capture.status === 'PENDING')) return { status: PaymentSessionStatus.PENDING_AUTHORIZATION }
    return { status: PaymentSessionStatus.PENDING }
  }
  private async saveInvoiceCapture(sessionId: string, status: 'pending' | 'failed' | 'completed', reason?: string, safe=false) {
    const payload = { status, ...(safe && {safe_to_retry:true}), ...(reason === 'ECHECK' ? { reason } : {}) }
    await database(this.options.database_url).query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at)
      VALUES ($1,$2,$3,now(),now()) ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE
      SET payload=EXCLUDED.payload,updated_at=now()
      WHERE d4u_content_record.payload IS DISTINCT FROM EXCLUDED.payload
        AND NOT (d4u_content_record.payload @> '{"status":"pending","reason":"ECHECK"}'::jsonb AND EXCLUDED.payload = '{"status":"pending"}'::jsonb)
        AND (EXCLUDED.payload->>'status'='completed' OR d4u_content_record.payload->>'status'='pending'
          OR (EXCLUDED.payload->>'status'='pending' AND d4u_content_record.payload->>'status'='failed'))`,
    ['paypal_'+sessionId, 'paypal-receipt:'+sessionId, JSON.stringify(payload)])
    if (status==='pending') await notifyInvoiceHold(database(this.options.database_url),sessionId)
  }
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,'pp_paypal_paypal','authorize')
    if (input.data?.posting) return {status:PaymentSessionStatus.CAPTURED,
      data:await postingEvidence(this.options.database_url,this.options.session_secret,'pp_paypal_paypal',input.data)}
    let { order, binding, options } = await this.order(input.data)
    const invoice = Boolean(input.data?.invoice_number)
    if (order.status === 'APPROVED' && !order.purchase_units[0].payments?.captures?.length &&
        !order.purchase_units[0].payments?.authorizations?.length) {
      if (invoice) {
        // Fence superseded invoice PayPal orders so a stale return can NEVER capture after a switch/re-submit.
        const {rows} = await database(this.options.database_url).query(`SELECT 1
          FROM payment_session s JOIN d4u_content_record i ON i.key='invoice:'||$2
            AND i.payload->>'payment_collection_id'=s.payment_collection_id AND i.deleted_at IS NULL
          WHERE s.id=$1 AND s.deleted_at IS NULL AND s.provider_id='pp_paypal_paypal'
            AND s.status NOT IN ('canceled','error') AND s.data#>>'{binding,order_id}'=$3
            AND coalesce(i.payload->>'payment_provider','pp_paypal_paypal')=s.provider_id
            AND coalesce(i.payload->>'payment_version','0')=$4
            AND coalesce(s.data->>'invoice_payment_version','0')=$4
            AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$5
              AND e.target_type='invoice' AND e.target_ref=i.payload->>'order_id' AND e.allocation_status IN ('allocated','manual_resolution_required'))`,
        [binding.session_id,String(input.data!.invoice_number),binding.order_id,String(input.data?.invoice_payment_version ?? 0),businessEnvironment()])
        if (rows.length!==1) return {status:PaymentSessionStatus.ERROR,data:input.data}
      }
      // Advance only after a conclusive refusal. An interrupted POST reuses the same key.
      const db = database(this.options.database_url)
      const key = 'paypal-capture-seq:'+binding.session_id
      const {rows:[counter]} = await db.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',[key])
      const sequence = Number(counter?.payload?.sequence ?? 1)
      // Reserve only after validating the invoice selection: a superseded
      // browser tab that never sends a capture must not strand this invoice.
      if (binding.attempt_ref) await beginStorefrontCapture(this.options.database_url,binding.attempt_ref,binding.session_id)
      else await assertNativeSessionAvailable(db,binding.session_id)
      try {
        order = await this.request(`/v2/checkout/orders/${encodeURIComponent(binding.order_id)}/capture`, 'POST', {}, sha256(binding.session_id+':capture').slice(0,26)+'-'+sequence, options)
      } catch (error) {
        if (!(error instanceof PayPalCaptureDeclined)) throw error
        order = (await this.order(input.data)).order
        const captures = order.purchase_units[0].payments?.captures ?? []
        if (order.status!=='COMPLETED' && !order.purchase_units[0].payments?.authorizations?.length && captures.every(c=>failedCapture(c.status))) {
          await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
            VALUES($1,$1,jsonb_build_object('sequence',$2::int),now(),now())
            ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=excluded.payload,updated_at=now()
            WHERE (d4u_content_record.payload->>'sequence')::int < $2`,[key,sequence+1])
          if (invoice) await this.saveInvoiceCapture(binding.session_id,'failed',undefined,true)
          if (binding.attempt_ref) await recordCheckoutReceipt(this.options.database_url,binding.attempt_ref,binding.session_id,false)
          return {status:PaymentSessionStatus.ERROR,data:{...input.data,safe_to_retry:true}}
        }
      }
    }
    const [completed] = await this.confirmedCaptures(order,binding)
    if (completed) {
      if (invoice) await this.saveInvoiceCapture(binding.session_id, 'completed')
      return { status: PaymentSessionStatus.CAPTURED, data: { ...input.data, capture_id: completed.id } }
    }
    const captures = order.purchase_units[0].payments?.captures ?? []
    if (captures.some((entry: any) => entry.status === 'COMPLETED')) throw new Error('Captured checkout requires reconciliation')
    const capture = captures.find(c=>c.status==='PENDING') ?? captures[0]
    if (capture && (decimal(capture.amount.value) !== binding.amount || paymentCurrency(capture.amount.currency_code) !== binding.currency))
      throw new Error('PayPal capture amount mismatch')
    if (capture?.status === 'PENDING') {
      if (binding.attempt_ref) await beginStorefrontCapture(this.options.database_url,binding.attempt_ref,binding.session_id,true)
      if (invoice) await this.saveInvoiceCapture(binding.session_id, 'pending', capture.status_details?.reason)
      return { status: PaymentSessionStatus.PENDING_AUTHORIZATION, data: input.data }
    }
    if (failedCapture(capture?.status) || (invoice && order.status === 'VOIDED')) {
      if (invoice) await this.saveInvoiceCapture(binding.session_id, 'failed')
      if (binding.attempt_ref) await recordCheckoutReceipt(this.options.database_url,binding.attempt_ref,binding.session_id,false)
      return { status: PaymentSessionStatus.ERROR, data: input.data }
    }
    return { status: PaymentSessionStatus.PENDING, data: input.data }
  }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,'pp_paypal_paypal','capture')
    const result = await this.authorizePayment(input); if (result.status !== PaymentSessionStatus.CAPTURED) throw new Error("PayPal capture not confirmed"); return { data: result.data } }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: { ...input.data, status: (await this.getPaymentStatus(input)).status } } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { const binding = this.binding(input.data); if (binding.amount !== decimal(input.amount) || binding.currency !== input.currency_code.toUpperCase()) throw new Error("Cart changed. Create a new PayPal session."); return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    if (input.data?.unified_posting) throw new Error('Captured posting cannot be cancelled')
    const { status } = await this.getPaymentStatus(input)
    if (status === PaymentSessionStatus.CAPTURED) throw new Error('Captured payment requires a refund')
    if (status === PaymentSessionStatus.PENDING_AUTHORIZATION) throw new Error('PayPal payment is awaiting confirmation. Please do not pay again.')
    return { data: input.data }
  }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    if (localRetirement('pp_paypal_paypal',input.data)) return {data:input.data}
    return this.cancelPayment(input)
  }
  // Includes Medusa complete-cart compensation after a captured payment.
  async refundPayment(_input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    denyAutomaticRefund()
  }
  async getWebhookActionAndData(payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    const headers = payload.headers as Record<string,string>, event: any = payload.data
    const resource = event.resource
    if (event.event_type === 'CHECKOUT.ORDER.APPROVED') {
      const unit = resource?.purchase_units?.[0]
      const required = ['paypal-auth-algo','paypal-cert-url','paypal-transmission-id','paypal-transmission-sig','paypal-transmission-time']
      if (!required.every(key=>typeof headers[key]==='string' && headers[key].trim()) ||
          resource?.purchase_units?.length !== 1 || typeof resource.id !== 'string')
        throw new Error('Invalid PayPal approval')
      const {rows} = await database(this.options.database_url).query(`SELECT id,amount,currency_code,data,status,deleted_at
        FROM payment_session WHERE provider_id='pp_paypal_paypal' AND data#>>'{binding,order_id}'=$1
        AND ($2::text IS NULL OR id=$2) LIMIT 2`,[resource.id,unit?.custom_id ?? null])
      const session = rows.length === 1 ? rows[0] : undefined
      const options = await configuredPaymentOptions('paypal',this.options,session?.data)
      if (!options.webhook_id) throw new Error('PayPal webhook unavailable')
      const verification = await this.request('/v1/notifications/verify-webhook-signature','POST',
        webhookVerification(options.webhook_id,headers,event,payload.rawData),undefined,options)
      if (verification.verification_status !== 'SUCCESS') throw new Error('Invalid PayPal webhook signature')
      if (!session || session.deleted_at || ['canceled','error'].includes(session.status)) return {action:'not_supported'}
      const {order,binding} = await this.order(session.data)
      if (order.id !== resource.id || !['APPROVED','COMPLETED'].includes(order.status) ||
          binding.session_id !== session.id || binding.amount !== decimal(session.amount) ||
          binding.currency !== paymentCurrency(session.currency_code) ||
          binding.amount !== decimal(unit?.amount?.value) || binding.currency !== paymentCurrency(unit?.amount?.currency_code))
        throw new Error('PayPal approval mismatch')
      if (!binding.attempt_ref && !binding.invoice_id) return {action:'not_supported'}
      return {action:'authorized',data:{session_id:session.id,amount:new BigNumber(binding.amount)}}
    }
    const relatedOrder = resource?.supplementary_data?.related_ids?.order_id
    let sessionId = resource?.custom_id
    if ((captureEvents.has(event.event_type) || paypalException(event.event_type)) && !sessionId && typeof relatedOrder === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(relatedOrder)) {
      const { rows } = await database(this.options.database_url).query(`SELECT id FROM payment_session WHERE provider_id='pp_paypal_paypal'
        AND data#>>'{binding,order_id}'=$1 AND data->'posting' IS NULL UNION SELECT payment_session_id AS id FROM d4u_storefront_checkout_attempt
        WHERE gateway_binding#>>'{binding,order_id}'=$1 AND deleted_at IS NULL LIMIT 2`, [relatedOrder])
      if (rows.length === 1) sessionId = rows[0].id
    }
    if (paypalException(event.event_type)) {
      const db=database(this.options.database_url)
      const capture=paypalEventCapture(event)
      if (!sessionId && capture) {
        const {rows:[owner]}=await db.query(`SELECT session_id FROM d4u_payment_gateway_evidence
          WHERE business_env=$1 AND gateway_family='paypal' AND psp_transaction_id=$2`,[businessEnvironment(),capture])
        sessionId=owner?.session_id
      }
      const {rows:[saved]}=await db.query(`SELECT data FROM payment_session WHERE id=$1 AND provider_id=$2
        UNION ALL SELECT gateway_binding AS data FROM d4u_storefront_checkout_attempt WHERE payment_session_id=$1
        AND provider_id=$2 AND deleted_at IS NULL LIMIT 1`,[sessionId ?? null,'pp_paypal_paypal'])
      const config = await configuredPaymentOptions('paypal',this.options,saved?.data)
      if (!config.webhook_id ||
          !['paypal-auth-algo','paypal-cert-url','paypal-transmission-id','paypal-transmission-sig','paypal-transmission-time']
            .every(key=>typeof headers[key]==='string' && headers[key].trim()))
        throw new Error('Invalid PayPal adjustment')
      const verified = await this.request('/v1/notifications/verify-webhook-signature','POST',
        webhookVerification(config.webhook_id,headers,event,payload.rawData),undefined,config)
      if (verified.verification_status!=='SUCCESS') throw new Error('Invalid PayPal webhook signature')
      await recordPaypalException(event,this.options.database_url,sessionId)
      return {action:'not_supported'}
    }
    const session = captureEvents.has(event.event_type) && typeof sessionId === 'string' && sessionId.startsWith('payses_')
      ? await verifySession(this.options.database_url, sessionId, 'pp_paypal_', resource.amount?.value, resource.amount?.currency_code) : undefined
    const options = await configuredPaymentOptions('paypal', this.options, session?.data)
    const result = await this.request("/v1/notifications/verify-webhook-signature", "POST", webhookVerification(options.webhook_id,headers,event,payload.rawData), undefined, options)
    if (result.verification_status !== "SUCCESS") throw new Error("Invalid PayPal webhook signature")
    if (!session) return { action: 'not_supported' }
    // Read the authoritative capture so a delayed pending event cannot undo a decline or settlement.
    const { order, binding } = await this.order(session.data)
    if (binding.session_id !== session.id) throw new Error('Payment session mismatch')
    if (relatedOrder && binding.order_id!==relatedOrder) throw new Error('Payment order mismatch')
    const captures = order.purchase_units[0].payments?.captures ?? []
    const capture = captures.find((entry: any) => entry.id === resource.id)
    if (!capture?.amount || decimal(capture.amount.value) !== binding.amount || paymentCurrency(capture.amount.currency_code) !== binding.currency)
      throw new Error('PayPal capture does not belong to this session')
    if (captures.some(c=>c.status==='COMPLETED')) {
      const allocated = await this.confirmedCaptures(order,binding)
      if (!allocated.length) return { action: 'not_supported' }
      if (session.data?.invoice_number) await this.saveInvoiceCapture(session.id, 'completed')
      return { action: 'captured', data: { session_id: session.id, amount: new BigNumber(resource.amount.value) } }
    }
    const pending = captures.find(c=>c.status==='PENDING')
    if (pending) {
      if (session.data?.invoice_number) await this.saveInvoiceCapture(session.id,'pending',pending.status_details?.reason)
      if (binding.attempt_ref) await beginStorefrontCapture(this.options.database_url,binding.attempt_ref,session.id,true)
    } else if (captures.every(c=>failedCapture(c.status))) {
      if (session.data?.invoice_number) await this.saveInvoiceCapture(session.id,'failed',undefined,true)
      if (binding.attempt_ref) await recordCheckoutReceipt(this.options.database_url,binding.attempt_ref,session.id,false)
    }
    return { action: 'not_supported' }
  }
}

export function readStorefrontPayPalEvidence(data: Record<string,unknown>, sessionId: string, source: 'checkout' | 'invoice' = 'checkout') {
  const provider = new PayPalProvider({}, { database_url:process.env.DATABASE_URL!,session_secret:process.env.COOKIE_SECRET!,
    runtime_config:true,storefront_url:'',client_id:'',client_secret:'',webhook_id:'',environment:'sandbox' })
  return provider.checkoutEvidence(data,sessionId,source)
}
