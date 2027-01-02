import type { FastifyInstance } from 'fastify'
import { GET as anomaliesGet } from '../../api/admin/payment-reconciliation/anomalies/route'
import { GET as legacyOrdersGet } from '../../api/admin/legacy-orders/route'
import { GET as emailManagementGet, POST as emailManagementPost } from '../../api/admin/email-management/route'
import { GET as storeManagementGet, POST as storeManagementPost } from '../../api/admin/store-management/[section]/route'
import { adminOrderDetail, listAdminOrders } from '../../lib/admin-order-report'
import { orderPdf } from '../../lib/order-pdf'
import { bad } from '../../lib/store-management'
import { getExpressRequest, runExpressHandler } from '../core/express-bridge'

const STORE_MANAGEMENT_BODY_LIMIT = 10 * 1024 * 1024

/**
 * Step 3C pure-PG standard Admin IAM + RBAC routes (6 path entries / 8 endpoints):
 * - GET /admin/payment-reconciliation/anomalies
 * - GET /admin/legacy-orders
 * - GET /admin/order-management
 * - GET /admin/order-management/pdf
 * - GET /admin/email-management
 * - POST /admin/email-management
 * - GET /admin/store-management/:section
 * - POST /admin/store-management/:section
 *
 * Mounted inside `registerAdminRoutes`. Zero `@medusajs/*` imports and zero fake `req.scope`.
 */
export async function registerAdminStep3cRoutes(app: FastifyInstance): Promise<void> {
  // 1. GET /admin/payment-reconciliation/anomalies
  app.get('/admin/payment-reconciliation/anomalies', async (request, reply) => {
    await runExpressHandler(anomaliesGet, request, reply)
  })

  // 2. GET /admin/legacy-orders
  app.get('/admin/legacy-orders', async (request, reply) => {
    await runExpressHandler(legacyOrdersGet, request, reply)
  })

  // 3. GET /admin/order-management
  app.get('/admin/order-management', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    reply.header('Cache-Control', 'private, no-store')
    const id = expressReq.query.id
    return reply
      .code(200)
      .send(id ? await adminOrderDetail(null, String(id)) : await listAdminOrders(expressReq.query))
  })

  // 4. GET /admin/order-management/pdf
  app.get('/admin/order-management/pdf', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    const ids = String(expressReq.query.ids || expressReq.query.id || '')
      .split(',')
      .filter(Boolean)
    if (!ids.length || ids.length > 20 || ids.some(id => !/^([a-zA-Z0-9_-]+|legacy:\d+)$/.test(id))) {
      throw bad('Choose between 1 and 20 orders.')
    }
    const details = await Promise.all(ids.map(id => adminOrderDetail(null, id)))
    const pdfBuffer = await orderPdf(details)
    return reply
      .code(200)
      .type('application/pdf')
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', 'attachment; filename="365d4u-invoices.pdf"')
      .send(pdfBuffer)
  })

  // 5. GET & POST /admin/email-management
  app.get('/admin/email-management', async (request, reply) => {
    await runExpressHandler(emailManagementGet, request, reply)
  })
  app.post('/admin/email-management', async (request, reply) => {
    await runExpressHandler(emailManagementPost, request, reply)
  })

  // 6. GET & POST /admin/store-management/:section (10 MiB body limit matching middlewares.ts)
  app.get<{ Params: { section: string } }>('/admin/store-management/:section', async (request, reply) => {
    await runExpressHandler(storeManagementGet, request, reply)
  })
  app.post<{ Params: { section: string } }>(
    '/admin/store-management/:section',
    { bodyLimit: STORE_MANAGEMENT_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storeManagementPost, request, reply)
    },
  )
}
