import { randomUUID } from 'node:crypto'
import { isChatAccountLabel, type ChatHistoryPage } from '../../../../packages/contracts/src/customer-tools.ts'
import { executeAuthenticatedMedusa, type ProxyAuthenticatedOptions } from './bff-auth.ts'

type ChatChannel = ChatHistoryPage['threads'][number]['channel']
const channels = new Set<ChatChannel>(['instagram','whatsapp','imessage','facebook','email','apple_messages'])

// Customer and staff preview share the same public thread fields. Keep the
// business directory, account IDs and arbitrary avatar URLs out of the browser.
export function publicChatThreads(input: unknown): ChatHistoryPage['threads'] | null {
  if (!Array.isArray(input)) return null
  const threads: ChatHistoryPage['threads'] = []
  for (const row of input) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    const { key, channel, instagram_handle, account_label, last_at } = row
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key) ||
        !channels.has(channel) || typeof last_at !== 'string' || !Number.isFinite(Date.parse(last_at))) return null
    threads.push({
      key, channel, last_at,
      instagram_handle: channel === 'instagram' && typeof instagram_handle === 'string' &&
        /^[a-zA-Z0-9._]{1,30}$/.test(instagram_handle) ? instagram_handle : null,
      ...(isChatAccountLabel(channel, account_label) && { account_label }),
    })
  }
  return threads
}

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
  if (!options.streamMedia && result.status < 400) {
    const threads = publicChatThreads(result.body.threads)
    if (result.status !== 200 || !threads || !Array.isArray(result.body.messages)) {
      result.status = 502
      result.body = { code: 'INVALID_UPSTREAM_RESPONSE' }
    } else {
      result.body.threads = threads
    }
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
