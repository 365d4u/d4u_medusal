import type { FastifyInstance } from 'fastify'
import { hubActor, requireMarketingHubAuth } from '../../lib/marketing-hub/auth'
import { marketingHubRoute } from '../../lib/marketing-hub/routes'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

const MARKETING_HUB_BODY_LIMIT = 1024 * 1024

/**
 * Isolated top-level Fastify plugin for `/admin/marketing-hub/*` (16 path entries / 17 endpoints).
 *
 * Security isolation contract (1:1 with `instrumentation.ts` & `src/api/middlewares.ts`):
 * - NEVER wrapped by standard Admin `authenticateStaffIam` Cookie auth or Admin RBAC.
 * - Root `staffAudit` (failure audit with `source_channel: 'marketing_hub'`) and
 *   `crmIntegrationAccess` (blocks `X-D4U-Integration-Key`) still run at app root.
 * - Preserves `request.rawBody` (up to 1 MiB) and runs `requireMarketingHubAuth`
 *   (HMAC-SHA256 + timestamp skew + Redis nonce replay guard + Feishu directory check)
 *   in `preHandler` after body parsing.
 * - Parser errors (400 invalid JSON / 413 > 1 MiB) return `{ code: 'MARKETING_HUB_DISABLED' }`
 *   when disabled or `{ code: 'INVALID_BODY' }` without leaking raw payload fragments.
 */
export async function registerMarketingHubRoutes(app: FastifyInstance): Promise<void> {
  // Capture raw wire bytes for non-JSON payloads so requireMarketingHubAuth handles them
  // consistently (401 INVALID_SIGNATURE or 503 MARKETING_HUB_DISABLED) rather than Fastify 415.
  app.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: MARKETING_HUB_BODY_LIMIT },
    (request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      request.rawBody = buf
      done(null, undefined)
    },
  )

  app.setErrorHandler((error, _request, reply) => {
    reply.header('cache-control', 'private, no-store')
    if (process.env.MARKETING_HUB_S2S_ENABLED !== 'true') {
      return reply.code(503).send({ code: 'MARKETING_HUB_DISABLED' })
    }
    const raw =
      (error as { statusCode?: number; status?: number }).statusCode ??
      (error as { status?: number }).status ??
      500
    const status = raw === 413 ? 413 : raw >= 400 && raw < 500 ? 400 : 500
    return reply.code(status).send({
      code: status === 500 ? 'MARKETING_HUB_ERROR' : 'INVALID_BODY',
    })
  })

  app.addHook('preParsing', async (request, reply) => {
    if (request.method === 'OPTIONS') return
    reply.header('cache-control', 'private, no-store')
    const encoding = request.headers['content-encoding']
    const normalized = (Array.isArray(encoding) ? encoding[0] : encoding ?? 'identity')
      .trim()
      .toLowerCase()
    if (normalized && normalized !== 'identity') {
      if (process.env.MARKETING_HUB_S2S_ENABLED !== 'true') {
        return reply.code(503).send({ code: 'MARKETING_HUB_DISABLED' })
      }
      return reply.code(401).send({ code: 'INVALID_SIGNATURE' })
    }
  })

  app.addHook('preHandler', async (request, reply) => {
    if (request.method === 'OPTIONS') return
    const expressReq = getExpressRequest(request)
    const expressRes = createExpressResponse(reply)
    expressReq.body = request.body
    const shouldContinue = await runExpressMiddleware(
      requireMarketingHubAuth,
      expressReq,
      expressRes,
    )
    if (!shouldContinue || reply.sent) return reply
  })

  const routeOptions = { bodyLimit: MARKETING_HUB_BODY_LIMIT }

  const capabilities = marketingHubRoute('capabilities')
  const products = marketingHubRoute('products')
  const daily = marketingHubRoute('daily')
  const list = marketingHubRoute('list')
  const logs = marketingHubRoute('logs')
  const detail = marketingHubRoute('detail')
  const diff = marketingHubRoute('diff')
  const draft = marketingHubRoute('draft')
  const revoke = marketingHubRoute('revoke')
  const history = marketingHubRoute('history')
  const version = marketingHubRoute('version')
  const prepend = marketingHubRoute('prepend')
  const publish = marketingHubRoute('publish')
  const reset = marketingHubRoute('reset')
  const rollback = marketingHubRoute('rollback')
  const validate = marketingHubRoute('validate')

  // Bare prefix (matches src/api/admin/marketing-hub/route.ts)
  app.get('/admin/marketing-hub', routeOptions, async (request, reply) => {
    const expressReq = getExpressRequest(request)
    if (!hubActor(expressReq)) {
      return reply.code(401).send({ code: 'MARKETING_HUB_AUTH_REQUIRED' })
    }
    return reply.code(404).type('text/plain; charset=utf-8').send('Not Found')
  })

  app.get('/admin/marketing-hub/capabilities', routeOptions, async (request, reply) => {
    await runExpressHandler(capabilities, request, reply)
  })

  app.get('/admin/marketing-hub/candidates/products', routeOptions, async (request, reply) => {
    await runExpressHandler(products, request, reply)
  })

  app.get('/admin/marketing-hub/candidates/daily', routeOptions, async (request, reply) => {
    await runExpressHandler(daily, request, reply)
  })

  app.get('/admin/marketing-hub/high-custom-pins', routeOptions, async (request, reply) => {
    await runExpressHandler(list, request, reply)
  })

  app.get('/admin/marketing-hub/high-custom-pins/logs', routeOptions, async (request, reply) => {
    await runExpressHandler(logs, request, reply)
  })

  app.get('/admin/marketing-hub/high-custom-pins/:scope', routeOptions, async (request, reply) => {
    await runExpressHandler(detail, request, reply)
  })

  app.get(
    '/admin/marketing-hub/high-custom-pins/:scope/diff',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(diff, request, reply)
    },
  )

  app.put(
    '/admin/marketing-hub/high-custom-pins/:scope/draft',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(draft, request, reply)
    },
  )

  app.delete(
    '/admin/marketing-hub/high-custom-pins/:scope/draft',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(revoke, request, reply)
    },
  )

  app.get(
    '/admin/marketing-hub/high-custom-pins/:scope/history',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(history, request, reply)
    },
  )

  app.get(
    '/admin/marketing-hub/high-custom-pins/:scope/history/:version',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(version, request, reply)
    },
  )

  app.post(
    '/admin/marketing-hub/high-custom-pins/:scope/prepend',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(prepend, request, reply)
    },
  )

  app.post(
    '/admin/marketing-hub/high-custom-pins/:scope/publish',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(publish, request, reply)
    },
  )

  app.post(
    '/admin/marketing-hub/high-custom-pins/:scope/reset',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(reset, request, reply)
    },
  )

  app.post(
    '/admin/marketing-hub/high-custom-pins/:scope/rollback',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(rollback, request, reply)
    },
  )

  app.post(
    '/admin/marketing-hub/high-custom-pins/:scope/validate',
    routeOptions,
    async (request, reply) => {
      await runExpressHandler(validate, request, reply)
    },
  )
}
