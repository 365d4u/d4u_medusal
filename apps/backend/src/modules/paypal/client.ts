type Credentials = { client_id: string; client_secret: string; environment: string; config_revision?: string }

export class PayPalClient {
  private tokens = new Map<string, { value: string; expires: number }>()
  constructor(private transport: typeof fetch = (url, init) => fetch(url, init), private timeout = 8000) {}

  async request(options: Credentials, route: string, method = 'GET', body?: unknown, requestId?: string) {
    const base = options.environment === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'
    const key = [base, options.client_id, options.config_revision ?? 'environment'].join(':')
    let token = this.tokens.get(key)
    if (!token || token.expires <= Date.now()) {
      const response = await this.transport(base + '/v1/oauth2/token', { method: 'POST', redirect: 'error',
        headers: { Authorization: 'Basic ' + Buffer.from(options.client_id + ':' + options.client_secret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(this.timeout) })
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
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeout) })
    if (!response.ok) throw new Error('PayPal request failed (' + response.status + ')')
    return response.status === 204 ? {} : response.json()
  }
}

export function webhookVerification(webhook_id: string, headers: Record<string, unknown>, event: unknown) {
  return { auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'],
    transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id, webhook_event: event }
}
