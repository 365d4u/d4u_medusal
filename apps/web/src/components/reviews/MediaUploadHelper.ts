import {
  IMAGE_MAX_BYTES,
  IMAGE_UPLOAD_ALLOWED_MIME_TYPES,
  STOREFRONT_IMAGE_MAX_EDGE_PX,
  isImageUploadMimeType,
  type DirectImageUploadCompleteResponse,
  type DirectImageUploadPrepareRequest,
  type DirectImageUploadPrepareResponse,
  type ImageUploadMimeType,
} from '../../../../../packages/contracts/src/media-upload.ts'
import {
  ImagePreprocessError,
  preprocessImageForDirectUpload,
  type PreprocessImageOptions,
} from '../../lib/browser-image-preprocess.ts'
import { validateR2UploadUrl, type R2UploadKind } from '../../lib/r2-upload-url.ts'

export interface UploadedReviewMedia {
  type: 'image' | 'video'
  url: string
}

export class ReviewMediaUploadError extends Error {
  readonly status?: number
  readonly code?: string
  readonly retryAfter?: string | null

  constructor(
    message: string,
    options: { status?: number; code?: string; retryAfter?: string | null } = {}
  ) {
    super(message)
    this.name = 'ReviewMediaUploadError'
    this.status = options.status
    this.code = options.code
    this.retryAfter = options.retryAfter ?? null
  }
}

export const MAX_CLIENT_MEDIA_BYTES = IMAGE_MAX_BYTES // 10 MiB

const ALLOWED_IMAGE_MIME: ReadonlySet<string> = new Set(IMAGE_UPLOAD_ALLOWED_MIME_TYPES)
const GUEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export type GuestReviewUploadScope = 'store_review'

export function validateClientR2UploadUrl(
  rawUrl: unknown,
  allowedOrigin?: string,
  allowedPrefix?: string,
  kind: R2UploadKind = 'video'
): string | null {
  const production = process.env.NODE_ENV === 'production'
  return validateR2UploadUrl(rawUrl, {
    production,
    kind,
    origin: (production ? undefined : allowedOrigin) ?? process.env.NEXT_PUBLIC_R2_UPLOAD_ORIGIN,
    prefix: (production ? undefined : allowedPrefix) ?? process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX,
  })
}

/**
 * Constructs a single-header `Headers` instance for direct R2 video PUT requests,
 * strictly setting ONLY `Content-Type` (`video/mp4`) to match R2 bucket CORS allowlist.
 * All other headers (including `x-amz-*`, `content-md5`, `cache-control`, `authorization`) are stripped.
 */
export function buildDirectVideoPutHeaders(
  preparedHeaders?: Record<string, string>
): Headers {
  const headers = new Headers()
  let contentType: string | null = null
  if (preparedHeaders && typeof preparedHeaders === 'object') {
    for (const [key, value] of Object.entries(preparedHeaders)) {
      if (key.trim().toLowerCase() !== 'content-type') continue
      if (typeof value !== 'string') continue
      const cleanVal = value.trim().toLowerCase()
      if (!cleanVal || /[\r\n\x00-\x1f\x7f;\s]/.test(cleanVal)) continue
      contentType = cleanVal
    }
  }
  headers.set('content-type', contentType === 'video/mp4' ? 'video/mp4' : 'video/mp4')
  return headers
}

/**
 * Extracts and verifies the single `Content-Type` header for direct R2 image PUT requests.
 * Returns null if missing, malformed, or mismatched with the preprocessed image MIME.
 */
export function buildDirectImagePutHeaders(
  preparedHeaders: Record<string, string> | undefined,
  expectedContentType: ImageUploadMimeType
): { 'Content-Type': ImageUploadMimeType } | null {
  if (!preparedHeaders || typeof preparedHeaders !== 'object' || Array.isArray(preparedHeaders)) {
    return null
  }
  let found: string | null = null
  for (const [key, value] of Object.entries(preparedHeaders)) {
    if (key.trim().toLowerCase() !== 'content-type') continue
    if (typeof value !== 'string') return null
    const cleanVal = value.trim().toLowerCase()
    if (!cleanVal || /[\r\n\x00-\x1f\x7f;\s]/.test(cleanVal)) return null
    if (found && found !== cleanVal) return null
    found = cleanVal
  }
  if (!found || found !== expectedContentType || !isImageUploadMimeType(found)) {
    return null
  }
  return { 'Content-Type': found }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ReviewMediaUploadError('Upload canceled.', { code: 'UPLOAD_ABORTED' })
  }
}

