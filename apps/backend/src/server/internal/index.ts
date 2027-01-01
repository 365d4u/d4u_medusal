import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { runPgTransaction } from '../../db/pg-reader'
import { sharedPool } from '../../db/pool'
import { resolveOrEnsureCustomerPg } from '../../lib/auth/pg-customer-master'
import { progressAccess, progressError } from '../../lib/order-progress-http'
import {
  exchangePreviewCode,
  guardPreview,
  previewChat,
  previewOrders,
} from '../../lib/storefront-preview'
import { syncCroperMedia } from '../../modules/customer-account/croper-stage-media-import'
import { accountDatabase } from '../../modules/customer-account/database'
import { internalProgressInput, issueProgressLink, revokeProgressLink } from '../../modules/customer-account/order-progress'
import type { CustomizationRuntime } from '../../modules/customization/store'
import { receiveRevocation } from '../../modules/staff-iam/http'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

export interface InternalRoutesOptions {}

const digest = (value: string) => createHash('sha256').update(value).digest()

const previewChatHistoryHandler = previewChat('history')
const previewChatMediaHandler = previewChat('media')
const previewCustomListHandler = previewOrders('custom', 'list')
const previewCustomDetailHandler = previewOrders('custom', 'detail')
const previewCenterListHandler = previewOrders('center', 'list')
const previewCenterDetailHandler = previewOrders('center', 'detail')
const previewStudioListHandler = previewOrders('studio', 'list')
const previewStudioDetailHandler = previewOrders('studio', 'detail')
const previewUnifiedListHandler = previewOrders('unified', 'list')
const previewUnifiedDetailHandler = previewOrders('unified', 'detail')

function rejectCompressedBody(encoding: string | string[] | undefined): boolean {
  if (!encoding) return false
  const val = (Array.isArray(encoding) ? encoding[0] : encoding).trim().toLowerCase()
  return val.length > 0 && val !== 'identity'
}

/**
 * Isolated Internal namespace:
 * - /api/internal/iam/session-revoked (raw Buffer HMAC verification)
 * - /api/internal/storefront-preview/* (11 routes behind guardPreview)
 * - /internal/croper/stage-media/sync (machine token auth, 512 KiB JSON)
 * - /internal/order-progress-links and /:id/revoke (machine token auth)
 */
