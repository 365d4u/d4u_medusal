import type { FastifyInstance } from 'fastify'
import { flowSyncApi } from '../../lib/flow-sync-api'
import { runExpressHandler } from '../core/express-bridge'

const FLOW_SYNC_BATCH_BODY_LIMIT = 2 * 1024 * 1024

/**
 * Isolated top-level Fastify plugin for pure-PG `/admin/internal/flow-sync/*` (3 endpoints).
 *
 * Security isolation contract (1:1 with `middlewares.ts:251-256`):
 * - NEVER wrapped by standard Admin `authenticateStaffIam` Cookie auth or Admin RBAC.
 * - Authenticated strictly via `x-flow-sync-token` (`FLOW_SYNC_API_TOKEN`) inside `flowSyncApi`.
 * - `POST /admin/internal/flow-sync/apply-batch` enforces `2mb` body limit.
 */
export async function registerAdminFlowSyncRoutes(app: FastifyInstance): Promise<void> {
  const state = flowSyncApi('state')
  const applyBatch = flowSyncApi('apply-batch')
  const mediaTransferred = flowSyncApi('media-transferred')

  app.get('/admin/internal/flow-sync/state', (req, reply) => runExpressHandler(state, req, reply))
  app.post(
    '/admin/internal/flow-sync/apply-batch',
    { bodyLimit: FLOW_SYNC_BATCH_BODY_LIMIT },
    (req, reply) => runExpressHandler(applyBatch, req, reply),
  )
  app.post('/admin/internal/flow-sync/media-transferred', (req, reply) =>
    runExpressHandler(mediaTransferred, req, reply),
  )
}
