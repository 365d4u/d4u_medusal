import type { FastifyInstance } from 'fastify'
import { paymentPolicySnapshot } from '../../lib/custom-payment-policy'
import { isShuttingDown, registerSseConnection } from '../../lib/graceful-shutdown'
import { subscribeToInvoicePayment } from '../../lib/invoice-payment-events'
import { invoiceProtection } from '../../lib/invoice-payment-protection'
import { invoicePaymentState } from '../../lib/invoice-payment-status'
import { isD4uInvoiceRecord } from '../../lib/invoice-pg'
import { invoiceOrderSnapshot, invoiceRecord } from '../../lib/invoices'
import { storeInvoiceEndpoint } from '../../lib/store-invoice-http'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { withGatewayBudget } from '../../modules/payment-shared/gateway-budget'
import { database } from '../../modules/payment-shared/security'
import { hasUnifiedPayments } from '../../modules/payment-shared/target'
import { hijackForRawStream, runExpressHandler } from '../core/express-bridge'

const viewByToken = storeInvoiceEndpoint('token', 'view')
const viewByNumber = storeInvoiceEndpoint('number', 'view')

/**
 * Step 3C pure-PG store invoice & payment-policy routes (4 path entries / 4 endpoints):
 * - GET /store/payment-policy
 * - GET /store/invoices/by-token/:token
 * - GET /store/invoices/:number
 * - GET /store/invoices/:number/events (native Fastify SSE via hijackForRawStream + registerSseConnection)
 *
 * The 6 legacy Medusa payment write routes (`POST /store/invoices/{by-token/:token,:number}/{method,payment,complete}`)
 * remain on Express.
 */
