import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { websiteTransaction } from '../../worker/enqueue'
import { optimizedReviewUrl } from '../../shared/contracts/content-cli'
import { sourceKey, type Media } from './queue'

const mapKey = 'reviews:media-opt-map'
export type Entry = {
  status: 'optimized' | 'skipped_not_smaller' | 'rolled_back'
  original_bytes: number
  original_mime: string
  original_etag: string
  optimized_bytes: number
  optimized_mime: string
  optimized_url: string
  media_type: Media['type']
  updated_at: string
}
type State = Record<string, Entry | {status: 'failed'; updated_at: string}>
type Document = { reviews: {media?: Media[]}[]; revision?: number }

async function read(db: Pool | PoolClient, lock = false) {
  // Use the same advisory lock as the admin, CLI and storefront writers, including
  // first creation of the mapping. No network requests while either row is locked.
  if (lock) await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['reviews'])
  const { rows } = await db.query(
    'SELECT key,payload FROM d4u_content_record WHERE key IN ($1,$2) AND deleted_at IS NULL ORDER BY key' +
    (lock ? ' FOR UPDATE' : ''), ['reviews', mapKey])
  const doc: Document = rows.find(row => row.key === 'reviews')?.payload ?? { reviews: [] }
  const state: State = rows.find(row => row.key === mapKey)?.payload ?? {}
  const media = doc.reviews.flatMap(r => Array.isArray(r?.media) ? r.media.filter(Boolean) : [])
  return { doc, media, state }
}

export function snapshot(db: Pool) { return read(db) }

type Snapshot = Awaited<ReturnType<typeof read>>
async function save(tx: PoolClient, {doc, state}: Snapshot, changed: boolean) {
  if (changed) {
    doc.revision = Number(doc.revision ?? 0) + 1
    await tx.query("UPDATE d4u_content_record SET payload=$1,updated_at=now() WHERE key='reviews' AND deleted_at IS NULL",
      [JSON.stringify(doc)])
  }
  await tx.query('INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ' +
    'ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()',
    ['content_' + randomUUID(), mapKey, JSON.stringify(state)])
}

export function recordResult(db: Pool, original: Media, result: Entry | undefined) {
  return websiteTransaction(db, async tx => {
    const current = await read(tx, true)
    const previous = current.state[original.url]
    const matches = current.media.filter(m => m.type === original.type && m.url === original.url)
    if (!matches.length) return
    if (previous && previous.status !== 'failed') {
      if (previous.status !== 'optimized' || result?.optimized_url !== previous.optimized_url) return
    }
    if (result?.status === 'optimized') {
      for (const m of matches) m.url = result.optimized_url
    }
    current.state[original.url] = result ?? { status: 'failed', updated_at: new Date().toISOString() }
    await save(tx, current, result?.status === 'optimized')
  })
}

export async function rollback(db: Pool, url: string | undefined, dryRun: boolean) {
  const restore = async (current: Snapshot, tx?: PoolClient) => {
    let restored = 0
    const urls: string[] = []
    for (const [original, entry] of Object.entries(current.state)) {
      if (entry.status !== 'optimized' || (url !== undefined && url !== original)) continue
      if (!sourceKey({ type: entry.media_type, url: original }) || !optimizedReviewUrl(entry.optimized_url))
        throw Error('Invalid rollback mapping')
      for (const m of current.media) {
        if (m.url !== entry.optimized_url || m.type !== entry.media_type) continue
        m.url = original
        restored++
      }
      // Retain both URLs and suppress queued retries after operator rollback.
      entry.status = 'rolled_back'
      entry.updated_at = new Date().toISOString()
      urls.push(original)
    }
    if (tx && urls.length) await save(tx, current, restored > 0)
    return { dryRun, restored, urls }
  }
  if (dryRun) return restore(await read(db))
  return websiteTransaction(db, async tx => restore(await read(tx, true), tx))
}