export async function registerInternalRoutes(
  app: FastifyInstance,
  _options: InternalRoutesOptions = {},
): Promise<void> {
  // 1. POST /api/internal/iam/session-revoked (8 KiB raw application/json Buffer, inflate: false)
  await app.register(async revocationApp => {
    // Non-JSON content types must not become a Buffer so receiveRevocation rejects with 401
    // (1:1 parity with express.raw({ type: 'application/json', limit: '8kb', inflate: false })).
    revocationApp.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, _body, done) => {
      done(null, {})
    })

    revocationApp.post(
      '/api/internal/iam/session-revoked',
      {
        bodyLimit: 8 * 1024,
        preParsing: async (request, reply) => {
          if (rejectCompressedBody(request.headers['content-encoding'])) {
            return reply.code(415).send({
              type: 'invalid_data',
              message: 'Content encoding unsupported',
            })
          }
        },
      },
      async (request, reply) => {
        await runExpressHandler(receiveRevocation, request, reply)
      },
    )
  })

  // 2. /api/internal/storefront-preview/* (11 routes behind guardPreview)
  await app.register(async previewApp => {
    previewApp.addHook('onRequest', async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      const shouldContinue = await runExpressMiddleware(guardPreview, expressReq, expressRes)
      if (!shouldContinue || reply.sent) return reply
    })

    previewApp.post(
      '/api/internal/storefront-preview/exchange',
      {
        bodyLimit: 2 * 1024,
        preParsing: async (request, reply) => {
          if (rejectCompressedBody(request.headers['content-encoding'])) {
            return reply.code(415).send({
              type: 'invalid_data',
              message: 'Content encoding unsupported',
            })
          }
        },
      },
      async (request, reply) => {
        await runExpressHandler(exchangePreviewCode, request, reply)
      },
    )

    previewApp.get('/api/internal/storefront-preview/chat-history', async (request, reply) => {
      await runExpressHandler(previewChatHistoryHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/chat-history/media', async (request, reply) => {
      await runExpressHandler(previewChatMediaHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/custom-orders', async (request, reply) => {
      await runExpressHandler(previewCustomListHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/custom-orders/:id', async (request, reply) => {
      await runExpressHandler(previewCustomDetailHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/order-center/orders', async (request, reply) => {
      await runExpressHandler(previewCenterListHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/order-center/orders/:id', async (request, reply) => {
      await runExpressHandler(previewCenterDetailHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/studio-orders', async (request, reply) => {
      await runExpressHandler(previewStudioListHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/studio-orders/detail', async (request, reply) => {
      await runExpressHandler(previewStudioDetailHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/unified-orders', async (request, reply) => {
      await runExpressHandler(previewUnifiedListHandler, request, reply)
    })

    previewApp.get('/api/internal/storefront-preview/unified-orders/:id', async (request, reply) => {
      await runExpressHandler(previewUnifiedDetailHandler, request, reply)
    })
  })

  // 3. POST /internal/croper/stage-media/sync (512 KiB JSON, machine secret token)
  await app.register(async croperApp => {
    // Allow non-JSON content types to reach the handler so auth (401) and req.is('application/json') (400)
    // match Express ordering instead of failing early with 415.
    croperApp.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, _body, done) => {
      done(null, undefined)
    })

    croperApp.post(
      '/internal/croper/stage-media/sync',
      { bodyLimit: 512 * 1024 },
      async (request, reply) => {
        reply.header('cache-control', 'no-store')
        const expected = process.env.CROPER_STAGE_MEDIA_SYNC_TOKEN
        if (!expected?.trim()) {
          return reply.code(503).send({ ok: false })
        }
        const expressReq = getExpressRequest(request)
        const supplied = expressReq.get('x-croper-sync-token')
        if (!supplied || !timingSafeEqual(digest(expected), digest(supplied))) {
          return reply.code(401).send({ ok: false })
        }
        if (!expressReq.is('application/json') || Object.keys(expressReq.query).length) {
          return reply.code(400).send({ ok: false })
        }
        try {
          const db = accountDatabase(sharedPool())
          const result = await db.run(work => syncCroperMedia(work, request.body))
          if (!result) return reply.code(400).send({ ok: false })
          return reply.send(result)
        } catch {
          return reply.code(503).send({ ok: false })
        }
      },
    )
  })

  app.post('/internal/order-progress-links', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const req = getExpressRequest(request)
    const res = createExpressResponse(reply)
    if (!progressAccess(req as any, res as any)) return
    const parsed = internalProgressInput.safeParse(request.body)
    if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success) {
      return reply.code(400).send({ code: 'INVALID_REQUEST' })
    }
    try {
      const db = sharedPool()
      const link = await issueProgressLink(db, parsed.data, input => resolveOrEnsureCustomerPg(db, input))
      return reply.code(201).send(link)
    } catch (error) {
      progressError(res as any, error)
    }
  })

  // 4. POST /internal/order-progress-links/:id/revoke (2 KiB JSON, machine secret token, pure PG tx)
  app.post<{ Params: { id: string } }>(
    '/internal/order-progress-links/:id/revoke',
    { bodyLimit: 2 * 1024 },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      if (!progressAccess(expressReq as any, expressRes as any)) return
      try {
        const pgOnlyRuntime = {
          transaction: runPgTransaction,
        } as unknown as CustomizationRuntime
        return reply.send(await revokeProgressLink(pgOnlyRuntime, request.params.id))
      } catch (error) {
        progressError(expressRes as any, error)
      }
    },
  )
}
