import { isOceanCustomerCancellation, oceanFinality } from '../modules/payment-shared/ocean-finality'
import { paymentConnections, encryptConnections, decryptConnections, environmentConnections, type Connections } from '../lib/payment-connections'
import { assertMethodEnabled } from '../lib/store-management'
import { canEmbedOcean, checkoutProviderId, completePaypal, customPlan } from '../lib/custom-payment-policy'
import { paypalException, recordPaypalException } from '../modules/paypal/events'
import { paypalShipping } from '../modules/paypal/shipping'
import { PayPalCaptureDeclined, PayPalClient, PayPalOrderRequestError, PayPalRefundDeclined, PayPalRequestError, webhookVerification } from '../modules/paypal/client'
import { oceanHostedSessionFields, oceanSessionFields } from '../modules/oceanpayment/session'
import { availablePlans, closePendingTrade, installmentRequest, planCredentials, sendTrade, verifyPlanIdentity } from '../modules/oceanpayment/installments'
import { hasOceanCredentials, verifyNotification, verifyNotificationSignature } from '../modules/oceanpayment/protocol'
import { oceanOrderRequest, signedOceanAbsence } from '../modules/oceanpayment/order-api'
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
  // A retry may follow a lost acknowledgement. Query Ocean by merchant refund number first.
  retry: boolean; created_at: string | Date
}
export type GatewayRefund = { id: string | null; failure_reason?: string; status: 'pending' | 'succeeded' | 'failed' }
export type GatewayNotification = { body: Row; headers: Row; raw?: Buffer | string }
export type CaptureOptions = { observe?: (o: Observation) => void; returning?: boolean; notification?: GatewayNotification; authorizeCapture?: () => Promise<void | number> }
export function embeddedOcean(i: PaymentIntent) {
  return i.target_type === 'payment_card' && (i.payment_provider === 'ocean_card' || i.payment_provider === 'ocean_applepay') &&
    i.gateway_session_json?.checkout?.mode === 'embedded'
}
export interface CustomPaymentGatewayAdapter {
  lockConfig(provider: CustomProvider): Promise<{ version: number; environmentSnapshot?: ReturnType<typeof encryptConnections> }>
  validateConfig(i: PaymentIntent): Promise<void>
  createSession(i: PaymentIntent, billing: Row, ip?: string, items?: Parameters<typeof installmentRequest>[4],
    shipping?: Parameters<typeof installmentRequest>[3], ocean?: { mode: CardOceanMode; defaultReturn: boolean; onDispatch?: () => void }): Promise<GatewaySession>
  closeTrade(i: PaymentIntent, trade: string): Promise<boolean>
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
function externalId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) invalid()
  return value
}

function paypalOrderUnit(i: PaymentIntent, order: Row) {
  const unit = order.purchase_units?.[0]
  if (order.id !== i.provider_session_id || order.purchase_units?.length !== 1 || unit?.custom_id !== i.intent_no ||
      !i.gateway_session_json?.merchant_id || unit.payee?.merchant_id !== i.gateway_session_json.merchant_id ||
      !amountMatches(unit.amount?.value, unit.amount?.currency_code, i.amount_cents, i.currency_code)) invalid()
  return unit
}

