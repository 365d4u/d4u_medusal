import {
  jsonBffResponse,
  readAllowedJsonBody,
  readBoundedJson,
  resolveBffUpstreamConfig,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import { toSafeImageUrl, toSafeVideoUrl } from './media-url.ts'

export const MAX_REVIEW_MEDIA_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MAX_VIDEO_UPLOAD_CONTROL_BYTES = 4 * 1024 // 4 KiB
export const MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES = 64 * 1024 // 64 KiB
const MIN_VIDEO_UPLOAD_BYTES = 12
const R2_STORAGE_HOST_PATTERN = /^[a-z0-9][a-z0-9-]*\.r2\.cloudflarestorage\.com$/i
const R2_BUCKET_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const R2_SAFE_MP4_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.mp4$/
const R2_DEFAULT_STAGING_PATH_PATTERNS = [
  // Matches apps/backend/src/lib/r2-video-upload.ts:76 -> /<bucket>/(test_)?c365/medusa/pending-video/(review|video)-*.mp4
  /^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/(?:test_c365|c365)\/medusa\/pending-video\/(?:review|video)-[A-Za-z0-9._-]+\.mp4$/,
  // Explicit review-video-staging prefix (with optional bucket segment)
  /^\/(?:[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/)?review-video-staging\/[A-Za-z0-9._-]+\.mp4$/,
]
const ALLOWED_R2_SIGNED_HEADER_PATTERN = /^(?:content-type|content-md5|x-amz-[a-z0-9-]+)$/i

function isAllowedR2StagingPathname(
  pathname: string,
  options: { configuredPrefix?: string; configuredBucket?: string } = {}
): boolean {
  if (!pathname || pathname === '/') return false
  if (
    pathname.includes('..') ||
    pathname.includes('//') ||
    pathname.includes('\\') ||
    /%(?:2e|2f|5c)/i.test(pathname)
  ) {
    return false
  }

  const bucket = options.configuredBucket?.trim()
  if (bucket) {
    if (!R2_BUCKET_SEGMENT_PATTERN.test(bucket)) return false
    if (!pathname.startsWith(`/${bucket}/`)) return false
  }

  const rawPrefix = options.configuredPrefix?.trim()
  if (rawPrefix) {
    if (
      rawPrefix.includes('..') ||
      rawPrefix.includes('\\') ||
      /[\s\x00-\x1f\x7f]/.test(rawPrefix)
    ) {
      return false
    }
    const normalizedPrefix = rawPrefix.replace(/^\/+|\/+$/g, '')
    if (!normalizedPrefix || normalizedPrefix.includes('//')) return false

    const directPrefix = `/${normalizedPrefix}/`
    if (pathname.startsWith(directPrefix)) {
      const rest = pathname.slice(directPrefix.length)
      return R2_SAFE_MP4_FILENAME_PATTERN.test(rest)
    }

    const segments = pathname.slice(1).split('/')
    const firstSegment = segments[0]
    if (firstSegment && R2_BUCKET_SEGMENT_PATTERN.test(firstSegment)) {
      const bucketedPrefix = `/${firstSegment}/${normalizedPrefix}/`
      if (pathname.startsWith(bucketedPrefix)) {
        const rest = pathname.slice(bucketedPrefix.length)
        return R2_SAFE_MP4_FILENAME_PATTERN.test(rest)
      }
    }
    return false
  }

  return R2_DEFAULT_STAGING_PATH_PATTERNS.some((pattern) =>
    pattern.test(pathname)
  )
}

/**
 * Validates that a prepared direct video upload destination strictly targets
 * the deployment's configured `R2_UPLOAD_ORIGIN` (no fallthrough to other R2
 * tenants when configured!) or, when unset, a single-account Cloudflare R2 host,
 * AND targets strictly an allowlisted review-video staging key prefix.
 */
export function isAllowedR2UploadUrl(
  rawUrl: unknown,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\s\\\x00-\x1f\x7f]/.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.port !== '') return null
  if (!parsed.pathname || parsed.pathname === '/') return null

  const configuredOriginRaw =
    env.R2_UPLOAD_ORIGIN?.trim() || env.NEXT_PUBLIC_R2_UPLOAD_ORIGIN?.trim()
  if (configuredOriginRaw) {
    // Fail closed: when an explicit origin is configured, NEVER fall through to generic *.r2.cloudflarestorage.com!
    let allowedOrigin: URL
    try {
      allowedOrigin = new URL(configuredOriginRaw)
    } catch {
      return null
    }
    if (
      allowedOrigin.protocol !== 'https:' ||
      allowedOrigin.username ||
      allowedOrigin.password ||
      allowedOrigin.port !== '' ||
      allowedOrigin.origin.toLowerCase() !== parsed.origin.toLowerCase()
    ) {
      return null
    }
  } else {
    const hostname = parsed.hostname.toLowerCase()
    if (!R2_STORAGE_HOST_PATTERN.test(hostname)) {
      return null
    }
  }

  const configuredPrefix =
    env.R2_REVIEW_VIDEO_PREFIX?.trim() ||
    env.NEXT_PUBLIC_R2_REVIEW_VIDEO_PREFIX?.trim()
  const configuredBucket = env.R2_BUCKET?.trim()
  if (
    !isAllowedR2StagingPathname(parsed.pathname, {
      configuredPrefix,
      configuredBucket,
    })
  ) {
    return null
  }

  return parsed.href
}

