import { BlockList, isIP } from 'node:net'
import {
  SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ERRORS,
  SMS_CONSENT_FIELDS,
  type SmsConsentSubmissionResponse,
} from '../../../../packages/contracts/src/sms-consent.ts'
import {
  buildForwardedClientHeaders,
  jsonBffResponse,
  readBoundedText,
  resolveBffUpstreamConfig,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import { extractClientIpAddress } from './invoice-bff.ts'

export const MAX_SMS_CONSENT_BODY_BYTES = 8 * 1024 // 8192 bytes UTF-8
export const MAX_SMS_CONSENT_UPSTREAM_RESPONSE_BYTES = 32 * 1024
export const SMS_CONSENT_UPSTREAM_PATH = '/store/sms-consent'

const PAYLOAD_TOO_LARGE_MESSAGE = 'Request body exceeds 8 KiB limit.'
const SUBMISSION_UNAVAILABLE_MESSAGE =
  'Unable to save your submission. Please try again.'

const ALLOWED_SMS_CONSENT_FIELD_SET: ReadonlySet<string> = new Set(
  SMS_CONSENT_FIELDS
)

const KNOWN_UPSTREAM_400_CODES: ReadonlySet<string> = new Set([
  'INVALID_BODY',
  'MISSING_REQUIRED_FIELDS',
  'INVALID_PHONE',
  'INVALID_EMAIL',
  'TERMS_REQUIRED',
])

const LOOPBACK_ADDRESSES = new BlockList()
LOOPBACK_ADDRESSES.addSubnet('127.0.0.0', 8)
LOOPBACK_ADDRESSES.addAddress('0.0.0.0')
LOOPBACK_ADDRESSES.addAddress('::', 'ipv6')
LOOPBACK_ADDRESSES.addAddress('::1', 'ipv6')

function normalizeIpHop(raw: string): string | null {
  let candidate = raw.trim()
  if (!candidate || candidate.length > 64 || /\s/.test(candidate)) {
    return null
  }
  const bracketed = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(candidate)
  const endpoint = bracketed ?? /^([\d.]+):(\d{1,5})$/.exec(candidate)
  if (endpoint) {
    const [, address, port] = endpoint
    if (
      (port && Number(port) > 65535) ||
      isIP(address) !== (bracketed ? 6 : 4)
    ) {
      return null
    }
    candidate = address
  }
  if (candidate.includes('%')) return null
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const mapped = candidate.slice('::ffff:'.length)
    if (isIP(mapped) === 4) {
      return mapped
    }
  }
  return isIP(candidate) !== 0 ? candidate : null
}

function isLoopbackIp(ip: string): boolean {
  const family = isIP(ip)
  if (family === 0) return false
  return LOOPBACK_ADDRESSES.check(ip, family === 6 ? 'ipv6' : 'ipv4')
}

/**
 * Returns true when an incoming `X-Forwarded-For` header consists solely of
 * loopback/unspecified hops (e.g. `127.0.0.1`, `::1`, `::ffff:127.0.0.1`
 * synthesized by Next.js on local loopback connections). Real multi-hop chains
 * with any non-loopback or unparseable hop return false so upstream `accountIp`
 * performs authoritative right-to-left proxy evaluation.
 */
function isLoopbackOnlyForwardedFor(rawXff: string): boolean {
  const hops = rawXff
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean)
  if (hops.length === 0) return true
  return hops.every((hop) => {
    const normalized = normalizeIpHop(hop)
    return normalized !== null && isLoopbackIp(normalized)
  })
}

function payloadTooLargeResponse(): Response {
  return jsonBffResponse(
    {
      code: 'PAYLOAD_TOO_LARGE',
      message: PAYLOAD_TOO_LARGE_MESSAGE,
    },
    { status: 413 }
  )
}

function invalidBodyResponse(): Response {
  return jsonBffResponse(
    {
      code: 'INVALID_BODY',
      message: SMS_CONSENT_ERRORS.INVALID_BODY,
    },
    { status: 400 }
  )
}

