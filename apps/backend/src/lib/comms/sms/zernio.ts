import type { Sms, SmsResult } from './adapters'
import {
  OutboundSmsAdapter,
  httpFailure,
  idempotencyKey,
  messageId,
  optedOut,
  unavailable,
  unconfigured,
} from './outbound'

export class ZernioSmsAdapter extends OutboundSmsAdapter {
  async send(message: Sms): Promise<SmsResult> {
    const config = this.config
    if (!config?.zernio_api_key || !config.zernio_account_id) return unconfigured
    const key = idempotencyKey(message)
    if (!key) return { error: 'invalid_idempotency_key', retryable: false }
    try {
      const { response, data, code } = await this.submit(
        config.zernio_api_base_url.replace(/\/+$/, '') + '/v2/messages',
        config.zernio_api_key,
        key,
        { accountId: config.zernio_account_id, to: message.to, message: message.text },
      )
      if (response.status === 409 && code === 'recipient_opted_out') return optedOut
      if (!response.ok) return httpFailure(response.status)
      const id = messageId(data?.messageId) ?? messageId(data?.id) ?? messageId(data?.message?.id)
      return id ? { messageId: id } : { error: 'submission_unknown', retryable: false }
    } catch {
      return unavailable
    }
  }
}