/**
 * Filters and canonicalizes prepared R2 PUT headers to an explicit allowlist
 * (`content-type`, `content-md5`, `x-amz-*`) with deduplicated lowercase names
 * so `content-type` is emitted once with its exact signed value.
 */
export function sanitizeR2UploadHeaders(
  rawHeaders: unknown
): Record<string, string> | null {
  const out: Record<string, string> = {}
  if (
    rawHeaders &&
    typeof rawHeaders === 'object' &&
    !Array.isArray(rawHeaders)
  ) {
    for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
      const normalizedKey = key.trim().toLowerCase()
      if (!ALLOWED_R2_SIGNED_HEADER_PATTERN.test(normalizedKey)) {
        continue
      }
      if (typeof value !== 'string') return null
      const cleanVal = value.trim()
      if (!cleanVal || cleanVal.length > 2048 || /[\r\n\x00-\x1f\x7f]/.test(cleanVal)) {
        return null
      }
      out[normalizedKey] = cleanVal
    }
  }
  if (!out['content-type']) {
    out['content-type'] = 'video/mp4'
  }
  return out
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/

interface ValidatedMediaEntry {
  type: 'image' | 'video'
  url: string
}

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (normalized.length < 5 || normalized.length > 254) return null
  if (!EMAIL_PATTERN.test(normalized)) return null
  return normalized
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

