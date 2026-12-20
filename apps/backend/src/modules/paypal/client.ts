type Credentials = { client_id: string; client_secret: string; environment: string; config_revision?: string }

const refundDeclines = new Set(['REFUND_TIME_LIMIT_EXCEEDED', 'CAPTURE_FULLY_REFUNDED', 'TRANSACTION_REFUSED',
  'REFUND_AMOUNT_EXCEEDED', 'REFUND_NOT_ALLOWED', 'REFUND_FAILED_INSUFFICIENT_FUNDS'])
const captureDeclines = new Set(['INSTRUMENT_DECLINED', 'PAYER_CANNOT_PAY', 'TRANSACTION_REFUSED',
  'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING'])

export class PayPalRequestError extends Error {
  constructor(readonly status: number) { super('PayPal request failed (' + status + ')') }
}

export class PayPalRefundDeclined extends Error {
  constructor(readonly issue: string) { super(issue) }
}

export class PayPalCaptureDeclined extends PayPalRequestError {
  constructor() { super(422) }
}

export class PayPalClient {
  private tokens = new Map<string, { value: string; expires: number }>()
  constructor(private transport: typeof fetch = (url, init) => fetch(url, init), private oauthTimeoutMs = 20_000,
    private requestTimeoutMs = 30_000) {}

  async request(options: Credentials, route: string, method = 'GET', body?: unknown, requestId?: string) {
    const base = options.environment === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
    const key = [base, options.client_id, options.config_revision ?? 'environment'].join(':')
    let token = this.tokens.get(key)
    if (!token || token.expires <= Date.now()) {
      const response = await this.transport(base + '/v1/oauth2/token', { method: 'POST', redirect: 'error',
        headers: { Authorization: 'Basic ' + Buffer.from(options.client_id + ':' + options.client_secret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(this.oauthTimeoutMs) })
      if (!response.ok) throw new Error('PayPal authentication failed')
      const result = await response.json()
      if (typeof result.access_token !== 'string' || !result.access_token) throw new Error('PayPal authentication failed')
      token = { value: result.access_token, expires: Date.now() + (Number(result.expires_in) - 60) * 1000 }
      for (const [id, saved] of this.tokens) if (saved.expires <= Date.now()) this.tokens.delete(id)
      this.tokens.set(key, token)
    }
    const response = await this.transport(base + route, { method, redirect: 'error', headers: {
      Authorization: 'Bearer ' + token.value, 'Content-Type': 'application/json', Prefer: 'return=representation',
      ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.requestTimeoutMs) })
    if (!response.ok) {
      if (response.status === 422 && method === 'POST' && route.endsWith('/capture')) {
        const error = await response.json().catch(() => null)
        if (Array.isArray(error?.details) && error.details.some(detail => captureDeclines.has(detail?.issue)))
          throw new PayPalCaptureDeclined()
      }
      if (response.status >= 400 && response.status < 500 && method === 'POST' && route.endsWith('/refund')) {
        const error = await response.json().catch(() => null)
        const issues = Array.isArray(error?.details) ? error.details.map(d => d?.issue) : []
        const decline = [error?.name, ...issues].find(issue => refundDeclines.has(issue))
        if (decline) throw new PayPalRefundDeclined(decline)
      }
      throw new PayPalRequestError(response.status)
    }
    return response.status === 204 ? {} : response.json()
  }
}

export function webhookVerification(webhook_id: string, headers: Record<string, unknown>, event: unknown) {
  return { auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'],
    transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id, webhook_event: event }
}
