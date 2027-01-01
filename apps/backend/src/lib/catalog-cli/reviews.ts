import { randomUUID } from 'node:crypto'
import {
  confirmedContentIds, isContentVideo, reviewStatuses, validateReviewManifest,
  type ReviewStatus, type ReviewSourcePlatform, type ReviewSummary,
} from '../../shared/contracts'
import { bad, contentRecord, validateReview, validateReviewOptions, reviewOptions } from '../store-management'
import { validCliMedia } from '../media-storage'
import { managementDb } from '../content-record-store'
import { scheduleReviewVideos } from '../review-media/queue'
import { changeContent, list, lookup, queryIds, saveContent, type Actor, type Query } from './content'
import { origins } from './reads'

interface Review {
  id: string
  source_id?: string
  source_platform?: ReviewSourcePlatform
  reviewer_name: string
  rating: number
  title?: string
  store_reply?: string
  content: string
  status: ReviewStatus
  review_date: string
  helpful_count?: number
  pinned?: boolean
  is_pinned?: boolean
  media?: { type: string; url: string }[]
}
const key = 'reviews'
const matches = (row: Review, id: string) => String(row.id) === id || row.source_id === id
function summary(row: Review, revision: number): ReviewSummary {
  return {
    ...(row.source_platform && { source_platform: row.source_platform }),
    id: String(row.id), source_id: row.source_id ?? null, reviewer_name: row.reviewer_name,
    rating: row.rating, title: row.title ?? '', content_preview: String(row.content ?? '').slice(0, 180),
    status: row.status || 'approved', review_date: row.review_date, media_count: row.media?.length ?? 0,
    has_video: !!row.media?.some(m => m.type === 'video'), revision,
  }
}

export async function reviews(action: string, actor: Actor, body: unknown, query: Query) {
  const public_url = origins().storefront_origin + '/customer-says'
  if (action === 'policy') return reviewOptions()
  if (action === 'save-policy') {
    const settings = validateReviewOptions(body)
    const policyKey = 'settings:reviews'
    return changeContent([policyKey], actor, 'reviews.policy', async db => {
      const old = await contentRecord(policyKey, db)
      const revision = old?.revision ?? 0
      if ((body as { revision?: number }).revision !== revision) throw bad('Settings changed. Reload first.')
      const result = { ...settings, revision: revision + 1 }
      await saveContent(db, policyKey, result)
      return { result, changed: [policyKey] }
    })
  }
  if (action === 'list' || action === 'status') {
    const doc = await contentRecord(key)
    const rows: Review[] = doc?.reviews ?? []
    const revision = Number(doc?.revision ?? 0)
    if (action === 'status') {
      const { rows: found, missing } = lookup(queryIds(query), rows, matches)
      return { reviews: found.map(row => query.detail === '1' ? {
        ...summary(row, revision), content: row.content, store_reply: row.store_reply, pinned: row.pinned ?? row.is_pinned ?? null,
        media: (row.media ?? []).map(({ type, url }) => ({ type, url })),
      } : summary(row, revision)), missing, revision, public_url }
    }
    const rating = query.rating
    if (rating !== undefined && (typeof rating !== 'string' || !/^[1-5]$/.test(rating))) throw bad('Invalid rating')
    const items = rows.filter(row => rating === undefined || Number(row.rating) === Number(rating))
      .map(row => ({ ...row, status: row.status || 'approved' }))
      .sort((a, b) => String(b.review_date).localeCompare(String(a.review_date)))
    const { rows: page, ...meta } = list(items, query, reviewStatuses,
      r => [r.id, r.source_id, r.reviewer_name, r.title, r.content, r.source_platform])
    return { reviews: page.map(row => summary(row, revision)), ...meta, revision, public_url, ...(rating && { rating: Number(rating) }) }
  }

  if (action === 'upsert') {
    const { reviewer_email, media, id, source_id, ...fields } = validateReviewManifest(body, false)
    if (media?.some(url => !validCliMedia(url))) throw bad('Expected store media in the current environment')
    const result = await changeContent([key], actor, 'reviews.upsert', async db => {
      const doc = await contentRecord(key, db)
      const rows: Review[] = doc?.reviews ?? []
      // Reserve both aliases. A source slug must never retarget another review by ID.
      const byId = id && rows.find(r => String(r.id) === id)
      const bySource = source_id && rows.find(r => r.source_id === source_id)
      const prior = byId || bySource || undefined
      if (rows.some(r => r !== prior && ((id && matches(r, id)) || (source_id && matches(r, source_id)))) ||
          (id && prior && !byId) || (source_id && prior?.source_id && !bySource))
        throw bad('Review id and source_id conflict')
      const reviewId = id ?? (prior ? String(prior.id) : randomUUID())
      const item: Review = {
        ...prior,
        ...validateReview({
          ...prior, ...fields, status: 'pending',
          media: media?.map(url => ({ url, type: isContentVideo(url) ? 'video' : 'image' })) ?? prior?.media,
        }, false, prior?.media),
        ...(fields.store_reply !== undefined && { store_reply: fields.store_reply.trim() }),
        rating: fields.rating, id: reviewId, source_id: source_id ?? prior?.source_id,
      }
      if (prior) rows[rows.indexOf(prior)] = item
      else rows.unshift(item)
      if (reviewer_email) {
        // First writer wins, including prior customer and guest submissions.
        await saveContent(db, 'review-private:reviews:' + reviewId, { review_id: reviewId, email: reviewer_email }, true)
      }
      const revision = Number(doc?.revision ?? 0) + 1
      await saveContent(db, key, { ...doc, reviews: rows, total: rows.length, revision })
      return { changed: [reviewId], result: { ...summary(item, revision), action: prior ? 'updated' : 'created', public_url } }
    })
    if (media) scheduleReviewVideos(managementDb(), media.map(url => ({ type: isContentVideo(url) ? 'video' : 'image', url })))
    return result
  }

  if (action !== 'moderate') throw bad('Unknown review action')
  const { ids, status } = confirmedContentIds(body, true)
  return changeContent([key], actor, 'reviews.moderate.' + status, async db => {
    const doc = await contentRecord(key, db)
    const reviews: Review[] = doc?.reviews ?? []
    const { rows, missing } = lookup(ids, reviews, matches)
    const revision = Number(doc?.revision ?? 0) + Number(rows.length > 0)
    for (const row of rows) row.status = status
    if (rows.length) await saveContent(db, key, { ...doc, reviews, revision, total: reviews.length })
    const updated = rows.map(r => summary(r, revision))
    const failed = missing.map(id => ({ id, message: 'Review not found' }))
    return { changed: updated.map(r => r.id), result: { updated, failed, revision, public_url } }
  })
}
