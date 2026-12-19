import { validateR2UploadUrl } from '../../lib/r2-upload-url.ts'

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

export const MAX_CLIENT_MEDIA_BYTES = 10 * 1024 * 1024 // 10 MiB

const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

const ALLOWED_DIRECT_PUT_HEADER_PATTERN = /^(?:content-type|content-md5|x-amz-[a-z0-9-]+)$/i

export function validateClientR2UploadUrl(
  rawUrl: unknown,
  allowedOrigin?: string,
  allowedPrefix?: string
): string | null {
  const production = process.env.NODE_ENV === 'production'
  return validateR2UploadUrl(rawUrl, {
    production,
    origin: (production ? undefined : allowedOrigin) ?? process.env.NEXT_PUBLIC_R2_UPLOAD_ORIGIN,
    prefix: (production ? undefined : allowedPrefix) ?? process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX,
  })
}

/**
 * Constructs a single deduplicated `Headers` instance for the direct R2 PUT request
 * so `content-type` is set exactly once with the signed canonical value (never
 * `video/mp4, video/mp4`) and only allowlisted signed headers are forwarded.
 */
export function buildDirectVideoPutHeaders(
  preparedHeaders?: Record<string, string>
): Headers {
  const headers = new Headers()
  if (preparedHeaders && typeof preparedHeaders === 'object') {
    for (const [key, value] of Object.entries(preparedHeaders)) {
      const lower = key.trim().toLowerCase()
      if (!ALLOWED_DIRECT_PUT_HEADER_PATTERN.test(lower)) continue
      if (typeof value !== 'string') continue
      const cleanVal = value.trim()
      if (!cleanVal || /[\r\n\x00-\x1f\x7f]/.test(cleanVal)) continue
      headers.set(lower, cleanVal)
    }
  }
  if (!headers.has('content-type')) {
    headers.set('content-type', 'video/mp4')
  }
  return headers
}

/**
 * Uploads an authenticated customer's review or discussion photo/video through our same-origin `/account/api/*` BFF
 * (required so `Path=/account` HttpOnly customer session cookies are attached by the browser):
 * - Images (JPG/PNG/WebP/GIF, <=10 MiB): raw binary POST `/account/api/review-media`
 * - MP4 videos (<=10 MiB): 2-stage direct R2 upload via `/account/api/review-video-upload`
 *   (prepare -> PUT to signed R2 URL -> complete), falling back to `/account/api/review-media`
 *   only when direct R2 staging is unavailable in a dev environment (never on 401/429).
 */
export async function uploadReviewMediaFile(
  file: File,
  options: { fetchImpl?: typeof fetch; allowedUploadOrigin?: string } = {}
): Promise<UploadedReviewMedia> {
  const fetchImpl = options.fetchImpl ?? fetch
  if (file.size <= 0) {
    throw new ReviewMediaUploadError('Selected file is empty.')
  }
  if (file.size > MAX_CLIENT_MEDIA_BYTES) {
    throw new ReviewMediaUploadError(
      'File exceeds the 10 MB limit. Please compress or trim your photo/video to under 10 MB before uploading.'
    )
  }

  const mime = (file.type || '').toLowerCase()
  const nameLower = file.name.toLowerCase()
  const isVideo = mime === 'video/mp4' || nameLower.endsWith('.mp4')
  const isImage =
    ALLOWED_IMAGE_MIME.has(mime) ||
    /\.(jpe?g|png|webp|gif)$/i.test(nameLower)

  if (!isImage && !isVideo) {
    throw new ReviewMediaUploadError(
      'Unsupported file format. Please choose JPG, PNG, WebP, GIF, or MP4 (max 10 MB).'
    )
  }

  if (isVideo) {
    const prepareRes = await fetchImpl('/account/api/review-video-upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'prepare',
        bytes: file.size,
      }),
    })

    if (prepareRes.status === 401 || prepareRes.status === 429) {
      const errBody = (await prepareRes.json().catch(() => null)) as {
        code?: string
        message?: string
      } | null
      throw new ReviewMediaUploadError(
        errBody?.message ||
          (prepareRes.status === 401
            ? 'Please sign in to continue.'
            : 'Too many uploads right now. Please wait a moment and try again.'),
        {
          status: prepareRes.status,
          code: errBody?.code,
          retryAfter: prepareRes.headers.get('retry-after'),
        }
      )
    }

    if (prepareRes.ok) {
      const prepared = (await prepareRes.json()) as {
        url: string
        headers?: Record<string, string>
        receipt: string
      }

      const safePutUrl = validateClientR2UploadUrl(
        prepared.url,
        options.allowedUploadOrigin
      )
      if (!safePutUrl) {
        throw new ReviewMediaUploadError(
          'Video upload destination failed security verification.'
        )
      }

      const putHeaders = buildDirectVideoPutHeaders(prepared.headers)
      const putRes = await fetchImpl(safePutUrl, {
        method: 'PUT',
        headers: putHeaders,
        body: file,
        credentials: 'omit',
        redirect: 'error',
      })
      if (!putRes.ok) {
        throw new ReviewMediaUploadError(
          'Video upload failed during storage transfer. Please try again.'
        )
      }

      const completeRes = await fetchImpl('/account/api/review-video-upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          action: 'complete',
          receipt: prepared.receipt,
        }),
      })
      const completeBody = (await completeRes.json().catch(() => null)) as {
        url?: string
        type?: 'video'
        code?: string
        message?: string
      } | null

      if (!completeRes.ok || !completeBody?.url) {
        throw new ReviewMediaUploadError(
          completeBody?.message || 'Unable to finalize video upload. Please try again.',
          {
            status: completeRes.status,
            code: completeBody?.code,
            retryAfter: completeRes.headers.get('retry-after'),
          }
        )
      }

      return { type: 'video', url: completeBody.url }
    }
    // Fall through to binary /account/api/review-media when prepare is unavailable
  }

  const buffer = await file.arrayBuffer()
  const res = await fetchImpl('/account/api/review-media', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    },
    body: buffer,
  })
  const data = (await res.json().catch(() => null)) as {
    url?: string
    type?: 'image' | 'video'
    code?: string
    message?: string
  } | null

  if (!res.ok || !data?.url) {
    throw new ReviewMediaUploadError(
      data?.message || 'Media upload failed. Please try again.',
      {
        status: res.status,
        code: data?.code,
        retryAfter: res.headers.get('retry-after'),
      }
    )
  }

  return {
    type: data.type === 'video' ? 'video' : 'image',
    url: data.url,
  }
}
