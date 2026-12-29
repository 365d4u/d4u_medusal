import { createHash } from 'node:crypto'
import type { Sms, SmsResult, SmsRuntime } from './adapters'
import {
  OutboundSmsAdapter,
  httpFailure,
  idempotencyKey,
  messageId,
  optedOut,
  unavailable,
  unconfigured,
} from './outbound'
import { resolveSmsRoute } from './routing'

type Token = { token: string; refreshAt: number }
type TokenFailure = { error: string; retryable: boolean }
// There is one sms_channel. A credential or endpoint change replaces its cached token.
let cache: { key: string; refreshAt?: number; pending: Promise<Token | TokenFailure> } | undefined

async function issueToken(
  request: typeof fetch,
  url: string,
  client_id: string,
  client_secret: string,
  resource: string,
) {
  const start = Date.now()
  const res = await request(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id,
      client_secret,
      resource,
      scope: 'message:send message:read',
    }),
  })
  if (!res.ok) return httpFailure(res.status)
  const body = await res.json()
  if (typeof body?.access_token !== 'string' || !body.access_token) return unconfigured
  const ttl = Number(body.expires_in)
  return {
    token: body.access_token as string,
    refreshAt: Number.isFinite(ttl) ? start + (ttl - 60) * 1000 : 0,
  }
}

async function authorize(config: SmsRuntime, request: typeof fetch, resource: string): Promise<Token | TokenFailure> {
  const { crm_token_url: url, crm_client_id: id, crm_client_secret: secret, crm_bearer_token: token } = config
  if (!url) return token ? { token, refreshAt: 0 } : unconfigured
  if (!id || !secret) return unconfigured
  const key = createHash('sha256')
    .update(JSON.stringify([resource, url, id, secret]))
    .digest('hex')
  if (cache?.key === key && (cache.refreshAt === undefined || cache.refreshAt > Date.now()))
    return cache.pending
  const pending = issueToken(request, url, id, secret, resource)
  cache = { key, pending }
  try {
    const result = await pending
    if ('token' in result && result.refreshAt > Date.now()) {
      if (cache?.pending === pending) cache.refreshAt = result.refreshAt
    } else if (cache?.pending === pending) cache = undefined
    return result
  } catch (error) {
    if (cache?.pending === pending) cache = undefined
    throw error
  }
}

export class CrmGatewaySmsAdapter extends OutboundSmsAdapter {
  async send(message: Sms): Promise<SmsResult> {
    const config = this.config
    if (!config?.crm_api_base_url || !message.templateKey) return unconfigured
    const key = idempotencyKey(message)
    if (!key) return { error: 'invalid_idempotency_key', retryable: false }
    const route = message.route ?? resolveSmsRoute(message.templateKey, config)[0]
    try {
      const resource = config.crm_api_base_url.replace(/\/+$/, '') + '/open-api'
      const auth = await authorize(config, this.request, resource)
      if ('error' in auth) return auth
      const { response, data, code } = await this.submit(
        resource + '/v1/sms/messages',
        auth.token,
        key,
        {
          toPhone: message.to,
          ...route,
          body: message.text,
          purpose: 'automated',
          orderNo: message.orderNo,
          notificationType: message.templateKey,
        },
      )
      const status = response.status
      if (code.includes('OUTBOUND_RECIPIENT_OPTED_OUT')) return optedOut
      if (status === 409)
        return code === 'SEND_TARGET_AMBIGUOUS' ? { error: code, retryable: true } : optedOut
      if (status === 401 && config.crm_token_url) cache = undefined
      if (status === 400 && /^[A-Z][A-Z0-9_]{1,99}$/.test(code)) return { error: code, retryable: false }
      if (status !== 200 && status !== 202) return httpFailure(status)
      const sendCommandId = messageId(data?.sendCommandId)
      const id = messageId(data?.messageId) ?? sendCommandId
      return id ? { messageId: id, sendCommandId } : { error: 'submission_unknown', retryable: false }
    } catch {
      return unavailable
    }
  }
}
