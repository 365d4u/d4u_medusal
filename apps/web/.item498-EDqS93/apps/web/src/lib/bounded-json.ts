const DEFAULT_MAX_BOUNDED_RESPONSE_BYTES = 1024 * 1024 // 1 MiB

export class UpstreamTimeoutError extends Error {
  constructor() {
    super('Upstream request timed out.')
    this.name = 'UpstreamTimeoutError'
  }
}

export class UpstreamResponseTooLargeError extends Error {
  constructor() {
    super('Upstream response exceeded byte limit.')
    this.name = 'UpstreamResponseTooLargeError'
  }
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  options: {
    signal?: AbortSignal
    isTimedOut?: () => boolean
  } = {}
): Promise<string> {
  const effectiveMaxBytes =
    Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : DEFAULT_MAX_BOUNDED_RESPONSE_BYTES
  const signal = options.signal
  const isTimedOut = options.isTimedOut ?? (() => false)

  const rawContentLength = response.headers?.get?.('content-length')?.trim()
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength)
    if (Number.isFinite(parsedLength) && parsedLength > effectiveMaxBytes) {
      try {
        void response.body?.cancel().catch(() => {})
      } catch {
        // Ignore cancel errors.
      }
      throw new UpstreamResponseTooLargeError()
    }
  }

  if (isTimedOut() || signal?.aborted) {
    try {
      void response.body?.cancel().catch(() => {})
    } catch {
      // Ignore cancel errors.
    }
    throw new UpstreamTimeoutError()
  }

  let rejectAbort: ((err: unknown) => void) | null = null
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  // Prevent unhandled rejection if reader/text rejects concurrently with abort.
  abortPromise.catch(() => {})

  if (response.body) {
    const reader = response.body.getReader()
    const onAbort = () => {
      rejectAbort?.(new UpstreamTimeoutError())
      void reader.cancel().catch(() => {})
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        if (isTimedOut() || signal?.aborted) {
          throw new UpstreamTimeoutError()
        }
        const { done, value } = signal
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read()
        if (isTimedOut() || signal?.aborted) {
          throw new UpstreamTimeoutError()
        }
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > effectiveMaxBytes) {
          try {
            void reader.cancel().catch(() => {})
          } catch {
            // Ignore cancel errors.
          }
          throw new UpstreamResponseTooLargeError()
        }
        chunks.push(value)
      }
      if (isTimedOut() || signal?.aborted) {
        throw new UpstreamTimeoutError()
      }
    } catch (err) {
      if (isTimedOut() || err instanceof UpstreamTimeoutError) {
        throw new UpstreamTimeoutError()
      }
      throw err
    } finally {
      signal?.removeEventListener('abort', onAbort)
      try {
        reader.releaseLock()
      } catch {
        // Ignore if reader already released.
      }
    }

    if (totalBytes === 0) {
      return ''
    }
    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(combined)
  }

  const onAbort = () => {
    rejectAbort?.(new UpstreamTimeoutError())
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const text = signal
      ? await Promise.race([response.text(), abortPromise])
      : await response.text()
    if (new TextEncoder().encode(text).byteLength > effectiveMaxBytes) {
      throw new UpstreamResponseTooLargeError()
    }
    return text
  } catch (err) {
    if (isTimedOut() || err instanceof UpstreamTimeoutError) {
      throw new UpstreamTimeoutError()
    }
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Streaming byte-counted JSON reader that aborts & cancels immediately if the
 * upstream response exceeds `maxBytes` (even when `Content-Length` is omitted).
 * Throws `UpstreamResponseTooLargeError` or `UpstreamTimeoutError` on limit breach.
 * Returns `null` for empty or malformed JSON bodies.
 */
export async function readBoundedJson<T = unknown>(
  response: Response,
  maxBytes: number,
  options: {
    signal?: AbortSignal
    isTimedOut?: () => boolean
  } = {}
): Promise<T | null> {
  const rawText = await readBoundedText(response, maxBytes, options)
  if (!rawText) return null
  try {
    return JSON.parse(rawText) as T
  } catch {
    return null
  }
}
