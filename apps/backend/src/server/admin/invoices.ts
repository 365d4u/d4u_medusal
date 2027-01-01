import type { FastifyInstance } from 'fastify'
import { invoiceHistory, invoiceStaffDetail, listInvoiceReport } from '../../lib/invoice-reporting'
import { invoiceRecord } from '../../lib/invoices'
import { getExpressRequest } from '../core/express-bridge'

/**
 * Pure PG `/admin/invoices*` read routes (3 path entries / 3 endpoints).
 * Mounted inside the standard Admin IAM + RBAC plugin (`registerAdminRoutes`).
 *
 * The 5 invoice write routes (`POST /admin/invoices`, `POST /admin/invoices/:number`,
 * `POST /admin/invoices/:number/void`, `POST /admin/invoices/:number/payment-policy`,
 * `POST /admin/invoices/:number/resend`) stay on Express in Step 3B because
 * `D4U_INVOICE_WRITE_MODE=off` and legacy Medusa `"order"` invoices still require
 * `createOrderWorkflow` / `cancelOrderWorkflow` / `Modules.ORDER` / `Modules.LOCKING`.
 */
export async function registerAdminInvoicesRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/invoices', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    reply.header('Cache-Control', 'private, no-store')
    return reply.code(200).send(await listInvoiceReport(null, expressReq.query))
  })

  app.get<{ Params: { number: string } }>('/admin/invoices/:number', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return reply.code(200).send(await invoiceStaffDetail(null, request.params.number))
  })

  app.get<{ Params: { number: string } }>(
    '/admin/invoices/:number/history',
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      await invoiceRecord(request.params.number)
      reply.header('Cache-Control', 'private, no-store')
      return reply
        .code(200)
        .send(await invoiceHistory(request.params.number, expressReq.query.before))
    },
  )
}