async function safeUploadFetch(
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit,
  networkMessage: string
): Promise<Response> {
  throwIfAborted(init.signal ?? undefined)
  try {
    return await fetchImpl(input, init)
  } catch (err) {
    if (err instanceof ReviewMediaUploadError) throw err
    if (init.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new ReviewMediaUploadError('Upload canceled.', { code: 'UPLOAD_ABORTED' })
    }
    throw new ReviewMediaUploadError(networkMessage, { code: 'NETWORK_ERROR' })
  }
}

async function readJsonResponseSafely<T>(
  res: Response,
  signal: AbortSignal | undefined,
  networkMessage: string
): Promise<T> {
  let rawText: string
  try {
    rawText = await res.text()
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new ReviewMediaUploadError('Upload canceled.', { code: 'UPLOAD_ABORTED' })
    }
    throw new ReviewMediaUploadError(networkMessage, { code: 'NETWORK_ERROR' })
  }

  throwIfAborted(signal)

  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object')
    }
    return parsed as T
  } catch {
    throw new ReviewMediaUploadError(
      'Upload service returned an unexpected response. Please try again.',
      { status: 502, code: 'INVALID_UPSTREAM_RESPONSE' }
    )
  }
}

async function throwApiError(
  res: Response,
  fallbackMessage: string,
  signal?: AbortSignal
): Promise<never> {
  let errBody: { code?: string; message?: string } | null = null
  try {
    const rawText = await res.text()
    if (rawText) {
      const parsed: unknown = JSON.parse(rawText)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        errBody = parsed as { code?: string; message?: string }
      }
    }
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new ReviewMediaUploadError('Upload canceled.', { code: 'UPLOAD_ABORTED' })
    }
    // Non-JSON or interrupted error body still preserves HTTP status & Retry-After below
  }
  throw new ReviewMediaUploadError(
    errBody?.message ||
      (res.status === 401
        ? 'Please sign in to continue.'
        : res.status === 429
          ? 'Too many uploads right now. Please wait a moment and try again.'
          : fallbackMessage),
    {
      status: res.status,
      code: errBody?.code,
      retryAfter: res.headers.get('retry-after'),
    }
  )
}

/**
 * Uploads an authenticated customer's review or discussion photo/video directly to Cloudflare R2
 * using our same-origin `/account/api/*` JSON-only control plane (required so `Path=/account`
 * HttpOnly customer session cookies are attached by the browser):
 * - Images (JPG/PNG/WebP/GIF): 3-layer browser preprocessing (1600px max edge, WebP 0.82 ->
 *   JPEG 0.85 opaque / PNG alpha fallback, GIF passthrough, <=10 MiB) ->
 *   POST `/account/api/review-media-upload/prepare` -> direct R2 PUT (single `Content-Type`) ->
 *   POST `/account/api/review-media-upload/complete`
 * - MP4 videos (<=10 MiB): POST `/account/api/review-video-upload` (`prepare`) ->
 *   direct R2 PUT (single `Content-Type: video/mp4`) -> POST `/account/api/review-video-upload` (`complete`)
 *
 * ZERO server binary relay fallback: any prepare, PUT, complete, or network failure throws
 * `ReviewMediaUploadError` without ever sending media bytes to Next.js BFF or Medusa backend.
 */
