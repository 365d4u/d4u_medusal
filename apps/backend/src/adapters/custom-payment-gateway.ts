import type { StartTrace } from '../modules/payment-shared/start-trace'
import { denyAutomaticRefund } from '../modules/payment-shared/refund-guard'
import { hasOceanDebitTime, isOcean80000Details, isOceanCustomerCancellation, isOceanPendingPreauthQuery, isOceanVoidedPreauthQuery, oceanFinality } from '../modules/payment-shared/ocean-finality'
import { paymentConnections, encryptConnections, decryptConnections, environmentConnections, type Connections } from '../lib/payment-connections'
import { assertMethodEnabled } from '../lib/payment-settings-store'
import { canEmbedOcean, checkoutProviderId, completePaypal, customPlan } from '../lib/custom-payment-policy'
import { paypalException, paypalEventCapture } from '../modules/paypal/events'
import { cancelOceanOrder, retiredOcean } from '../modules/oceanpayment/cancel-checkout'
import { unpaidPayPalOrder, PayPalCaptureDeclined, PayPalDuplicateInvoice, PayPalClient, PayPalOrderRequestError, PayPalRequestError, webhookVerification } from '../modules/paypal/client'
import { oceanHostedSessionFields, oceanSessionFields } from '../modules/oceanpayment/session'
import { availablePlans, closePendingTrade, installmentRequest, planCredentials, sendTrade, verifyPlanIdentity } from '../modules/oceanpayment/installments'
import { hasOceanCredentials, verifyNotification, verifyNotificationSignature } from '../modules/oceanpayment/protocol'
import { oceanOrderRequest, signedOceanAbsence, signedOceanInterfaceBlocked, type InspectTrace } from '../modules/oceanpayment/order-api'
import type { Observation, Recovery } from '../modules/customization/card-recovery'
import { decimal, sha256, sameOriginReturnPath } from '../modules/payment-shared/security'
import { CustomizationError, type Row } from '../modules/customization/store'
import { httpOrigin, resolveCustomStorefrontUrl } from '../modules/customization/payment-urls'
import { formatCentsToMajorString, type CardOceanMode, type CardOceanSession, type InstallmentMetadata, type PaymentMode } from '../shared/contracts'

export const customProviders = ['paypal_ppcp','paypal_pay_in_4','ocean_card','ocean_applepay','klarna','afterpay'] as const
export type CustomProvider = typeof customProviders[number]
export type VerifiedCapture = { provider_payment_id: string; captured_amount_cents: number; currency_code: string;
  payment_method: string; captured_at?: string; installment_metadata?: InstallmentMetadata }
export type GatewaySession = { id: string; merchant_id?: string; paypal_environment?:string; checkout: Row; recovery?: Recovery }
export interface PaymentIntent extends Row {
  oceanOrderNumber?: string
  paypalInvoiceNumber?: string
  id: string; intent_no: string; target_type: 'custom_order' | 'payment_card'
  custom_order_id: string | null; payment_card_id: string | null; customer_id: string; customer_email: string
  currency_code: string; amount_cents: number; payment_provider: CustomProvider; payment_mode: PaymentMode
  payment_method: string; payment_config_version: number; return_path: string; idempotency_key: string
  provider_session_id: string | null; provider_payment_id: string | null; gateway_session_json: GatewaySession | null
  selected_order_ids_json: string[]; amount_overrides_json: Record<string, number>; order_versions_json: Record<string, number>
  captured_at: string | Date | null; capture_lease_until: string | Date | null; source_intent_no: string | null
  verified_capture_json: VerifiedCapture | null; request_fingerprint: string
  status: 'created' | 'pending_gateway' | 'captured_pending_allocation' | 'settled' | 'unallocated_needs_refund' | 'failed' | 'cancelled' | 'expired'
}
export interface RefundRequest {
  refund_no: string; amount_cents: number; provider_refund_id: string | null; reason: string
  // Retained for compatibility with historical reservations.
  retry: boolean; created_at: string | Date
}
export type GatewayRefund = { id: string | null; failure_reason?: string; status: 'pending' | 'succeeded' | 'failed' }
export type GatewayNotification = { body: Row; headers: Row; raw?: Buffer | string }
export type CaptureOptions = {
  // Only the unified core supplies these. They never come from payment_session.data.
  captureRequestId?: string
  onPendingCapture?: (transaction:string)=>void
  onApprovedOrder?: ()=>void
  inspectTrace?: InspectTrace
  unissuedPlan?: boolean
  allowSandboxClose?: boolean
  reportMismatchedCapture?: boolean
  observe?: (o: Observation) => void; returning?: boolean; notification?: GatewayNotification; authorizeCapture?: () => Promise<void | number> }