function submissionUnavailableResponse(): Response {
  return jsonBffResponse(
    {
      code: 'SUBMISSION_UNAVAILABLE',
      message: SUBMISSION_UNAVAILABLE_MESSAGE,
    },
    { status: 503 }
  )
}

function parsePositiveInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[1-9]\d*$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> | null {
  if (!rawText.trim()) return null
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

async function readStrictSmsConsentBody(
  request: Request
): Promise<
  { ok: true; payload: Record<string, unknown> } | { ok: false; response: Response }
> {
  const rawContentLength = request.headers.get('content-length')?.trim()
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength)
    if (
      Number.isFinite(parsedLength) &&
      parsedLength > MAX_SMS_CONSENT_BODY_BYTES
    ) {
      try {
        void request.body?.cancel().catch(() => {})
      } catch {
        // Ignore stream cancellation errors.
      }
      return { ok: false, response: payloadTooLargeResponse() }
    }
  }

  let rawText = ''
  if (request.body) {
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > MAX_SMS_CONSENT_BODY_BYTES) {
          try {
            await reader.cancel()
          } catch {
            // Ignore stream cancellation errors.
          }
          return { ok: false, response: payloadTooLargeResponse() }
        }
        chunks.push(value)
      }
    } catch {
      return { ok: false, response: invalidBodyResponse() }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore if reader already released.
      }
    }

    if (totalBytes > 0) {
      const combined = new Uint8Array(totalBytes)
      let offset = 0
      for (const chunk of chunks) {
        combined.set(chunk, offset)
        offset += chunk.byteLength
      }
      rawText = new TextDecoder('utf-8').decode(combined)
    }
  } else {
    try {
      const buffer = await request.arrayBuffer()
      if (buffer.byteLength > MAX_SMS_CONSENT_BODY_BYTES) {
        return { ok: false, response: payloadTooLargeResponse() }
      }
      if (buffer.byteLength > 0) {
        rawText = new TextDecoder('utf-8').decode(new Uint8Array(buffer))
      }
    } catch {
      return { ok: false, response: invalidBodyResponse() }
    }
  }

  const parsed = parseJsonObjectSafe(rawText)
  if (!parsed) {
    return { ok: false, response: invalidBodyResponse() }
  }

  const forwarded: Record<string, unknown> = {}
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_SMS_CONSENT_FIELD_SET.has(key)) {
      return { ok: false, response: invalidBodyResponse() }
    }
    const value = parsed[key]
    if (value !== undefined) {
      forwarded[key] = value
    }
  }

  return { ok: true, payload: forwarded }
}

function isValidUpstreamSuccessBody(
  body: Record<string, unknown>
): body is Record<string, unknown> & SmsConsentSubmissionResponse {
  return (
    body.ok === true &&
    (body.id === null || typeof body.id === 'string') &&
    typeof body.sms_consent === 'boolean' &&
    body.consent_copy_version === SMS_CONSENT_COPY_VERSION &&
    typeof body.message === 'string' &&
    body.message.trim().length > 0
  )
}

/**
 * Same-origin BFF proxy for `POST /shop/api/sms-consent`.
 * - Guest-accessible (never forwards cookies, Authorization, or CRM credentials).
 * - Enforces same-origin CSRF check (Origin with Referer fallback) and `application/json`.
 * - Enforces a strict 8192-byte UTF-8 request body limit (Content-Length + streaming byte count).
 * - Strictly allowlists `SMS_CONSENT_FIELDS`, rejecting any unknown field with `400 INVALID_BODY`
 *   without silently stripping keys, and forwards the original allowlisted fields (including
 *   honeypot `company` and boolean flags) to Medusa `POST /store/sms-consent`.
 * - Forwards trusted client IP headers and User-Agent without fabricating loopback IPs.
 * - Preserves `Cache-Control: no-store` and `Referrer-Policy: no-referrer` on all responses,
 *   and never logs personal data or raw payloads.
 */
