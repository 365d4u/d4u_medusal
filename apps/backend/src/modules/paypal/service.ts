import { guardedPayPalRefund } from '../payment-shared/refund-guard'
import { paymentCurrency } from '../payment-shared/money-amount'
import { recordNativeCapture } from '../payment-shared/native-receipts'
import { beginStorefrontCapture } from '../storefront-checkout/receipts'
import { PayPalClient, webhookVerification } from './client'
import {assertMethodEnabled} from '../../lib/store-management'
import {assertCatalogSession} from '../../lib/catalog-checkout'
import { AbstractPaymentProvider, BigNumber, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput, CapturePaymentInput, CapturePaymentOutput, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, CancelPaymentInput, CancelPaymentOutput, DeletePaymentInput, DeletePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { decimal, equal, seal, verifySession, paymentReturnUrl, bindStorefrontProfile, saveStorefrontAction } from "../payment-shared/security"
import { configuredPaymentOptions } from '../../lib/payment-connections'
type Options = { client_id: string; client_secret: string; webhook_id: string; environment: "sandbox" | "production"; storefront_url: string; session_secret: string; database_url: string; runtime_config?: boolean; config_revision?: string }

// PayPalClient caches OAuth tokens by environment, client ID and configuration revision.
const paypalClient = new PayPalClient()

export default class PayPalProvider extends AbstractPaymentProvider<Options> {
  static identifier = "paypal"
  private options: Options
  constructor(container: Record<string, unknown>, options: Options) { super(container, options); this.options = options }
  static validateOptions(options: Record<string, unknown>) { for (const key of [...(options.runtime_config ? [] : ["client_id","client_secret","webhook_id"]),"storefront_url","session_secret","database_url"]) if (!options[key]) throw new Error(`PayPal ${key} is required`) }
  private request(route: string, method = 'GET', body?: unknown, requestId?: string, options = this.options): Promise<any> {
    return paypalClient.request(options, route, method, body, requestId)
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
    const profile = await bindStorefrontProfile(this.options.database_url,this.options.session_secret,sessionId,input.data)
    await assertCatalogSession(this.options.database_url,sessionId,!!profile,true)
    const amount = decimal(input.amount), currency = paymentCurrency(input.currency_code)
    const order = await this.request("/v2/checkout/orders", "POST", { intent: "CAPTURE", purchase_units: [{ custom_id: sessionId, amount: { currency_code: currency, value: amount } }], payment_source: { paypal: { experience_context: { brand_name: "365D4U", user_action: "PAY_NOW", return_url: profile?.success ?? paymentReturnUrl(this.options.storefront_url,input.data?.return_path,"/payment/return/"), cancel_url: profile?.cancel ?? paymentReturnUrl(this.options.storefront_url,input.data?.cancel_path,"/checkout/") } } } }, sessionId, options)
    const binding = { session_id: sessionId, order_id: order.id, ...(profile && {attempt_ref:profile.ref}), amount, currency, ...(options.config_revision !== undefined ? { config_revision: options.config_revision } : {}) }
    const approval_url = order.links?.find((link: any) => ["payer-action","approve"].includes(link.rel))?.href
    if (profile) {
      const approval = new URL(approval_url)
      if (approval.protocol !== 'https:' || !['www.paypal.com','www.sandbox.paypal.com','paypal.com','sandbox.paypal.com'].includes(approval.host) || approval.username || approval.password)
        throw new Error('Invalid PayPal approval URL')
      await saveStorefrontAction(this.options.database_url,this.options.session_secret,profile.ref,sessionId,{kind:'paypal_redirect',approval_url},binding)
    }
    return { id: order.id, status: PaymentSessionStatus.PENDING, data: { binding, seal: seal(binding, this.options.session_secret), approval_url } }
  }
  private async order(data?: Record<string,unknown>) {
    const binding = this.binding(data), options = await configuredPaymentOptions('paypal', this.options, data)
    const order = await this.request("/v2/checkout/orders/" + encodeURIComponent(binding.order_id), 'GET', undefined, undefined, options)
    const unit = order.purchase_units?.[0]
    if ((order.id && order.id !== binding.order_id) || order.purchase_units?.length !== 1 || unit.custom_id !== binding.session_id || decimal(unit.amount.value) !== binding.amount || paymentCurrency(unit.amount.currency_code) !== binding.currency) throw new Error("PayPal order does not match the saved session")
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
  async checkoutEvidence(data: Record<string,unknown>, sessionId: string) {
    const {binding,order} = await this.order(data)
    if (binding.session_id !== sessionId) throw new Error('Payment session mismatch')
    const captures = order.purchase_units[0].payments?.captures ?? []
    if (captures.some(c=>c.status==='COMPLETED')) {
      const allocated = await this.confirmedCaptures(order,binding)
      return allocated.length ? 'captured' as const : 'unknown' as const
    }
    if (order.status === 'VOIDED') return 'cancelled' as const
    if (captures.length && captures.every(c=>c.status === 'DECLINED' || c.status === 'DENIED')) return 'declined' as const
    if (!captures.length && order.status === 'APPROVED') return 'approved' as const
    if (!captures.length && ['CREATED','SAVED','PAYER_ACTION_REQUIRED'].includes(order.status)) return 'pending' as const
    return 'unknown' as const
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const { order,binding } = await this.order(input.data)
    const captured = (await this.confirmedCaptures(order,binding)).length
    return { status: captured ? PaymentSessionStatus.CAPTURED : PaymentSessionStatus.PENDING }
  }
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    let { order, binding, options } = await this.order(input.data)
    if (order.status === "APPROVED" && !order.purchase_units[0].payments?.captures?.length) {
      if (binding.attempt_ref) await beginStorefrontCapture(this.options.database_url,binding.attempt_ref,binding.session_id)
      order = await this.request(`/v2/checkout/orders/${encodeURIComponent(binding.order_id)}/capture`, "POST", {}, binding.session_id + "-capture", options)
    }
    const [capture] = await this.confirmedCaptures(order,binding)
    if (!capture && order.purchase_units?.[0]?.payments?.captures?.some(c=>c.status==='COMPLETED'))
      throw new Error('Captured checkout requires reconciliation')
    return { status: capture ? PaymentSessionStatus.CAPTURED : PaymentSessionStatus.PENDING, data: {...input.data,...(capture?{capture_id:capture.id}:{})} }
  }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> { const result = await this.authorizePayment(input); if (result.status !== PaymentSessionStatus.CAPTURED) throw new Error("PayPal capture not confirmed"); return { data: result.data } }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: { ...input.data, status: (await this.getPaymentStatus(input)).status } } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { const binding = this.binding(input.data); if (binding.amount !== decimal(input.amount) || binding.currency !== input.currency_code.toUpperCase()) throw new Error("Cart changed. Create a new PayPal session."); return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> { if ((await this.getPaymentStatus(input)).status === PaymentSessionStatus.CAPTURED) throw new Error("Captured payment requires a refund"); return { data: input.data } }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return this.cancelPayment(input) }
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const amount = decimal(input.amount)
    if ('currency_code' in input) paymentCurrency(input.currency_code)
    const key = input.context?.idempotency_key
    if (!key?.trim()) throw new Error('Refund requires an idempotency key')
    const { order, binding, options } = await this.order(input.data)
    const payments = order.purchase_units[0].payments
    const captures = (payments?.captures ?? []).filter(c=>['COMPLETED','PARTIALLY_REFUNDED','REFUNDED'].includes(c.status)
      && (!input.data?.capture_id || c.id===input.data.capture_id))
    const capture = captures[0]
    if (captures.length!==1 || !capture.id || decimal(capture.amount.value)!==binding.amount ||
        paymentCurrency(capture.amount.currency_code)!==binding.currency) throw new Error('Refund requires a matching capture')
    const id = await guardedPayPalRefund(this.options.database_url, {
      key, amount, total:binding.amount, session:binding.session_id, currency:binding.currency, capture:capture.id,
      fullyRefunded:capture.status==='REFUNDED', previous:payments.refunds ?? [],
    }, requestId=>this.request(`/v2/payments/captures/${encodeURIComponent(capture.id)}/refund`, 'POST',
      { amount: { value: amount, currency_code: binding.currency } }, requestId, options))
    return { data: { ...input.data, last_refund_id: id } }
  }
  async getWebhookActionAndData(payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    const headers = payload.headers as Record<string,string>, event: any = payload.data
    const resource = event.resource
    const session = event.event_type === 'PAYMENT.CAPTURE.COMPLETED' && typeof resource?.custom_id === 'string' && resource.custom_id.startsWith('payses_')
      ? await verifySession(this.options.database_url, resource.custom_id, 'pp_paypal_', resource.amount.value, resource.amount.currency_code) : undefined
    const options = await configuredPaymentOptions('paypal', this.options, session?.data)
    const result = await this.request("/v1/notifications/verify-webhook-signature", "POST", webhookVerification(options.webhook_id, headers, event), undefined, options)
    if (result.verification_status !== "SUCCESS") throw new Error("Invalid PayPal webhook signature")
    if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") return { action: "not_supported" }
    // The merchant app also serves WooCommerce. Ignore its verified captures;
    // Medusa captures must still pass the saved-session and order checks below.
    if (typeof resource?.custom_id !== "string" || !resource.custom_id.startsWith("payses_")) return { action: "not_supported" }
    const { order, binding } = await this.order(session!.data)
    if (!order.purchase_units[0].payments?.captures?.some((c: any) => c.id === resource.id && c.status === "COMPLETED")) throw new Error("PayPal capture does not belong to this session")
    if (binding.session_id!==resource.custom_id) throw new Error('Payment session mismatch')
    const allocated = await this.confirmedCaptures(order,binding)
    if (!allocated.some(c=>c.id===resource.id)) return {action:'not_supported'}
    return { action: "captured", data: { session_id: resource.custom_id, amount: new BigNumber(resource.amount.value) } }
  }
}

export function readStorefrontPayPalEvidence(data: Record<string,unknown>, sessionId: string) {
  const provider = new PayPalProvider({}, { database_url:process.env.DATABASE_URL!,session_secret:process.env.COOKIE_SECRET!,
    runtime_config:true,storefront_url:'',client_id:'',client_secret:'',webhook_id:'',environment:'sandbox' })
  return provider.checkoutEvidence(data,sessionId)
}
