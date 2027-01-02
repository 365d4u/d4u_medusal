import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { isShuttingDown, registerSseConnection } from '../../../../../lib/graceful-shutdown'
import { subscribeToInvoicePayment } from '../../../../../lib/invoice-payment-events'
import { database } from '../../../../../modules/payment-shared/security'
import { invoiceProtection } from '../../../../../lib/invoice-payment-protection'
import { invoicePaymentState } from '../../../../../lib/invoice-payment-status'
import { isD4uInvoiceRecord } from '../../../../../lib/invoice-pg'
import { invoiceOrderSnapshot, invoiceRecord } from '../../../../../lib/invoices'
import { businessEnvironment } from '../../../../../modules/payment-shared/environment'
import { hasUnifiedPayments } from '../../../../../modules/payment-shared/target'

export const AUTHENTICATE = false

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (res.destroyed || isShuttingDown()) {
    if (!res.destroyed && !res.writableEnded) res.status(503).end()
    return
  }
  const key = String(req.headers['x-invoice-key'] || '')
  const record = await invoiceRecord(req.params.number, key)
  if (res.destroyed || isShuttingDown()) {
    if (!res.destroyed && !res.writableEnded) res.status(503).end()
    return
  }

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  res.write('retry: 3000\n\n')

  let unsubscribe: (() => void) | undefined
  let unregisterSse: (() => void) | undefined
  let version: string | undefined
  let lastStatus: string | undefined
  let pending = Promise.resolve()
  let cleaned = false
  const closed = () => res.destroyed || res.writableEnded || isShuttingDown()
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
    if (!res.destroyed && !res.writableEnded) res.end()
  }
  const heartbeat = setInterval(() => {
    if (closed()) return end()
    if (!res.write(': keep-alive\n\n')) return end()
    // Reconcile even when the database has no notification triggers.
    sendStatus()
  }, 15000)
  heartbeat.unref?.()
  unregisterSse = registerSseConnection(res, cleanup)
  res.once('close', () => {
    unregisterSse?.()
    cleanup()
  })

  const sendStatus = () => {
    pending = pending.then(async () => {
      if (closed()) return
      const current = await invoiceRecord(req.params.number, key)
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
        const next = JSON.stringify([protection.status, protection.payment_reason, current.payment_version,
          current.payment_provider, current.amount_cents, invRows, intentRows])
        if (version === next) return
        const order = await invoiceOrderSnapshot(req.scope, current, db)
        order.invoice_protection = protection
        version = next
        const { status, payment_reason } = invoicePaymentState(current, order)
        const data = JSON.stringify({ status, payment_reason })
        if (closed() || data === lastStatus) return
        lastStatus = data
        const written = res.write(`event: payment-status\ndata: ${data}\n\n`)
        if (!written || !['unpaid', 'on_hold', 'approved'].includes(status)) end()
        return
      }
      // xmin changes even if another writer leaves updated_at untouched.
      // Read only indexed rows and version stamps on idle heartbeats.
      const {rows} = await db.query(`SELECT o.xmin::text AS ord, p.xmin::text AS collection,
        s.id, s.xmin::text AS session, r.xmin::text AS receipt, legacy.xmin::text AS woo
        FROM "order" o JOIN payment_collection p ON p.id=$2 AND p.deleted_at IS NULL
        LEFT JOIN payment_session s ON s.payment_collection_id=p.id AND s.deleted_at IS NULL
        LEFT JOIN d4u_content_record r ON r.key=(CASE WHEN s.provider_id='pp_paypal_paypal'
          THEN 'paypal-receipt:' ELSE 'ocean-receipt:' END)||s.id AND r.deleted_at IS NULL
        LEFT JOIN d4u_content_record legacy ON legacy.key=$3 AND legacy.deleted_at IS NULL
        WHERE o.id=$1 AND o.deleted_at IS NULL ORDER BY s.id`,[current.order_id,current.payment_collection_id,
          current.created_by==='api:woo-bill'?'order:'+current.display_id:null])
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
      const protection = await invoiceProtection(db,current.order_id)
      const next = JSON.stringify([protection.status,protection.payment_reason,current.payment_version,current.payment_provider,current.amount,
        current.installment_return_session_id,current.klarna_return_session_id,rows,intentRows])
      if (version===next) return
      const order = await invoiceOrderSnapshot(req.scope, current, db)
      order.invoice_protection=protection
      version=next
      const { status, payment_reason } = invoicePaymentState(current, order)
      const data = JSON.stringify({ status, payment_reason })
      if (closed() || data === lastStatus) return
      lastStatus = data
      const written = res.write(`event: payment-status\ndata: ${data}\n\n`)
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
    // Subscribe before reading the current state so a capture is covered even during reconnect.
    else sendStatus()
  } catch {
    end()
  }
}
