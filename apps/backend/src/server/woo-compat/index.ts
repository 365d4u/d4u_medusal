import querystring from 'node:querystring'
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
import { getExpressRequest, runExpressHandler } from '../core/express-bridge'
import { extractPathname } from '../core/routes-manifest'

const MOBILE_FORM_BODY_LIMIT = 8 * 1024
const CRM_STATUS_BODY_LIMIT = 256 * 1024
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

function parseSafeFormUrlEncoded(text: string): Record<string, string | string[]> {
  if (!text.trim()) return {}
  const parsed = querystring.parse(text)
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined) continue
    out[key] = value
  }
  return out
}

function hasUnsupportedContentEncoding(request: FastifyRequest): boolean {
  const raw = request.headers['content-encoding']
  if (raw === undefined) return false
  const value = (Array.isArray(raw) ? raw.join(',') : String(raw)).trim().toLowerCase()
  return value !== '' && value !== 'identity'
}

function normalizeBracketQueryArrays(request: FastifyRequest): void {
  const expressReq = getExpressRequest(request)
  const query = expressReq.query
  for (const [key, value] of Object.entries(query)) {
    if (!key.endsWith('[]')) continue
    const base = key.slice(0, -2)
    if (!base || FORBIDDEN_KEYS.has(base) || Object.hasOwn(query, base)) continue
    query[base] = Array.isArray(value) ? value : [value]
  }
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
    normalizeBracketQueryArrays(request)
  })

  // Scoped body parsers: application/x-www-form-urlencoded (extended: false, 256kb),
  // application/json (256kb), and XML for /xmlrpc.php (8kb).
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'buffer', bodyLimit: CRM_STATUS_BODY_LIMIT },
    (_request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      done(null, parseSafeFormUrlEncoded(buf.toString('utf8')))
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

  // XML-RPC discovery endpoint in isolated child plugin with XML raw-string parser (8kb limit)
  await app.register(async xmlRpcApp => {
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
        // Mirrors Express express.text({ type: ['text/xml','application/xml'] }):
        // non-XML payloads leave req.body undefined so handleXmlRpc returns XML-RPC fault -32700.
        done(null, undefined)
      },
    )
    xmlRpcApp.get('/xmlrpc.php', bridge(xmlRpcMethodNotAllowed))
    xmlRpcApp.post('/xmlrpc.php', { bodyLimit: MOBILE_FORM_BODY_LIMIT }, bridge(handleXmlRpc))
  })
}
