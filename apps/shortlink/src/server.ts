import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { authorized, type Config } from './config'
import { classify, countClick, createLink, listLinks, codePattern, statusSql, field, type Body } from './links'

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

class BadBody extends Error {
  constructor(readonly status: number) { super() }
}

async function readBody(req: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 32 * 1024) throw new BadBody(413)
    chunks.push(chunk)
  }
  if (!length) return {}
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new BadBody(415)
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString()) } catch { throw new BadBody(400) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadBody(400)
  return value
}

const segment = '/([a-z0-9]{1,12})/(' + codePattern + ')'
const publicPath = new RegExp('^' + segment + '$')
const linkPath = new RegExp('^/api/links' + segment + '(/revoke)?$')

async function management(req: IncomingMessage, res: ServerResponse, path: string, db: Pool, config: Config) {
  if (!config.secret) return json(res, 503, { code: 'NOT_CONFIGURED' })
  if (!authorized(config.secret, req.headers['x-shortlink-api-token'])) return json(res, 401, { code: 'UNAUTHORIZED' })
  if (req.method === 'GET' && path === '/api/links') {
    const { status, data } = await listLinks(db, config, new URL(req.url!, config.base).searchParams)
    return json(res, status, data)
  }
  const match = linkPath.exec(path)
  if (req.method === 'GET' && match && !match[3]) {
    const { rows: [link] } = await db.query(`SELECT id,namespace,code,created_at,expires_at,revoked_at,
      click_count,bot_click_count,last_clicked_at,
      ${statusSql} AS status
      FROM public.d4u_short_link WHERE namespace=$1 AND code=$2`, [match[1], match[2]])
    return link ? json(res, 200, link) : json(res, 404, { code: 'NOT_FOUND' })
  }
  if (req.method === 'POST') {
    const body = await readBody(req)
    if (path === '/api/links') {
      const { status, data } = await createLink(db, config, body)
      return json(res, status, data)
    }
    if (path === '/api/links/revoke-by-entity') {
      if (!field(body.entity_type) || !field(body.entity_ref)) return json(res, 400, { code: 'INVALID_ENTITY' })
      const result = await db.query(`UPDATE public.d4u_short_link SET revoked_at=now(),updated_at=now()
        WHERE entity_type=$1 AND entity_ref=$2 AND revoked_at IS NULL`, [body.entity_type, body.entity_ref])
      return json(res, 200, { revoked: result.rowCount })
    }
    if (match?.[3]) {
      const { rows: [link] } = await db.query(`UPDATE public.d4u_short_link
        SET revoked_at=coalesce(revoked_at,now()),updated_at=now()
        WHERE namespace=$1 AND code=$2 RETURNING id,revoked_at`, [match[1], match[2]])
      return link ? json(res, 200, link) : json(res, 404, { code: 'NOT_FOUND' })
    }
  }
  json(res, 404, { code: 'NOT_FOUND' })
}

export function shortlinkServer(db: Pool, config: Config) {
  const prefix = new URL(config.base).pathname.replace(/\/$/, '')
  let pendingClicks = 0
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    const path = req.url!.split('?', 1)[0]
    if (req.method === 'GET' && path === '/health') {
      await db.query('SELECT 1 FROM public.d4u_short_link LIMIT 1')
      return json(res, 200, { ok: true })
    }
    if (path === '/api/links' || path.startsWith('/api/links/')) return management(req, res, path, db, config)
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { code: 'METHOD_NOT_ALLOWED' })
    // Proxies may preserve or strip the public prefix. Never prefix management routes.
    const match = publicPath.exec(path) ?? (prefix && path.startsWith(prefix + '/')
      ? publicPath.exec(path.slice(prefix.length)) : null)
    const row = match && (await db.query(`SELECT id,target_url FROM public.d4u_short_link
      WHERE namespace=$1 AND code=$2 AND revoked_at IS NULL AND expires_at>now()`, [match[1], match[2]])).rows[0]
    // Recheck on every redirect, including rows predating a change to the allowlist.
    const target = row && config.target(row.target_url)
    res.writeHead(302, { Location: target || config.fallback })
    res.end()
    if (target && pendingClicks < 64) {
      pendingClicks++
      void countClick(db, row.id, classify(req.method, req.headers['user-agent'] || ''))
        .catch(() => console.warn('Shortlink statistics unavailable'))
        .finally(() => { pendingClicks-- })
    }
  }
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) return
      if (error instanceof BadBody) {
        req.resume()
        return json(res, error.status, { code: 'INVALID_BODY' })
      }
      json(res, 503, { ok: false })
    })
  })
}