export async function uploadReviewMediaFile(
  file: File,
  options: {
    fetchImpl?: typeof fetch
    allowedUploadOrigin?: string
    allowedUploadPrefix?: string
    preprocessOptions?: PreprocessImageOptions
    signal?: AbortSignal
    /**
     * Explicit opt-in for unauthenticated Customer Says store-review uploads.
     * Must NEVER be set globally or on PDP/product Q&A uploads.
     */
    scope?: GuestReviewUploadScope
  } = {}
): Promise<UploadedReviewMedia> {
  const fetchImpl = options.fetchImpl ?? fetch
  const signal = options.signal
  const isGuestStoreReview = options.scope === 'store_review'
  const apiBase = isGuestStoreReview ? '/shop/api' : '/account/api'

  throwIfAborted(signal)

  if (!file || file.size <= 0) {
    throw new ReviewMediaUploadError('Selected file is empty.')
  }

  const mime = (file.type || '').trim().toLowerCase()
  const nameLower = (file.name || '').trim().toLowerCase()
  const isVideo = mime === 'video/mp4' || nameLower.endsWith('.mp4')
  const isSvg = mime === 'image/svg+xml' || /\.svgz?$/i.test(nameLower)
  const isImage =
    !isSvg &&
    (ALLOWED_IMAGE_MIME.has(mime) ||
      mime.startsWith('image/') ||
      /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(nameLower))

  if (!isImage && !isVideo) {
    throw new ReviewMediaUploadError(
      'Unsupported file format. Please choose JPG, PNG, WebP, GIF, or MP4 (max 10 MB).'
    )
  }

  if (isVideo) {
    if (file.size > MAX_CLIENT_MEDIA_BYTES) {
      throw new ReviewMediaUploadError(
        'File exceeds the 10 MB limit. Please compress or trim your photo/video to under 10 MB before uploading.'
      )
    }

    const prepareRes = await safeUploadFetch(
      fetchImpl,
      `${apiBase}/review-video-upload`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(
          isGuestStoreReview
            ? {
                scope: 'store_review',
                action: 'prepare',
                bytes: file.size,
              }
            : {
                action: 'prepare',
                bytes: file.size,
              }
        ),
        signal,
      },
      'Unable to reach the video upload service. Please check your connection and try again.'
    )

    throwIfAborted(signal)

    if (!prepareRes.ok) {
      await throwApiError(
        prepareRes,
        'Video upload preparation failed. Please try again.',
        signal
      )
    }

    const prepared = await readJsonResponseSafely<{
      url?: string
      headers?: Record<string, string>
      receipt?: string
      guest_token?: string
    }>(
      prepareRes,
      signal,
      'Connection interrupted while preparing video upload. Please try again.'
    )

    const safePutUrl = validateClientR2UploadUrl(
      prepared?.url,
      options.allowedUploadOrigin,
      options.allowedUploadPrefix,
      'video'
    )
    const videoReceipt =
      typeof prepared?.receipt === 'string' ? prepared.receipt.trim() : ''
    const videoGuestToken = isGuestStoreReview
      ? typeof prepared?.guest_token === 'string' &&
        GUEST_TOKEN_PATTERN.test(prepared.guest_token)
        ? prepared.guest_token
        : null
      : null

    if (!safePutUrl || !videoReceipt || (isGuestStoreReview && !videoGuestToken)) {
      throw new ReviewMediaUploadError(
        'Video upload destination failed security verification.'
      )
    }

    throwIfAborted(signal)

    const putHeaders = buildDirectVideoPutHeaders(prepared.headers)
    const putRes = await safeUploadFetch(
      fetchImpl,
      safePutUrl,
      {
        method: 'PUT',
        headers: putHeaders,
        body: file,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      },
      'Video upload failed during storage transfer. Please check your connection and try again.'
    )

    throwIfAborted(signal)

    if (!putRes.ok) {
      throw new ReviewMediaUploadError(
        'Video upload failed during storage transfer. Please try again.',
        { status: putRes.status }
      )
    }

    const completeRes = await safeUploadFetch(
      fetchImpl,
      `${apiBase}/review-video-upload`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(
          isGuestStoreReview
            ? {
                scope: 'store_review',
                action: 'complete',
                receipt: videoReceipt,
                guest_token: videoGuestToken!,
              }
            : {
                action: 'complete',
                receipt: videoReceipt,
              }
        ),
        signal,
      },
      'Unable to confirm video upload due to a network error. Please try again.'
    )

    throwIfAborted(signal)

    if (!completeRes.ok) {
      await throwApiError(
        completeRes,
        'Unable to finalize video upload. Please try again.',
        signal
      )
    }
    const completeBody = await readJsonResponseSafely<{
      url?: string
      type?: 'video'
    }>(
      completeRes,
      signal,
      'Connection interrupted while confirming video upload. Please try again.'
    )

    if (!completeBody?.url) {
      throw new ReviewMediaUploadError(
        'Unable to finalize video upload. Please try again.',
        { status: 502 }
      )
    }

    return { type: 'video', url: completeBody.url }
  }

  // Image direct upload flow (3-layer browser preprocessing -> prepare -> PUT -> complete)
  let processed
  try {
    processed = await preprocessImageForDirectUpload(file, {
      ...options.preprocessOptions,
      maxEdgePx: options.preprocessOptions?.maxEdgePx ?? STOREFRONT_IMAGE_MAX_EDGE_PX,
    })
  } catch (err) {
    if (err instanceof ImagePreprocessError) {
      throw new ReviewMediaUploadError(err.message, { code: err.code })
    }
    throw new ReviewMediaUploadError(
      'Unable to prepare this image for upload. Please try another photo.'
    )
  }

  throwIfAborted(signal)

  const preparePayload: DirectImageUploadPrepareRequest = {
    filename: processed.filename,
    content_type: processed.contentType,
    content_length: processed.sizeBytes,
  }

  const prepareRes = await safeUploadFetch(
    fetchImpl,
    `${apiBase}/review-media-upload/prepare`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(
        isGuestStoreReview
          ? { scope: 'store_review', ...preparePayload }
          : preparePayload
      ),
      signal,
    },
    'Unable to reach the image upload service. Please check your connection and try again.'
  )

  throwIfAborted(signal)

  if (!prepareRes.ok) {
    await throwApiError(
      prepareRes,
      'Image upload preparation failed. Please try again.',
      signal
    )
  }

  const prepared = await readJsonResponseSafely<
    Partial<DirectImageUploadPrepareResponse> & { guest_token?: string }
  >(
    prepareRes,
    signal,
    'Connection interrupted while preparing image upload. Please try again.'
  )

  const safePutUrl = validateClientR2UploadUrl(
    prepared?.upload_url,
    options.allowedUploadOrigin,
    options.allowedUploadPrefix,
    'image'
  )
  const putHeaders = buildDirectImagePutHeaders(
    prepared?.headers,
    processed.contentType
  )
  const uploadTicket =
    typeof prepared?.upload_ticket === 'string' ? prepared.upload_ticket.trim() : ''
  const imageGuestToken = isGuestStoreReview
    ? typeof prepared?.guest_token === 'string' &&
      GUEST_TOKEN_PATTERN.test(prepared.guest_token)
      ? prepared.guest_token
      : null
    : null

  if (
    prepared?.method !== 'PUT' ||
    !safePutUrl ||
    !putHeaders ||
    !uploadTicket ||
    (isGuestStoreReview && !imageGuestToken)
  ) {
    throw new ReviewMediaUploadError(
      'Image upload destination failed security verification.'
    )
  }

  throwIfAborted(signal)

  const putRes = await safeUploadFetch(
    fetchImpl,
    safePutUrl,
    {
      method: 'PUT',
      body: processed.blob,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: putHeaders,
      signal,
    },
    'Image upload failed during storage transfer. Please check your connection and try again.'
  )

  throwIfAborted(signal)

  if (!putRes.ok) {
    throw new ReviewMediaUploadError(
      'Image upload failed during storage transfer. Please try again.',
      { status: putRes.status }
    )
  }

  const completeRes = await safeUploadFetch(
    fetchImpl,
    `${apiBase}/review-media-upload/complete`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(
        isGuestStoreReview
          ? {
              scope: 'store_review',
              upload_ticket: uploadTicket,
              guest_token: imageGuestToken!,
            }
          : { upload_ticket: uploadTicket }
      ),
      signal,
    },
    'Unable to confirm image upload due to a network error. Please try again.'
  )

  throwIfAborted(signal)

  if (!completeRes.ok) {
    await throwApiError(
      completeRes,
      'Unable to finalize image upload. Please try again.',
      signal
    )
  }

  const completeBody = await readJsonResponseSafely<Partial<DirectImageUploadCompleteResponse>>(
    completeRes,
    signal,
    'Connection interrupted while confirming image upload. Please try again.'
  )

  if (typeof completeBody?.url !== 'string' || !completeBody.url.trim()) {
    throw new ReviewMediaUploadError(
      'Unable to finalize image upload. Please try again.',
      { status: 502 }
    )
  }

  return { type: 'image', url: completeBody.url.trim() }
}