export function createCustomPaymentGateway(options: Options = {}): CustomPaymentGatewayAdapter {
  const transport = options.transport ?? fetch
  const timeout = options.timeout ?? 8000
  const client = new PayPalClient(transport, timeout, timeout)
  const connections = options.connections ?? (revision => paymentConnections(process.env.DATABASE_URL!, revision))
  const enable = options.assertEnabled ?? (id => assertMethodEnabled(id, process.env.DATABASE_URL!))
  const isPaypal = (p: CustomProvider) => p.startsWith('paypal_')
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
  async function paypalCapture(i: PaymentIntent, c: Connections, notification?: GatewayNotification, authorizeCapture?: CaptureOptions['authorizeCapture'], returning = false, observe?: CaptureOptions['observe']) {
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
        await recordPaypalException(body,process.env.DATABASE_URL!,i.intent_no)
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
          !amountMatches(body.resource?.amount?.value, body.resource?.amount?.currency_code, i.amount_cents, i.currency_code)) invalid()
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
    if (approval && order.status === 'APPROVED' && (unit.payments?.captures?.length || unit.payments?.authorizations?.length)) pending()
    if (observe) {
      const payments = unit.payments
      const empty = (list: unknown) => list === undefined || (Array.isArray(list) && !list.length)
      const clear = payments === undefined || (payments && typeof payments === 'object' && !Array.isArray(payments)
        && empty(payments.captures) && empty(payments.authorizations))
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
        await client.request(options, route + '/capture', 'POST', {}, sha256(i.intent_no + ':capture:' + (attempt ?? 1)).slice(0, 32))
      } catch (error) {
        // Concurrent captures or a lost response can leave an already completed order.
        order = await client.request(options, route)
        const verified = paypalOrderUnit(i,order)
        const captures = verified.payments?.captures ?? []
        if (error instanceof PayPalCaptureDeclined && order.status!=='COMPLETED' && !verified.payments?.authorizations?.length &&
            captures.every(c=>['DECLINED','DENIED','FAILED'].includes(c.status))) {
          throw new CustomizationError(409,'PAYMENT_FAILED','PayPal declined this payment')
        }
        if (captures.some(c=>c.status==='PENDING')) pending()
        if (order.status !== 'COMPLETED') throw new CustomizationError(502, 'CAPTURE_UNCONFIRMED', 'Gateway capture unconfirmed')
      }
      if (order.status !== 'COMPLETED') order = await client.request(options, route)
      unit = paypalOrderUnit(i, order)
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
    if (!amountMatches(capture.amount?.value, capture.amount?.currency_code, i.amount_cents, i.currency_code)) invalid()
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
        // Live plan terminals are environment-only, even with versioned store
        // connections. Preserve just this terminal for callbacks and refunds.
        const { account, terminal, code } = planCredentials(plan)
        const pinned = environmentConnections({})
        pinned.revision = c.revision
        pinned.ocean = { enabled: true, environment: 'production', account, terminal, secure_code: code, public_key: '' }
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
    async validateConfig(i) { await pinnedConnections(i) },
    async createSession(i, billing, ip, items, shipping, ocean) {
      const c = await pinnedConnections(i)
      const amount = formatCentsToMajorString(i.amount_cents)
      const storefront = resolveCustomStorefrontUrl(options.storefront)
      if (!storefront) throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Custom storefront URL is unavailable')
      const returnUrl = new URL(sameOriginReturnPath(i.return_path), storefront)
      if (isPaypal(i.payment_provider)) {
        returnUrl.searchParams.delete('cancelled')
        const backUrl = returnUrl.href
        const cancelUrl = new URL(backUrl)
        cancelUrl.searchParams.set('cancelled', '1')
        const delivery = paypalShipping(shipping)
        const order = await client.request({ ...c.paypal, config_revision: String(c.revision) }, '/v2/checkout/orders', 'POST', {
          intent: 'CAPTURE', purchase_units: [{ custom_id: i.intent_no, ...delivery.unit, amount: { value: amount, currency_code: i.currency_code.toUpperCase() } }],
          payment_source: { paypal: { experience_context: { brand_name:'365D4U', shipping_preference:delivery.shipping_preference, user_action: 'PAY_NOW', return_url: backUrl, cancel_url: cancelUrl.href } } },
        }, sha256(i.intent_no).slice(0,32))
        const id = externalId(order.id)
        const details = order.purchase_units?.[0]?.payee?.merchant_id ? order : await client.request(
          { ...c.paypal, config_revision: String(c.revision) }, '/v2/checkout/orders/' + encodeURIComponent(id))
        if (details.id !== id || details.purchase_units?.length !== 1 || details.purchase_units[0].custom_id !== i.intent_no ||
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
      const input = { id: i.intent_no, amount, shipping, items, currency_code: i.currency_code,
        email: i.payment_card_id ? billing.email : i.customer_email, address: billing, ip, method: paymentMethod, storefront, backUrl: returnUrl.href,
        noticeUrl: backend + '/webhooks/oceanpayment' }
      if (plan) {
        const fields = installmentRequest(credentials, input, plan.method, shipping ?? billing, items ?? [
          { type: '1', title: '365D4U Jewelry', sku: i.intent_no, quantity: 1, cents: i.amount_cents, tax: 0 },
        ])
        ocean?.onDispatch?.()
        const { paymentId, approval_url } = await sendTrade(fields, credentials.code, transport)
        return { id: externalId(paymentId), checkout: {
          kind: 'ocean_redirect', mode: 'installment', method: plan.method, sandbox: false, approval_url,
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
        return { id: i.intent_no, checkout: { mode: 'embedded', fields, sandbox, method: cardMethod } satisfies CardOceanSession }
      }
      const fields = oceanHostedSessionFields(credentials, input)
      const action_url = sandbox ? 'https://test-secure.oceanpayment.com/gateway/service/pay' : 'https://secure.oceanpayment.com/gateway/service/pay'
      return { id: i.intent_no, checkout: { mode: 'hosted', action_url, fields, sandbox, method: paymentMethod } }
    },
    async closeTrade(i, trade) {
      const c = await pinnedConnections(i)
      if (!trade || c.ocean.environment !== 'production' || isPaypal(i.payment_provider) ||
          (customPlan(i.payment_provider) && (i.provider_session_id !== trade || i.gateway_session_json?.id !== trade))) invalid()
      return closePendingTrade(oceanCredentials(c,i.payment_provider),i.intent_no,trade,transport)
    },
    async capture(i, { notification, authorizeCapture, returning, observe } = {}) {
      const c = await pinnedConnections(i)
      if (isPaypal(i.payment_provider)) return paypalCapture(i, c, notification, authorizeCapture, returning, observe)
      const credentials = oceanCredentials(c, i.payment_provider)
      const plan = customPlan(i.payment_provider)
      const embedded = embeddedOcean(i)
      if (embedded && (i.provider_session_id !== i.intent_no || i.gateway_session_json?.id !== i.intent_no ||
          i.gateway_session_json.checkout.fields?.order_number !== i.intent_no)) invalid()
      let data: Row
      let capturedAt: string | undefined
      if (notification) {
        data = notification.body
        const nonTransaction = data.notice_type && data.notice_type !== 'transaction'
        const verify = nonTransaction ? verifyNotificationSignature : verifyNotification
        try { verify(data, credentials.account, credentials.terminal, credentials.code) } catch { invalid() }
        if (data.order_number !== i.intent_no) invalid()
        if (nonTransaction) return null
        if (plan) {
          if (!i.provider_session_id) pending()
          try {
            verifyPlanIdentity(plan.method, { method: i.gateway_session_json?.checkout?.method, trade_id: i.provider_session_id }, data)
          } catch { invalid() }
        }
        if (!amountMatches(data.order_amount,data.order_currency,i.amount_cents,i.currency_code)) invalid()
        const state = oceanFinality('notification',data,plan ? {
          session_id:i.intent_no,method:plan.method,trade_id:i.provider_session_id,
        } : undefined)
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
              i.payment_method !== i.payment_provider || c.ocean.environment !== 'production'
              : session.checkout?.mode === 'installment' || i.provider_session_id !== i.intent_no))) invalid()
        const rows = await oceanOrderRequest('check/normal',{order_number:i.intent_no},credentials,
          c.ocean.environment === 'production',transport,timeout,'card-recovery')
        if (!rows.length) { observe({classification:'incomplete_or_empty'}); return null }
        if (signedOceanAbsence(rows,i.currency_code.toUpperCase(),formatCentsToMajorString(i.amount_cents)) &&
            !(plan && i.provider_session_id && rows[0].payment_results==='14')) {
          observe({classification:'signed_no_order'})
          return null
        }
        if (rows.some(row => !amountMatches(row.order_amount,row.order_currency,i.amount_cents,i.currency_code) ||
            (plan && i.provider_session_id && row.payment_id !== i.provider_session_id))) invalid()
        const sales = rows.filter(row => oceanFinality('query',row) === 'captured')
        if (new Set(sales.map(row => row.payment_id)).size > 1) invalid()
        if (!sales.length) {
          const open = rows.filter(row => !['0','15'].includes(row.payment_results) || !['0','1'].includes(row.auth_status))
          if (!open.length) {
            observe({classification:'confirmed_failed_or_closed', closedTrades:rows.map(row=>row.payment_id), declined:rows.every(row => row.payment_results === '0')})
          } else {
            const closable = open.length === 1 && ['-1','14'].includes(open[0].payment_results)
              && open[0].auth_status === '0' && open[0].payment_id && c.ocean.environment === 'production'
            observe({classification:'in_flight_or_authorized',closableTrade:closable ? open[0].payment_id : undefined,
              authorizedTrades:open.filter(row=>row.auth_status!=='0' || row.payment_results==='1').map(row=>row.payment_id),
              authorized:open.some(row => row.auth_status !== '0' || row.payment_results === '1')})
          }
          return null
        }
        data = sales[0]
        if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(data.payment_dateTime))
          capturedAt = data.payment_dateTime.replace(' ','T') + '+08:00'
      } else {
        const sale = await oceanOrderRequest('check/normal', { order_number: i.intent_no }, credentials,
          c.ocean.environment === 'production', transport, timeout, returning || embedded,
          embedded ? { amount: formatCentsToMajorString(i.amount_cents), currency: i.currency_code.toUpperCase() } : undefined)
        if (!sale) return null
        data = sale
        // Only the order query signs the GMT+8 payment_dateTime.
        if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(sale.payment_dateTime))
          capturedAt = sale.payment_dateTime.replace(' ', 'T') + '+08:00'
      }
      if ((i.provider_session_id && i.provider_session_id !== (plan ? data.payment_id : i.intent_no)) || data.order_number !== i.intent_no ||
          !amountMatches(data.order_amount, data.order_currency, i.amount_cents, i.currency_code)) invalid()
      return { provider_payment_id: externalId(data.payment_id), captured_amount_cents: i.amount_cents, captured_at: capturedAt,
        currency_code: i.currency_code, payment_method: plan ? i.payment_provider : i.payment_provider === 'ocean_applepay' ? 'apple_pay' : 'credit_card',
        ...(plan && { installment_metadata: { bnpl_provider: i.payment_provider } }) }
    },
    async refund(i, r) {
      const c = await pinnedConnections(i)
      const amount = formatCentsToMajorString(r.amount_cents)
      const capture = externalId(i.provider_payment_id)
      if (isPaypal(i.payment_provider)) {
        const options = { ...c.paypal, config_revision: String(c.revision) }
        // Outside PayPal's default key-retention window a blind resubmit could refund twice.
        if (r.retry && !r.provider_refund_id && Date.now() - new Date(r.created_at).getTime() >= 6 * 3600000)
          throw new CustomizationError(409, 'REFUND_RECONCILIATION_REQUIRED', 'Reconcile the existing refund with the merchant')
        const capturePath = '/v2/payments/captures/' + encodeURIComponent(capture)
        let result: Row
        try {
          result = r.provider_refund_id
            ? await client.request(options, '/v2/payments/refunds/' + encodeURIComponent(r.provider_refund_id))
            : await client.request(options, capturePath + '/refund', 'POST', {
              amount: { value: amount, currency_code: i.currency_code.toUpperCase() }, invoice_id: r.refund_no, custom_id: i.intent_no,
            }, sha256(r.refund_no).slice(0,32))
        } catch (error) {
          if (error instanceof PayPalRefundDeclined)
            return { id: null, status: 'failed', failure_reason: error.issue }
          throw error
        }
        const id = externalId(result.id)
        if (!amountMatches(result.amount?.value, result.amount?.currency_code, r.amount_cents, i.currency_code)) invalid()
        if (r.provider_refund_id) {
          const parents = Array.isArray(result.links) ? result.links.filter(link => link?.rel === 'up') : []
          if (id !== r.provider_refund_id || result.invoice_id !== r.refund_no ||
              (result.custom_id !== undefined && result.custom_id !== i.intent_no) ||
              !parents.length || !parents.every(link => URL.canParse(link.href) && new URL(link.href).pathname === capturePath)) invalid()
        }
        return { id, status: result.status === 'COMPLETED' ? 'succeeded' : ['FAILED','CANCELLED'].includes(result.status) ? 'failed' : 'pending' }
      }
      const credentials = oceanCredentials(c, i.payment_provider)
      const request = (op: 'applyRefund' | 'queryRefund', fields: Record<string,string>) =>
        oceanOrderRequest(op, fields, credentials, c.ocean.environment === 'production', transport, timeout)
      const query = async (): Promise<GatewayRefund | undefined> => {
        const row = await request('queryRefund', { refund_number: r.refund_no })
        if (row.refund_number !== r.refund_no) invalid()
        if (['04','92','97'].includes(row.refund_check) && !r.provider_refund_id) return undefined
        const id = externalId(row.refund_id)
        if (r.provider_refund_id && id !== r.provider_refund_id) invalid()
        if (!['00','01','02','03'].includes(row.refund_check)) invalid()
        if (row.refund_check === '03') return { id, status: 'failed', failure_reason: 'OCEAN_REFUND_CHECK_03' }
        return { id, status: row.refund_check === '00' ? 'succeeded' : 'pending' }
      }
      if (r.retry || r.provider_refund_id) {
        const found = await query()
        if (found) return found
      }
      const row = await request('applyRefund', { payment_id: capture, refund_number: r.refund_no,
        refund_type: r.amount_cents === i.amount_cents ? '1' : '2', refund_amount: amount, refund_description: r.reason.slice(0,100) })
      if (row.payment_id !== capture || row.refund_number !== r.refund_no) invalid()
      if (row.refund_results === '42') return await query() ?? { id: null, status: 'pending' }
      if (['09','13','18','19','20','25','41','44','45'].includes(row.refund_results)) return { id: null, status: 'failed', failure_reason: 'OCEAN_REFUND_' + row.refund_results }
      if (!['00','02'].includes(row.refund_results)) invalid()
      return { id: externalId(row.refund_id), status: 'pending' }
    },
  }
}
