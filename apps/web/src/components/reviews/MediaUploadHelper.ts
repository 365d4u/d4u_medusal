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

/**
 * Uploads a customer review or discussion photo/video through our same-origin BFF:
 * - Images (JPG/PNG/WebP/GIF, <=10 MiB): raw binary POST `/shop/api/review-media`
 * - MP4 videos (<=10 MiB): 2-stage direct R2 upload via `/shop/api/review-video-upload`
 *   (prepare -> PUT to signed R2 URL -> complete), falling back to `/shop/api/review-media`
 *   if direct R2 staging is unavailable in a dev environment.
 */
export async function uploadReviewMediaFile(
  file: File
): Promise<UploadedReviewMedia> {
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
    const prepareRes = await fetch('/shop/api/review-video-upload', {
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

      const putHeaders: Record<string, string> = {
        ...(prepared.headers ?? {}),
        'Content-Type': 'video/mp4',
      }
      const putRes = await fetch(prepared.url, {
        method: 'PUT',
        headers: putHeaders,
        body: file,
      })
      if (!putRes.ok) {
        throw new Error('Video upload failed during storage transfer. Please try again.')
      }

      const completeRes = await fetch('/shop/api/review-video-upload', {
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
  const res = await fetch('/shop/api/review-media', {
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
