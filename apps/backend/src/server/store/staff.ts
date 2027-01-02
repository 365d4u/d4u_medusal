import type { FastifyInstance } from 'fastify'
import { verifyInvoiceStaffBearerToken } from '../../lib/auth/jwt'
import { requireFeishuAccess } from '../../lib/feishu-middleware'
import { invoiceHistory, invoiceStaffDetail, listInvoiceReport } from '../../lib/invoice-reporting'
import { invoiceRecord } from '../../lib/invoices'
import { createExpressResponse, getExpressRequest, runExpressMiddleware } from '../core/express-bridge'

/**
 * Step 3C pure-PG `/store/staff/*` read routes (4 path entries / 4 endpoints):
 * - GET /store/staff/session
 * - GET /store/staff/invoices
 * - GET /store/staff/invoices/:number
 * - GET /store/staff/invoices/:number/history
 *
 * Security parity with Express `middlewares.ts` (`[authenticate('invoice_staff',['bearer']), requireFeishuAccess]`):
 * - Verifies HS256 `invoice_staff` Bearer JWT using `JWT_SECRET` (zero `@medusajs/*`).
 * - Runs `requireFeishuAccess` on every request (rejects missing/non-Feishu/revoked sessions
 *   and rejects when `STAFF_IAM_ENABLED=true`).
 * - Write routes (`POST /store/staff/invoices`, `POST /store/staff/invoices/:number`) stay on Express.
 */
export async function registerStoreStaffRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async staffApp => {
    staffApp.addHook('preHandler', async (request, reply) => {
      if (request.method === 'OPTIONS') return
      const claims = verifyInvoiceStaffBearerToken(
        request.headers.authorization,
        process.env.JWT_SECRET ?? '',
      )
      if (!claims) {
        return reply.code(401).send({ message: 'Unauthorized' })
      }
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      expressReq.auth_context = claims
      const shouldContinue = await runExpressMiddleware(requireFeishuAccess, expressReq, expressRes)
      if (!shouldContinue || reply.sent) return reply
    })

    staffApp.get('/store/staff/session', async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const user = (expressReq.auth_context?.user_metadata?.feishu ?? {}) as Record<string, unknown>
      return reply.code(200).send({
        user: {
          name: (typeof user.name === 'string' && user.name) || 'Feishu user',
          feishu: user,
          can_manage_payment_limit: false,
        },
      })
    })

    staffApp.get('/store/staff/invoices', async (request, reply) => {
      const expressReq = getExpressRequest(request)
      reply.header('Cache-Control', 'private, no-store')
      return reply.code(200).send(await listInvoiceReport(null, expressReq.query))
    })

    staffApp.get<{ Params: { number: string } }>('/store/staff/invoices/:number', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      return reply.code(200).send(await invoiceStaffDetail(null, request.params.number))
    })

    staffApp.get<{ Params: { number: string } }>(
      '/store/staff/invoices/:number/history',
      async (request, reply) => {
        const expressReq = getExpressRequest(request)
        await invoiceRecord(request.params.number)
        reply.header('Cache-Control', 'private, no-store')
        return reply
          .code(200)
          .send(await invoiceHistory(request.params.number, expressReq.query.before))
      },
    )
  })
}