export function embeddedOcean(i: PaymentIntent) {
  return i.target_type === 'payment_card' && (i.payment_provider === 'ocean_card' || i.payment_provider === 'ocean_applepay') &&
    i.gateway_session_json?.checkout?.mode === 'embedded'
}
export interface CustomPaymentGatewayAdapter {
  lockConfig(provider: CustomProvider): Promise<{ version: number; environmentSnapshot?: ReturnType<typeof encryptConnections> }>
  validateConfig(i: PaymentIntent): Promise<void>
  createSession(i: PaymentIntent, billing: Row, ip?: string, items?: Parameters<typeof installmentRequest>[4],
    shipping?: Parameters<typeof installmentRequest>[3], ocean?: { mode: CardOceanMode; defaultReturn: boolean; onDispatch?: () => void; trace?: StartTrace }): Promise<GatewaySession>
  closeTrade(i: PaymentIntent, trade: string, allowSandbox?: boolean): Promise<boolean>
  // Without authorizeCapture this operation can only observe the PSP.
  capture(i: PaymentIntent, options?: CaptureOptions): Promise<VerifiedCapture | null>
  refund(i: PaymentIntent, request: RefundRequest): Promise<GatewayRefund>
}
type Options = { transport?: typeof fetch; timeout?: number; connections?: (revision?: number) => Promise<Connections>
  assertEnabled?: (id: string) => Promise<unknown>; storefront?: string; backend?: string }
function invalid(): never { throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Gateway verification failed') }
function pending(): never { throw new CustomizationError(409, 'PAYMENT_PENDING', 'Awaiting gateway confirmation') }
function amountMatches(amount: unknown, currency: unknown, cents: number, code: string) {
  try { return typeof currency === 'string' && currency.toUpperCase() === code.toUpperCase() && decimal(amount) === formatCentsToMajorString(cents) }
  catch { return false }
}
// Only usable after the original merchant, order, trade and final sale have
// been authenticated. The core records the actual debit for manual review.
function mismatchedCapture(trade:unknown,value:unknown,code:unknown,method:string):VerifiedCapture {
  if (typeof code!=='string' || !/^[a-z]{3}$/i.test(code)) invalid()
  let cents:number
  try {cents=Number(decimal(value).replace('.',''))} catch {invalid()}
  if (!Number.isSafeInteger(cents) || cents<=0) invalid()
  return {provider_payment_id:externalId(trade),captured_amount_cents:cents,currency_code:code.toLowerCase(),payment_method:method}
}
function externalId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) invalid()
  return value
}

function paypalOrderUnit(i: PaymentIntent, order: Row) {
  const unit = order.purchase_units?.[0]
  if (order.id !== i.provider_session_id || order.purchase_units?.length !== 1 || unit?.custom_id !== i.intent_no ||
      (i.paypalInvoiceNumber && unit.invoice_id && unit.invoice_id !== i.paypalInvoiceNumber) ||
      !i.gateway_session_json?.merchant_id || unit.payee?.merchant_id !== i.gateway_session_json.merchant_id ||
      !amountMatches(unit.amount?.value, unit.amount?.currency_code, i.amount_cents, i.currency_code)) invalid()
  return unit
}

