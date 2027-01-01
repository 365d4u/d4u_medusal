import { reviewInputLimit } from '../container/policy.mjs'

export interface ReviewSource {
  source_key: string
  size: number
  etag: string
  mime: string
}

export const reviewPrefix = 'c365/review-media-opt'
export const reviewOutput = /^c365\/review-media-opt\/([a-f0-9]{2})\/\1[a-f0-9]{62}\.(webp|mp4)$/

// The public bucket also holds private chat objects. Never accept an arbitrary
// bucket, URL, staging key or destination through this API.
export function reviewExtension(key: unknown) {
  if (typeof key !== 'string' || key.length > 1024 ||
    !/^(?:c365|judgeme|reviews|videos|wp-content\/uploads|uploads)\//.test(key) ||
    /[\\%?#:\p{Cc}]|(?:^|\/)(?:\.{0,2}|[^/]*private[^/]*|pending-[^/]*|review-media-opt)(?:\/|$)/iu.test(key))
    return
  return /\.(mp4|mov|jpg|jpeg|png|webp)$/i.exec(key)?.[1].toLowerCase()
}

export function reviewKind(source: ReviewSource) {
  const ext = reviewExtension(source.source_key)
  if (!ext || !source.etag || !Number.isSafeInteger(source.size) ||
      source.size < 1 || source.size > reviewInputLimit) return
  if (ext === 'mov' || ext === 'mp4')
    return ['video/mp4','video/quicktime'].includes(source.mime) ? 'video' : undefined
  if (['image/jpeg','image/webp','image/png'].includes(source.mime)) return 'image'
}

// Two originals may encode to identical bytes. Bind the source key into the
// address so each display URL has exactly one inverse during rollback.
export async function reviewKey(source: string, sha256: string, ext: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source + '\n' + sha256))
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('')
  return reviewPrefix + '/' + hash.slice(0,2) + '/' + hash + '.' + ext
}
