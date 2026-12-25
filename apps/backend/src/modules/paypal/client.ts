import { checkoutInitialization } from './initialization'
import { gatewayFetch, gatewayRead } from '../payment-shared/gateway-budget'
import { isDeepStrictEqual } from 'node:util'

type Credentials = { client_id: string; client_secret: string; environment: string; config_revision?: string }

const refundDeclines = new Set(['REFUND_TIME_LIMIT_EXCEEDED', 'CAPTURE_FULLY_REFUNDED', 'TRANSACTION_REFUSED',
  'REFUND_AMOUNT_EXCEEDED', 'REFUND_NOT_ALLOWED', 'REFUND_FAILED_INSUFFICIENT_FUNDS'])
const captureDeclines = new Set(['INSTRUMENT_DECLINED', 'PAYER_CANNOT_PAY', 'TRANSACTION_REFUSED',
  'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING'])

export class PayPalRequestError extends Error {
  constructor(readonly status: number) { super('PayPal request failed (' + status + ')') }
}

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

export class PayPalRefundDeclined extends Error {
  constructor(readonly issue: string) { super(issue) }
}

export class PayPalCaptureDeclined extends PayPalRequestError {
  constructor(readonly issue='INSTRUMENT_DECLINED') { super(422) }
}

export class PayPalClient {
  private tokens = new Map<string, { value: string; expires: number }>()
  constructor(private transport: typeof fetch = (url, init) => fetch(url, init), private oauthTimeoutMs = 20_000,
    private requestTimeoutMs = 30_000) {}

  async request(options: Credentials, route: string, method = 'GET', body?: unknown, requestId?: string, signal?: AbortSignal) {
    const base = options.environment === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
    const key = [base, options.client_id, options.config_revision ?? 'environment'].join(':')
    const current=checkoutInitialization.getStore()
    const trace=current && requestId && current.session===requestId && method==='POST' && route==='/v2/checkout/orders' ? current : undefined
    let token = this.tokens.get(key)
    if (!token || token.expires <= Date.now()) {
      if (trace) trace.stage='oauth'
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
      if (trace && response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json')
        trace.recordError(await gatewayRead('paypal',response.json()).catch(()=>null))
      if (method === 'GET' && /^\/v2\/checkout\/orders\/[A-Z0-9]{1,20}$/.test(route))
        throw new PayPalOrderRequestError(response.status, await orderErrorName(response))
      if (response.status === 422 && method === 'POST' && route.endsWith('/capture')) {
        const error = await gatewayRead('paypal',response.json()).catch(() => null)
        const decline=Array.isArray(error?.details) && error.details.find(detail=>captureDeclines.has(detail?.issue))
        if (decline) throw new PayPalCaptureDeclined(decline.issue)
      }
      if (response.status >= 400 && response.status < 500 && method === 'POST' && route.endsWith('/refund')) {
        const error = await gatewayRead('paypal',response.json()).catch(() => null)
        const issues = Array.isArray(error?.details) ? error.details.map(d => d?.issue) : []
        const decline = [error?.name, ...issues].find(issue => refundDeclines.has(issue))
        if (decline) throw new PayPalRefundDeclined(decline)
      }
      throw new PayPalRequestError(response.status)
    }
    return response.status === 204 ? {} : gatewayRead('paypal',response.json())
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
