import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import { enqueueWebsiteJob } from '../../worker/enqueue'
import { PRIORITY_LOW } from '../../worker/priorities'

export const task = 'review_media_optimize'
export const cdn = 'https://img.3654u.top/'
export type Media = { type: 'video' | 'image'; url: string }

export function sourceKey(media: Media) {
  if (typeof media?.url !== 'string' || !media.url.startsWith(cdn)) return
  let key
  try { key = decodeURIComponent(media.url.slice(cdn.length)) } catch { return }
  if (key.length > 1024 || !/^(?:c365|judgeme|reviews|videos|wp-content\/uploads|uploads)\//.test(key) ||
      /[\\%?#:\p{Cc}]|(?:^|\/)(?:\.{0,2}|[^/]*private[^/]*|pending-[^/]*|review-media-opt)(?:\/|$)/iu.test(key)) return
  if (media.type === 'video' && /\.(mp4|mov)$/i.test(key)) return key
  if (media.type === 'image' && /\.(jpe?g|webp|png)$/i.test(key)) return key
}

export function enqueueReview(db: Pool, media: Media) {
  if (!sourceKey(media)) throw Error('Invalid review source')
  return enqueueWebsiteJob(db, task, { type: media.type, url: media.url }, {
    jobKey: task + ':' + createHash('sha256').update(media.url).digest('hex'),
    jobKeyMode: 'preserve_run_at', priority: PRIORITY_LOW + 10, queueName: task, maxAttempts: 10,
  })
}

// Always run after the review commit. Queue downtime must not fail a submission.
// The same backfill scan also recovers any missed notifications.
export function scheduleReviewVideos(db: Pool, items: Media[]) {
  const videos = new Set(items.filter(m => m?.type === 'video' && sourceKey(m)).map(m => m.url))
  void (async () => {
    for (const url of videos) {
      try { await enqueueReview(db, { type: 'video', url }) }
      catch { console.warn('Review video enqueue failed. Run review media backfill.') }
    }
  })()
}
