import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { wooMobileAnalyticsRoute } from '../../compat/woo-mobile/analytics'
import {
  mobileAdminPage,
  mobileAdminRevoke,
  mobileApprovalPage,
  mobileApprovalPost,
  mobileLoginPage,
  mobileLoginPost,
  mobileNewPassword,
  mobileNonce,
  mobilePasswords,
  mobileRevokePassword,
  mobileUser,
} from '../../compat/woo-mobile/auth-http'
import {
  adminSetting,
  adminSettings,
  generalSettings,
  handleXmlRpc,
  listProducts,
  onboardingTasks,
  orderNotes,
  orderTotals,
  siteIndex,
  systemStatus,
  xmlRpcMethodNotAllowed,
} from '../../compat/woo-mobile/handlers'
import { mobileLeaderboards, mobileProductsReport } from '../../compat/woo-mobile/leaderboards'
import { readWooOrders } from '../../compat/woo-mobile/order-read-routes'
import { wooHandler } from '../../lib/woocommerce-http'
import { isWooMobileEnabled } from '../../plugins/woo-compat'
import { runExpressHandler } from '../core/express-bridge'
import { extractPathname } from '../core/routes-manifest'

const MOBILE_FORM_BODY_LIMIT = 8 * 1024
const CRM_STATUS_BODY_LIMIT = 256 * 1024
const FORM_PARAMETER_LIMIT = 1000
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const MOBILE_PRE_PARSE_GATED_POST_PATHS = new Set([
  '/xmlrpc.php',
  '/wp-login.php',
  '/wp-admin',
  '/wp-admin/authorize-application.php',
  '/wp-json/wp/v2/users/me/application-passwords',
])

function normalizePathname(rawUrl: string | undefined): string {
  const pathname = extractPathname(rawUrl).toLowerCase()
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

function decodeFormComponent(raw: string): string {
  const spaced = raw.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(spaced)
  } catch {
    return spaced
  }
}

/**
 * PHP / Express `qs`-compatible query & urlencoded parser supporting:
 * - `key=a&key=b` -> `{ key: ['a', 'b'] }`
 * - `key[]=a&key[]=b` -> `{ key: ['a', 'b'] }`
 * - `key[0]=a&key[1]=b` (including sparse numeric indices) -> `{ key: ['a', 'b'] }`
 * - mixed `key=a&key[]=b` / `key[]=b&key=a` -> `{ key: ['a', 'b'] }` / `{ key: ['b', 'a'] }`
 * - prototype pollution protection (`__proto__`, `constructor`, `prototype` dropped)
 * - explicit parameter count limit (`> maxParameters` throws HTTP 413 matching Express `urlencoded`)
 */
