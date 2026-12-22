import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { subscribeToInvoicePayment } from '../../../../../lib/invoice-payment-events'
import { database } from '../../../../../modules/payment-shared/security'
import { invoicePaymentState } from '../../../../../lib/invoice-payment-status'
import { invoiceOrderSnapshot, invoiceRecord } from '../../../../../lib/invoices'

export const AUTHENTICATE = false

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const key = String(req.headers['x-invoice-key'] || '')
  const record = await invoiceRecord(req.params.number, key)
  if (res.destroyed) return

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  res.write('retry: 3000\n\n')

  let unsubscribe: (() => void) | undefined
  let lastStatus: string | undefined
  let pending = Promise.resolve()
  const closed = () => res.destroyed || res.writableEnded
  const end = () => { if (!closed()) res.end() }
  const heartbeat = setInterval(() => {
    if (closed()) return
    if (!res.write(': keep-alive\n\n')) return end()
    // Reconcile even when the database has no notification triggers.
    sendStatus()
  }, 15000)
  res.once('close', () => {
    clearInterval(heartbeat)
    unsubscribe?.()
  })

  const sendStatus = () => {
    pending = pending.then(async () => {
      if (closed()) return
      const current = await invoiceRecord(req.params.number, key)
      const order = await invoiceOrderSnapshot(req.scope, current, database(process.env.DATABASE_URL!))
      const { status, payment_reason } = invoicePaymentState(current, order)
      const data = JSON.stringify({ status, payment_reason })
      if (closed() || data === lastStatus) return
      lastStatus = data
      const written = res.write(`event: payment-status\ndata: ${data}\n\n`)
      if (!written || !['unpaid', 'on_hold', 'approved'].includes(status)) end()
    }).catch(end)
  }

  try {
    unsubscribe = await subscribeToInvoicePayment(process.env.DATABASE_URL!, record.payment_collection_id, {
      changed: sendStatus,
      disconnected: end,
    })
    if (closed()) unsubscribe()
    // Subscribe before reading the current state so a capture is covered even during reconnect.
    else sendStatus()
  } catch {
    end()
  }
}
