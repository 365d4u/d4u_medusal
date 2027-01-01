import type { FastifyInstance } from 'fastify'
import { orderPdf } from '../../lib/order-pdf'
import { paymentBillDetail } from '../../lib/payment-bills-detail'
import { billAccess, billRefs, listPaymentBills, selectedBills } from '../../lib/payment-bills-query'
import { billItem, billSnapshot } from '../../lib/payment-bills-view'
import { SELF_SERVE_PDF_ERROR, type PaymentBillsPdfRequest } from '../../shared/contracts'
import { getExpressRequest } from '../core/express-bridge'

/**
 * Pure PG `/admin/payment-bills*` routes (4 path entries / 4 endpoints).
 * Mounted inside the standard Admin IAM + RBAC plugin (`registerAdminRoutes`).
 * PDF route returns a complete Buffer with `application/pdf` & `Cache-Control: private, no-store`.
 */
export async function registerAdminPaymentBillsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/payment-bills', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    reply.header('Cache-Control', 'private, no-store')
    const access = await billAccess(expressReq as Parameters<typeof billAccess>[0])
    return reply.code(200).send(await listPaymentBills(access, expressReq.query))
  })

  app.post('/admin/payment-bills/pdf', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    const access = await billAccess(expressReq as Parameters<typeof billAccess>[0])
    const body = request.body as PaymentBillsPdfRequest | undefined
    const refs = billRefs(body?.items, access)
    if (refs.some(item => item.source === 'self_serve_deposit')) {
      return reply.code(400).send({
        code: SELF_SERVE_PDF_ERROR,
        message: '高定自助定金暂不提供发票 PDF，请在账单详情查看收款记录。',
      })
    }
    const rows = await selectedBills(access, refs)
    const pdfBuffer = await orderPdf(
      rows.map(row => {
        const bill = billItem(row, access.grant)
        const snapshot = billSnapshot(row)
        return {
          order: {
            display_id: bill.display_number,
            currency_code: bill.currency_code,
            status: bill.payment_status,
            created_at: bill.created_at,
            email: bill.recipient_email,
            total: bill.gross_cents / 100,
            billing_address: snapshot.billing_address,
            shipping_address: snapshot.shipping_address,
            items: snapshot.items.map(i => ({
              title: i.title,
              quantity: i.quantity,
              unit_price: i.unit_price_cents === null ? null : i.unit_price_cents / 100,
              total: i.total_cents === null ? null : i.total_cents / 100,
            })),
          },
          note: snapshot.note,
          refunded_amount: bill.refunded_cents / 100,
          bill_payment: {
            gateway: bill.gateway,
            transaction_id: bill.transaction_id,
            paid_at: bill.paid_at,
            paypal_order_id: bill.paypal_order_id,
            recipient: bill.recipient_email,
            payer: bill.payer_email,
          },
        }
      }),
    )
    return reply
      .code(200)
      .type('application/pdf')
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', 'attachment; filename="365d4u-payment-bills.pdf"')
      .send(pdfBuffer)
  })

  app.get<{ Params: { source: string } }>('/admin/payment-bills/:source', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    reply.header('Cache-Control', 'private, no-store')
    const ref = request.params.source.replace(/^self_serve_deposit:/, '')
    const access = await billAccess(expressReq as Parameters<typeof billAccess>[0])
    return reply
      .code(200)
      .send(
        await paymentBillDetail(
          access,
          { source: 'self_serve_deposit', ref },
          expressReq.query.audit_before,
        ),
      )
  })

  app.get<{ Params: { source: string; ref: string } }>(
    '/admin/payment-bills/:source/:ref',
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      reply.header('Cache-Control', 'private, no-store')
      const access = await billAccess(expressReq as Parameters<typeof billAccess>[0])
      return reply
        .code(200)
        .send(await paymentBillDetail(access, request.params, expressReq.query.audit_before))
    },
  )
}
