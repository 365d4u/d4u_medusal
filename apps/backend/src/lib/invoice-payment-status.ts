import { oceanFinality } from '../modules/payment-shared/ocean-finality'

type Attempt = { id: string; provider_id: string; status: string; created_at?: string; data?: Record<string, unknown> & { binding?: Record<string,unknown> } }
type Collection = { captured_amount?: unknown; refunded_amount?: unknown; payment_sessions?: Attempt[] }
type Receipt = { payment_status?: string; payment_authType?: string; status?: string; reason?: string }
type InvoiceSelection = { amount: number; payment_provider?: string; payment_version?: number }

export type InvoicePaymentState = { status: 'unpaid' | 'paid' | 'failed' | 'on_hold' | 'refunded' | 'canceled'; payment_reason?: 'echeck' }

export function currentInvoiceSession(record: Omit<InvoiceSelection, 'amount'>, session: Pick<Attempt, 'data' | 'provider_id'>) {
  return Number(session.data?.invoice_payment_version ?? 0) === Number(record.payment_version ?? 0) &&
    (!record.payment_provider || session.provider_id === record.payment_provider)
}

export function invoiceAttemptKey(session: Pick<Attempt, 'id' | 'provider_id'>) {
  if (session.provider_id === 'pp_paypal_paypal') return `paypal-receipt:${session.id}`
  if (session.provider_id.startsWith('pp_oceanpayment')) return `ocean-receipt:${session.id}`
  return ''
}

export function invoiceAttemptFailed(session: Attempt, receipts: Record<string, Receipt>) {
  const receipt = receipts[invoiceAttemptKey(session)]
  return oceanFinality('notification', receipt,session.data?.binding) === 'declined' || receipt?.status === 'failed' || ['error', 'canceled'].includes(session.status)
}

export function invoicePaymentState(record: InvoiceSelection, order: {
  status: string; payment_collections?: Collection[]; invoice_receipts?: Record<string, Receipt>
}): InvoicePaymentState {
  const collections = order.payment_collections ?? []
  const captured = collections.reduce((sum, collection) => sum + Math.round(Number(collection.captured_amount ?? 0) * 100), 0)
  const refunded = collections.reduce((sum, collection) => sum + Math.round(Number(collection.refunded_amount ?? 0) * 100), 0)
  if (captured > 0 && refunded >= captured) return { status: 'refunded' }
  if (['canceled', 'cancelled'].includes(order.status)) return { status: 'canceled' }
  if (captured >= Math.round(Number(record.amount) * 100)) return { status: 'paid' }

  const receipts = order.invoice_receipts ?? {}
  const sessions = collections.flatMap(collection => collection.payment_sessions ?? [])
  // A verified card, wallet or installment receipt can arrive before Medusa
  // records the capture, including for a previous selection.
  if (sessions.some(session => {
    if (!session.provider_id.startsWith('pp_oceanpayment')) return false
    const receipt = receipts[invoiceAttemptKey(session)]
    return receipt && oceanFinality('notification',receipt,session.data?.binding)!=='declined'
  })) return {status:'on_hold'}
  const held = sessions.map(session => receipts[invoiceAttemptKey(session)])
    .find(receipt => receipt?.status === 'pending' || receipt?.status === 'completed')
  if (held) return { status: 'on_hold', ...(held.reason === 'ECHECK' ? { payment_reason: 'echeck' } : {}) }

  const latest = sessions.filter(session => currentInvoiceSession(record, session))
    .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())[0]
  return { status: latest && invoiceAttemptFailed(latest, receipts) ? 'failed' : 'unpaid' }
}

export function canPayInvoice(status: string) {
  return status === 'unpaid' || status === 'failed'
}
