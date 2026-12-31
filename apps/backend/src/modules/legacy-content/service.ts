import { randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import { database } from '../payment-shared/security'

export const LEGACY_CONTENT = 'legacyContent'

export interface ContentRecordRow {
  id: string
  key: string
  payload: any
  created_at: Date
  updated_at: Date
  deleted_at: Date | null
}

export interface ContentRecordFilter {
  id?: string | string[]
  key?: string | string[]
}

export interface ContentRecordListConfig {
  take?: number
  skip?: number
  order?: Partial<Record<'id' | 'key' | 'created_at' | 'updated_at', 'ASC' | 'DESC' | 'asc' | 'desc'>>
}

export interface CreateContentRecordInput {
  id?: string
  key: string
  payload: unknown
}

export interface UpdateContentRecordInput {
  id: string
  payload: unknown
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

const ORDER_COLUMNS = new Set(['id', 'key', 'created_at', 'updated_at'])

export default class LegacyContentService {
  constructor(private readonly injectedDb?: Connection) {}

  get db(): Connection {
    return this.injectedDb ?? database(process.env.DATABASE_URL!)
  }

  async listContentRecords(filter: ContentRecordFilter = {}, config: ContentRecordListConfig = {}): Promise<ContentRecordRow[]> {
    const clauses = ['deleted_at IS NULL']
    const params: unknown[] = []
    const addFilter = (column: 'id' | 'key', value: string | string[] | undefined) => {
      if (value === undefined) return
      if (Array.isArray(value)) {
        params.push(value)
        clauses.push(`${column} = ANY($${params.length}::text[])`)
      } else {
        params.push(value)
        clauses.push(`${column} = $${params.length}`)
      }
    }
    addFilter('id', filter.id)
    addFilter('key', filter.key)

    const orderParts: string[] = []
    if (config.order) {
      for (const [col, dir] of Object.entries(config.order)) {
        if (!ORDER_COLUMNS.has(col) || !dir) continue
        orderParts.push(`${col} ${dir.toUpperCase() === 'DESC' ? 'DESC' : 'ASC'}`)
      }
    }
    let sql = `SELECT id, key, payload, created_at, updated_at, deleted_at FROM d4u_content_record WHERE ${clauses.join(' AND ')}`
    if (orderParts.length) sql += ` ORDER BY ${orderParts.join(', ')}`
    if (typeof config.take === 'number' && Number.isFinite(config.take)) {
      params.push(Math.max(0, Math.trunc(config.take)))
      sql += ` LIMIT $${params.length}`
    }
    if (typeof config.skip === 'number' && Number.isFinite(config.skip) && config.skip > 0) {
      params.push(Math.trunc(config.skip))
      sql += ` OFFSET $${params.length}`
    }
    return (await this.db.query<ContentRecordRow>(sql, params)).rows
  }

  async createContentRecords(input: CreateContentRecordInput): Promise<ContentRecordRow>
  async createContentRecords(input: CreateContentRecordInput[]): Promise<ContentRecordRow[]>
  async createContentRecords(input: CreateContentRecordInput | CreateContentRecordInput[]): Promise<ContentRecordRow | ContentRecordRow[]> {
    const insertOne = async (item: CreateContentRecordInput) => {
      const id = item.id ?? `d4u_cr_${randomUUID().replace(/-/g, '')}`
      const { rows } = await this.db.query<ContentRecordRow>(
        `INSERT INTO d4u_content_record (id, key, payload, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, now(), now())
         RETURNING id, key, payload, created_at, updated_at, deleted_at`,
        [id, item.key, JSON.stringify(item.payload)],
      )
      return rows[0]
    }
    if (Array.isArray(input)) {
      const results: ContentRecordRow[] = []
      for (const item of input) results.push(await insertOne(item))
      return results
    }
    return insertOne(input)
  }

  async updateContentRecords(input: UpdateContentRecordInput): Promise<ContentRecordRow | undefined>
  async updateContentRecords(input: UpdateContentRecordInput[]): Promise<ContentRecordRow[]>
  async updateContentRecords(input: UpdateContentRecordInput | UpdateContentRecordInput[]): Promise<ContentRecordRow | ContentRecordRow[] | undefined> {
    const updateOne = async (item: UpdateContentRecordInput) => {
      const { rows } = await this.db.query<ContentRecordRow>(
        `UPDATE d4u_content_record
         SET payload = $2::jsonb, updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING id, key, payload, created_at, updated_at, deleted_at`,
        [item.id, JSON.stringify(item.payload)],
      )
      return rows[0]
    }
    if (Array.isArray(input)) {
      const results: ContentRecordRow[] = []
      for (const item of input) {
        const updated = await updateOne(item)
        if (updated) results.push(updated)
      }
      return results
    }
    return updateOne(input)
  }

  async upsertContentRecord(key: string, payload: unknown): Promise<ContentRecordRow> {
    const id = `d4u_cr_${randomUUID().replace(/-/g, '')}`
    const { rows } = await this.db.query<ContentRecordRow>(
      `INSERT INTO d4u_content_record (id, key, payload, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, now(), now())
       ON CONFLICT (key) WHERE deleted_at IS NULL
       DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()
       RETURNING id, key, payload, created_at, updated_at, deleted_at`,
      [id, key, JSON.stringify(payload)],
    )
    return rows[0]
  }

  async softDeleteContentRecords(filter: ContentRecordFilter): Promise<number> {
    const clauses = ['deleted_at IS NULL']
    const params: unknown[] = []
    if (filter.id !== undefined) {
      params.push(Array.isArray(filter.id) ? filter.id : [filter.id])
      clauses.push(`id = ANY($${params.length}::text[])`)
    }
    if (filter.key !== undefined) {
      params.push(Array.isArray(filter.key) ? filter.key : [filter.key])
      clauses.push(`key = ANY($${params.length}::text[])`)
    }
    if (params.length === 0) return 0
    const result = await this.db.query<{ id: string }>(
      `UPDATE d4u_content_record SET deleted_at = now(), updated_at = now() WHERE ${clauses.join(' AND ')} RETURNING id`,
      params,
    )
    return result.rows.length
  }
}

let defaultService: LegacyContentService | undefined

export function legacyContentService(scope?: ScopeLike): LegacyContentService {
  const injected = scope?.resolve<LegacyContentService>(LEGACY_CONTENT, { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new LegacyContentService())
}
