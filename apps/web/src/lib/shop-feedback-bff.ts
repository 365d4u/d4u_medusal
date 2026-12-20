import {
  buildForwardedClientHeaders,
  createRequestAuthContext,
  executeAuthenticatedMedusa,
  jsonBffResponse,
  readAllowedJsonBody,
  readBoundedText,
  resolveBffUpstreamConfig,
  stripTokenFields,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  validateMutationRequest,
  type BffRuntimeOptions,
  type ProxyAuthenticatedRawResult,
  type RequestAuthContext,
} from './bff-auth.ts'
import {
  IMAGE_MAX_BYTES,
  isImageUploadMimeType,
  isImageUploadSize,
  validateDirectImageUploadComplete,
  validateDirectImageUploadPrepare,
  type ImageUploadMimeType,
} from '../../../../packages/contracts/src/media-upload.ts'
import { extractClientIpAddress } from './invoice-bff.ts'
import { validateR2UploadUrl, type R2UploadKind } from './r2-upload-url.ts'
import { toSafeImageUrl, toSafeVideoUrl } from './media-url.ts'

export const MAX_REVIEW_MEDIA_BYTES = IMAGE_MAX_BYTES // 10 MiB
export const MAX_VIDEO_UPLOAD_CONTROL_BYTES = 4 * 1024 // 4 KiB
export const MAX_IMAGE_UPLOAD_CONTROL_BYTES = 4 * 1024 // 4 KiB
export const MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES = 64 * 1024 // 64 KiB
export const GUEST_STORE_REVIEW_SCOPE = 'store_review' as const
const MIN_VIDEO_UPLOAD_BYTES = 12
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/
const GUEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const STRICT_GUEST_EMAIL_PATTERN =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/
const TECHNICAL_JARGON_PATTERN =
  /\b(?:cloudflare|r2|presigned|bff|medusa|guest_token|upstream)\b/i

export interface FeedbackBffOptions extends BffRuntimeOptions {
  allowGuest?: boolean
}

export function normalizeGuestReviewEmail(raw: unknown): string | null {
  if (typeof raw !== 'string' || /\p{Cc}/u.test(raw)) return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized || normalized.length > 254) return null
  if (!STRICT_GUEST_EMAIL_PATTERN.test(normalized)) return null
  const [local, domain] = normalized.split('@')
  if (!local || !domain || local.length > 64) return null
  if (domain.split('.').some((label) => label.length > 63)) return null
  return normalized
}

export function isValidGuestUploadToken(value: unknown): value is string {
  return typeof value === 'string' && GUEST_TOKEN_PATTERN.test(value)
}

function isAccountApiPath(request: Request): boolean {
  try {
    return new URL(request.url).pathname.startsWith('/account/api/')
  } catch {
    return false
  }
}

function isGuestStoreReviewScope(body: Record<string, unknown>): boolean {
  if (
    'type' in body ||
    'purpose' in body ||
    'product_id' in body ||
    'parent_id' in body
  ) {
    return false
  }
  return (
    Object.prototype.hasOwnProperty.call(body, 'scope') &&
    body.scope === GUEST_STORE_REVIEW_SCOPE
  )
}

function sanitizeConsumerErrorMessage(
  rawMessage: unknown,
  fallback: string
): string {
  if (typeof rawMessage !== 'string') return fallback
  const trimmed = rawMessage.trim()
  if (!trimmed || TECHNICAL_JARGON_PATTERN.test(trimmed)) {
    return fallback
  }
  return trimmed
}

function normalizeGuestDisplayName(
  raw: unknown
): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof raw !== 'string' || /[<>\p{Cc}\p{Cs}]/u.test(raw)) {
    return {
      ok: false,
      message: 'Please enter a valid display name (1 to 100 characters).',
    }
  }
  const clean = raw.trim()
  if (!clean || clean.length > 100) {
    return {
      ok: false,
      message: 'Please enter a valid display name (1 to 100 characters).',
    }
  }
  return { ok: true, name: clean }
}