export function parsePhpUrlEncoded(
  raw: string,
  options: { maxParameters?: number } = {},
): Record<string, unknown> {
  if (!raw) return {}
  const trimmed = raw.startsWith('?') ? raw.slice(1) : raw
  if (!trimmed) return {}
  const parts = trimmed.split('&')
  if (options.maxParameters !== undefined && parts.length > options.maxParameters) {
    const err = new Error('Too many parameters') as Error & { statusCode?: number }
    err.statusCode = 413
    throw err
  }

  type Bucket = {
    scalarValues: string[]
    appendValues: string[]
    indexedValues: Map<number, string>
    objectValues: Record<string, unknown> | null
    order: Array<{ kind: 'scalar' | 'append'; value: string } | { kind: 'index'; index: number }>
  }
  const buckets = new Map<string, Bucket>()
  const ensureBucket = (base: string): Bucket => {
    let b = buckets.get(base)
    if (!b) {
      b = { scalarValues: [], appendValues: [], indexedValues: new Map(), objectValues: null, order: [] }
      buckets.set(base, b)
    }
    return b
  }

  for (const part of parts) {
    if (!part) continue
    const eqIdx = part.indexOf('=')
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx)
    const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1)
    const key = decodeFormComponent(rawKey)
    const val = decodeFormComponent(rawVal)
    if (!key) continue

    const bracketIdx = key.indexOf('[')
    if (bracketIdx === -1) {
      if (FORBIDDEN_KEYS.has(key)) continue
      const bucket = ensureBucket(key)
      bucket.scalarValues.push(val)
      bucket.order.push({ kind: 'scalar', value: val })
      continue
    }

    const base = key.slice(0, bracketIdx)
    const rest = key.slice(bracketIdx)
    if (!base || FORBIDDEN_KEYS.has(base)) continue

    if (rest === '[]') {
      const bucket = ensureBucket(base)
      bucket.appendValues.push(val)
      bucket.order.push({ kind: 'append', value: val })
      continue
    }

    const singleBracket = /^\[([^\]]*)\]$/.exec(rest)
    if (singleBracket) {
      const inner = singleBracket[1]
      if (!inner) {
        const bucket = ensureBucket(base)
        bucket.appendValues.push(val)
        bucket.order.push({ kind: 'append', value: val })
        continue
      }
      if (/^(?:0|[1-9]\d{0,6})$/.test(inner)) {
        const index = Number(inner)
        const bucket = ensureBucket(base)
        if (!bucket.indexedValues.has(index)) {
          bucket.order.push({ kind: 'index', index })
        }
        bucket.indexedValues.set(index, val)
        continue
      }
      if (!FORBIDDEN_KEYS.has(inner)) {
        const bucket = ensureBucket(base)
        bucket.objectValues ??= {}
        const prev = bucket.objectValues[inner]
        bucket.objectValues[inner] = prev === undefined ? val : Array.isArray(prev) ? [...prev, val] : [prev, val]
      }
      continue
    }

    // Fallback for unrecognized bracket shapes: keep literal key safely.
    if (!FORBIDDEN_KEYS.has(key)) {
      const bucket = ensureBucket(key)
      bucket.scalarValues.push(val)
      bucket.order.push({ kind: 'scalar', value: val })
    }
  }

  const out: Record<string, unknown> = {}
  for (const [base, bucket] of buckets) {
    if (bucket.objectValues && bucket.order.length === 0) {
      out[base] = bucket.objectValues
      continue
    }
    const hasBrackets = bucket.appendValues.length > 0 || bucket.indexedValues.size > 0
    if (!hasBrackets) {
      out[base] = bucket.scalarValues.length === 1 ? bucket.scalarValues[0] : bucket.scalarValues
      continue
    }
    // Pure numeric indexed array without scalars/appends: compact sorted by numeric index (matching qs).
    if (bucket.indexedValues.size > 0 && bucket.scalarValues.length === 0 && bucket.appendValues.length === 0) {
      out[base] = [...bucket.indexedValues.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
      continue
    }
    // Mixed scalar / append / indexed keys: preserve encounter order (matching qs.parse('include=6&include[]=8')).
    const merged: string[] = []
    for (const entry of bucket.order) {
      if (entry.kind === 'index') {
        const v = bucket.indexedValues.get(entry.index)
        if (v !== undefined) merged.push(v)
      } else {
        merged.push(entry.value)
      }
    }
    out[base] = merged
  }
  return out
}

function hasUnsupportedContentEncoding(request: FastifyRequest): boolean {
  const raw = request.headers['content-encoding']
  if (raw === undefined) return false
  const value = (Array.isArray(raw) ? raw.join(',') : String(raw)).trim().toLowerCase()
  return value !== '' && value !== 'identity'
}

function parseRequestQueryPhp(request: FastifyRequest): void {
  const rawUrl = request.raw.url ?? request.url
  const qIdx = rawUrl.indexOf('?')
  if (qIdx === -1) {
    request.query = {}
    return
  }
  const rawQuery = rawUrl.slice(qIdx + 1)
  request.query = parsePhpUrlEncoded(rawQuery)
}

/**
 * Isolated, one-way P0 Woo Mobile & CRM Woo Compatibility Fastify 5 plugin.
 *
 * Mounted via a single top-level registration in `src/server/core/app.ts` so the
 * entire compatibility layer can be cleanly retired when traffic migrates off Woo.
 *
 * Honestly retained on Express (zero fake `req.scope` — depend on Medusa
 * `createOrderWorkflow` / `Modules.LOCKING` when `D4U_INVOICE_WRITE_MODE` is
 * off/channels or operating on legacy Medusa `"order"` records):
 * - POST /wp-json/cus365d/v1/auto_create_order
 * - POST /wp-json/wc/v3/orders
 * - POST /wp-json/wc/v3/orders/:id
 * - PUT /wp-json/wc/v3/orders/:id
 * - DELETE /wp-json/wc/v3/orders/:id
 */
