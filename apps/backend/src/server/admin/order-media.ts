import type { FastifyInstance } from 'fastify'
import { sharedPool } from '../../db/pool'
import { logQuery, readLogs } from '../../lib/pds-media/logs'
import { pdsOrderMedia, requirePdsOrderMedia } from '../../lib/pds-order-media-http'
import { authenticateStaffIam } from '../../modules/staff-iam/http'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

const PDS_IMPORT_BODY_LIMIT = 2 * 1024 * 1024

/**
 * GET /admin/order-media/pds-logs
 * Standard Admin IAM + RBAC + privateAccountHeaders domain (mounted inside `registerAdminRoutes`).
 */
export async function registerAdminOrderMediaLogsRoute(app: FastifyInstance): Promise<void> {
  app.get('/admin/order-media/pds-logs', async (request, reply) => {
    const filters = logQuery.safeParse(request.query ?? {})
    if (!filters.success) {
      return reply.code(400).send({ code: 'INVALID_PDS_LOG_QUERY' })
    }
    try {
      return reply.send(await readLogs(sharedPool(), filters.data))
    } catch {
      return reply.code(503).send({ code: 'PDS_LOGS_UNAVAILABLE' })
    }
  })
}

/**
 * Isolated plugin for `/admin/order-media/pds-import/{plan,presign,commit}`.
 * Mirrors `middlewares.ts`: explicitly exempt from standard `adminIntegrationAccess`,
 * runs `[authenticateStaffIam, requirePdsOrderMedia]` with a 2 MiB JSON body limit
 * so both Console IAM cookies and CLI Bearer IAM tokens are accepted cleanly.
 */
export async function registerAdminOrderMediaPdsImportRoutes(
  app: FastifyInstance,
): Promise<void> {
  const plan = pdsOrderMedia('plan')
  const presign = pdsOrderMedia('presign')
  const commit = pdsOrderMedia('commit')

  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return
    reply.header('cache-control', 'private, no-store')

    const expressReq = getExpressRequest(request)
    const expressRes = createExpressResponse(reply)

    const afterIam = await runExpressMiddleware(authenticateStaffIam, expressReq, expressRes)
    if (!afterIam || reply.sent) return reply

    const afterPds = await runExpressMiddleware(requirePdsOrderMedia, expressReq, expressRes)
    if (!afterPds || reply.sent) return reply
  })

  app.post(
    '/admin/order-media/pds-import/plan',
    { bodyLimit: PDS_IMPORT_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(plan, request, reply)
    },
  )

  app.post(
    '/admin/order-media/pds-import/presign',
    { bodyLimit: PDS_IMPORT_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(presign, request, reply)
    },
  )

  app.post(
    '/admin/order-media/pds-import/commit',
    { bodyLimit: PDS_IMPORT_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(commit, request, reply)
    },
  )
}
