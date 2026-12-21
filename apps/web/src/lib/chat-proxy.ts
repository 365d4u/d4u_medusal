import { randomUUID } from 'node:crypto'
import { executeAuthenticatedMedusa, type ProxyAuthenticatedOptions } from './bff-auth.ts'

// Only log the public operation and bounded diagnostic values. The URL contains private keys.
export async function chatProxy(request: Request, options: ProxyAuthenticatedOptions) {
  const rawId = request.headers.get('x-chat-request-id') ?? ''
  const id = /^[a-f0-9]{16}$/.test(rawId) ? rawId : randomUUID().replaceAll('-', '').slice(0, 16)
  const attempt = request.headers.get('x-chat-attempt') ?? ''
  const count = /^[123]$/.test(attempt) ? Number(attempt) : 1
  const start = Date.now()
  const operation = options.streamMedia ? 'media' : 'history'
  const result = await executeAuthenticatedMedusa(request, {
    ...options,
    extraUpstreamHeaders: {
      ...options.extraUpstreamHeaders,
      'x-chat-request-id': id,
      'x-chat-attempt': String(count),
    },
  })
  if (!options.streamMedia && result.status < 400 &&
      (result.status !== 200 || !Array.isArray(result.body.threads) || !Array.isArray(result.body.messages))) {
    result.status = 502
    result.body = { code: 'INVALID_UPSTREAM_RESPONSE' }
  }
  if (result.status >= 400 || count > 1) {
    const code = result.body.code
    const step = result.status < 400 ? 'recovered'
      : result.status === 401 || result.status === 403 ? 'authentication'
      : code === 'BFF_CONFIG_UNAVAILABLE' ? 'proxy_configuration'
      : code === 'UPSTREAM_TIMEOUT' ? 'proxy_timeout'
      : code === 'INVALID_UPSTREAM_RESPONSE' ? 'proxy_response'
      : code === 'ACCOUNT_UNAVAILABLE' && result.status === 503 ? 'proxy_connection' : 'upstream_response'
    const log = result.status >= 400 ? console.warn : console.info
    log(JSON.stringify({ event: 'chat_proxy', request_id: id, operation, attempt: count,
      status: result.status, step, elapsed_ms: Date.now() - start }))
  }
  return result
}