export async function registerStoreInvoicesRoutes(app: FastifyInstance): Promise<void> {
  // 1. GET /store/payment-policy
  app.get('/store/payment-policy', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { settings, card } = await paymentPolicySnapshot()
    return reply.code(200).send({ ...settings, ocean_embedded: card.ocean_embedded })
  })

  // 2. GET /store/invoices/by-token/:token
  app.get<{ Params: { token: string } }>('/store/invoices/by-token/:token', async (request, reply) => {
    await withGatewayBudget(() => runExpressHandler(viewByToken, request, reply))
  })

  // 3. GET /store/invoices/:number
  app.get<{ Params: { number: string } }>('/store/invoices/:number', async (request, reply) => {
    await withGatewayBudget(() => runExpressHandler(viewByNumber, request, reply))
  })

  // 4. GET /store/invoices/:number/events (Native Fastify SSE — NEVER uses ExpressBridgeResponse)
  app.get<{ Params: { number: string } }>('/store/invoices/:number/events', async (request, reply) => {
    if (reply.raw.destroyed || isShuttingDown()) {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        return reply.code(503).send()
      }
      return reply
    }

    const rawKey = request.headers['x-invoice-key']
    const key = Array.isArray(rawKey) ? (rawKey[0] ?? '') : (rawKey ?? '')
    const record = await withGatewayBudget(() => invoiceRecord(request.params.number, key))
    if (reply.raw.destroyed || isShuttingDown()) {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        return reply.code(503).send()
      }
      return reply
    }

    reply.header('Content-Type', 'text/event-stream')
    reply.header('Cache-Control', 'private, no-store, no-transform')
    reply.header('X-Accel-Buffering', 'no')
    const raw = hijackForRawStream(reply)
    raw.statusCode = 200
    raw.flushHeaders()
    raw.write('retry: 3000\n\n')

    let unsubscribe: (() => void) | undefined
    let unregisterSse: (() => void) | undefined
    let version: string | undefined
    let lastStatus: string | undefined
    let pending = Promise.resolve()
    let cleaned = false
    const closed = () => raw.destroyed || raw.writableEnded || isShuttingDown()
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      clearInterval(heartbeat)
      unsubscribe?.()
      unsubscribe = undefined
    }
    const end = () => {
      cleanup()
      unregisterSse?.()
      if (!raw.destroyed && !raw.writableEnded) raw.end()
    }
    const heartbeat = setInterval(() => {
      if (closed()) return end()
      if (!raw.write(': keep-alive\n\n')) return end()
      sendStatus()
    }, 15000)
    heartbeat.unref?.()
    unregisterSse = registerSseConnection(raw, cleanup)
    raw.once('close', () => {
      unregisterSse?.()
      cleanup()
    })

    const sendStatus = () => {
      pending = pending.then(async () => {
        if (closed()) return
        const current = await invoiceRecord(request.params.number, key)
        if (closed()) return
        const db = database(process.env.DATABASE_URL!)
        if (isD4uInvoiceRecord(current)) {
          const { rows: invRows } = await db.query(
            `SELECT id, xmin::text AS inv_xmin, status, captured_cents::text, refunded_cents::text, version
               FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL`,
            [current.id],
          )
          const intentRows = (await hasUnifiedPayments(db))
            ? (await db.query(
                `SELECT id, xmin::text AS intent_xmin, status, clearing_kind, version
                   FROM d4u_payment_intent
                  WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
                  ORDER BY id`,
                [businessEnvironment(), current.payment_target_id],
              )).rows
            : []
          if (closed()) return
          const protection = await invoiceProtection(db, current.payment_target_id)
          const next = JSON.stringify([
            protection.status, protection.payment_reason, current.payment_version,
            current.payment_provider, current.amount_cents, invRows, intentRows,
          ])
          if (version === next) return
          const order = await invoiceOrderSnapshot(null, current, db)
          order.invoice_protection = protection
          version = next
          const { status, payment_reason } = invoicePaymentState(current, order)
          const data = JSON.stringify({ status, payment_reason })
          if (closed() || data === lastStatus) return
          lastStatus = data
          const written = raw.write(`event: payment-status\ndata: ${data}\n\n`)
          if (!written || !['unpaid', 'on_hold', 'approved'].includes(status)) end()
          return
        }

        const { rows } = await db.query(
          `SELECT o.xmin::text AS ord, p.xmin::text AS collection,
            s.id, s.xmin::text AS session, r.xmin::text AS receipt, legacy.xmin::text AS woo
            FROM "order" o JOIN payment_collection p ON p.id=$2 AND p.deleted_at IS NULL
            LEFT JOIN payment_session s ON s.payment_collection_id=p.id AND s.deleted_at IS NULL
            LEFT JOIN d4u_content_record r ON r.key=(CASE WHEN s.provider_id='pp_paypal_paypal'
              THEN 'paypal-receipt:' ELSE 'ocean-receipt:' END)||s.id AND r.deleted_at IS NULL
            LEFT JOIN d4u_content_record legacy ON legacy.key=$3 AND legacy.deleted_at IS NULL
            WHERE o.id=$1 AND o.deleted_at IS NULL ORDER BY s.id`,
          [
            current.order_id,
            current.payment_collection_id,
            current.created_by === 'api:woo-bill' ? 'order:' + current.display_id : null,
          ],
        )
        const intentRows = (await hasUnifiedPayments(db))
          ? (await db.query(
              `SELECT id, xmin::text AS intent_xmin, status, clearing_kind, version, posting_session_id
                 FROM d4u_payment_intent
                WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
                ORDER BY id`,
              [businessEnvironment(), current.order_id],
            )).rows
          : []
        if (closed()) return
        const protection = await invoiceProtection(db, current.order_id)
        const next = JSON.stringify([
          protection.status, protection.payment_reason, current.payment_version,
          current.payment_provider, current.amount,
          current.installment_return_session_id, current.klarna_return_session_id,
          rows, intentRows,
        ])
        if (version === next) return
        const order = await invoiceOrderSnapshot(null, current, db)
        order.invoice_protection = protection
        version = next
        const { status, payment_reason } = invoicePaymentState(current, order)
        const data = JSON.stringify({ status, payment_reason })
        if (closed() || data === lastStatus) return
        lastStatus = data
        const written = raw.write(`event: payment-status\ndata: ${data}\n\n`)
        if (!written || !['unpaid', 'on_hold', 'approved'].includes(status)) end()
      }).catch(end)
    }

    try {
      const channelId = isD4uInvoiceRecord(record) ? record.id : record.payment_collection_id
      unsubscribe = await subscribeToInvoicePayment(process.env.DATABASE_URL!, channelId, {
        changed: sendStatus,
        disconnected: end,
      })
      if (closed()) end()
      else sendStatus()
    } catch {
      end()
    }
  })
}
