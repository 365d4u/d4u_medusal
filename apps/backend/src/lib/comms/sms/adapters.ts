import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { E164, type SmsProviderMode } from '../../../shared/contracts/comms'
import { CrmGatewaySmsAdapter } from './crm-gateway'
import { ZernioSmsAdapter } from './zernio'
import type { SmsRoute } from './routing'
import type { smsRuntime } from '../store'

export type SmsRuntime = Awaited<ReturnType<typeof smsRuntime>>
export type Sms = {
  id: string
  to: string
  text: string
  templateKey?: string
  orderNo?: string
  route?: SmsRoute
  fallback?: boolean
}
export type WebhookEvent =
  | { kind: 'stop' | 'help'; phone: string }
  | { kind: 'delivery'; id: string; status: 'sent' | 'delivered' | 'failed' }
  | { kind: 'ignored' }
export type SmsResult = { messageId: string; sendCommandId?: string } | { error: string; retryable: boolean }
export interface SmsProviderAdapter {
  send(message: Sms): Promise<SmsResult>
  verifyWebhook(raw: Buffer, timestamp: string, signature: string): boolean
  parseWebhook(raw: Buffer): WebhookEvent
}
class Unconfigured implements SmsProviderAdapter {
  async send(_message: Sms): Promise<SmsResult> {
    return { error: 'provider_not_configured', retryable: false }
  }
  verifyWebhook(_raw: Buffer, _timestamp: string, _signature: string) {
    return false
  }
  parseWebhook(_raw: Buffer): WebhookEvent {
    return { kind: 'ignored' }
  }
}
export { CrmGatewaySmsAdapter, ZernioSmsAdapter }
export class DryRunSmsAdapter extends Unconfigured {
  override async send(message: Sms) {
    return { messageId: 'dry_run_' + createHash('sha256').update(message.id).digest('hex').slice(0, 32) }
  }
}
const webhook = z.object({
  data: z.object({
    event_type: z.string(),
    payload: z.object({
      id: z.string().min(1),
      text: z.string().nullish(),
      from: z.object({ phone_number: z.string() }).optional(),
      to: z.array(z.object({ status: z.string().optional() })).optional(),
    }),
  }),
})
export class TelnyxSmsAdapter implements SmsProviderAdapter {
  constructor(
    private config: SmsRuntime,
    private request: typeof fetch = fetch,
  ) {}
  async send({ to, text }: Sms): Promise<SmsResult> {
    const { api_key, from_number, messaging_profile_id } = this.config
    if (!api_key || (!from_number && !messaging_profile_id))
      return { error: 'provider_not_configured', retryable: false }
    try {
      const response = await this.request('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + api_key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to,
          text,
          from: from_number ?? undefined,
          messaging_profile_id: messaging_profile_id ?? undefined,
        }),
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      })
      if (response.status >= 500) return { error: 'provider_unavailable', retryable: true }
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        if (String(body?.errors?.[0]?.code) === '40300') return { error: 'carrier_opt_out', retryable: false }
        return { error: 'provider_http_' + response.status, retryable: false }
      }
      if (typeof body?.data?.id === 'string' && body.data.id) return { messageId: body.data.id }
    } catch {
      // An unconfirmed submission may have succeeded. Do not blindly send twice.
    }
    return { error: 'submission_unknown', retryable: false }
  }
  verifyWebhook(raw: Buffer, timestamp: string, signature: string) {
    const encoded = this.config.webhook_secret // Telnyx portal Ed25519 verification public key
    if (!encoded || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
      return false
    try {
      const key = Buffer.from(encoded, 'base64'),
        sig = Buffer.from(signature, 'base64')
      if (key.length !== 32 || sig.length !== 64 || sig.toString('base64') !== signature) return false
      const publicKey = createPublicKey({
        key: { kty: 'OKP', crv: 'Ed25519', x: key.toString('base64url') },
        format: 'jwk',
      })
      return verify(null, Buffer.concat([Buffer.from(timestamp + '|'), raw]), publicKey, sig)
    } catch {
      return false
    }
  }
  parseWebhook(raw: Buffer): WebhookEvent {
    const {
      data: { event_type, payload },
    } = webhook.parse(JSON.parse(raw.toString('utf8')))
    if (event_type === 'message.received') {
      const command = payload.text?.trim().toUpperCase() ?? ''
      const phone = E164.safeParse(payload.from?.phone_number)
      if (phone.success && ['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'STOPALL'].includes(command))
        return { kind: 'stop', phone: phone.data }
      if (phone.success && command === 'HELP') return { kind: 'help', phone: phone.data }
    }
    if (event_type === 'message.sent') return { kind: 'delivery', id: payload.id, status: 'sent' }
    const status =
      event_type === 'message.finalized' ? payload.to?.[0]?.status : event_type.replace(/^message\./, '')
    if (status === 'delivered') return { kind: 'delivery', id: payload.id, status: 'delivered' }
    if (status === 'delivery_failed' || status === 'sending_failed')
      return { kind: 'delivery', id: payload.id, status: 'failed' }
    return { kind: 'ignored' }
  }
}
export function adapter(mode: SmsProviderMode, config: SmsRuntime): SmsProviderAdapter {
  switch (mode) {
    case 'dry_run':
      return new DryRunSmsAdapter()
    case 'telnyx':
      return new TelnyxSmsAdapter(config)
    case 'crm_gateway':
      return new CrmGatewaySmsAdapter(config)
    case 'zernio':
      return new ZernioSmsAdapter(config)
    default:
      return new Unconfigured()
  }
}
