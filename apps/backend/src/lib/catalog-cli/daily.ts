import {
  confirmedContentIds, isContentVideo, validateDailyManifest, type DailyManifest, type DailySummary,
} from '../../shared/contracts'
import { bad, contentRecord, managementDb } from '../store-management'
import { validCliMedia } from '../media-storage'
import { changeContent, list, lookup, queryIds, saveContent, type Actor, type Query } from './content'
import { anchor, snapshot, timeline, timelineUrl } from './timeline'
import { indexKey, keyOf, limit, liveKey as live } from '../daily-sync/reconcile'

const drafts = 'daily_shipments_drafts'
type Draft = DailyManifest & {
  actor: string
  updated_at: string
  status: 'draft' | 'published' | 'draft_changes'
}
const recordId = (row: Draft) => 'cli:' + row.source_id
const matches = (row: Draft, id: string) => row.source_id === id || recordId(row) === id
function manifest(value: unknown) {
  const item = validateDailyManifest(value, false)
  if (item.media.some(url => !validCliMedia(url))) throw bad('Expected store media in the current environment')
  return item
}

function project(row: Draft) {
  // Revalidate persisted data at the publication boundary. No spreading private objects.
  const { source_id, product_code, completed_at, media } = row
  manifest({ source_id, product_code, completed_at, media })
  return { record_id: recordId(row), fields: {
    '产品编号': product_code, '时间': Date.parse(completed_at),
    '每日出货素材': media.map(media_url => ({ media_url, type: isContentVideo(media_url) ? 'video' : 'image' })),
  } }
}

function summary(row: Draft, anchor_id = anchor(row.product_code, 0)): DailySummary {
  const { source_id, product_code, completed_at, status } = row
  return { source_id, record_id: recordId(row), product_code, completed_at, status,
    media_count: row.media.length, has_video: row.media.some(isContentVideo), anchor_id, public_url: timelineUrl(anchor_id) }
}

async function view(action: string, query: Query) {
  // One read snapshot avoids mixing pre-publish drafts with post-publish public data.
  const { rows } = await managementDb().query('SELECT key,payload FROM d4u_content_record WHERE key=ANY($1::text[]) AND deleted_at IS NULL',
    [[drafts, live]])
  const docs = new Map(rows.map(row => [row.key, row.payload]))
  const privateItems: Draft[] = docs.get(drafts)?.items ?? []
  const detail = action === 'status' && query.detail === '1'
  const publicItems = timeline(snapshot(docs.get(live)).items, detail)
  const byId = new Map(publicItems.map(item => [item.record_id, item]))
  const managed = new Set(privateItems.map(recordId))
  const items = [...privateItems.map(row => {
    const current = byId.get(recordId(row))
    if (current && row.status === 'published') return current
    const item = summary({ ...row, status: current ? 'draft_changes' : 'draft' }, current?.anchor_id)
    return detail ? { ...item, media: row.media.map(url => ({ type: isContentVideo(url) ? 'video' : 'image', url })) } : item
  }), ...publicItems.filter(row => !managed.has(row.record_id))]
  if (action === 'status') {
    const { rows, missing } = lookup(queryIds(query), items, (row, id) => row.source_id === id || row.record_id === id)
    return { items: detail ? rows.map(row => ({ ...row, title: row.product_code })) : rows, missing }
  }
  items.sort((a, b) => (b.completed_at ? Date.parse(b.completed_at) : 0) - (a.completed_at ? Date.parse(a.completed_at) : 0))
  const { rows: page, ...meta } = list(items, query, ['draft','published'], r => [r.source_id, r.record_id, r.product_code])
  return { items: page, ...meta }
}

export async function daily(action: string, actor: Actor, body: unknown, query: Query) {
  if (action === 'list' || action === 'status') return view(action, query)
  if (action === 'upsert') {
    const input = manifest(body)
    return changeContent([drafts], actor, 'daily.upsert', async db => {
      const doc = await contentRecord(drafts, db)
      const items: Draft[] = doc?.items ?? []
      const index = items.findIndex(item => item.source_id === input.source_id)
      const row: Draft = { ...input, actor: actor.user_id, updated_at: new Date().toISOString(),
        status: index < 0 || items[index].status === 'draft' ? 'draft' : 'draft_changes' }
      if (index < 0) items.unshift(row)
      else items[index] = row
      await saveContent(db, drafts, { ...doc, items })
      return { changed: [row.source_id], result: { ...summary(row), action: index < 0 ? 'created' : 'updated' } }
    })
  }
  if (action !== 'publish' && action !== 'unpublish') throw bad('Unknown daily action')
  const { ids } = confirmedContentIds(body)
  const publish = action === 'publish'
  return changeContent([drafts, live], actor, 'daily.' + action, async db => {
    const doc = await contentRecord(drafts, db)
    const { rows, missing } = lookup<Draft>(ids, doc?.items ?? [], matches)
    const { items, payload } = snapshot(await contentRecord(live, db))
    if (publish) {
      const veto = new Set(Object.values((await contentRecord(indexKey, db))?.blocked ?? {}))
      if (rows.some(row => veto.has(keyOf(row.product_code)))) throw bad('This product is marked NO POST in Feishu')
    }
    const prepend: ReturnType<typeof project>[] = []
    const previousCount = items.length
    for (const row of rows) {
      const index = items.findIndex(item => item?.record_id === recordId(row))
      if (publish) {
        const projection = project(row)
        if (index < 0) prepend.push(projection)
        else items[index] = projection
      } else if (index >= 0) items.splice(index, 1)
      row.status = publish ? 'published' : 'draft'
      row.updated_at = new Date().toISOString()
      row.actor = actor.user_id
    }
    items.unshift(...prepend)
    if (rows.length) {
      if (publish && Buffer.byteLength(JSON.stringify(payload)) >= limit)
        throw bad('Publishing would exceed the 1.95 MiB timeline safety limit')
      if (publish || items.length !== previousCount) await saveContent(db, live, payload)
      await saveContent(db, drafts, doc)
    }
    const changed = rows.map(row => row.source_id)
    const failed = missing.map(id => ({ id, message: 'CLI draft not found' }))
    const indexed = new Map(timeline(items).map(item => [item.record_id, item]))
    const result = publish ? { published: rows.map(row => indexed.get(recordId(row))!), failed }
      : { unpublished: rows.map(row => summary(row)), failed }
    return { changed, result }
  })
}
