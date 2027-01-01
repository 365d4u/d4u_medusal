import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { Pool } from 'pg'
import { processor } from '../pds-media/client'
import { optimizedReviewUrl } from '../../shared/contracts/content-cli'
import { cdn, sourceKey, type Media } from './queue'
import { recordResult, snapshot, type Entry } from './store'

type Head = { source_key: string; size: number; mime: string; etag: string }
const mov = (media: Media, mime: string) => /\.mov$/i.test(media.url) || mime === 'video/quicktime'
export function eligible(media: Media, bytes: number, mime: string) {
  if (!sourceKey(media) || !Number.isSafeInteger(bytes) || bytes <= 0) return false
  return media.type === 'video'
    ? ['video/mp4', 'video/quicktime'].includes(mime) && (mov(media, mime) || bytes > 2 * 1024 ** 2)
    : ['image/jpeg', 'image/webp', 'image/png'].includes(mime) && bytes > 500 * 1024
}

async function head(key: string, call: typeof processor): Promise<Head> {
  const info = await call('/review-media/head', { source_key: key })
  if (info?.source_key !== key || !info.etag || !Number.isSafeInteger(info.size) || info.size <= 0 ||
      typeof info.mime !== 'string') throw Error('Invalid review media HEAD')
  return info
}

export async function inspect(media: Media, call = processor) {
  const key = sourceKey(media)
  if (!key) return
  const info = await head(key, call)
  if (info.size > 120 * 1024 ** 2) throw Error('Review media exceeds input limit')
  if (eligible(media, info.size, info.mime)) return info
}

async function convert(media: Media, source: Head, call: typeof processor, delay: number): Promise<Entry> {
  const { slot, job_id, status } = await call('/review-media/jobs', { source_key: source.source_key })
  if (status !== 'running' || !Number.isInteger(slot) || slot < 3 || slot > 15 ||
      typeof job_id !== 'string' || !/^[a-f0-9-]{36}$/.test(job_id)) throw Error('Invalid review submission')
  for (let i = 0; i < 750; i++) {
    await wait(delay)
    const receipt = await call('/jobs/' + slot + '/' + job_id)
    if (receipt.slot !== slot || receipt.job_id !== job_id) throw Error('Mismatched job')
    if (receipt.status === 'running') continue
    const result = receipt.result
    const ext = media.type === 'image' ? 'webp' : 'mp4'
    const mime = media.type + '/' + ext
    if (receipt.status !== 'completed' || result?.source?.etag !== source.etag ||
        result.source.source_key !== source.source_key || result.source_bytes !== source.size ||
        result.source.mime !== source.mime || result.content_type !== mime ||
        !Number.isSafeInteger(result.bytes) || result.bytes < 1 || result.bytes > 25 * 1024 ** 2 ||
        typeof result.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.sha256)) throw Error('Invalid review result')
    const hash = createHash('sha256').update(source.source_key + '\n' + result.sha256).digest('hex')
    const key = 'c365/review-media-opt/' + hash.slice(0,2) + '/' + hash + '.' + ext
    if (result.r2_key !== key) throw Error('Invalid review key')
    return {
      status: mov(media, source.mime) || result.bytes < source.size ? 'optimized' : 'skipped_not_smaller',
      media_type: media.type, original_bytes: source.size, original_mime: source.mime, original_etag: source.etag,
      optimized_url: cdn + key, optimized_mime: mime, optimized_bytes: result.bytes,
      updated_at: new Date().toISOString(),
    }
  }
  throw Error('Review processing timed out')
}

export async function optimizeReview(db: Pool, media: Media, call = processor, delay = 5000) {
  if (!sourceKey(media)) throw Error('Invalid review source')
  const { media: items, state } = await snapshot(db)
  if (!items.some(m => m.type === media.type && m.url === media.url)) return
  const prior = state[media.url]
  if (prior?.status === 'rolled_back' || prior?.status === 'skipped_not_smaller') return
  try {
    const source = await inspect(media, call)
    if (!source) return
    // A new review can reuse an old original. Revalidate the stored artifact
    // without running the encoder again.
    const entry = prior?.status === 'optimized' ? prior : await convert(media, source, call, delay)
    if (entry.status === 'optimized') {
      if (!optimizedReviewUrl(entry.optimized_url) || entry.original_etag !== source.etag || entry.original_bytes !== source.size ||
          entry.original_mime !== source.mime || entry.media_type !== media.type) throw Error('Stale review mapping')
      const stored = await head(entry.optimized_url.slice(cdn.length), call)
      if (stored.size !== entry.optimized_bytes || stored.mime !== entry.optimized_mime ||
          stored.mime !== (media.type === 'video' ? 'video/mp4' : 'image/webp') ||
          (!mov(media, source.mime) && stored.size >= source.size)) throw Error('Invalid stored review object')
    }
    await recordResult(db, media, entry)
  } catch {
    await recordResult(db, media, undefined)
    throw Error('Review media optimization failed')
  }
}
