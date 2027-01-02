import type { FastifyInstance } from 'fastify'
import { pgOrderCenterEndpoint } from '../../lib/order-center-pg-http'
import { runExpressHandler } from '../core/express-bridge'

/**
 * Step 3D pure-PG Admin Order Center read & replay routes (5 path entries / 5 endpoints).
 * Mounted inside `registerAdminRoutes`.
 *
 * Honestly retained on Express:
 * - POST /admin/order-center/orders/:id/actions (`executeOrderCommand` -> `applyNative` / `Modules.ORDER`)
 */
export async function registerAdminOrderCenterRoutes(app: FastifyInstance): Promise<void> {
  const list = pgOrderCenterEndpoint('admin', 'list')
  const detail = pgOrderCenterEndpoint('admin', 'detail')
  const replay = pgOrderCenterEndpoint('admin', 'replay')

  app.get('/admin/order-center', (req, reply) => runExpressHandler(list as any, req, reply))
  app.get('/admin/order-center/orders', (req, reply) => runExpressHandler(list as any, req, reply))
  app.get('/admin/order-center/orders/:id', (req, reply) => runExpressHandler(detail as any, req, reply))
  app.post('/admin/order-center/events/replay', (req, reply) =>
    runExpressHandler(replay as any, req, reply),
  )
  app.get('/admin/order-center/:id', (req, reply) => runExpressHandler(detail as any, req, reply))
}
