import type { FastifyInstance } from 'fastify'
import { sharedPool } from '../../db/pool'
import { storeBehavior } from '../../lib/tracking/behavior-http'
import { channelRows, storeConfig } from '../../lib/tracking/channels'
import { publishedRules } from '../../lib/tracking/rules'
import { limitTrackingIp } from '../../lib/tracking/store-http'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

export interface StoreTrackingRoutesOptions {
  trackingRateLimiter?: typeof limitTrackingIp
}

const STORE_TRACKING_BODY_LIMIT = 32 * 1024

/**
 * Pure PG `/store/tracking/*` routes (mounted inside `registerStoreRoutes` with
 * mandatory `x-publishable-api-key` validation and Store CORS).
 *
 * - GET /store/tracking/config (Step 2A; public SWR Cache-Control)
 * - POST /store/tracking/behavior (Step 2B-2; 32 KiB JSON, IP rate-limit, privateStoreHeaders)
 *
 * Routes staying on Express:
 * - POST /store/tracking/attribution (`req.scope.resolve('query').graph` + `validateCartBearer` customer auth)
 * - POST /store/tracking/events (`validateCartBearer` Medusa customer auth + `accounts(req.scope)`)
 */
export async function registerStoreTrackingRoutes(
  app: FastifyInstance,
  options: StoreTrackingRoutesOptions = {},
): Promise<void> {
  const checkTrackingRateLimit = options.trackingRateLimiter ?? limitTrackingIp

  // 1. GET /store/tracking/config (pure PG with public SWR Cache-Control)
  app.get('/store/tracking/config', async (_request, reply) => {
    const db = sharedPool()
    const [rows, rules] = await Promise.all([channelRows(db), publishedRules(db)])
    reply.header('cache-control', 'public, max-age=60, stale-while-revalidate=300')
    return reply.send({ ...storeConfig(rows), ...rules })
  })

  // 2. POST /store/tracking/behavior (scoped plugin for 32 KiB limit & middlewares.ts error redaction)
  await app.register(async behaviorApp => {
    behaviorApp.setErrorHandler((error, request, reply) => {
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

    behaviorApp.post(
      '/store/tracking/behavior',
      {
        bodyLimit: STORE_TRACKING_BODY_LIMIT,
        preParsing: async (_request, reply) => {
          reply.header('cache-control', 'no-store')
          reply.header('referrer-policy', 'no-referrer')
        },
        preHandler: async (request, reply) => {
          reply.header('cache-control', 'no-store')
          reply.header('referrer-policy', 'no-referrer')
          const expressReq = getExpressRequest(request)
          const expressRes = createExpressResponse(reply)
          expressReq.body = request.body
          const shouldContinue = await runExpressMiddleware(
            checkTrackingRateLimit,
            expressReq,
            expressRes,
          )
          if (!shouldContinue || reply.sent) return reply
        },
      },
      async (request, reply) => {
        await runExpressHandler(storeBehavior, request, reply)
      },
    )
  })
}
