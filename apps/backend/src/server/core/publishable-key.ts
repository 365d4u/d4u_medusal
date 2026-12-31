import type { Pool, QueryResultRow } from 'pg'
import { sharedPool } from '../../db/pool'

export const PUBLISHABLE_KEY_HEADER = 'x-publishable-api-key'
export const DEFAULT_PUBLISHABLE_KEY_CACHE_TTL_MS = 60_000
export const DEFAULT_PUBLISHABLE_KEY_CACHE_MAX = 512

export interface PublishableKeyContext {
  key: string
  sales_channel_ids: string[]
}

export interface PublishableKeyQueryRunner {
  query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>
}

export interface PublishableKeyValidatorOptions {
  db?: () => PublishableKeyQueryRunner
  ttlMs?: number
  maxEntries?: number
  now?: () => number
}

export type PublishableKeyCheckResult =
  | { ok: true; context: PublishableKeyContext }
  | { ok: false; status: 400; body: { type: 'not_allowed'; message: string } }

interface CachedKeyEntry {
  id: string
  token: string
  revokedAtMs: number | null
  salesChannelIds: string[]
  expiresAt: number
}

interface ApiKeyRow extends QueryResultRow {
  id: string
  token: string
  revoked_at: Date | string | null
  sales_channel_ids: string[] | null
}

const MISSING_KEY_MESSAGE =
  `Publishable API key required in the request header: ${PUBLISHABLE_KEY_HEADER}. ` +
  'You can manage your keys in settings in the dashboard.'
const INVALID_KEY_MESSAGE = 'A valid publishable key is required to proceed with the request'

const PUBLISHABLE_KEY_SQL = `
SELECT
  k.id,
  k.token,
  k.revoked_at,
  COALESCE(
    ARRAY(
      SELECT l.sales_channel_id
      FROM publishable_api_key_sales_channel l
      WHERE l.publishable_key_id = k.id
        AND l.deleted_at IS NULL
      ORDER BY l.sales_channel_id
    ),
    ARRAY[]::text[]
  ) AS sales_channel_ids
FROM api_key k
WHERE k.token = $1
  AND k.type = 'publishable'
  AND k.deleted_at IS NULL
LIMIT 1
`

function normalizeHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return (value[0] ?? '').trim()
  return typeof value === 'string' ? value.trim() : ''
}

function parseTimestampMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null
  const ms = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

export function createPublishableKeyValidator(options: PublishableKeyValidatorOptions = {}) {
  const getDb = options.db ?? ((): Pool => sharedPool())
  const ttlMs = options.ttlMs ?? DEFAULT_PUBLISHABLE_KEY_CACHE_TTL_MS
  const maxEntries = options.maxEntries ?? DEFAULT_PUBLISHABLE_KEY_CACHE_MAX
  const now = options.now ?? Date.now
  const cache = new Map<string, CachedKeyEntry>()

  function cacheSet(token: string, entry: CachedKeyEntry) {
    if (ttlMs <= 0 || maxEntries <= 0) return
    if (cache.has(token)) cache.delete(token)
    else if (cache.size >= maxEntries) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(token, entry)
  }

  async function validate(headerValue: string | string[] | undefined): Promise<PublishableKeyCheckResult> {
    const token = normalizeHeader(headerValue)
    if (!token) {
      return {
        ok: false,
        status: 400,
        body: { type: 'not_allowed', message: MISSING_KEY_MESSAGE },
      }
    }

    const currentMs = now()
    const cached = cache.get(token)
    if (cached) {
      if (cached.expiresAt > currentMs) {
        if (cached.revokedAtMs !== null && cached.revokedAtMs <= currentMs) {
          cache.delete(token)
          return {
            ok: false,
            status: 400,
            body: { type: 'not_allowed', message: INVALID_KEY_MESSAGE },
          }
        }
        return {
          ok: true,
          context: { key: cached.token, sales_channel_ids: [...cached.salesChannelIds] },
        }
      }
      cache.delete(token)
    }

    const { rows } = await getDb().query<ApiKeyRow>(PUBLISHABLE_KEY_SQL, [token])
    const row = rows[0]
    if (!row) {
      return {
        ok: false,
        status: 400,
        body: { type: 'not_allowed', message: INVALID_KEY_MESSAGE },
      }
    }

    const revokedAtMs = parseTimestampMs(row.revoked_at)
    if (revokedAtMs !== null && revokedAtMs <= currentMs) {
      return {
        ok: false,
        status: 400,
        body: { type: 'not_allowed', message: INVALID_KEY_MESSAGE },
      }
    }

    const salesChannelIds = Array.isArray(row.sales_channel_ids)
      ? row.sales_channel_ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []

    cacheSet(token, {
      id: row.id,
      token: row.token,
      revokedAtMs,
      salesChannelIds,
      expiresAt: currentMs + ttlMs,
    })

    return {
      ok: true,
      context: { key: row.token, sales_channel_ids: [...salesChannelIds] },
    }
  }

  return {
    validate,
    clearCache() {
      cache.clear()
    },
    cacheSize() {
      return cache.size
    },
  }
}
