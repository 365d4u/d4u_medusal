import { randomBytes, randomInt } from 'node:crypto'
import type { Pool } from 'pg'
import type { Config } from './config'

export type Body = Record<string, unknown>
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
function code() {
  return Array.from({ length: 8 }, () => alphabet[randomInt(62)]).join('')
}

export function field(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !!value.trim() && !/[\x00-\x1f]/.test(value)
}

const columns = 'id, namespace, code, target_url, expires_at, title'
export const codePattern = '[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}'
const validCode = new RegExp('^' + codePattern + '$')
const optional = ['entity_type', 'entity_ref', 'idempotency_key', 'created_by']

export async function createLink(db: Pool, config: Config, body: Body) {
  const { namespace = 'p', ttl_days = 90, idempotency_key } = body
  const custom = body.custom_code === '' ? undefined : body.custom_code
  const title = body.title === '' ? undefined : body.title
  const target = config.target(body.target_url)
  if ((custom !== undefined && (typeof custom !== 'string' || !validCode.test(custom))) ||
      (title !== undefined && !field(title)) || !target || typeof namespace !== 'string' || !/^[a-z0-9]{1,12}$/.test(namespace) ||
      typeof ttl_days !== 'number' || !Number.isInteger(ttl_days) || ttl_days < 1 || ttl_days > 365 ||
      optional.some(key => body[key] !== undefined && !field(body[key]))) {
    return { status: 400, data: { code: 'INVALID_LINK' } }
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const inserted = await db.query(`INSERT INTO public.d4u_short_link
      (id, namespace, code, target_url, expires_at, entity_type, entity_ref, idempotency_key, created_by, title)
      VALUES ($1,$2,$3,$4,now()+$5::int*interval '24 hours',$6,$7,$8,$9,$10)
      ON CONFLICT DO NOTHING RETURNING ${columns}`,
    ['SL_' + randomBytes(16).toString('hex'), namespace, custom ?? code(), target, ttl_days, ...optional.map(k => body[k]), title?.trim()])
    let row = inserted.rows[0]
    // A separate statement sees a concurrent winner after ON CONFLICT waited for it.
    if (!row && idempotency_key) {
      row = (await db.query(`SELECT ${columns} FROM public.d4u_short_link WHERE idempotency_key=$1`,
        [idempotency_key])).rows[0]
    }
    if (!row && custom) return { status: 409, data: { code: 'SHORT_CODE_TAKEN' } }
    if (!row) continue
    if (!inserted.rowCount && (row.namespace !== namespace || row.target_url !== target || (custom && custom !== row.code)))
      return { status: 409, data: { code: 'IDEMPOTENCY_CONFLICT' } }
    if (!config.target(row.target_url)) return { status: 409, data: { code: 'BLOCKED_TARGET' } }
    return { status: inserted.rowCount ? 201 : 200,
      data: { ...row, short_url: config.base + '/' + row.namespace + '/' + row.code } }
  }
  throw new Error('Short code allocation failed')
}

export const statusSql = "CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=now() THEN 'expired' ELSE 'active' END"

export async function listLinks(db: Pool, config: Config, query: URLSearchParams) {
  const namespace = query.get('namespace'), status = query.get('status'), q = query.get('q')?.trim()
  const limit = Number(query.get('limit') ?? 20), offset = Number(query.get('offset') ?? 0)
  if ((namespace !== null && !/^[a-z0-9]{1,12}$/.test(namespace)) ||
      (status !== null && !['active','revoked','expired'].includes(status)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    return { status: 400, data: { code: 'INVALID_QUERY' } }
  // One snapshot keeps count correct even when the requested page is empty.
  const { rows: [page] } = await db.query(`WITH matches AS (
      SELECT ${columns},created_by,created_at,revoked_at,entity_type,entity_ref,click_count,bot_click_count,
        last_clicked_at,${statusSql} AS status,$6::text || '/' || namespace || '/' || code AS short_url
      FROM public.d4u_short_link
      WHERE ($1::text IS NULL OR namespace=$1) AND ($2::text IS NULL OR ${statusSql}=$2)
        AND ($3::text IS NULL OR strpos(lower(code),lower($3))>0 OR strpos(lower(title),lower($3))>0
          OR strpos(lower(target_url),lower($3))>0 OR strpos(lower(entity_ref),lower($3))>0)
    ), page AS (SELECT * FROM matches ORDER BY created_at DESC,id LIMIT $4 OFFSET $5)
    SELECT (SELECT count(*)::int FROM matches) AS count,
      coalesce(json_agg(page ORDER BY created_at DESC,id),'[]') AS links FROM page`,
    [namespace, status, q || null, limit, offset, config.base])
  return { status: 200, data: { ...page, limit, offset } }
}

const bot = /whatsapp|facebookexternalhit|applebot|googlebot|slackbot|twitterbot|discordbot|telegrambot|linkedinbot|preview|curl|wget|bot|crawler|spider/i

export function classify(method: string, ua: string) {
  if (method === 'HEAD' || bot.test(ua)) return { bot: true, family: 'bot' }
  const family = /firefox/i.test(ua) ? 'firefox' : /edg\//i.test(ua) ? 'edge' :
    /chrome|crios/i.test(ua) ? 'chrome' : /safari/i.test(ua) ? 'safari' : 'other'
  return { bot: false, family }
}

// A single statement keeps both counters and the anonymous event consistent.
export async function countClick(db: Pool, id: string, visitor: ReturnType<typeof classify>) {
  await db.query(`WITH counted AS (
    UPDATE public.d4u_short_link SET click_count=click_count+CASE WHEN $2 THEN 0 ELSE 1 END,
      bot_click_count=bot_click_count+CASE WHEN $2 THEN 1 ELSE 0 END,
      last_clicked_at=now(), updated_at=now()
    WHERE id=$1 RETURNING id
  ) INSERT INTO public.d4u_short_link_click (short_link_id,is_bot,ua_family)
    SELECT id,$2,$3 FROM counted`, [id, visitor.bot, visitor.family])
}
