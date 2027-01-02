import type { FastifyInstance } from 'fastify'
import { pgOrderCenterEndpoint } from '../../lib/order-center-pg-http'
import { requireCustomerBearer } from '../core/customer-auth'
import { runExpressHandler } from '../core/express-bridge'

/**
 * Step 3D pure-PG Store Order Center read routes (2 path entries / 2 endpoints).
 * Mounted inside `registerStoreRoutes`.
 *
 * Honestly retained on Express:
 * - POST /store/order-center/orders/:id/actions (`executeOrderCommand` -> `applyNative` / `scope`)
 */
export async function registerStoreOrderCenterRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async ocApp => {
    ocApp.addHook('onRequest', async (_request, reply) => {
      reply.header('cache-control', 'private, no-store, max-age=0')
      reply.header('pragma', 'no-cache')
      reply.header('referrer-policy', 'no-referrer')
    })

    const list = pgOrderCenterEndpoint('store', 'list')
    const detail = pgOrderCenterEndpoint('store', 'detail')

    ocApp.get('/store/order-center/orders', { preHandler: requireCustomerBearer }, (req, reply) =>
      runExpressHandler(list as any, req, reply),
    )
    ocApp.get(
      '/store/order-center/orders/:id',
      { preHandler: requireCustomerBearer },
      (req, reply) => runExpressHandler(detail as any, req, reply),
    )
  })
}
