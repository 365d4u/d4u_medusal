import { status, audit as feedAudit, sample, refresh } from '../../lib/catalog-feeds/http'
import type { FastifyInstance } from 'fastify'
import { attributions, detail, dispatch, events, overview, replay } from '../../lib/tracking/admin-http'
import { summary } from '../../lib/tracking/behavior-http'
import { channels, testEvent, updateChannel, updateSecret } from '../../lib/tracking/channel-http'
import { audit, list, preview, publish, rollback, save, schema, validate } from '../../lib/tracking/rules-http'
import { runExpressHandler } from '../core/express-bridge'

const TRACKING_RULES_BODY_LIMIT = 256 * 1024

/**
 * Pure PG `/admin/tracking/*` routes (22 path entries / 23 method+path endpoints).
 * Mounted inside the standard Admin IAM + RBAC plugin (`registerAdminRoutes`).
 */
export async function registerAdminTrackingRoutes(app: FastifyInstance): Promise<void> {
  for (const [path, handler] of [['status', status], ['audit', feedAudit], ['sample', sample]] as const) {
    app.get('/admin/tracking/feeds/' + path, async (request, reply) => {
      await runExpressHandler(handler, request, reply)
    })
  }

  app.post('/admin/tracking/feeds/refresh', { bodyLimit: 100 * 1024 },
    (request, reply) => runExpressHandler(refresh, request, reply))

  app.get('/admin/tracking/overview', async (request, reply) => {
    await runExpressHandler(overview, request, reply)
  })

  app.get('/admin/tracking/events', async (request, reply) => {
    await runExpressHandler(events, request, reply)
  })

  app.get('/admin/tracking/events/:id', async (request, reply) => {
    await runExpressHandler(detail, request, reply)
  })

  app.post('/admin/tracking/dispatch', async (request, reply) => {
    await runExpressHandler(dispatch, request, reply)
  })

  app.post('/admin/tracking/events/:id/replay', async (request, reply) => {
    await runExpressHandler(replay, request, reply)
  })

  app.get('/admin/tracking/attributions', async (request, reply) => {
    await runExpressHandler(attributions, request, reply)
  })

  app.get('/admin/tracking/channels', async (request, reply) => {
    await runExpressHandler(channels, request, reply)
  })

  app.put('/admin/tracking/channels/:channel', async (request, reply) => {
    await runExpressHandler(updateChannel, request, reply)
  })

  app.put('/admin/tracking/channels/:channel/secret', async (request, reply) => {
    await runExpressHandler(updateSecret, request, reply)
  })

  app.post('/admin/tracking/channels/:channel/test-event', async (request, reply) => {
    await runExpressHandler(testEvent, request, reply)
  })

  app.get('/admin/tracking/schema', async (request, reply) => {
    await runExpressHandler(schema, request, reply)
  })

  app.get('/admin/tracking/audit', async (request, reply) => {
    await runExpressHandler(audit, request, reply)
  })

  app.get('/admin/tracking/rules', async (request, reply) => {
    await runExpressHandler(list, request, reply)
  })

  app.put(
    '/admin/tracking/rules',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(save, request, reply)
    },
  )

  app.post(
    '/admin/tracking/rules/validate',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(validate, request, reply)
    },
  )

  app.post(
    '/admin/tracking/rules/preview',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(preview, request, reply)
    },
  )

  app.post(
    '/admin/tracking/rules/publish',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(publish, request, reply)
    },
  )

  app.post(
    '/admin/tracking/rules/rollback',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(rollback, request, reply)
    },
  )

  // Scoped plugin for /admin/tracking/inquiry-summary with middlewares.ts error handler parity.
  await app.register(async summaryApp => {
    summaryApp.setErrorHandler((error, request, reply) => {
      reply.header('cache-control', 'no-store')
      reply.header('referrer-policy', 'no-referrer')
      const raw =
        (error as { statusCode?: number; status?: number }).statusCode ??
        (error as { status?: number }).status ??
        500
      const status = typeof raw === 'number' && raw >= 400 && raw < 500 ? raw : 500
      return reply.code(status).send({
        code:
          status === 403
            ? 'FORBIDDEN'
            : status === 401
              ? 'AUTH_REQUIRED'
              : status === 500
                ? 'TRACKING_UNAVAILABLE'
                : request.method === 'GET'
                  ? 'UNSUPPORTED_FILTER'
                  : 'INVALID_BEHAVIOR',
      })
    })

    summaryApp.get('/admin/tracking/inquiry-summary', async (request, reply) => {
      await runExpressHandler(summary, request, reply)
    })
  })
}