async function forwardFeedbackSubmission(
  payload: Record<string, unknown>,
  options: BffRuntimeOptions
): Promise<Response> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const res = await fetchImpl(`${upstream.config.backendUrl}/store/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-publishable-api-key': upstream.config.publishableKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    const upstreamRaw = await readBoundedJson(
      res,
      options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      { signal: controller.signal, isTimedOut: () => timedOut }
    )
    const upstreamJson =
      upstreamRaw && typeof upstreamRaw === 'object' && !Array.isArray(upstreamRaw)
        ? (upstreamRaw as Record<string, unknown>)
        : null

    if (res.ok) {
      const requiresApproval = Boolean(upstreamJson?.requires_approval)
      return jsonBffResponse(
        {
          success: true,
          review_id:
            typeof upstreamJson?.review_id === 'string'
              ? upstreamJson.review_id
              : null,
          requires_approval: requiresApproval,
          message: requiresApproval
            ? 'Thank you! Your submission has been received and is pending moderation.'
            : 'Thank you! Your submission has been published.',
        },
        { status: 200 }
      )
    }

    if (res.status === 400 || res.status === 422) {
      return jsonBffResponse(
        {
          code: 'INVALID_INPUT',
          message:
            typeof upstreamJson?.message === 'string'
              ? upstreamJson.message
              : 'Please check your submission and try again.',
        },
        { status: 400 }
      )
    }

    if (res.status === 429) {
      return jsonBffResponse(
        {
          code: 'RATE_LIMITED',
          message: 'Too many submissions. Please wait a moment and try again.',
        },
        { status: 429 }
      )
    }

    return jsonBffResponse(
      {
        code: 'UPSTREAM_ERROR',
        message: 'Unable to submit right now. Please try again shortly.',
      },
      { status: 502 }
    )
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream response exceeded size limit.',
        },
        { status: 502 }
      )
    }
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      return jsonBffResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Request timed out. Please try again.' },
        { status: 504 }
      )
    }
    return jsonBffResponse(
      {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Service is temporarily unavailable. Please try again.',
      },
      { status: 502 }
    )
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `POST /shop/api/discussion` -> `POST /store/feedback` (`type: "product_review"`).
 * Honest Q&A / discussion thread submission (no star ratings).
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

  const bodyResult = await readAllowedJsonBody(request, [
    'product_id',
    'name',
    'email',
    'content',
    'parent_id',
    'media',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const { product_id, name, email, content, parent_id, media } = bodyResult.body

  const cleanProductId = typeof product_id === 'string' ? product_id.trim() : ''
  if (!SAFE_ID_PATTERN.test(cleanProductId)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'A valid product ID is required.' },
      { status: 400 }
    )
  }

  const cleanName = typeof name === 'string' ? name.trim() : ''
  if (!cleanName || cleanName.length > 100) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please enter your name (up to 100 characters).' },
      { status: 400 }
    )
  }

  const cleanEmail = normalizeEmail(email)
  if (!cleanEmail) {
    return jsonBffResponse(
      { code: 'INVALID_EMAIL', message: 'Please enter a valid email address.' },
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
    {
      type: 'product_review',
      product_id: cleanProductId,
      name: cleanName,
      email: cleanEmail,
      content: cleanContent,
      ...(cleanParentId ? { parent_id: cleanParentId } : {}),
      media: mediaValidation.media,
    },
    options
  )
}

/**
 * `POST /shop/api/reviews` -> `POST /store/feedback` (`type: "review"`).
 * Store-wide verified customer review submission with required 1..5 rating and <=5 media items.
 */
export async function handleStoreReviewSubmit(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

  const bodyResult = await readAllowedJsonBody(request, [
    'name',
    'email',
    'rating',
    'content',
    'media',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const { name, email, rating, content, media } = bodyResult.body

  const cleanName = typeof name === 'string' ? name.trim() : ''
  if (!cleanName || cleanName.length > 100) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please enter your name (up to 100 characters).' },
      { status: 400 }
    )
  }

  const cleanEmail = normalizeEmail(email)
  if (!cleanEmail) {
    return jsonBffResponse(
      { code: 'INVALID_EMAIL', message: 'Please enter a valid email address.' },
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
    {
      type: 'review',
      name: cleanName,
      email: cleanEmail,
      rating: numericRating,
      content: cleanContent,
      media: mediaValidation.media,
    },
    options
  )
}

const ALLOWED_BINARY_CONTENT_TYPES = new Set([
  'application/octet-stream',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
])

/**
 * `POST /shop/api/review-media` -> `POST /store/review-media`.
 * Raw binary stream proxy (<=10 MiB) with strict same-origin CSRF and magic-byte validation.
 */
export async function handleReviewMediaUpload(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000

  const csrfRejection = validateMutationRequest(request, {
    requireJson: false,
    env,
  })
  if (csrfRejection) return csrfRejection

  const rawContentType = (request.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!ALLOWED_BINARY_CONTENT_TYPES.has(rawContentType)) {
    return jsonBffResponse(
      {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Supported formats: JPG, PNG, WebP, GIF, and MP4 (max 10 MB).',
      },
      { status: 415 }
    )
  }

  const readResult = await readBoundedBytes(request, MAX_REVIEW_MEDIA_BYTES)
  if (!readResult.ok) {
    return jsonBffResponse(
      {
        code: readResult.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_MEDIA',
        message: readResult.message,
      },
      { status: readResult.status }
    )
  }

  const detected = detectAllowedReviewMediaSignature(readResult.bytes)
  if (!detected) {
    return jsonBffResponse(
      {
        code: 'INVALID_MEDIA',
        message: 'Supported formats: JPG, PNG, WebP, GIF, and MP4 (max 10 MB).',
      },
      { status: 400 }
    )
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const res = await fetchImpl(`${upstream.config.backendUrl}/store/review-media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
        'x-publishable-api-key': upstream.config.publishableKey,
      },
      body: Buffer.from(readResult.bytes),
      signal: controller.signal,
    })

    const upstreamRaw = await readBoundedJson(
      res,
      options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      { signal: controller.signal, isTimedOut: () => timedOut }
    )
    const upstreamJson =
      upstreamRaw && typeof upstreamRaw === 'object' && !Array.isArray(upstreamRaw)
        ? (upstreamRaw as Record<string, unknown>)
        : null

    if (!res.ok) {
      return jsonBffResponse(
        {
          code: res.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'UPLOAD_FAILED',
          message:
            typeof upstreamJson?.message === 'string'
              ? upstreamJson.message
              : 'Media upload failed. Please try again.',
        },
        { status: res.status === 400 || res.status === 413 ? res.status : 502 }
      )
    }

    const type = upstreamJson?.type === 'video' ? 'video' : 'image'
    const safeUrl =
      type === 'video'
        ? toSafeVideoUrl(upstreamJson?.url)
        : toSafeImageUrl(upstreamJson?.url)

    if (!safeUrl) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Uploaded media returned an unrecognized host.',
        },
        { status: 502 }
      )
    }

    return jsonBffResponse({ url: safeUrl, type }, { status: 200 })
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream upload response exceeded size limit.',
        },
        { status: 502 }
      )
    }
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      return jsonBffResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Upload timed out. Please try again.' },
        { status: 504 }
      )
    }
    return jsonBffResponse(
      { code: 'UPLOAD_FAILED', message: 'Media upload service is temporarily unavailable.' },
      { status: 502 }
    )
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `POST /shop/api/review-video-upload` -> `POST /store/review-video-upload`.
 * Two-stage R2 direct video upload control plane (`prepare` / `complete`), strictly <=4 KiB JSON,
 * strict same-origin CSRF, and zero URL/receipt logging.
 */
