import { denyAutomaticRefund } from '../payment-shared/refund-guard'
import type { StartTrace } from '../payment-shared/start-trace'
import { checkoutInitialization } from './initialization'
import { gatewayFetch, gatewayRead } from '../payment-shared/gateway-budget'
import { isDeepStrictEqual } from 'node:util'

type Credentials = { client_id: string; client_secret: string; environment: string; config_revision?: string }

const captureDeclines = new Set(['INSTRUMENT_DECLINED', 'PAYER_CANNOT_PAY', 'TRANSACTION_REFUSED',
  'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING'])

export class PayPalRequestError extends Error {
  constructor(readonly status: number) { super('PayPal request failed (' + status + ')') }
}

export class PayPalDuplicateInvoice extends PayPalRequestError {}

export class PayPalAuthenticationError extends Error {
  constructor(readonly status: number) { super('PayPal authentication failed') }
}

// Only a GET of an individual checkout order can produce this error. Never
// propagate arbitrary gateway text, details, request headers or response bodies.
export class PayPalOrderRequestError extends PayPalRequestError {
  constructor(status: number, readonly gatewayErrorName: string | null) { super(status) }
}

async function orderErrorName(response: Response) {
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null
  const body = await gatewayRead('paypal',response.json()).catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body) || 'status' in body || 'purchase_units' in body || 'error' in body) return null
  if ('name' in body && 'code' in body && body.name !== body.code) return null
  const name = body.name ?? body.code
  if (name === 'RESOURCE_NOT_FOUND' && 'details' in body &&
      (!Array.isArray(body.details) || body.details.some(detail => detail?.issue !== 'INVALID_RESOURCE_ID'))) return null
  return ['RESOURCE_NOT_FOUND', 'AUTHENTICATION_FAILURE', 'NOT_AUTHORIZED', 'INTERNAL_SERVER_ERROR',
    'INVALID_REQUEST', 'UNPROCESSABLE_ENTITY', 'RATE_LIMIT_REACHED'].includes(name) ? name : null
}

export class PayPalCaptureDeclined extends PayPalRequestError {
  constructor(readonly issue='INSTRUMENT_DECLINED') { super(422) }
}

export class PayPalClient {
  private tokens = new Map<string, { value: string; expires: number }>()
  constructor(private transport: typeof fetch = (url, init) => fetch(url, init), private oauthTimeoutMs = 20_000,
    private requestTimeoutMs = 30_000) {}

