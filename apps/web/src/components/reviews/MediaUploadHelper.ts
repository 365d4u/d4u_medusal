export interface UploadedReviewMedia {
  type: 'image' | 'video'
  url: string
}

export const MAX_CLIENT_MEDIA_BYTES = 10 * 1024 * 1024 // 10 MiB

const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

const R2_STORAGE_HOST_PATTERN = /^[a-z0-9][a-z0-9.-]*\.r2\.cloudflarestorage\.com$/i
const ALLOWED_DIRECT_PUT_HEADER_PATTERN = /^(?:content-type|content-md5|x-amz-[a-z0-9-]+)$/i

/**
 * Validates that a prepared direct R2 upload destination is HTTPS, has no embedded
 * credentials, uses default port 443, and targets Cloudflare R2 storage (or an
 * explicit allowed origin passed in tests/runtime).
 */
export function validateClientR2UploadUrl(
  rawUrl: unknown,
  allowedOrigin?: string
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

  if (allowedOrigin) {
    try {
      const allowed = new URL(allowedOrigin)
      if (
        allowed.protocol === 'https:' &&
        !allowed.username &&
        !allowed.password &&
        allowed.port === '' &&
        allowed.origin.toLowerCase() === parsed.origin.toLowerCase()
      ) {
        return parsed.href
      }
    } catch {
      // ignore invalid override
    }
  }

  return R2_STORAGE_HOST_PATTERN.test(parsed.hostname.toLowerCase())
    ? parsed.href
    : null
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
 * Uploads a customer review or discussion photo/video through our same-origin BFF:
 * - Images (JPG/PNG/WebP/GIF, <=10 MiB): raw binary POST `/shop/api/review-media`
 * - MP4 videos (<=10 MiB): 2-stage direct R2 upload via `/shop/api/review-video-upload`
 *   (prepare -> PUT to signed R2 URL -> complete), falling back to `/shop/api/review-media`
 *   if direct R2 staging is unavailable in a dev environment.
 */
export async function uploadReviewMediaFile(
  file: File,
  options: { fetchImpl?: typeof fetch; allowedUploadOrigin?: string } = {}
): Promise<UploadedReviewMedia> {
  const fetchImpl = options.fetchImpl ?? fetch
  if (file.size <= 0) {
    throw new Error('Selected file is empty.')
  }
  if (file.size > MAX_CLIENT_MEDIA_BYTES) {
    throw new Error(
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
    throw new Error(
      'Unsupported file format. Please choose JPG, PNG, WebP, GIF, or MP4 (max 10 MB).'
    )
  }

  if (isVideo) {
    const prepareRes = await fetchImpl('/shop/api/review-video-upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'prepare',
        bytes: file.size,
      }),
    })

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
        throw new Error('Video upload destination failed security verification.')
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
        throw new Error('Video upload failed during storage transfer. Please try again.')
      }

      const completeRes = await fetchImpl('/shop/api/review-video-upload', {
        method: 'POST',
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
        message?: string
      } | null

      if (!completeRes.ok || !completeBody?.url) {
        throw new Error(
          completeBody?.message || 'Unable to finalize video upload. Please try again.'
        )
      }

      return { type: 'video', url: completeBody.url }
    }
    // Fall through to binary /shop/api/review-media when prepare is unavailable
  }

  const buffer = await file.arrayBuffer()
  const res = await fetchImpl('/shop/api/review-media', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    },
    body: buffer,
  })
  const data = (await res.json().catch(() => null)) as {
    url?: string
    type?: 'image' | 'video'
    message?: string
  } | null

  if (!res.ok || !data?.url) {
    throw new Error(data?.message || 'Media upload failed. Please try again.')
  }

  return {
    type: data.type === 'video' ? 'video' : 'image',
    url: data.url,
  }
}