export function createCustomPaymentGateway(options: Options = {}): CustomPaymentGatewayAdapter & {
  unpaidForRetirement(i: PaymentIntent): Promise<boolean>
} {
  const transport = options.transport ?? fetch
  const timeout = options.timeout ?? 8000
  const client = new PayPalClient(transport, timeout, timeout)
  const connections = options.connections ?? (revision => paymentConnections(process.env.DATABASE_URL!, revision))
  const enable = options.assertEnabled ?? (id => assertMethodEnabled(id, process.env.DATABASE_URL!))
  const isPaypal = (p: CustomProvider) => p.startsWith('paypal_')
  const oceanOrderNo = (i: PaymentIntent) => i.oceanOrderNumber ?? i.intent_no
  const oceanCredentials = (c: Connections, p: CustomProvider) => {
    const terminal = p === 'ocean_applepay' ? c.applepay : c.ocean
    const credentials = { account: c.ocean?.account, terminal: terminal?.terminal, code: terminal?.secure_code }
    if (!hasOceanCredentials(credentials.account, credentials.terminal, credentials.code))
      throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Oceanpayment terminal credentials are incomplete')
    return credentials
  }
  const pinnedConnections = async (i: PaymentIntent) => {
    let config: Connections
    try {
      config = i.payment_config_version === 0 || customPlan(i.payment_provider)
        ? decryptConnections(i.environment_config_json) : await connections(i.payment_config_version)
    } catch { throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Original payment configuration is unavailable') }
    if (!isPaypal(i.payment_provider)) oceanCredentials(config, i.payment_provider)
    return config
  }
  async function paypalCapture(i: PaymentIntent, c: Connections, notification?: GatewayNotification, authorizeCapture?: CaptureOptions['authorizeCapture'], returning = false, observe?: CaptureOptions['observe'], unified?: CaptureOptions) {
    const options = { ...c.paypal, config_revision: String(c.revision) }
    const approval = notification?.body.event_type === 'CHECKOUT.ORDER.APPROVED'
    if (notification) {
      const { headers, body } = notification
      const required = ['paypal-auth-algo','paypal-cert-url','paypal-transmission-id','paypal-transmission-sig','paypal-transmission-time']
      if (!c.paypal.webhook_id || !required.every(k => typeof headers[k] === 'string' && headers[k].length)) invalid()
      let v: Row
      try {
        v = await client.request(options, '/v1/notifications/verify-webhook-signature', 'POST', webhookVerification(c.paypal.webhook_id, headers, body,notification.raw))
      } catch (error) {
        if (error instanceof PayPalRequestError && [400,422].includes(error.status)) invalid()
        throw error
      }
      if (v.verification_status !== 'SUCCESS') invalid()
      if (paypalException(body.event_type)) {
        const customId=body.resource?.custom_id
        const orderId=body.resource?.supplementary_data?.related_ids?.order_id
        if (customId != null ? customId!==i.intent_no :
            orderId!==i.provider_session_id && (!i.provider_payment_id || paypalEventCapture(body)!==i.provider_payment_id)) invalid()
        return null
      }
      if (approval) {
        const unit = body.resource?.purchase_units?.[0]
        if (body.resource?.id !== i.provider_session_id || body.resource?.purchase_units?.length !== 1 ||
            (unit?.custom_id !== undefined && unit.custom_id !== i.intent_no) ||
            !amountMatches(unit?.amount?.value,unit?.amount?.currency_code,i.amount_cents,i.currency_code)) invalid()
      } else if (!/^PAYMENT\.CAPTURE\.(COMPLETED|PENDING|DENIED|DECLINED)$/.test(body.event_type) ||
          (body.resource?.custom_id != null ? body.resource.custom_id !== i.intent_no :
            body.resource?.supplementary_data?.related_ids?.order_id !== i.provider_session_id) ||
          (!(unified?.reportMismatchedCapture && body.event_type==='PAYMENT.CAPTURE.COMPLETED') &&
            !amountMatches(body.resource?.amount?.value, body.resource?.amount?.currency_code, i.amount_cents, i.currency_code))) invalid()
    }
    const sessionId = externalId(i.provider_session_id)
    const route = '/v2/checkout/orders/' + encodeURIComponent(sessionId)
    let order
    try { order = await client.request(options, route) }
    catch (error) {
      const session = i.gateway_session_json
      if (!observe || !(error instanceof PayPalOrderRequestError) || error.status !== 404 ||
          error.gatewayErrorName !== 'RESOURCE_NOT_FOUND' || !/^[A-Z0-9]{1,20}$/.test(sessionId) ||
          !session?.merchant_id || session.id !== sessionId || session.checkout?.order_id !== sessionId ||
          (session.paypal_environment !== undefined && session.paypal_environment !== c.paypal.environment) ||
          c.revision !== i.payment_config_version || !completePaypal(c.paypal) ||
          !['sandbox','production'].includes(c.paypal.environment)) throw error
      observe({classification:'paypal_not_found'})
      return null
    }
    let unit = paypalOrderUnit(i, order)
    const initial = unit.payments?.captures ?? []
    if (notification && !approval && !initial.some(c=>c.id===notification.body.resource.id)) invalid()
    if (initial.length && initial.every(c=>['DENIED','DECLINED','FAILED'].includes(c.status))) {
      throw new CustomizationError(409,'PAYMENT_FAILED','Payment declined')
    }
    if (approval && !['APPROVED','COMPLETED'].includes(order.status)) invalid()
    const pendingCapture = (captures:Row[]) => {
      if (!unified?.onPendingCapture || captures.length!==1 || captures[0].status!=='PENDING') return false
      if (!amountMatches(captures[0].amount?.value,captures[0].amount?.currency_code,i.amount_cents,i.currency_code)) invalid()
      unified.onPendingCapture(externalId(captures[0].id))
      return true
    }
    if (pendingCapture(initial)) return null
    if (approval && order.status === 'APPROVED' && (unit.payments?.captures?.length || unit.payments?.authorizations?.length)) pending()
    if (observe) {
      const payments = unit.payments
      const empty = (list: unknown) => list === undefined || (Array.isArray(list) && !list.length)
      const clear = payments === undefined || (payments && typeof payments === 'object' && !Array.isArray(payments)
        && empty(payments.captures) && empty(payments.authorizations))
      if (order.status==='APPROVED' && clear) unified?.onApprovedOrder?.()
      const approvedForCapture = authorizeCapture && order.status === 'APPROVED' && clear
      if (!approvedForCapture && (order.status !== 'COMPLETED' || !Array.isArray(payments?.captures) || payments.captures.length !== 1)) {
        const unpaid = clear && ['CREATED','SAVED','PAYER_ACTION_REQUIRED','VOIDED','EXPIRED'].includes(order.status)
        observe(unpaid ? {classification:order.status === 'VOIDED' ? 'confirmed_failed_or_closed' : 'unapproved'}
          : {classification:'in_flight_or_authorized',authorized:!clear})
        return null
      }
    }
    if (authorizeCapture && order.status === 'APPROVED' && !initial.length && !unit.payments?.authorizations?.length) {
      const attempt = await authorizeCapture()
      try {
        await client.request(options, route + '/capture', 'POST', {}, unified?.captureRequestId ?? sha256(i.intent_no + ':capture:' + (attempt ?? 1)).slice(0, 32))
      } catch (error) {
        // Concurrent captures or a lost response can leave an already completed order.
        order = await client.request(options, route).catch(readError=>{
          throw error instanceof PayPalDuplicateInvoice ? error : readError
        })
        const verified = paypalOrderUnit(i,order)
        const captures = verified.payments?.captures ?? []
        if (error instanceof PayPalCaptureDeclined && order.status!=='COMPLETED' && !verified.payments?.authorizations?.length &&
            captures.every(c=>['DECLINED','DENIED','FAILED'].includes(c.status))) {
          throw new CustomizationError(409,'PAYMENT_FAILED','PayPal declined this payment')
        }
        if (pendingCapture(captures)) return null
        if (captures.some(c=>c.status==='PENDING')) pending()
        if (error instanceof PayPalDuplicateInvoice && order.status !== 'COMPLETED') throw error
        if (order.status !== 'COMPLETED') throw new CustomizationError(502, 'CAPTURE_UNCONFIRMED', 'Gateway capture unconfirmed')
      }
      if (order.status !== 'COMPLETED') order = await client.request(options, route)
      unit = paypalOrderUnit(i, order)
      if (pendingCapture(unit.payments?.captures ?? [])) return null
    }
    if (order.status !== 'COMPLETED') {
      if (returning && order.status === 'VOIDED') throw new CustomizationError(409, 'PAYMENT_CANCELLED', 'Provider cancelled the order')
      if (!notification && ['CREATED','SAVED','APPROVED','PAYER_ACTION_REQUIRED','VOIDED'].includes(order.status) && !unit.payments?.captures?.length) return null
      pending()
    }
    const captures = unit.payments?.captures
    if (!Array.isArray(captures)) invalid()
    const matching = notification && !approval ? captures.filter(c => c.id === notification.body.resource.id) : captures
    if (matching.length !== 1) invalid()
    const capture = matching[0]
    const verifiedReplay = i.provider_payment_id === capture.id && ['REFUNDED','PARTIALLY_REFUNDED'].includes(capture.status)
    if (capture.status !== 'COMPLETED' && !verifiedReplay) {
      if (!observe) pending()
      observe({classification:'in_flight_or_authorized',authorized:true})
      return null
    }
    if (!amountMatches(capture.amount?.value, capture.amount?.currency_code, i.amount_cents, i.currency_code)) {
      if (unified?.reportMismatchedCapture && capture.status==='COMPLETED')
        return mismatchedCapture(capture.id,capture.amount?.value,capture.amount?.currency_code,'paypal_ppcp')
      invalid()
    }
    // Pay Later is selected through the SDK funding source. Only persist plan details
    // actually supplied by the PSP. Never infer an installment schedule from the requested button.
    const installment: InstallmentMetadata | undefined = order.payment_source?.paylater && typeof order.payment_source.paylater === 'object' && !Array.isArray(order.payment_source.paylater)
      ? { bnpl_provider: 'paypal', merchant_settled_full_upfront: true } : undefined
    return { provider_payment_id: externalId(capture.id), captured_amount_cents: i.amount_cents, currency_code: i.currency_code,
      captured_at: capture.create_time, payment_method: installment ? 'paypal_pay_in_4' : 'paypal_ppcp',
      ...(installment ? { installment_metadata: installment } : {}) }
  }
  return {
    async lockConfig(p) {
      const kind = isPaypal(p) ? 'paypal' : p === 'ocean_applepay' ? 'applepay' : 'ocean'
      const plan = customPlan(p)
      try {
        await enable(checkoutProviderId(p))
      } catch (error) {
        if ((error as Row)?.type === 'invalid_data') throw new CustomizationError(422, 'PROVIDER_DISABLED', 'This payment method is unavailable')
        throw error
      }
      const c = await connections()
      if (!c[kind]?.enabled || (plan && !availablePlans(c.ocean).some(entry => entry.id === plan.id)))
        throw new CustomizationError(422, 'PROVIDER_DISABLED', 'This payment method is unavailable')
      if (plan) {
        // Plan terminals are environment-only, even with versioned store
        // connections. Preserve just this terminal for callbacks.
        const { account, terminal, code } = planCredentials(plan, process.env, c.ocean.environment)
        const pinned = environmentConnections({})
        pinned.revision = c.revision
        pinned.ocean = { enabled: true, environment: c.ocean.environment, account, terminal, secure_code: code, public_key: '' }
        return { version: c.revision, environmentSnapshot: encryptConnections(pinned) }
      }
      if (kind === 'paypal' && !completePaypal(c.paypal))
        throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'PayPal credentials are incomplete')
      if (kind !== 'paypal') oceanCredentials(c, p)
      if (c.revision !== 0) return { version: c.revision }
      // Environment defaults have no immutable database revision until the first
      // settings edit. Seal this intent's own credentials before contacting the PSP.
      const pinned = environmentConnections({})
      if (kind === 'paypal') pinned.paypal = c.paypal
      else {
        pinned.ocean = { ...c.ocean, ...(kind === 'applepay' ? { terminal: '', secure_code: '', public_key: '' } : {}) }
        if (kind === 'applepay') pinned.applepay = c.applepay
      }
      return { version: 0, environmentSnapshot: encryptConnections(pinned) }
    },
    async unpaidForRetirement(i) {
      const session = i.gateway_session_json
      const id = i.provider_session_id
      if (!id || session?.id !== id || !customProviders.includes(i.payment_provider)) return false
      const c = await pinnedConnections(i)
      if (c.revision !== i.payment_config_version) return false
      if (isPaypal(i.payment_provider)) {
        if (!completePaypal(c.paypal) || !session.merchant_id || session.checkout?.order_id !== id ||
            (session.paypal_environment && session.paypal_environment !== c.paypal.environment)) return false
        return unpaidPayPalOrder(client, { ...c.paypal, config_revision: String(c.revision) }, id, unit =>
          unit.custom_id === i.intent_no && unit.payee?.merchant_id === session.merchant_id &&
          amountMatches(unit.amount?.value,unit.amount?.currency_code,i.amount_cents,i.currency_code))
      }
      const plan = customPlan(i.payment_provider)
      const oceanNo = oceanOrderNo(i)
      if (plan ? session.checkout?.method !== plan.method || session.checkout.mode !== 'installment' : id !== oceanNo || session.checkout?.mode === 'installment') return false
      return retiredOcean(await cancelOceanOrder(oceanCredentials(c,i.payment_provider),oceanNo,
        i.currency_code.toUpperCase(),formatCentsToMajorString(i.amount_cents),c.ocean.environment === 'production',
        { retirement:true, trade:plan ? id : undefined, send:transport, timeout }))
    },
    async validateConfig(i) { await pinnedConnections(i) },
    async createSession(i, billing, ip, items, shipping, ocean) {
      const trace=ocean?.trace
      if (trace) trace.stage='configuration'
      const c = await pinnedConnections(i)
      if (trace) {
        trace.environment=isPaypal(i.payment_provider)?c.paypal.environment:c.ocean.environment
        trace.stage='prepare'
      }
      const amount = formatCentsToMajorString(i.amount_cents)
      const storefront = resolveCustomStorefrontUrl(options.storefront)
      if (!storefront) throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Custom storefront URL is unavailable')
      const returnUrl = new URL(sameOriginReturnPath(i.return_path), storefront)
      if (isPaypal(i.payment_provider)) {
        returnUrl.searchParams.delete('cancelled')
        const backUrl = returnUrl.href
        const cancelUrl = new URL(backUrl)
        cancelUrl.searchParams.set('cancelled', '1')
        const invoice = i.paypalInvoiceNumber
        if (invoice !== undefined && !/^[1-9]\d{0,12}$/.test(invoice)) throw new Error('Invalid invoice number')
        const order = await client.request({ ...c.paypal, config_revision: String(c.revision) }, '/v2/checkout/orders', 'POST', {
          intent: 'CAPTURE', purchase_units: [{ custom_id: i.intent_no, ...(invoice && {invoice_id:invoice}), amount: { value: amount, currency_code: i.currency_code.toUpperCase() } }],
          payment_source: { paypal: { experience_context: { brand_name:'365D4U', user_action: 'PAY_NOW', return_url: backUrl, cancel_url: cancelUrl.href } } },
        }, sha256(i.intent_no).slice(0,32), undefined, trace)
        if (trace) trace.stage='paypal_verify'
        const id = externalId(order.id)
        const details = order.purchase_units?.[0]?.payee?.merchant_id ? order : await client.request(
          { ...c.paypal, config_revision: String(c.revision) }, '/v2/checkout/orders/' + encodeURIComponent(id))
        if (details.id !== id || details.purchase_units?.length !== 1 || details.purchase_units[0].custom_id !== i.intent_no ||
            (invoice && details.purchase_units[0].invoice_id && details.purchase_units[0].invoice_id !== invoice) ||
            !amountMatches(details.purchase_units[0].amount?.value, details.purchase_units[0].amount?.currency_code, i.amount_cents, i.currency_code)) invalid()
        return { id, merchant_id: externalId(details.purchase_units[0].payee?.merchant_id), paypal_environment:c.paypal.environment, checkout: { order_id: id,
          approval_url: order.links?.find(l => ['approve','payer-action'].includes(l.rel))?.href,
          funding_source: i.payment_provider === 'paypal_pay_in_4' ? 'paylater' : 'paypal' } }
      }
      const plan = customPlan(i.payment_provider)
      const cardMethod = i.payment_provider === 'ocean_applepay' ? 'ApplePay' : 'Credit Card'
      const paymentMethod = plan?.method ?? cardMethod
      const backend = httpOrigin(options.backend ?? process.env.PUBLIC_BACKEND_URL)
      if (!backend) throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Public backend URL is unavailable')
      const credentials = oceanCredentials(c, i.payment_provider)
      const oceanNo = oceanOrderNo(i)
      const input = { id: oceanNo, amount, currency_code: i.currency_code,
        email: i.payment_card_id ? billing.email : i.customer_email, address: billing, ip, method: paymentMethod, storefront, backUrl: returnUrl.href,
        noticeUrl: backend + '/webhooks/oceanpayment' }
      if (plan) {
        const fields = installmentRequest(credentials, input, plan.method, shipping ?? billing, items ?? [
          { type: '1', title: '365D4U Jewelry', sku: oceanNo, quantity: 1, cents: i.amount_cents, tax: 0 },
        ])
        ocean?.onDispatch?.()
        const { paymentId, approval_url } = await sendTrade(fields, credentials.code, transport, c.ocean.environment, trace)
        return { id: externalId(paymentId), checkout: {
          kind: 'ocean_redirect', mode: 'installment', method: plan.method, sandbox: c.ocean.environment === 'sandbox', approval_url,
        } }
      }
      const sandbox = c.ocean.environment !== 'production'
      if (i.payment_card_id && ocean?.mode === 'embedded' && canEmbedOcean(i.payment_provider, c)) {
        // Choose the callback only after resolving the pinned mode. A fallback
        // without an explicit path keeps the original Hosted /pay/return URL.
        if (ocean.defaultReturn) {
          const callback = new URL('/pay/callback?target=card', storefront)
          callback.searchParams.set('ref', externalId(returnUrl.searchParams.get('ref')))
          input.backUrl = callback.href
        }
        const fields = oceanSessionFields(credentials, { ...input, publicKey: c.ocean.public_key })
        return { id: oceanNo, checkout: { mode: 'embedded', fields, sandbox, method: cardMethod } satisfies CardOceanSession }
      }
      const fields = oceanHostedSessionFields(credentials, input)
      const action_url = sandbox ? 'https://test-secure.oceanpayment.com/gateway/service/pay' : 'https://secure.oceanpayment.com/gateway/service/pay'
      return { id: oceanNo, checkout: { mode: 'hosted', action_url, fields, sandbox, method: paymentMethod } }
    },
    async closeTrade(i, trade, allowSandbox = false) {
      const c = await pinnedConnections(i)
      const plan = customPlan(i.payment_provider)
      if (!trade || isPaypal(i.payment_provider) || (plan
        ? i.provider_session_id !== trade || i.gateway_session_json?.id !== trade
        : !allowSandbox && c.ocean.environment !== 'production')) invalid()
      return closePendingTrade(oceanCredentials(c,i.payment_provider),oceanOrderNo(i),trade,transport,c.ocean.environment)
    },
    async capture(i, options = {}) {
      const { notification, authorizeCapture, returning, observe, inspectTrace } = options
      const c = await pinnedConnections(i)
      if (inspectTrace) {
        inspectTrace.environment=isPaypal(i.payment_provider)?c.paypal.environment:c.ocean.environment
        inspectTrace.stage=notification?'notification':isPaypal(i.payment_provider)?'paypal':'binding'
      }
      if (isPaypal(i.payment_provider)) return paypalCapture(i, c, notification, authorizeCapture, returning, observe, options)
      const credentials = oceanCredentials(c, i.payment_provider)
      const plan = customPlan(i.payment_provider)
      const oceanNo = oceanOrderNo(i)
      const embedded = embeddedOcean(i)
      if (embedded && (i.provider_session_id !== oceanNo || i.gateway_session_json?.id !== oceanNo ||
          i.gateway_session_json.checkout.fields?.order_number !== oceanNo)) invalid()
      let data: Row
      let capturedAt: string | undefined
      if (notification) {
        data = notification.body
        const nonTransaction = data.notice_type && data.notice_type !== 'transaction'
        const verify = nonTransaction ? verifyNotificationSignature : verifyNotification
        try { verify(data, credentials.account, credentials.terminal, credentials.code) } catch { invalid() }
        if (data.order_number !== oceanNo) invalid()
        if (nonTransaction) return null
        if (plan) {
          if (!i.provider_session_id) pending()
          try {
            verifyPlanIdentity(plan.method, { method: i.gateway_session_json?.checkout?.method, trade_id: i.provider_session_id }, data)
          } catch { invalid() }
        }
        const state = oceanFinality('notification',data,plan ? {
          session_id:i.intent_no,order_number:oceanNo,method:plan.method,trade_id:i.provider_session_id,
        } : undefined)
        if (!amountMatches(data.order_amount,data.order_currency,i.amount_cents,i.currency_code)) {
          if (options.reportMismatchedCapture && state==='captured')
            return mismatchedCapture(data.payment_id,data.order_amount,data.order_currency,i.payment_provider)
          invalid()
        }
        if (state === 'declined' || isOceanCustomerCancellation(data)) {
          if (i.gateway_session_json?.recovery?.authorized_trades?.some(id=>id!==data.payment_id)) pending()
          throw new CustomizationError(409, 'PAYMENT_FAILED', 'Provider declined the payment')
        }
        if (state !== 'captured') pending()
        // Notification timestamps are informational. Never use them to authorize a new payment.
        if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(data.payment_dateTime))
          capturedAt = data.payment_dateTime.replace(' ','T') + '+08:00'
      } else if (observe) {
        const session = i.gateway_session_json
        if (i.provider_session_id && (session?.id !== i.provider_session_id ||
            (plan ? session.checkout?.mode !== 'installment' || session.checkout.method !== plan.method ||
              i.payment_method !== i.payment_provider
              : session.checkout?.mode === 'installment' || i.provider_session_id !== oceanNo))) invalid()
        const rows = await oceanOrderRequest('check/normal',{order_number:oceanNo},credentials,
          c.ocean.environment === 'production',transport,timeout,'card-recovery',undefined,inspectTrace)
        if (!rows.length) { observe({classification:'incomplete_or_empty'}); return null }
        const currency = i.currency_code.toUpperCase()
        const amount = formatCentsToMajorString(i.amount_cents)
        if (signedOceanAbsence(rows, currency, amount) &&
            !(plan && i.provider_session_id && rows[0].payment_results==='14')) {
          observe({classification:'signed_no_order'})
          return null
        }
        if (options.reportMismatchedCapture && rows.length===1 && oceanFinality('query',rows[0])==='captured' &&
            rows[0].order_number===oceanNo && (!plan || rows[0].payment_id===i.provider_session_id) &&
            !amountMatches(rows[0].order_amount,rows[0].order_currency,i.amount_cents,i.currency_code))
          return mismatchedCapture(rows[0].payment_id,rows[0].order_amount,rows[0].order_currency,i.payment_provider)
        if (rows.some(row => signedOceanInterfaceBlocked(row, currency, amount)
            ? Boolean(plan && i.provider_session_id && row.payment_id && row.payment_id !== i.provider_session_id)
            : (!amountMatches(row.order_amount, row.order_currency, i.amount_cents, i.currency_code) ||
               (plan && i.provider_session_id && row.payment_id !== i.provider_session_id)))) invalid()
        const sales = rows.filter(row => oceanFinality('query',row) === 'captured')
        if (new Set(sales.map(row => row.payment_id)).size > 1) invalid()
        if (!sales.length) {
          const isProtectedRow = (row: Row) =>
            isOceanPendingPreauthQuery(row) || isOcean80000Details(row.payment_details)
          const open = rows.filter(row =>
            isProtectedRow(row) || (
              !signedOceanInterfaceBlocked(row, currency, amount) &&
              !isOceanVoidedPreauthQuery(row) &&
              (!['0','15'].includes(row.payment_results) || row.auth_status !== '0')
            )
          )
          if (!open.length) {
            observe({
              classification: 'confirmed_failed_or_closed',
              closedTrades: rows.map(row => row.payment_id).filter(Boolean),
              declined: rows.every(row =>
                row.payment_results === '0' || row.payment_results === '17' || isOceanVoidedPreauthQuery(row)),
            })
          } else {
            const noAuth = (s: unknown) => !s || s === '0'
            const isAuthorizedRow = (row: Row) =>
              !noAuth(row.auth_status) || row.payment_results === '1' || isOcean80000Details(row.payment_details)
            const closable = open.length === 1 && ['-1','14'].includes(open[0].payment_results)
              && noAuth(open[0].auth_status) && !isOcean80000Details(open[0].payment_details) && open[0].payment_id
              && (c.ocean.environment === 'production' || !!plan || options.allowSandboxClose === true)
            observe({classification:'in_flight_or_authorized',closableTrade:closable ? open[0].payment_id : undefined,
              authorizedTrades:open.filter(isAuthorizedRow).map(row=>row.payment_id),
              authorized:open.some(isAuthorizedRow)})
          }
          return null
        }
        data = sales[0]
        const debitTime = hasOceanDebitTime(data.payment_debitTime) && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(data.payment_debitTime)
          ? data.payment_debitTime
          : data.payment_dateTime
        if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(debitTime))
          capturedAt = debitTime.replace(' ','T') + '+08:00'
      } else {
        const sale = await oceanOrderRequest('check/normal', { order_number: oceanNo }, credentials,
          c.ocean.environment === 'production', transport, timeout, returning || embedded,
          embedded ? { amount: formatCentsToMajorString(i.amount_cents), currency: i.currency_code.toUpperCase() } : undefined)
        if (!sale) return null
        data = sale
        // Only the order query signs the GMT+8 payment_dateTime.
        const debitTime = hasOceanDebitTime(sale.payment_debitTime) && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(sale.payment_debitTime)
          ? sale.payment_debitTime
          : sale.payment_dateTime
        if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(debitTime))
          capturedAt = debitTime.replace(' ', 'T') + '+08:00'
      }
      if ((i.provider_session_id && i.provider_session_id !== (plan ? data.payment_id : oceanNo)) || data.order_number !== oceanNo ||
          !amountMatches(data.order_amount, data.order_currency, i.amount_cents, i.currency_code)) invalid()
      return { provider_payment_id: externalId(data.payment_id), captured_amount_cents: i.amount_cents, captured_at: capturedAt,
        currency_code: i.currency_code, payment_method: plan ? i.payment_provider : i.payment_provider === 'ocean_applepay' ? 'apple_pay' : 'credit_card',
        ...(plan && { installment_metadata: { bnpl_provider: i.payment_provider } }) }
    },
    async refund() {
      denyAutomaticRefund()
    },
  }
}
