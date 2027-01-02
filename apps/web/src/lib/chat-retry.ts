import { StoreApiError } from './store-api.ts'

const attemptLimitMs = 14_000
const totalLimitMs = 26_000
const backoff = [400, 1200]

export class ChatReadError extends StoreApiError {
  readonly reference: string
  readonly transient: boolean

  constructor(error: StoreApiError, reference: string, transient: boolean) {
    super(error.status, error.code, 'Could not load chats', undefined, error.retryAfterSeconds)
    this.reference = reference
    this.transient = transient
  }
}

// Older WebViews implement AbortController without AbortSignal.throwIfAborted.
function checkAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException('Chat read cancelled', 'AbortError')
}

function waitForRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    checkAborted(signal)
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

// Retry only the read. Each attempt goes through the normal session and ownership checks.
export async function readChatWithRetry<T>(
  signal: AbortSignal,
  read: (signal: AbortSignal, headers: Record<string, string>) => Promise<T>,
  onRetry?: (retry: number) => void
): Promise<T> {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')
  const start = Date.now()
  for (let index = 0; ; index++) {
    checkAborted(signal)
    const remaining = totalLimitMs - (Date.now() - start)
    // A suspended tab may resume long after the scheduled backoff.
    if (remaining <= 0) throw new ChatReadError(new StoreApiError(0, 'TIMEOUT', ''), id, true)
    const request = new AbortController()
    const cancel = () => request.abort()
    signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(cancel, Math.min(attemptLimitMs, remaining))
    let delay: number
    try {
      // Some embedded browsers ignore abort while consuming a stalled response body.
      return await new Promise<T>((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        read(request.signal, { 'x-chat-request-id': id, 'x-chat-attempt': String(index + 1) })
          .then(resolve, reject)
      })
    } catch (err) {
      checkAborted(signal)
      const timeout = request.signal.aborted
      const error = err instanceof StoreApiError ? err : new StoreApiError(0, timeout ? 'TIMEOUT' : 'NETWORK', '')
      const transient = timeout || err instanceof TypeError ||
        (!['CHAT_RETRY_LATER', 'BFF_CONFIG_UNAVAILABLE'].includes(error.code) &&
          [408, 429, 500, 502, 503, 504].includes(error.status))
      delay = Math.max((backoff[index] ?? 0) + Math.floor(Math.random() * 200), (error.retryAfterSeconds ?? 0) * 1000)
      const retry = transient && index < backoff.length && (error.status !== 429 || error.retryAfterSeconds !== undefined)
        && Date.now() - start + delay + 1000 < totalLimitMs
      if (transient || error.status >= 500) console.warn('chat_read', {
        request_id: id, attempt: index + 1, status: error.status, elapsed_ms: Date.now() - start,
        step: timeout ? 'browser_timeout' : error.status === 0 ? 'network' : 'response', retry,
      })
      if (!retry) throw new ChatReadError(error, id, transient)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    onRetry?.(index + 1)
    await waitForRetry(delay, signal)
  }
}