export async function handleSmsConsentSubmission(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : UPSTREAM_FETCH_TIMEOUT_MS
  const maxResponseBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_SMS_CONSENT_UPSTREAM_RESPONSE_BYTES

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const bodyResult = await readStrictSmsConsentBody(request)
  if (!bodyResult.ok) return bodyResult.response

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return submissionUnavailableResponse()
  }

  const upstreamHeaders = buildForwardedClientHeaders(request, {
    'Content-Type': 'application/json',
    'x-publishable-api-key': upstream.config.publishableKey,
  })

  const incomingXff = upstreamHeaders['x-forwarded-for']
  if (!incomingXff || isLoopbackOnlyForwardedFor(incomingXff)) {
    const hasExplicitProxyIp =
      Boolean(request.headers.get('x-real-ip')?.trim()) ||
      (env.TRUST_CF_CONNECTING_IP === 'true' &&
        Boolean(request.headers.get('cf-connecting-ip')?.trim()))
    const clientIp = hasExplicitProxyIp
      ? // Force production mode in extraction so invalid/loopback headers never fabricate 127.0.0.1.
        extractClientIpAddress(request, {
          ...env,
          NODE_ENV: 'production',
        })
      : null
    if (clientIp) {
      upstreamHeaders['x-forwarded-for'] = clientIp
    } else if (incomingXff) {
      delete upstreamHeaders['x-forwarded-for']
    }
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const response = await fetchImpl(
      `${upstream.config.backendUrl}${SMS_CONSENT_UPSTREAM_PATH}`,
      {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify(bodyResult.payload),
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const rawText = await readBoundedText(response, maxResponseBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    const parsedBody = parseJsonObjectSafe(rawText) ?? {}

    if (response.status === 201) {
      if (!isValidUpstreamSuccessBody(parsedBody)) {
        return submissionUnavailableResponse()
      }
      return jsonBffResponse(
        {
          ok: true,
          id: parsedBody.id,
          sms_consent: parsedBody.sms_consent,
          consent_copy_version: parsedBody.consent_copy_version,
          message: parsedBody.message,
        },
        { status: 201 }
      )
    }

    if (response.status === 400) {
      const code =
        typeof parsedBody.code === 'string' ? parsedBody.code.trim() : ''
      const message =
        typeof parsedBody.message === 'string' ? parsedBody.message.trim() : ''
      if (KNOWN_UPSTREAM_400_CODES.has(code) && message) {
        return jsonBffResponse({ code, message }, { status: 400 })
      }
      return submissionUnavailableResponse()
    }

    if (response.status === 413) {
      return payloadTooLargeResponse()
    }

    if (response.status === 429) {
      const headerSeconds = parsePositiveInteger(
        response.headers.get('retry-after')
      )
      const bodySeconds = parsePositiveInteger(parsedBody.retry_after_seconds)
      const retryAfterSeconds = bodySeconds ?? headerSeconds
      const retryAfterHeader =
        retryAfterSeconds !== null ? String(retryAfterSeconds) : null
      const message =
        typeof parsedBody.message === 'string' && parsedBody.message.trim()
          ? parsedBody.message.trim()
          : SMS_CONSENT_ERRORS.RATE_LIMITED

      return jsonBffResponse(
        {
          code: 'RATE_LIMITED',
          message,
          ...(retryAfterSeconds !== null
            ? { retry_after_seconds: retryAfterSeconds }
            : {}),
        },
        {
          status: 429,
          extraHeaders: retryAfterHeader
            ? { 'Retry-After': retryAfterHeader }
            : undefined,
        }
      )
    }

    if (response.status === 503) {
      return submissionUnavailableResponse()
    }

    return submissionUnavailableResponse()
  } catch (err) {
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      err instanceof UpstreamResponseTooLargeError
    ) {
      return submissionUnavailableResponse()
    }
    return submissionUnavailableResponse()
  } finally {
    clearTimeout(timer)
  }
}
