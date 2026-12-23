import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { contentIds, type CliStaffUser } from '../../shared/contracts'
import { bad, managementDb } from '../store-management'

export type Query = Record<string, unknown>
export type Actor = Pick<CliStaffUser, 'user_id' | 'name'>

// Match store-management and storefront feedback locks, including first insert.
export async function changeContent<T>(keys: string[], actor: Actor, action: string,
  change: (db: PoolClient) => Promise<{ result: T; changed: string[] }>) {
  const db = await managementDb().connect()
  try {
    await db.query('BEGIN')
    for (const key of [...keys].sort()) await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const { result, changed } = await change(db)
    if (changed.length) {
      // Audit only identities and affected keys, never contact data or whole Feishu snapshots.
      await saveContent(db, 'admin-event:' + randomUUID(), {
        event: 'catalog-cli', actor: actor.user_id, actor_name: actor.name, subject: keys[0],
        action, ids: changed, at: new Date().toISOString(),
      }, true)
    }
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

export async function saveContent(db: PoolClient, key: string, payload: unknown, insertOnly = false) {
  const conflict = insertOnly ? 'NOTHING' : 'UPDATE SET payload=EXCLUDED.payload,updated_at=now()'
  await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO ` + conflict,
    ['content_' + randomUUID(), key, JSON.stringify(payload)])
}

export function lookup<T>(ids: string[], items: T[], matches: (item: T, id: string) => boolean) {
  const found = new Set<T>(), missing: string[] = []
  for (const id of ids) {
    const rows = items.filter(row => matches(row, id))
    if (rows.length > 1) throw bad('Ambiguous ID: ' + id)
    if (rows.length) found.add(rows[0])
    else missing.push(id)
  }
  return { rows: [...found], missing }
}

export function queryIds(query: Query) {
  return contentIds(typeof query.ids === 'string' ? query.ids.split(',') : [])
}

export function pagination(query: Query, defaultLimit = 25) {
  for (const value of [query.limit, query.offset]) {
    if (value !== undefined && (typeof value !== 'string' || !/^\d+$/.test(value))) throw bad('Invalid pagination')
  }
  const limit = Number(query.limit ?? defaultLimit), offset = Number(query.offset ?? 0)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    throw bad('Invalid pagination (limit 1–100)')
  return { limit, offset }
}

export function list<T extends { status: string }>(items: T[], query: Query, statuses: readonly string[],
  search: (item: T) => unknown[]) {
  const { status = 'all', q = '' } = query
  const { limit, offset } = pagination(query)
  if (typeof q !== 'string' || typeof status !== 'string' || (status !== 'all' && !statuses.includes(status)))
    throw bad('Invalid list filters')
  const filtered = items.filter(row => (status === 'all' || row.status === status ||
    (status === 'draft' && row.status === 'draft_changes')) &&
    (!q || search(row).join(' ').toLowerCase().includes(q.toLowerCase())))
  return { rows: filtered.slice(offset, offset + limit), count: filtered.length, limit, offset }
}