export async function handleReviewVideoUpload(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS

  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env,
  })
  if (csrfRejection) return csrfRejection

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
  const allowedKeys = new Set(['action', 'bytes', 'receipt'])
  if (Object.keys(bodyObj).some((k) => !allowedKeys.has(k))) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Request contains unexpected fields.' },
      { status: 400 }
    )
  }

  const { action, bytes, receipt } = bodyObj
  let forwardBody: Record<string, unknown>

  if (action === 'prepare') {
    if (receipt !== undefined) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unexpected field for prepare action.' },
        { status: 400 }
      )
    }
    const byteCount = typeof bytes === 'number' ? bytes : Number(bytes)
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
    forwardBody = { action: 'prepare', bytes: byteCount }
  } else if (action === 'complete') {
    if (bytes !== undefined) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unexpected field for complete action.' },
        { status: 400 }
      )
    }
    const cleanReceipt = typeof receipt === 'string' ? receipt.trim() : ''
    if (!cleanReceipt || cleanReceipt.length > 2048) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'A valid upload receipt is required.' },
        { status: 400 }
      )
    }
    forwardBody = { action: 'complete', receipt: cleanReceipt }
  } else {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Action must be prepare or complete.' },
      { status: 400 }
    )
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) return upstream.response

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const res = await fetchImpl(
      `${upstream.config.backendUrl}/store/review-video-upload`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-publishable-api-key': upstream.config.publishableKey,
        },
        body: JSON.stringify(forwardBody),
        signal: controller.signal,
      }
    )

    const upstreamRaw = await readBoundedJson(
      res,
      options.maxResponseBytes ?? MAX_UPSTREAM_FEEDBACK_RESPONSE_BYTES,
      { signal: controller.signal, isTimedOut: () => timedOut }
    )
    const upstreamJson =
      upstreamRaw && typeof upstreamRaw === 'object' && !Array.isArray(upstreamRaw)
        ? (upstreamRaw as Record<string, unknown>)
        : null

    if (!res.ok) {
      return jsonBffResponse(
        {
          code: res.status === 400 ? 'INVALID_INPUT' : 'UPLOAD_FAILED',
          message:
            typeof upstreamJson?.message === 'string'
              ? upstreamJson.message
              : 'Video upload failed. Please try again.',
        },
        { status: res.status >= 400 && res.status < 500 ? res.status : 502 }
      )
    }

    if (action === 'prepare') {
      const safeUploadUrl = isAllowedR2UploadUrl(upstreamJson?.url, env)
      const issuedReceipt =
        typeof upstreamJson?.receipt === 'string' ? upstreamJson.receipt.trim() : ''
      const sanitizedHeaders = sanitizeR2UploadHeaders(upstreamJson?.headers)
      if (!safeUploadUrl || !issuedReceipt || !sanitizedHeaders) {
        return jsonBffResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Video upload preparation returned an invalid payload.',
          },
          { status: 502 }
        )
      }

      return jsonBffResponse(
        {
          url: safeUploadUrl,
          headers: sanitizedHeaders,
          receipt: issuedReceipt,
        },
        { status: 200 }
      )
    }

    const finalUrl = toSafeVideoUrl(upstreamJson?.url)
    if (!finalUrl) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Completed video URL is not from an allowed media host.',
        },
        { status: 502 }
      )
    }

    return jsonBffResponse({ url: finalUrl, type: 'video' }, { status: 200 })
  } catch (err) {
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream video upload response exceeded size limit.',
        },
        { status: 502 }
      )
    }
    if (
      timedOut ||
      err instanceof UpstreamTimeoutError ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      return jsonBffResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Video upload timed out. Please try again.' },
        { status: 504 }
      )
    }
    return jsonBffResponse(
      { code: 'UPLOAD_FAILED', message: 'Video upload service is temporarily unavailable.' },
      { status: 502 }
    )
  } finally {
    clearTimeout(timer)
  }
}