export async function registerWooCompatRoutes(app: FastifyInstance): Promise<void> {
  // Enforce feature-flag pre-parse gate (matching compat/woo-mobile/middlewares.ts)
  // and explicit inflate:false content-encoding guard (415) before body parsing.
  app.addHook('onRequest', async (request, reply) => {
    const pathname = normalizePathname(request.raw.url ?? request.url)

    if (request.method === 'POST' && MOBILE_PRE_PARSE_GATED_POST_PATHS.has(pathname) && !isWooMobileEnabled()) {
      reply.header('Cache-Control', 'private, no-store')
      return reply.code(404).send({
        code: 'rest_no_route',
        message: 'No route was found.',
        data: { status: 404 },
      })
    }

    if (hasUnsupportedContentEncoding(request)) {
      reply.header('Cache-Control', 'private, no-store')
      return reply.code(415).send({
        code: 'unsupported_content_encoding',
        message: 'Content encoding unsupported.',
        data: { status: 415 },
      })
    }
  })

  app.addHook('preValidation', async request => {
    parseRequestQueryPhp(request)
  })

  // Scoped body parsers: application/x-www-form-urlencoded (PHP/qs bracket arrays, 1000-param 413, 256kb),
  // and application/json (256kb). /xmlrpc.php clears all inherited parsers in its own child plugin below.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'buffer', bodyLimit: CRM_STATUS_BODY_LIMIT },
    (_request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      try {
        done(null, parsePhpUrlEncoded(buf.toString('utf8'), { maxParameters: FORM_PARAMETER_LIMIT }))
      } catch (err) {
        done(err instanceof Error ? err : new Error('Invalid form payload'), undefined)
      }
    },
  )

  app.removeContentTypeParser('application/json')
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: CRM_STATUS_BODY_LIMIT },
    (_request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      const text = buf.toString('utf8')
      if (!text.trim()) {
        done(null, {})
        return
      }
      try {
        done(null, JSON.parse(text))
      } catch (err) {
        const syntaxError = err instanceof Error ? err : new SyntaxError('Invalid JSON body')
        ;(syntaxError as { statusCode?: number }).statusCode = 400
        done(syntaxError, undefined)
      }
    },
  )

  app.setErrorHandler((error, _request, reply) => {
    const rawStatus =
      (error as { statusCode?: number; status?: number }).statusCode ??
      (error as { status?: number }).status ??
      500
    const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500
    reply.header('Cache-Control', 'private, no-store')
    if (status === 413) {
      return reply.code(413).send({
        code: 'rest_payload_too_large',
        message: 'Request body exceeds the allowed size limit.',
        data: { status: 413 },
      })
    }
    if (status === 415) {
      return reply.code(415).send({
        code: 'unsupported_media_type',
        message: 'Unsupported media type.',
        data: { status: 415 },
      })
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({
        code: 'rest_invalid_json',
        message: error instanceof Error ? error.message : 'Invalid request payload.',
        data: { status },
      })
    }
    return reply.code(500).send({
      code: 'woocommerce_rest_error',
      message: 'The order request could not be completed.',
      data: { status: 500 },
    })
  })

  const bridge =
    (handler: (req: any, res: any) => unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      await runExpressHandler(handler, request, reply)
    }

  const orderStatusHandler = wooHandler('status')
  const orderListHandler = readWooOrders('list')
  const orderDetailHandler = readWooOrders('detail')
  const leaderboardsListHandler = mobileLeaderboards()
  const leaderboardsProductsHandler = mobileLeaderboards(true)

  // CRM order status (GET & POST; supports JSON and application/x-www-form-urlencoded up to 256kb)
  app.get('/wp-json/cus365d/v1/get_order_status', bridge(orderStatusHandler))
  app.post(
    '/wp-json/cus365d/v1/get_order_status',
    { bodyLimit: CRM_STATUS_BODY_LIMIT },
    bridge(orderStatusHandler),
  )

  // Woo REST orders reads & notes (pure PG)
  app.get('/wp-json/wc/v3/orders', bridge(orderListHandler))
  app.get('/wp-json/wc/v3/orders/:id', bridge(orderDetailHandler))
  app.get('/wp-json/wc/v3/orders/:id/notes', bridge(orderNotes))

  // Woo REST products, reports, settings & system status (pure PG)
  app.get('/wp-json/wc/v3/products', bridge(listProducts))
  app.get('/wp-json/wc/v3/reports/orders/totals', bridge(orderTotals))
  app.get('/wp-json/wc/v3/settings/general', bridge(generalSettings))
  app.get('/wp-json/wc/v3/settings/wc_admin', bridge(adminSettings))
  app.get('/wp-json/wc/v3/settings/wc_admin/:id', bridge(adminSetting))
  app.get('/wp-json/wc/v3/system_status', bridge(systemStatus))

  // Woo Analytics & Admin discovery/reporting (pure PG)
  app.get('/wp-json', bridge(siteIndex))
  app.get('/wp-json/wc-admin/onboarding/tasks', bridge(onboardingTasks))
  app.get('/wp-json/wc-analytics/leaderboards', bridge(leaderboardsListHandler))
  app.get('/wp-json/wc-analytics/leaderboards/products', bridge(leaderboardsProductsHandler))
  app.get('/wp-json/wc-analytics/reports/orders/stats', bridge(wooMobileAnalyticsRoute))
  app.get('/wp-json/wc-analytics/reports/revenue/stats', bridge(wooMobileAnalyticsRoute))
  app.get('/wp-json/wc-analytics/reports/products', bridge(mobileProductsReport))

  // WordPress REST user & application password pairing (pure PG)
  app.get('/wp-json/wp/v2/users/me', bridge(mobileUser))
  app.get('/wp-json/wp/v2/users/me/application-passwords', bridge(mobilePasswords))
  app.post(
    '/wp-json/wp/v2/users/me/application-passwords',
    { bodyLimit: MOBILE_FORM_BODY_LIMIT },
    bridge(mobileNewPassword),
  )
  app.delete('/wp-json/wp/v2/users/me/application-passwords/:uuid', bridge(mobileRevokePassword))

  // WordPress Admin & Login pairing endpoints (pure PG; 8kb form/JSON limit)
  app.get('/wp-admin', bridge(mobileAdminPage))
  app.post('/wp-admin', { bodyLimit: MOBILE_FORM_BODY_LIMIT }, bridge(mobileAdminRevoke))
  app.get('/wp-admin/admin-ajax.php', bridge(mobileNonce))
  app.get('/wp-admin/authorize-application.php', bridge(mobileApprovalPage))
  app.post(
    '/wp-admin/authorize-application.php',
    { bodyLimit: MOBILE_FORM_BODY_LIMIT },
    bridge(mobileApprovalPost),
  )
  app.get('/wp-login.php', bridge(mobileLoginPage))
  app.post('/wp-login.php', { bodyLimit: MOBILE_FORM_BODY_LIMIT }, bridge(mobileLoginPost))

  // XML-RPC discovery endpoint in isolated child plugin: clear ALL inherited parsers
  // (including root text/plain and application/json) so ONLY text/xml & application/xml
  // are parsed as XML strings, while every other Content-Type falls through to XML-RPC fault -32700.
  await app.register(async xmlRpcApp => {
    xmlRpcApp.removeAllContentTypeParsers()
    xmlRpcApp.addContentTypeParser(
      ['text/xml', 'application/xml'],
      { parseAs: 'string', bodyLimit: MOBILE_FORM_BODY_LIMIT },
      (_request, body, done) => {
        done(null, typeof body === 'string' ? body : String(body))
      },
    )
    xmlRpcApp.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: MOBILE_FORM_BODY_LIMIT },
      (_request, _body, done) => {
        done(null, undefined)
      },
    )
    xmlRpcApp.get('/xmlrpc.php', bridge(xmlRpcMethodNotAllowed))
    xmlRpcApp.post('/xmlrpc.php', { bodyLimit: MOBILE_FORM_BODY_LIMIT }, bridge(handleXmlRpc))
  })
}