  async request(options: Credentials, route: string, method = 'GET', body?: unknown, requestId?: string, signal?: AbortSignal, startTrace?: StartTrace) {
    // Fail closed before OAuth, including for encoded or noncanonical write paths.
    // Read-only refund lookups remain available for reconciliation.
    if (method.toUpperCase() !== 'GET' && !(method === 'POST' && (
      route === '/v2/checkout/orders' || route === '/v1/notifications/verify-webhook-signature' ||
      /^\/v2\/checkout\/orders\/[A-Za-z0-9_-]+\/capture$/.test(route)
    ))) denyAutomaticRefund()
    if (/\/refund(?:[/?#]|$)/i.test(route)) denyAutomaticRefund()
    const base = options.environment === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
    const key = [base, options.client_id, options.config_revision ?? 'environment'].join(':')
    const current=checkoutInitialization.getStore()
    const orderCreate = method==='POST' && route==='/v2/checkout/orders'
    const trace=current && requestId && current.session===requestId && orderCreate ? current : undefined
    let token = this.tokens.get(key)
    if (!token || token.expires <= Date.now()) {
      if (trace) trace.stage='oauth'
      if (startTrace && orderCreate) startTrace.stage='paypal_oauth'
      const response = await gatewayFetch('paypal',this.transport,base + '/v1/oauth2/token', { method: 'POST', redirect: 'error',
        headers: { Authorization: 'Basic ' + Buffer.from(options.client_id + ':' + options.client_secret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: signal ?? AbortSignal.timeout(this.oauthTimeoutMs) })
      if (trace) trace.status=response.status
      if (!response.ok) throw new PayPalAuthenticationError(response.status)
      const result = await gatewayRead('paypal',response.json())
      if (typeof result.access_token !== 'string' || !result.access_token) throw new PayPalAuthenticationError(response.status)
      token = { value: result.access_token, expires: Date.now() + (Number(result.expires_in) - 60) * 1000 }
      for (const [id, saved] of this.tokens) if (saved.expires <= Date.now()) this.tokens.delete(id)
      this.tokens.set(key, token)
    }
    // The shared request deadline may expire before the transport runs.
    if (trace) { trace.stage='prepare_order'; trace.status=undefined }
    if (startTrace && orderCreate) startTrace.stage='paypal_create'
    const transport: typeof fetch = trace ? (url,init)=>{
      trace.stage='create_order'
      return this.transport(url,init)
    } : this.transport
    const response = await gatewayFetch('paypal',transport,base + route, { method, redirect: 'error', headers: {
      Authorization: 'Bearer ' + token.value, 'Content-Type': 'application/json', Prefer: 'return=representation',
      ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) },
      body: body === undefined ? undefined : body instanceof RawVerification ? body.json : JSON.stringify(body), signal: signal ?? AbortSignal.timeout(this.requestTimeoutMs) })
    if (trace) trace.status=response.status
    if (!response.ok) {
      const checkout = method === 'POST' && (route === '/v2/checkout/orders' || route.endsWith('/capture'))
      const error = checkout && (trace || [400,422].includes(response.status))
        ? await gatewayRead('paypal',response.json()).catch(()=>null) : null
      if (trace && response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json')
        trace.recordError(error)
      if ([400,422].includes(response.status) && (error?.name==='DUPLICATE_INVOICE_ID' ||
          (Array.isArray(error?.details) && error.details.some(d=>d?.issue==='DUPLICATE_INVOICE_ID'))))
        throw new PayPalDuplicateInvoice(response.status)
      if (method === 'GET' && /^\/v2\/checkout\/orders\/[A-Z0-9]{1,20}$/.test(route))
        throw new PayPalOrderRequestError(response.status, await orderErrorName(response))
      if (response.status === 422 && method === 'POST' && route.endsWith('/capture')) {
        const decline=Array.isArray(error?.details) && error.details.find(detail=>captureDeclines.has(detail?.issue))
        if (decline) throw new PayPalCaptureDeclined(decline.issue)
      }
      throw new PayPalRequestError(response.status)
    }
    return response.status === 204 ? {} : gatewayRead('paypal',response.json())
  }
}

// Only an authenticated order lookup can release a legacy checkout. A
// generic 404, an approval or even one contradictory payment stays fenced.
export async function unpaidPayPalOrder(client: PayPalClient, config: Credentials, id: string,
  matches: (unit: any) => boolean) {
  if (typeof id !== 'string' || !/^[A-Z0-9]{1,20}$/.test(id) || !config.client_id || !config.client_secret ||
      !['sandbox','production'].includes(config.environment)) return false
  try {
    const order = await client.request(config, '/v2/checkout/orders/' + id)
    const unit = order?.purchase_units?.[0]
    if (order?.id !== id || !['CREATED','PAYER_ACTION_REQUIRED','VOIDED'].includes(order.status) ||
        !Array.isArray(order.purchase_units) || order.purchase_units.length !== 1 || !unit || !matches(unit)) return false
    const payments = unit.payments
    return payments === undefined || !!(payments && typeof payments === 'object' && !Array.isArray(payments) &&
      Object.values(payments).every(v => Array.isArray(v) && !v.length))
  } catch (error) {
    return error instanceof PayPalOrderRequestError && error.status === 404 && error.gatewayErrorName === 'RESOURCE_NOT_FOUND'
  }
}

class RawVerification { constructor(readonly json: string) {} }

export function webhookVerification(webhook_id: string, headers: Record<string, unknown>, event: unknown, raw?: string | Buffer) {
  const fields = { auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'],
    transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id }
  const json = raw?.toString()
  if (!json) return {...fields,webhook_event:event}
  // Verify and consume the same event, preserving whitespace and number spelling.
  if (!isDeepStrictEqual(JSON.parse(json),event)) throw new Error('PayPal webhook body mismatch')
  return new RawVerification(JSON.stringify(fields).slice(0,-1)+',"webhook_event":'+json+'}')

}