function buildGuestUpstreamHeaders(
  request: Request,
  publishableKey: string,
  env: Record<string, string | undefined>
): Record<string, string> {
  const headers = buildForwardedClientHeaders(request, {
    'Content-Type': 'application/json',
    'x-publishable-api-key': publishableKey,
  })
  if (!headers['x-forwarded-for']) {
    const hasExplicitProxyIp =
      Boolean(request.headers.get('x-real-ip')?.trim()) ||
      (env.TRUST_CF_CONNECTING_IP === 'true' &&
        Boolean(request.headers.get('cf-connecting-ip')?.trim()))
    if (hasExplicitProxyIp) {
      const clientIp = extractClientIpAddress(request, env)
      if (clientIp) {
        headers['x-forwarded-for'] = clientIp
      }
    }
  }
  return headers
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> {
  if (!rawText) return {}
  try {
    const parsed = JSON.parse(rawText)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

async function executeGuestMedusa(
  request: Request,
  options: {
    upstreamPath: string
    body: Record<string, unknown>
    env?: Record<string, string | undefined>
    fetchImpl?: typeof fetch
    timeoutMs?: number
    maxResponseBytes?: number
  }
): Promise<ProxyAuthenticatedRawResult> {
  const env = options.env ?? process.env
  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return {
      status: 503,
      body: {
        code: 'BFF_CONFIG_UNAVAILABLE',
        message: 'Service is temporarily unavailable. Please try again.',
      },
      setCookies: [],
      retryAfter: null,
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const effectiveTimeout =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : UPSTREAM_FETCH_TIMEOUT_MS
  const effectiveMaxBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES

  const headers = buildGuestUpstreamHeaders(
    request,
    upstream.config.publishableKey,
    env
  )

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, effectiveTimeout)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  try {
    const response = await fetchImpl(
      `${upstream.config.backendUrl}${options.upstreamPath}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(options.body),
        cache: 'no-store',
        signal: controller.signal,
      }
    )
    const rawText = await readBoundedText(response, effectiveMaxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    return {
      status: response.status,
      body: stripTokenFields(parseJsonObjectSafe(rawText)),
      setCookies: [],
      retryAfter: response.headers.get('retry-after')?.trim() || null,
    }
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return {
        status: 504,
        body: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Request timed out. Please try again.',
        },
        setCookies: [],
        retryAfter: null,
      }
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        status: 502,
        body: {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Unable to complete your request right now. Please try again.',
        },
        setCookies: [],
        retryAfter: null,
      }
    }
    return {
      status: 503,
      body: {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Service is temporarily unavailable. Please try again.',
      },
      setCookies: [],
      retryAfter: null,
    }
  } finally {
    clearTimeout(timer)
  }
}

export function isAllowedR2UploadUrl(
  rawUrl: unknown,
  env: Record<string, string | undefined> = process.env,
  kind: R2UploadKind = 'video'
): string | null {
  return validateR2UploadUrl(rawUrl, {
    production: env.NODE_ENV === 'production',
    kind,
    origin: env.R2_UPLOAD_ORIGIN,
    prefix: env.R2_UPLOAD_PATH_PREFIX,
    bucket: env.R2_BUCKET?.trim(),
  })
}

/**
 * Filters and canonicalizes prepared R2 PUT headers to ONLY the single `content-type` header
 * matching the R2 bucket CORS allowlist (`video/mp4` for review videos).
 * Strips all other headers (`x-amz-*`, `content-md5`, `cache-control`, `authorization`, `cookie`, etc.).
 */
export function sanitizeR2UploadHeaders(
  rawHeaders: unknown
): Record<string, string> | null {
  let contentType: string | null = null
  if (
    rawHeaders &&
    typeof rawHeaders === 'object' &&
    !Array.isArray(rawHeaders)
  ) {
    for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
      const normalizedKey = key.trim().toLowerCase()
      if (normalizedKey !== 'content-type') {
        continue
      }
      if (typeof value !== 'string') return null
      const cleanVal = value.trim().toLowerCase()
      if (!cleanVal || cleanVal.length > 256 || /[\r\n\x00-\x1f\x7f;\s]/.test(cleanVal)) {
        return null
      }
      if (contentType && contentType !== cleanVal) return null
      contentType = cleanVal
    }
  }
  if (contentType && contentType !== 'video/mp4') {
    return null
  }
  return { 'content-type': 'video/mp4' }
}

/**
 * Filters and validates prepared R2 image PUT headers to ONLY the single `Content-Type` header
 * matching the expected preprocessed image MIME type.
 */
export function sanitizeR2ImageUploadHeaders(
  rawHeaders: unknown,
  expectedContentType: ImageUploadMimeType
): { 'Content-Type': ImageUploadMimeType } | null {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return null
  }
  let contentType: string | null = null
  for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (key.trim().toLowerCase() !== 'content-type') continue
    if (typeof value !== 'string') return null
    const cleanVal = value.trim().toLowerCase()
    if (!cleanVal || cleanVal.length > 128 || /[\r\n\x00-\x1f\x7f;\s]/.test(cleanVal)) {
      return null
    }
    if (contentType && contentType !== cleanVal) return null
    contentType = cleanVal
  }
  if (!contentType || contentType !== expectedContentType || !isImageUploadMimeType(contentType)) {
    return null
  }
  return { 'Content-Type': contentType }
}

interface ValidatedMediaEntry {
  type: 'image' | 'video'
  url: string
}

function requireFeedbackAuthContext(
  request: Request,
  options: BffRuntimeOptions
): { ok: true; authContext: RequestAuthContext } | { ok: false; response: Response } {
  const authContext = options.authContext ?? createRequestAuthContext(request)
  if (!authContext.accessToken && !authContext.refreshToken) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        { status: 401, setCookies: authContext.setCookies }
      ),
    }
  }
  return { ok: true, authContext }
}

function normalizeOptionalDisplayName(
  raw: unknown
): { ok: true; name?: string } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true }
  }
  if (typeof raw !== 'string') {
    return { ok: false, message: 'Display name must be 100 characters or fewer.' }
  }
  const clean = raw.trim()
  if (!clean) {
    return { ok: true }
  }
  if (clean.length > 100) {
    return { ok: false, message: 'Display name must be 100 characters or fewer.' }
  }
  return { ok: true, name: clean }
}

function validateMediaList(
  raw: unknown,
  maxItems: number
): { ok: true; media: ValidatedMediaEntry[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, media: [] }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'Media attachments must be a list.' }
  }
  if (raw.length > maxItems) {
    return {
      ok: false,
      message: `You can attach up to ${maxItems} media files.`,
    }
  }

  const out: ValidatedMediaEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: 'Invalid media attachment entry.' }
    }
    const rec = item as Record<string, unknown>
    const keys = Object.keys(rec)
    if (keys.some((k) => k !== 'type' && k !== 'url')) {
      return { ok: false, message: 'Unexpected fields in media attachment.' }
    }
    const type = rec.type
    if (type === 'image') {
      const safeUrl = toSafeImageUrl(rec.url)
      if (!safeUrl) {
        return {
          ok: false,
          message: 'Image attachment URL is not from an allowed media host.',
        }
      }
      out.push({ type: 'image', url: safeUrl })
    } else if (type === 'video') {
      const safeUrl = toSafeVideoUrl(rec.url)
      if (!safeUrl) {
        return {
          ok: false,
          message: 'Video attachment URL is not from an allowed media host.',
        }
      }
      out.push({ type: 'video', url: safeUrl })
    } else {
      return { ok: false, message: 'Media attachment type must be image or video.' }
    }
  }

  return { ok: true, media: out }
}

/**
 * Inspects leading magic bytes for JPEG, PNG, WebP, GIF, and ISO BMFF MP4.
 */
export function detectAllowedReviewMediaSignature(
  bytes: Uint8Array
): 'image' | 'video' | null {
  if (bytes.length < 12) return null

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image'
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image'
  }
  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image'
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image'
  }
  // MP4: ....ftyp
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'video'
  }

  return null
}

async function readBoundedBytes(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; message: string }> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return {
        ok: false,
        status: 413,
        message: 'File exceeds the maximum allowed size of 10 MB.',
      }
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, message: 'Empty upload body.' }
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
        return {
          ok: false,
          status: 413,
          message: 'File exceeds the maximum allowed size of 10 MB.',
        }
      }
      chunks.push(value)
    }
  } catch {
    return { ok: false, status: 400, message: 'Unable to read upload body.' }
  }

  if (total === 0) {
    return { ok: false, status: 400, message: 'Empty upload body.' }
  }

  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }

  return { ok: true, bytes: combined }
}

function buildAuthErrorResponse(
  body: Record<string, unknown>,
  setCookies: string[],
  retryAfter: string | null
): Response {
  const code =
    typeof body.code === 'string' && body.code.trim()
      ? body.code.trim()
      : 'AUTH_REQUIRED'
  const message =
    typeof body.message === 'string' &&
    body.message.trim() &&
    body.message.trim() !== 'Unauthorized'
      ? body.message.trim()
      : 'Please sign in to continue.'
  return jsonBffResponse(
    {
      code,
      message,
    },
    {
      status: 401,
      setCookies,
      extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
    }
  )
}

function mapFeedbackSubmissionResult(
  result: ProxyAuthenticatedRawResult,
  options: { isGuest: boolean }
): Response {
  if (result.status >= 200 && result.status < 300) {
    const rawReviewId = result.body.review_id
    const resolvedReviewId =
      typeof rawReviewId === 'string' && rawReviewId.trim().length > 0
        ? rawReviewId.trim()
        : options.isGuest && rawReviewId === null
          ? null
          : undefined

    if (result.body.success !== true || resolvedReviewId === undefined) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Unable to confirm your submission right now. Please try again.',
        },
        { status: 502, setCookies: result.setCookies }
      )
    }

    const isExplicitlyApproved =
      !options.isGuest &&
      result.body.status === 'approved' &&
      result.body.requires_approval === false
    const requiresApproval = !isExplicitlyApproved
    const status: 'pending' | 'approved' = isExplicitlyApproved
      ? 'approved'
      : 'pending'

    return jsonBffResponse(
      {
        success: true,
        review_id: resolvedReviewId,
        status,
        requires_approval: requiresApproval,
        message: isExplicitlyApproved
          ? 'Thank you! Your submission has been published.'
          : 'Thank you! Your submission has been received and is pending moderation.',
      },
      { status: 200, setCookies: result.setCookies }
    )
  }

  if (result.status === 401) {
    return buildAuthErrorResponse(result.body, result.setCookies, result.retryAfter)
  }

  if (result.status === 400 || result.status === 422) {
    return jsonBffResponse(
      {
        code: 'INVALID_INPUT',
        message: sanitizeConsumerErrorMessage(
          result.body.message,
          'Please check your submission and try again.'
        ),
      },
      { status: 400, setCookies: result.setCookies }
    )
  }

  if (result.status === 429) {
    return jsonBffResponse(
      {
        code: 'RATE_LIMITED',
        message: 'Too many submissions. Please wait a moment and try again.',
      },
      {
        status: 429,
        setCookies: result.setCookies,
        extraHeaders: result.retryAfter
          ? { 'Retry-After': result.retryAfter }
          : undefined,
      }
    )
  }

  if (result.status === 504) {
    return jsonBffResponse(
      { code: 'UPSTREAM_TIMEOUT', message: 'Request timed out. Please try again.' },
      { status: 504, setCookies: result.setCookies }
    )
  }

  if (
    result.status === 503 &&
    (result.body.code === 'BFF_CONFIG_UNAVAILABLE' ||
      result.body.code === 'SERVICE_BUSY')
  ) {
    return jsonBffResponse(
      {
        code: result.body.code,
        message: sanitizeConsumerErrorMessage(
          result.body.message,
          'Service is temporarily unavailable. Please try again.'
        ),
      },
      {
        status: 503,
        setCookies: result.setCookies,
      }
    )
  }

  if (result.body.code === 'INVALID_UPSTREAM_RESPONSE') {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Unable to submit right now. Please try again shortly.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  if (result.body.code === 'ACCOUNT_UNAVAILABLE') {
    return jsonBffResponse(
      {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Service is temporarily unavailable. Please try again.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  return jsonBffResponse(
    {
      code: 'UPSTREAM_ERROR',
      message: 'Unable to submit right now. Please try again shortly.',
    },
    { status: 502, setCookies: result.setCookies }
  )
}

async function forwardFeedbackSubmission(
  request: Request,
  payload: Record<string, unknown>,
  options: BffRuntimeOptions,
  authContext: RequestAuthContext
): Promise<Response> {
  const result = await executeAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/feedback',
    body: payload,
    maxResponseBytes:
      options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
    ...options,
    authContext,
  })

  return mapFeedbackSubmissionResult(result, { isGuest: false })
}

/**
 * `POST /account/api/discussion` (and `/shop/api/discussion`) -> `POST /store/feedback` (`type: "product_review"`).
 * Requires authenticated customer session (HttpOnly cookies + single-flight refresh).
 * Server binds authoritative customer email/id; client `name` is optional and `email` is not required.
 */
export async function handleDiscussionSubmit(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const authCheck = requireFeedbackAuthContext(request, options)
  if (!authCheck.ok) return authCheck.response

  const bodyResult = await readAllowedJsonBody(request, [
    'product_id',
    'name',
    'email',
    'content',
    'parent_id',
    'media',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const { product_id, name, content, parent_id, media } = bodyResult.body

  const cleanProductId = typeof product_id === 'string' ? product_id.trim() : ''
  if (!SAFE_ID_PATTERN.test(cleanProductId)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'A valid product ID is required.' },
      { status: 400 }
    )
  }

  const nameValidation = normalizeOptionalDisplayName(name)
  if (!nameValidation.ok) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: nameValidation.message },
      { status: 400 }
    )
  }

  const cleanContent = typeof content === 'string' ? content.trim() : ''
  if (cleanContent.length < 3 || cleanContent.length > 5000) {
    return jsonBffResponse(
      {
        code: 'INVALID_INPUT',
        message: 'Please enter a message between 3 and 5,000 characters.',
      },
      { status: 400 }
    )
  }

  let cleanParentId: string | undefined
  if (parent_id !== undefined && parent_id !== null && parent_id !== '') {
    if (typeof parent_id !== 'string' || !SAFE_ID_PATTERN.test(parent_id.trim())) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Invalid reply target.' },
        { status: 400 }
      )
    }
    cleanParentId = parent_id.trim()
  }

  const mediaValidation = validateMediaList(media, 20)
  if (!mediaValidation.ok) {
    return jsonBffResponse(
      { code: 'INVALID_MEDIA', message: mediaValidation.message },
      { status: 400 }
    )
  }

  return forwardFeedbackSubmission(
    request,
    {
      type: 'product_review',
      product_id: cleanProductId,
      ...(nameValidation.name ? { name: nameValidation.name } : {}),
      content: cleanContent,
      ...(cleanParentId ? { parent_id: cleanParentId } : {}),
      media: mediaValidation.media,
    },
    options,
    authCheck.authContext
  )
}

/**
 * `POST /account/api/reviews` (authenticated customer only) and `POST /shop/api/reviews`
 * (authenticated customer priority; moderated guest store review allowed when no customer session exists)
 * -> `POST /store/feedback` (`type: "review"`).
 * - Authenticated sessions always take priority and NEVER silently downgrade to guest on 401/refresh failure.
 * - `product_review` submissions strictly require customer authentication (`401 AUTH_REQUIRED`).
 * - Guest honeypot responses (`review_id: null`) return the same 200 pending-moderation receipt as normal reviews.
 */
export async function handleStoreReviewSubmit(
  request: Request,
  options: FeedbackBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const authContext = options.authContext ?? createRequestAuthContext(request)
  const hasSessionCredentials = Boolean(
    authContext.accessToken || authContext.refreshToken
  )
  const allowGuest = options.allowGuest ?? !isAccountApiPath(request)

  if (!hasSessionCredentials && !allowGuest) {
    return jsonBffResponse(
      {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      { status: 401, setCookies: authContext.setCookies }
    )
  }

  const bodyResult = await readAllowedJsonBody(request, [
    'type',
    'name',
    'email',
    'rating',
    'content',
    'company',
    'media',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const { type, name, email, rating, content, company, media } = bodyResult.body

  if (type === 'product_review') {
    if (!hasSessionCredentials) {
      return jsonBffResponse(
        {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        { status: 401, setCookies: authContext.setCookies }
      )
    }
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Unsupported review type.' },
      { status: 400 }
    )
  }

  if (type !== undefined && type !== 'review') {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Unsupported review type.' },
      { status: 400 }
    )
  }

  if (hasSessionCredentials) {
    const nameValidation = normalizeOptionalDisplayName(name)
    if (!nameValidation.ok) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: nameValidation.message },
        { status: 400 }
      )
    }

    const numericRating = typeof rating === 'number' ? rating : Number(rating)
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please select a star rating from 1 to 5.' },
        { status: 400 }
      )
    }

    const cleanContent = typeof content === 'string' ? content.trim() : ''
    if (cleanContent.length < 3 || cleanContent.length > 5000) {
      return jsonBffResponse(
        {
          code: 'INVALID_INPUT',
          message: 'Please enter your review (3 to 5,000 characters).',
        },
        { status: 400 }
      )
    }

    const mediaValidation = validateMediaList(media, 5)
    if (!mediaValidation.ok) {
      return jsonBffResponse(
        { code: 'INVALID_MEDIA', message: mediaValidation.message },
        { status: 400 }
      )
    }

    return forwardFeedbackSubmission(
      request,
      {
        type: 'review',
        ...(nameValidation.name ? { name: nameValidation.name } : {}),
        rating: numericRating,
        content: cleanContent,
        media: mediaValidation.media,
      },
      options,
      authContext
    )
  }

  // Guest store review path (Customer Says only)
  if (
    company !== undefined &&
    (typeof company !== 'string' || company.length > 200)
  ) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please check your submission and try again.' },
      { status: 400 }
    )
  }

  const normalizedEmail = normalizeGuestReviewEmail(email)
  if (!normalizedEmail) {
    return jsonBffResponse(
      {
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid email address.',
      },
      { status: 400 }
    )
  }

  const guestName = normalizeGuestDisplayName(name)
  if (!guestName.ok) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: guestName.message },
      { status: 400 }
    )
  }

  if (
    typeof rating !== 'number' ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5
  ) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please select a star rating from 1 to 5.' },
      { status: 400 }
    )
  }

  const cleanContent = typeof content === 'string' ? content.trim() : ''
  if (cleanContent.length < 3 || cleanContent.length > 5000) {
    return jsonBffResponse(
      {
        code: 'INVALID_INPUT',
        message: 'Please enter your review (3 to 5,000 characters).',
      },
      { status: 400 }
    )
  }

  const mediaValidation = validateMediaList(media, 5)
  if (!mediaValidation.ok) {
    return jsonBffResponse(
      { code: 'INVALID_MEDIA', message: mediaValidation.message },
      { status: 400 }
    )
  }

  const result = await executeGuestMedusa(request, {
    upstreamPath: '/store/feedback',
    body: {
      type: 'review',
      email: normalizedEmail,
      name: guestName.name,
      rating,
      content: cleanContent,
      ...(typeof company === 'string' ? { company } : {}),
      media: mediaValidation.media,
    },
    env,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    maxResponseBytes:
      options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
  })

  return mapFeedbackSubmissionResult(result, { isGuest: true })
}

/**
 * Retired binary media relay endpoint (`POST /account/api/review-media` and `/shop/api/review-media`).
 * Returns HTTP 410 immediately before reading any request body so media binaries never traverse
 * Next.js BFF or Medusa backend bandwidth.
 */
export async function handleReviewMediaUpload(
  _request: Request,
  _options: BffRuntimeOptions = {}
): Promise<Response> {
  return jsonBffResponse(
    {
      code: 'DIRECT_UPLOAD_REQUIRED',
      message:
        'This upload endpoint has been retired. Please refresh the page and try uploading again.',
    },
    { status: 410 }
  )
}

async function readControlJsonBody(
  request: Request
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  const rawBytes = await readBoundedBytes(request, MAX_IMAGE_UPLOAD_CONTROL_BYTES)
  if (!rawBytes.ok) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: rawBytes.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_INPUT',
          message:
            rawBytes.status === 413
              ? 'Request payload exceeds the 4 KiB limit.'
              : rawBytes.message,
        },
        { status: rawBytes.status }
      ),
    }
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(new TextDecoder().decode(rawBytes.bytes))
  } catch {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
        { status: 400 }
      ),
    }
  }

  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Request body must be a JSON object.' },
        { status: 400 }
      ),
    }
  }

  return { ok: true, body: parsedBody as Record<string, unknown> }
}

function mapMediaControlUpstreamError(
  result: ProxyAuthenticatedRawResult,
  defaultMessage: string
): Response {
  if (result.status === 401) {
    return buildAuthErrorResponse(result.body, result.setCookies, result.retryAfter)
  }

  if (result.status === 429) {
    return jsonBffResponse(
      {
        code: 'RATE_LIMITED',
        message: 'Too many uploads right now. Please wait a moment and try again.',
      },
      {
        status: 429,
        setCookies: result.setCookies,
        extraHeaders: result.retryAfter
          ? { 'Retry-After': result.retryAfter }
          : undefined,
      }
    )
  }

  if (result.status === 504) {
    return jsonBffResponse(
      { code: 'UPSTREAM_TIMEOUT', message: 'Upload timed out. Please try again.' },
      { status: 504, setCookies: result.setCookies }
    )
  }

  if (
    result.status === 503 &&
    (result.body.code === 'BFF_CONFIG_UNAVAILABLE' ||
      result.body.code === 'SERVICE_BUSY')
  ) {
    return jsonBffResponse(
      {
        code: result.body.code,
        message: sanitizeConsumerErrorMessage(
          result.body.message,
          'Upload service is temporarily unavailable. Please try again.'
        ),
      },
      {
        status: 503,
        setCookies: result.setCookies,
      }
    )
  }

  if (result.body.code === 'INVALID_UPSTREAM_RESPONSE') {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Upload failed. Please try again.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  if (result.body.code === 'ACCOUNT_UNAVAILABLE') {
    return jsonBffResponse(
      { code: 'UPLOAD_FAILED', message: 'Upload service is temporarily unavailable. Please try again.' },
      { status: 502, setCookies: result.setCookies }
    )
  }

  const upstreamCode =
    typeof result.body.code === 'string' && result.body.code.trim()
      ? result.body.code.trim()
      : result.status === 400 || result.status === 422
        ? 'INVALID_MEDIA_FILE'
        : result.status === 403
          ? 'INVALID_UPLOAD_TICKET'
          : result.status === 409
            ? 'UPLOAD_CONFLICT'
            : 'UPLOAD_FAILED'

  const status =
    result.status === 400 ||
    result.status === 403 ||
    result.status === 409 ||
    result.status === 410
      ? result.status
      : result.status === 422
        ? 400
        : result.status === 503
          ? 503
          : 502

  // Never echo raw 5xx upstream messages to consumers.
  const consumerMessage =
    status >= 500
      ? defaultMessage
      : sanitizeConsumerErrorMessage(result.body.message, defaultMessage)

  return jsonBffResponse(
    { code: upstreamCode, message: consumerMessage },
    { status, setCookies: result.setCookies }
  )
}

/**
 * `POST /account/api/review-media-upload/prepare` (authenticated customer only) and
 * `POST /shop/api/review-media-upload/prepare` (authenticated priority; explicit
 * `scope: "store_review"` guest direct image upload when unauthenticated)
 * -> `POST /store/review-media-upload/prepare`.
 * Enforces JSON-only <=4 KiB control plane, same-origin CSRF, trusted IP forwarding,
 * Retry-After preservation, strict storage URL & single Content-Type validation,
 * and zero URL/ticket/token logging.
 */
export async function handleReviewMediaUploadPrepare(
  request: Request,
  options: FeedbackBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const authContext = options.authContext ?? createRequestAuthContext(request)
  const hasSessionCredentials = Boolean(
    authContext.accessToken || authContext.refreshToken
  )
  const allowGuest = options.allowGuest ?? !isAccountApiPath(request)

  if (!hasSessionCredentials && !allowGuest) {
    return jsonBffResponse(
      {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      { status: 401, setCookies: authContext.setCookies }
    )
  }

  const parsed = await readControlJsonBody(request)
  if (!parsed.ok) return parsed.response

  let isGuest = false
  let payloadToValidate: Record<string, unknown> = parsed.body

  if (hasSessionCredentials) {
    if (Object.prototype.hasOwnProperty.call(parsed.body, 'guest_token')) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please select your image and try again.' },
        { status: 400 }
      )
    }
    if (Object.prototype.hasOwnProperty.call(parsed.body, 'scope')) {
      if (!isGuestStoreReviewScope(parsed.body)) {
        return jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Please select your image and try again.' },
          { status: 400 }
        )
      }
      const { scope: _strippedScope, ...rest } = parsed.body
      payloadToValidate = rest
    }
  } else {
    if (!isGuestStoreReviewScope(parsed.body)) {
      return jsonBffResponse(
        {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        { status: 401 }
      )
    }
    if (Object.prototype.hasOwnProperty.call(parsed.body, 'guest_token')) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPLOAD_TICKET',
          message: 'Please upload the file again.',
        },
        { status: 403 }
      )
    }
    const { scope: _strippedScope, ...rest } = parsed.body
    payloadToValidate = rest
    isGuest = true
  }

  const validated = validateDirectImageUploadPrepare(payloadToValidate)
  if (!validated) {
    return jsonBffResponse(
      {
        code: 'INVALID_MEDIA_FILE',
        message: 'Please select a supported image (WebP, JPG, PNG, or GIF) up to 10 MB.',
      },
      { status: 400 }
    )
  }

  const result = isGuest
    ? await executeGuestMedusa(request, {
        upstreamPath: '/store/review-media-upload/prepare',
        body: {
          scope: GUEST_STORE_REVIEW_SCOPE,
          ...validated,
        },
        env,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      })
    : await executeAuthenticatedMedusa(request, {
        method: 'POST',
        upstreamPath: '/store/review-media-upload/prepare',
        body: validated as unknown as Record<string, unknown>,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
        ...options,
        authContext,
      })

  if (result.status < 200 || result.status >= 300) {
    return mapMediaControlUpstreamError(
      result,
      'Upload failed. Please try again.'
    )
  }

  const safeUploadUrl = isAllowedR2UploadUrl(result.body.upload_url, env, 'image')
  const sanitizedHeaders = sanitizeR2ImageUploadHeaders(
    result.body.headers,
    validated.content_type
  )
  const uploadTicket =
    typeof result.body.upload_ticket === 'string'
      ? result.body.upload_ticket.trim()
      : ''
  const expiresIn =
    typeof result.body.expires_in_seconds === 'number' &&
    Number.isFinite(result.body.expires_in_seconds) &&
    result.body.expires_in_seconds > 0
      ? Math.trunc(result.body.expires_in_seconds)
      : 300
  const guestToken = isGuest ? result.body.guest_token : undefined

  if (
    result.body.method !== 'PUT' ||
    !safeUploadUrl ||
    !sanitizedHeaders ||
    !uploadTicket ||
    uploadTicket.length > 4096 ||
    /[\s\x00-\x1f\x7f]/.test(uploadTicket) ||
    (isGuest && !isValidGuestUploadToken(guestToken))
  ) {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Upload failed. Please try again.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  return jsonBffResponse(
    {
      upload_url: safeUploadUrl,
      method: 'PUT',
      headers: sanitizedHeaders,
      upload_ticket: uploadTicket,
      expires_in_seconds: expiresIn,
      ...(isGuest && typeof guestToken === 'string'
        ? { guest_token: guestToken }
        : {}),
    },
    { status: 200, setCookies: result.setCookies }
  )
}

/**
 * `POST /account/api/review-media-upload/complete` (authenticated customer only) and
 * `POST /shop/api/review-media-upload/complete` (authenticated priority; explicit
 * `scope: "store_review"` + paired `guest_token` when unauthenticated)
 * -> `POST /store/review-media-upload/complete`.
 */
export async function handleReviewMediaUploadComplete(
  request: Request,
  options: FeedbackBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const authContext = options.authContext ?? createRequestAuthContext(request)
  const hasSessionCredentials = Boolean(
    authContext.accessToken || authContext.refreshToken
  )
  const allowGuest = options.allowGuest ?? !isAccountApiPath(request)

  if (!hasSessionCredentials && !allowGuest) {
    return jsonBffResponse(
      {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      { status: 401, setCookies: authContext.setCookies }
    )
  }

  const parsed = await readControlJsonBody(request)
  if (!parsed.ok) return parsed.response

  let isGuest = false
  let guestToken: string | null = null
  let payloadToValidate: Record<string, unknown> = parsed.body

  if (hasSessionCredentials) {
    if (Object.prototype.hasOwnProperty.call(parsed.body, 'guest_token')) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please upload the file again.' },
        { status: 400 }
      )
    }
    if (Object.prototype.hasOwnProperty.call(parsed.body, 'scope')) {
      if (!isGuestStoreReviewScope(parsed.body)) {
        return jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Please upload the file again.' },
          { status: 400 }
        )
      }
      const { scope: _strippedScope, ...rest } = parsed.body
      payloadToValidate = rest
    }
    const keys = Object.keys(payloadToValidate)
    if (keys.length !== 1 || keys[0] !== 'upload_ticket') {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please upload the file again.' },
        { status: 400 }
      )
    }
  } else {
    if (!isGuestStoreReviewScope(parsed.body)) {
      return jsonBffResponse(
        {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        { status: 401 }
      )
    }
    const { scope: _strippedScope, guest_token: rawGuestToken, ...rest } = parsed.body
    const restKeys = Object.keys(rest)
    if (restKeys.length !== 1 || restKeys[0] !== 'upload_ticket') {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please upload the file again.' },
        { status: 400 }
      )
    }
    if (!isValidGuestUploadToken(rawGuestToken)) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPLOAD_TICKET',
          message: 'Please upload the file again.',
        },
        { status: 403 }
      )
    }
    guestToken = rawGuestToken
    payloadToValidate = rest
    isGuest = true
  }

  const validated = validateDirectImageUploadComplete(payloadToValidate)
  if (!validated) {
    return jsonBffResponse(
      {
        code: 'INVALID_UPLOAD_TICKET',
        message: 'Upload expired or invalid. Please upload the file again.',
      },
      { status: 403 }
    )
  }

  const result = isGuest
    ? await executeGuestMedusa(request, {
        upstreamPath: '/store/review-media-upload/complete',
        body: {
          scope: GUEST_STORE_REVIEW_SCOPE,
          upload_ticket: validated.upload_ticket,
          guest_token: guestToken!,
        },
        env,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      })
    : await executeAuthenticatedMedusa(request, {
        method: 'POST',
        upstreamPath: '/store/review-media-upload/complete',
        body: validated as unknown as Record<string, unknown>,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
        ...options,
        authContext,
      })

  if (result.status < 200 || result.status >= 300) {
    return mapMediaControlUpstreamError(
      result,
      'Upload failed. Please try again.'
    )
  }

  const finalUrl = toSafeImageUrl(result.body.url)
  const key =
    typeof result.body.key === 'string' ? result.body.key.trim() : ''
  const contentType = result.body.content_type
  const sizeBytes = result.body.size_bytes

  if (
    !finalUrl ||
    !key ||
    key.length > 512 ||
    !isImageUploadMimeType(contentType) ||
    !isImageUploadSize(sizeBytes)
  ) {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Upload failed. Please try again.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  return jsonBffResponse(
    {
      url: finalUrl,
      key,
      content_type: contentType,
      size_bytes: sizeBytes,
    },
    { status: 200, setCookies: result.setCookies }
  )
}

/**
 * `POST /account/api/review-video-upload` (authenticated customer only) and
 * `POST /shop/api/review-video-upload` (authenticated priority; explicit
 * `scope: "store_review"` guest direct video upload when unauthenticated)
 * -> `POST /store/review-video-upload`.
 * Strictly <=4 KiB JSON, same-origin CSRF, trusted IP forwarding,
 * single Content-Type header filtering, production origin+prefix lock,
 * and zero URL/receipt/token logging.
 */
export async function handleReviewVideoUpload(
  request: Request,
  options: FeedbackBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const authContext = options.authContext ?? createRequestAuthContext(request)
  const hasSessionCredentials = Boolean(
    authContext.accessToken || authContext.refreshToken
  )
  const allowGuest = options.allowGuest ?? !isAccountApiPath(request)

  if (!hasSessionCredentials && !allowGuest) {
    return jsonBffResponse(
      {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      { status: 401, setCookies: authContext.setCookies }
    )
  }

  const rawBytes = await readBoundedBytes(request, MAX_VIDEO_UPLOAD_CONTROL_BYTES)
  if (!rawBytes.ok) {
    return jsonBffResponse(
      {
        code: rawBytes.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_INPUT',
        message:
          rawBytes.status === 413
            ? 'Request payload exceeds the 4 KiB limit.'
            : rawBytes.message,
      },
      { status: rawBytes.status }
    )
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(new TextDecoder().decode(rawBytes.bytes))
  } catch {
    return jsonBffResponse(
      { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' },
      { status: 400 }
    )
  }

  if (
    !parsedBody ||
    typeof parsedBody !== 'object' ||
    Array.isArray(parsedBody)
  ) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Request body must be a JSON object.' },
      { status: 400 }
    )
  }

  const bodyObj = parsedBody as Record<string, unknown>
  let isGuest = false
  let workingBody: Record<string, unknown> = bodyObj
  let guestToken: string | null = null

  if (hasSessionCredentials) {
    if (Object.prototype.hasOwnProperty.call(bodyObj, 'guest_token')) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Request contains unexpected fields.' },
        { status: 400 }
      )
    }
    if (Object.prototype.hasOwnProperty.call(bodyObj, 'scope')) {
      if (!isGuestStoreReviewScope(bodyObj)) {
        return jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Request contains unexpected fields.' },
          { status: 400 }
        )
      }
      const { scope: _strippedScope, ...rest } = bodyObj
      workingBody = rest
    }
  } else {
    if (!isGuestStoreReviewScope(bodyObj)) {
      return jsonBffResponse(
        {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        { status: 401 }
      )
    }
    isGuest = true
    const { scope: _strippedScope, guest_token: rawGuestToken, ...rest } = bodyObj
    if (bodyObj.action === 'prepare') {
      if (Object.prototype.hasOwnProperty.call(bodyObj, 'guest_token')) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPLOAD_TICKET',
            message: 'Please upload the file again.',
          },
          { status: 403 }
        )
      }
    } else if (bodyObj.action === 'complete') {
      if (!isValidGuestUploadToken(rawGuestToken)) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPLOAD_TICKET',
            message: 'Please upload the file again.',
          },
          { status: 403 }
        )
      }
      guestToken = rawGuestToken
    }
    workingBody = rest
  }

  const allowedKeys = new Set(['action', 'bytes', 'receipt'])
  if (Object.keys(workingBody).some((k) => !allowedKeys.has(k))) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Request contains unexpected fields.' },
      { status: 400 }
    )
  }

  const { action, bytes, receipt } = workingBody
  let forwardBody: Record<string, unknown>

  if (action === 'prepare') {
    if (receipt !== undefined) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unexpected field for prepare action.' },
        { status: 400 }
      )
    }
    const byteCount = isGuest
      ? typeof bytes === 'number'
        ? bytes
        : NaN
      : typeof bytes === 'number'
        ? bytes
        : Number(bytes)
    if (
      !Number.isInteger(byteCount) ||
      byteCount < MIN_VIDEO_UPLOAD_BYTES ||
      byteCount > MAX_REVIEW_MEDIA_BYTES
    ) {
      return jsonBffResponse(
        {
          code: 'INVALID_INPUT',
          message: 'MP4 video size must be between 12 bytes and 10 MB.',
        },
        { status: 400 }
      )
    }
    forwardBody = isGuest
      ? { scope: GUEST_STORE_REVIEW_SCOPE, action: 'prepare', bytes: byteCount }
      : { action: 'prepare', bytes: byteCount }
  } else if (action === 'complete') {
    if (bytes !== undefined) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unexpected field for complete action.' },
        { status: 400 }
      )
    }
    const cleanReceipt = typeof receipt === 'string' ? receipt.trim() : ''
    if (!cleanReceipt || cleanReceipt.length > 2048 || /[\s\x00-\x1f\x7f]/.test(cleanReceipt)) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Please select your video and upload it again.' },
        { status: 400 }
      )
    }
    forwardBody = isGuest
      ? {
          scope: GUEST_STORE_REVIEW_SCOPE,
          action: 'complete',
          receipt: cleanReceipt,
          guest_token: guestToken!,
        }
      : { action: 'complete', receipt: cleanReceipt }
  } else {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Invalid upload request.' },
      { status: 400 }
    )
  }

  const result = isGuest
    ? await executeGuestMedusa(request, {
        upstreamPath: '/store/review-video-upload',
        body: forwardBody,
        env,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      })
    : await executeAuthenticatedMedusa(request, {
        method: 'POST',
        upstreamPath: '/store/review-video-upload',
        body: forwardBody,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
        ...options,
        authContext,
      })

  if (result.status < 200 || result.status >= 300) {
    return mapMediaControlUpstreamError(
      result,
      'Video upload failed. Please try again.'
    )
  }

  if (action === 'prepare') {
    const safeUploadUrl = isAllowedR2UploadUrl(result.body.url, env, 'video')
    const issuedReceipt =
      typeof result.body.receipt === 'string' ? result.body.receipt.trim() : ''
    const sanitizedHeaders = sanitizeR2UploadHeaders(result.body.headers)
    const issuedGuestToken = isGuest ? result.body.guest_token : undefined

    if (
      !safeUploadUrl ||
      !issuedReceipt ||
      !sanitizedHeaders ||
      (isGuest && !isValidGuestUploadToken(issuedGuestToken))
    ) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Video upload failed. Please try again.',
        },
        { status: 502, setCookies: result.setCookies }
      )
    }

    return jsonBffResponse(
      {
        url: safeUploadUrl,
        headers: sanitizedHeaders,
        receipt: issuedReceipt,
        ...(isGuest && typeof issuedGuestToken === 'string'
          ? { guest_token: issuedGuestToken }
          : {}),
      },
      { status: 200, setCookies: result.setCookies }
    )
  }

  const finalUrl = toSafeVideoUrl(result.body.url)
  if (!finalUrl) {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Video upload failed. Please try again.',
      },
      { status: 502, setCookies: result.setCookies }
    )
  }

  return jsonBffResponse(
    { url: finalUrl, type: 'video' },
    { status: 200, setCookies: result.setCookies }
  )
}
