import type { UnifiedPaymentIntentResponse } from '@d4u/contracts/unified-payment'
import { installmentUrl } from './installments.ts'
import { isAllowedPaypalEndpoint, resolveOceanCheckoutUrl, submitHostedApplePay } from './store-api.ts'
import type { InlineCardControl } from '@/components/checkout/OceanEmbeddedPanel'
export { sanitizeCardFrameMessage } from './checkout-validation.ts'

export type PaymentView = Omit<UnifiedPaymentIntentResponse, 'capability_token' | 'return_token' | 'deposit_card_token'> & { resume_path?: string }
export class PaymentRequestError extends Error {
  readonly code?: string
  readonly status?: number
  constructor(message: string, options?: { code?: string; status?: number }) {
    super(message)
    this.name = 'PaymentRequestError'
    this.code = options?.code
    this.status = options?.status
  }
}
export const failedPayment = 'Your payment was unsuccessful. Check your details and try again or choose another payment method.'
export const unavailable = 'We couldn’t confirm your payment. Please refresh to check its status.'

export function paymentMessage(code?: string) {
  switch (code) {
    case 'PAYMENT_NOT_FOUND': return 'This payment link is invalid or has expired.'
    case 'CART_CHANGED':
    case 'TARGET_AMOUNT_CHANGED': return 'The order has changed. Refresh to review the latest amount before paying.'
    case 'LEGACY_PAYMENT_IN_PROGRESS':
    case 'PAYMENT_IN_PROGRESS': return 'A payment is already being checked. Please refresh to check its status.'
    case 'INVALID_PAYMENT_REQUEST':
    case 'CONTACT_REQUIRED': return 'Please check your email, address and phone number and try again.'
    case 'SESSION_LOCAL_FAILED': return 'We couldn’t start this payment right now. No charge was made—please try again or choose another payment method.'
    case 'PAYMENT_START_REJECTED': return 'This payment could not be started with the details provided. Please check your details and try again, or choose another payment method.'
    case 'CHANNEL_UNAVAILABLE': return 'This payment method isn’t available for your order or billing country. Please choose another payment method.'
    case 'RATE_LIMITED': return 'Too many attempts in a short time. Please wait a moment and try again.'
    case 'PAYMENT_FAILED': return failedPayment
    default: return unavailable
  }
}

export async function paymentRequest<T>(path: string, body?: unknown, key?: string, cart = false): Promise<T> {
  const kind = (body as {target?: {kind?:string}} | undefined)?.target?.kind
  const scope = cart || kind === 'cart' || kind === 'self_serve_deposit' || kind === 'custom_order' ? '/account' : '/pay'
  const response = await fetch(scope + '/api/unified/' + path, {
    method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(48_000),
    headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    if (result.code === 'PAYMENT_DISABLED') window.location.reload()
    throw new PaymentRequestError(paymentMessage(result.code), { code: result.code, status: response.status })
  }
  return result
}

export function paymentReturnParams(input: URLSearchParams) {
  const rt = input.get('rt') ?? input.get('return_token') ?? ''
  const id = input.get('intent_id') ?? input.get('ref') ?? ''
  const order = input.get('token') ?? ''
  if (!/^urt_[\w-]{43}$/.test(rt) && !/^upi_[\w-]{1,150}$/.test(id)) return null
  return {
    version: 1, ...(rt && { return_token: rt }), ...(id && { intent_id: id }),
    ...(order && { provider_order_id: order }), cancelled: input.get('cancelled') === '1',
  }
}

// Non-secret tab marker. A full reload after Back can lose pageshow.persisted.
// Only the matching server-resolved payment is ever confirmed.
export function rememberDeparture(ref: string) {
  try { sessionStorage.setItem('payment_departure', ref) } catch { /* Storage is optional. */ }
}
export function takeDeparture(ref: string) {
  try {
    if (sessionStorage.getItem('payment_departure') !== ref) return false
    sessionStorage.removeItem('payment_departure')
    return true
  } catch { return false }
}

const confirmations = new Map<string, Promise<PaymentView>>()
export function confirmPayment(body: { version: number; intent_id?: string; return_token?: string; cancelled?: boolean }) {
  const key = JSON.stringify(body)
  let request = confirmations.get(key)
  if (!request) {
    request = paymentRequest<PaymentView>('returns/confirm', body).finally(() => confirmations.delete(key))
    confirmations.set(key, request)
  }
  return request
}

export function approved(view?: PaymentView | null) {
  return view?.status === 'awaiting_clearing' &&
    (view.clearing_kind === 'ocean_80000' || view.clearing_kind === 'paypal_pending')
}

// Dispatch only the action validated by the server and only to the pinned processor origin.
export function dispatchPayment(view: PaymentView, card?: InlineCardControl | null, sandbox = false) {
  const action = view.next_action
  if (view.status !== 'awaiting_customer') return
  if (action.type === 'redirect_url') {
    const url = new URL(action.url)
    if (!url.username && !url.password && (view.channel === 'paypal' ? isAllowedPaypalEndpoint(action.url)
      : ['klarna', 'afterpay'].includes(view.channel) && installmentUrl(action.url, sandbox))) {
      rememberDeparture(view.ref)
      window.location.assign(action.url)
      return
    }
  }
  if (action.type === 'ocean_hosted_post' && view.channel === 'applepay_hosted') {
    const hostedSandbox = action.url === resolveOceanCheckoutUrl(true)
    if (action.url === resolveOceanCheckoutUrl(hostedSandbox)) {
      rememberDeparture(view.ref)
      return submitHostedApplePay(action.fields, hostedSandbox)
    }
  }
  if (action.type === 'ocean_embedded' && view.channel === 'ocean_card' &&
      card?.submit(action.fields, action.environment === 'sandbox')) return
  throw new Error(unavailable)
}
