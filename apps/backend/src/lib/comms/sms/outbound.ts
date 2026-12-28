import type { Sms, SmsProviderAdapter, SmsResult, SmsRuntime, WebhookEvent } from './adapters'

// CRM has a dedicated signed event endpoint. Direct Zernio has no inbound handler here.
export abstract class OutboundSmsAdapter implements SmsProviderAdapter {
  constructor(
    protected config?: SmsRuntime,
    protected request: typeof fetch = fetch,
  ) {}
  abstract send(message: Sms): Promise<SmsResult>
  verifyWebhook() {
    return false
  }
  parseWebhook(): WebhookEvent {
    return { kind: 'ignored' }
  }

  protected async submit(url: string, token: string, key: string, body: object) {
    const response = await this.request(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    })
    const json = await response.json().catch(() => null)
    const code = json?.error?.code ?? json?.code ?? json?.errorCode ?? json?.errors?.[0]?.code ?? json?.error
    return { response, data: json?.data ?? json, code: typeof code === 'string' ? code : '' }
  }
}
export function idempotencyKey(message: Sms) {
  const key = 'medusa_comms:' + message.id + (message.fallback ? ':fb1' : '')
  return /^[A-Za-z0-9._:-]{16,200}$/.test(key) ? key : null
}
export const unconfigured = { error: 'provider_not_configured', retryable: false }
export const optedOut = { error: 'carrier_opt_out', retryable: false }
export const unavailable = { error: 'provider_unavailable', retryable: true }
export function httpFailure(status: number) {
  return status === 429 || status >= 500
    ? unavailable
    : { error: 'provider_http_' + status, retryable: false }
}
export function messageId(value: unknown) {
  return typeof value === 'string' && value.length && value.length <= 256 ? value : undefined
}
