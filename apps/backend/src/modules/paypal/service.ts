import {assertMethodEnabled} from '../../lib/store-management'
import {assertCatalogSession} from '../../lib/catalog-checkout'
import { AbstractPaymentProvider, BigNumber, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput, CapturePaymentInput, CapturePaymentOutput, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, CancelPaymentInput, CancelPaymentOutput, DeletePaymentInput, DeletePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { database, decimal, equal, seal, verifySession, paymentReturnUrl } from "../payment-shared/security"
import { configuredPaymentOptions } from '../../lib/payment-connections'
type Options = { client_id: string; client_secret: string; webhook_id: string; environment: "sandbox" | "production"; storefront_url: string; session_secret: string; database_url: string; runtime_config?: boolean; config_revision?: string }
const declinedIssues = new Set(['INSTRUMENT_DECLINED', 'PAYER_CANNOT_PAY', 'TRANSACTION_REFUSED', 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING'])
const failedCapture = (status: string) => ['DENIED', 'DECLINED', 'FAILED'].includes(status)
const captureEvents = new Set(['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.PENDING', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.DECLINED'])

export default class PayPalProvider extends AbstractPaymentProvider<Options> {
  static identifier = "paypal"
  private options: Options
  private tokens = new Map<string, { value: string; expires: number }>()
  constructor(container: Record<string, unknown>, options: Options) { super(container, options); this.options = options }
  static validateOptions(options: Record<string, unknown>) { for (const key of [...(options.runtime_config ? [] : ["client_id","client_secret","webhook_id"]),"storefront_url","session_secret","database_url"]) if (!options[key]) throw new Error(`PayPal ${key} is required`) }
  private base(options: Options) { return options.environment === "production" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com" }
  private async accessToken(options: Options) {
    const key = options.config_revision || 'environment', token = this.tokens.get(key)
    if (token && token.expires > Date.now()) return token.value
    const response = await fetch(this.base(options) + "/v1/oauth2/token", { method: "POST", headers: { Authorization: "Basic " + Buffer.from(options.client_id + ":" + options.client_secret).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials", signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error("PayPal authentication failed")
    const result: any = await response.json(); for (const [id, saved] of this.tokens) if (saved.expires <= Date.now()) this.tokens.delete(id)
    this.tokens.set(key, { value: result.access_token, expires: Date.now() + (result.expires_in-60)*1000 }); return result.access_token
  }
  private async request(route: string, method = "GET", body?: unknown, requestId?: string, options = this.options): Promise<any> {
    const response = await fetch(this.base(options) + route, { method, headers: { Authorization: "Bearer " + await this.accessToken(options), "Content-Type": "application/json", ...(requestId ? { "PayPal-Request-Id": requestId } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) })
    if (response.status === 204) return {}
    const result: any = await response.json()
    if (!response.ok) throw Object.assign(new Error(`PayPal request failed (${response.status}, ${result.name || "unknown"})`), {
      declined: response.status === 422 && Array.isArray(result.details) && result.details.some((detail: any) => declinedIssues.has(detail.issue)),
    })
    return result
  }
  private binding(data: Record<string, unknown> = {}) {
    const binding = data.binding as Record<string,string>
    if (!binding || !equal(String(data.seal || ""), seal(binding, this.options.session_secret))) throw new Error("Invalid PayPal session binding")
    return binding
  }
  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    await assertMethodEnabled('pp_paypal_paypal',this.options.database_url)
    const options = await configuredPaymentOptions('paypal', this.options, undefined, true)
    const sessionId = String(input.data?.session_id || input.context?.idempotency_key || "")
    if (!sessionId.startsWith("payses_")) throw new Error("Medusa session ID is required")
    await assertCatalogSession(this.options.database_url,sessionId)
    const amount = decimal(input.amount), currency = input.currency_code.toUpperCase()
    const order = await this.request("/v2/checkout/orders", "POST", { intent: "CAPTURE", purchase_units: [{ custom_id: sessionId, amount: { currency_code: currency, value: amount } }], payment_source: { paypal: { experience_context: { brand_name: "365D4U", user_action: "PAY_NOW", return_url: paymentReturnUrl(this.options.storefront_url,input.data?.return_path,"/payment/return/"), cancel_url: paymentReturnUrl(this.options.storefront_url,input.data?.cancel_path,"/checkout/") } } } }, sessionId, options)
    const binding = { session_id: sessionId, order_id: order.id, amount, currency, ...(options.config_revision !== undefined ? { config_revision: options.config_revision } : {}) }
    return { id: order.id, status: PaymentSessionStatus.PENDING, data: { binding, seal: seal(binding, this.options.session_secret), approval_url: order.links?.find((link: any) => ["payer-action","approve"].includes(link.rel))?.href } }
  }
  private async order(data?: Record<string,unknown>) {
    const binding = this.binding(data), options = await configuredPaymentOptions('paypal', this.options, data)
    const order = await this.request("/v2/checkout/orders/" + encodeURIComponent(binding.order_id), 'GET', undefined, undefined, options)
    const unit = order.purchase_units?.[0]
    if (order.purchase_units?.length !== 1 || unit.custom_id !== binding.session_id || decimal(unit.amount.value) !== binding.amount || unit.amount.currency_code !== binding.currency) throw new Error("PayPal order does not match the saved session")
    return { binding, order, options }
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const { order } = await this.order(input.data)
    const captures = order.purchase_units[0].payments?.captures ?? []
    if (captures.some((capture: any) => ['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(capture.status))) return { status: PaymentSessionStatus.CAPTURED }
    if (input.data?.invoice_number && captures.some((capture: any) => capture.status === 'PENDING')) return { status: PaymentSessionStatus.PENDING_AUTHORIZATION }
    return { status: PaymentSessionStatus.PENDING }
  }
  private async saveInvoiceCapture(sessionId: string, status: 'pending' | 'failed' | 'completed', reason?: string) {
    const payload = { status, ...(reason === 'ECHECK' ? { reason } : {}) }
    await database(this.options.database_url).query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at)
      VALUES ($1,$2,$3,now(),now()) ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE
      SET payload=EXCLUDED.payload,updated_at=now()
      WHERE d4u_content_record.payload IS DISTINCT FROM EXCLUDED.payload
        AND NOT (d4u_content_record.payload @> '{"status":"pending","reason":"ECHECK"}'::jsonb AND EXCLUDED.payload = '{"status":"pending"}'::jsonb)
        AND (EXCLUDED.payload->>'status'='completed' OR d4u_content_record.payload->>'status'='pending')`,
    ['paypal_'+sessionId, 'paypal-receipt:'+sessionId, JSON.stringify(payload)])
  }
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    let { order, binding, options } = await this.order(input.data)
    const invoice = Boolean(input.data?.invoice_number)
    if (order.status === 'APPROVED' && !order.purchase_units[0].payments?.captures?.length) {
      try {
        order = await this.request(`/v2/checkout/orders/${encodeURIComponent(binding.order_id)}/capture`, 'POST', {}, binding.session_id+'-capture', options)
      } catch (error) {
        if (!invoice || !(error as { declined?: boolean }).declined) throw error
        await this.saveInvoiceCapture(binding.session_id, 'failed')
        return { status: PaymentSessionStatus.ERROR, data: input.data }
      }
    }
    const captures = order.purchase_units?.[0]?.payments?.captures ?? []
    const capture = captures.find((entry: any) => entry.status === 'COMPLETED') ?? (invoice ? captures[0] : undefined)
    if (capture && (decimal(capture.amount.value) !== binding.amount || capture.amount.currency_code !== binding.currency)) throw new Error('PayPal capture amount mismatch')
    if (capture?.status === 'COMPLETED') {
      if (invoice) await this.saveInvoiceCapture(binding.session_id, 'completed')
      return { status: PaymentSessionStatus.CAPTURED, data: { ...input.data, capture_id: capture.id } }
    }
    if (capture?.status === 'PENDING') {
      await this.saveInvoiceCapture(binding.session_id, 'pending', capture.status_details?.reason)
      return { status: PaymentSessionStatus.PENDING_AUTHORIZATION, data: input.data }
    }
    if (failedCapture(capture?.status) || (invoice && order.status === 'VOIDED')) {
      await this.saveInvoiceCapture(binding.session_id, 'failed')
      return { status: PaymentSessionStatus.ERROR, data: input.data }
    }
    return { status: PaymentSessionStatus.PENDING, data: input.data }
  }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> { const result = await this.authorizePayment(input); if (result.status !== PaymentSessionStatus.CAPTURED) throw new Error("PayPal capture not confirmed"); return { data: result.data } }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: { ...input.data, status: (await this.getPaymentStatus(input)).status } } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { const binding = this.binding(input.data); if (binding.amount !== decimal(input.amount) || binding.currency !== input.currency_code.toUpperCase()) throw new Error("Cart changed. Create a new PayPal session."); return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const { status } = await this.getPaymentStatus(input)
    if (status === PaymentSessionStatus.CAPTURED) throw new Error('Captured payment requires a refund')
    if (status === PaymentSessionStatus.PENDING_AUTHORIZATION) throw new Error('PayPal payment is awaiting confirmation. Please do not pay again.')
    return { data: input.data }
  }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return this.cancelPayment(input) }
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const { order, binding, options } = await this.order(input.data)
    const capture = order.purchase_units?.[0]?.payments?.captures?.find((c: any) => c.status === "COMPLETED" || c.status === "PARTIALLY_REFUNDED")
    if (!capture || !input.context?.idempotency_key) throw new Error("Refund requires a capture and an idempotency key")
    const refund = await this.request(`/v2/payments/captures/${encodeURIComponent(capture.id)}/refund`, "POST", { amount: { value: decimal(input.amount), currency_code: binding.currency } }, input.context.idempotency_key, options)
    if (refund.status !== "COMPLETED") throw new Error("PayPal refund is not completed; reconcile provider status before retrying")
    return { data: { ...input.data, last_refund_id: refund.id } }
  }
  async getWebhookActionAndData(payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    const headers = payload.headers as Record<string,string>, event: any = payload.data
    const resource = event.resource
    const relatedOrder = resource?.supplementary_data?.related_ids?.order_id
    let sessionId = resource?.custom_id
    if (captureEvents.has(event.event_type) && !sessionId && typeof relatedOrder === 'string' && /^[A-Z0-9]{1,20}$/.test(relatedOrder)) {
      const { rows } = await database(this.options.database_url).query(`SELECT id FROM payment_session WHERE provider_id='pp_paypal_paypal'
        AND deleted_at IS NULL AND data#>>'{binding,order_id}'=$1`, [relatedOrder])
      if (rows.length === 1) sessionId = rows[0].id
    }
    const session = captureEvents.has(event.event_type) && typeof sessionId === 'string' && sessionId.startsWith('payses_')
      ? await verifySession(this.options.database_url, sessionId, 'pp_paypal_', resource.amount?.value, resource.amount?.currency_code) : undefined
    const options = await configuredPaymentOptions('paypal', this.options, session?.data)
    const result = await this.request("/v1/notifications/verify-webhook-signature", "POST", { auth_algo: headers["paypal-auth-algo"], cert_url: headers["paypal-cert-url"], transmission_id: headers["paypal-transmission-id"], transmission_sig: headers["paypal-transmission-sig"], transmission_time: headers["paypal-transmission-time"], webhook_id: options.webhook_id, webhook_event: event }, undefined, options)
    if (result.verification_status !== "SUCCESS") throw new Error("Invalid PayPal webhook signature")
    if (!session || (event.event_type !== 'PAYMENT.CAPTURE.COMPLETED' && !session.data?.invoice_number)) return { action: 'not_supported' }
    // Read the authoritative capture so a delayed pending event cannot undo a decline or settlement.
    const { order } = await this.order(session.data)
    const capture = order.purchase_units[0].payments?.captures?.find((entry: any) => entry.id === resource.id)
    if (!capture?.amount || decimal(capture.amount.value) !== decimal(session.amount) || capture.amount.currency_code !== session.currency_code.toUpperCase()) throw new Error('PayPal capture does not belong to this session')
    if (capture.status === 'COMPLETED') {
      if (session.data?.invoice_number) await this.saveInvoiceCapture(session.id, 'completed')
      return { action: 'captured', data: { session_id: session.id, amount: new BigNumber(resource.amount.value) } }
    }
    const denied = ['PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.DECLINED'].includes(event.event_type)
    if (failedCapture(capture.status) || (capture.status === 'PENDING' && denied)) await this.saveInvoiceCapture(session.id, 'failed')
    else if (capture.status === 'PENDING') await this.saveInvoiceCapture(session.id, 'pending', capture.status_details?.reason)
    return { action: 'not_supported' }
  }
}
