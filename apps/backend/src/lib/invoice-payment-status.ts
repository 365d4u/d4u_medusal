import { installmentProvider } from '../modules/oceanpayment/installments'
import { KLARNA_PROVIDER, installmentApproved, isOceanCustomerCancellation, oceanFinality } from '../modules/payment-shared/ocean-finality'

type Attempt = { id: string; provider_id: string; status: string; created_at?: string; data?: Record<string, unknown> & { binding?: Record<string,unknown> } }
type Collection = { captured_amount?: unknown; refunded_amount?: unknown; payment_sessions?: Attempt[] }
type Receipt = { query_closed?:boolean; payment_details?: string; payment_status?: string; payment_authType?: string; status?: string; reason?: string }
type InvoiceSelection = {
  amount: number
  payment_provider?: string | null
  payment_version?: number
  klarna_return_session_id?: string | null
  installment_return_session_id?: string | null
}

export const KLARNA_INVOICE_PROVIDER = KLARNA_PROVIDER

export type InvoicePaymentState = { status: 'unpaid' | 'paid' | 'approved' | 'failed' | 'on_hold' | 'refunded' | 'canceled'; payment_reason?: 'echeck' }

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

function latestInvoiceAttempt(record: InvoiceSelection, sessions: Attempt[]) {
  return sessions.filter(session => currentInvoiceSession(record, session))
    .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())[0]
}

// The return can arrive before the first gateway notice. Only a real trade
// for this invoice selection can be held, never a method selection alone.
export function installmentReturnSession(record: InvoiceSelection, sessions: Attempt[]) {
  const attempt = latestInvoiceAttempt(record, sessions)
  const plan=attempt && installmentProvider(attempt.provider_id)
  if (!plan || attempt?.data?.mode !== 'installment' ||
      ['error', 'canceled'].includes(attempt.status)) return
  const binding = attempt.data.binding
  if (binding?.method === plan.method && binding.session_id === attempt.id && binding.trade_id) return attempt.id
}

export function invoicePaymentState(record: InvoiceSelection, order: {
  storage_backend?: string
  invoice_protection?: { status?: 'approved' | 'on_hold' | null; payment_reason?: 'echeck'; attempt?: { status?: string; failure_code?: string | null } }
  status: string; legacy_status?:InvoicePaymentState['status']; payment_collections?: Collection[]; invoice_receipts?: Record<string, Receipt>
}): InvoicePaymentState {
  const collections = order.payment_collections ?? []
  const captured = collections.reduce((sum, collection) => sum + Math.round(Number(collection.captured_amount ?? 0) * 100), 0)
  const refunded = collections.reduce((sum, collection) => sum + Math.round(Number(collection.refunded_amount ?? 0) * 100), 0)
  if (captured > 0 && refunded >= captured) return { status: 'refunded' }
  if (['canceled', 'cancelled'].includes(order.status)) return { status: 'canceled' }
  if (captured >= Math.round(Number(record.amount) * 100)) return { status: 'paid' }

  if (order.legacy_status && order.legacy_status!=='unpaid') return {status:order.legacy_status}
  if (order.invoice_protection?.status) return {
    status:order.invoice_protection.status,
    ...(order.invoice_protection.payment_reason ? { payment_reason: order.invoice_protection.payment_reason } : {}),
  }
  if (order.storage_backend==='d4u_invoice') {
    return { status: order.invoice_protection?.attempt?.status === 'failed' ? 'failed' : 'unpaid' }
  }
  const receipts = order.invoice_receipts ?? {}
  const sessions = collections.flatMap(collection => collection.payment_sessions ?? [])
  if (sessions.some(session => {
    const receipt = receipts[invoiceAttemptKey(session)]
    return currentInvoiceSession(record,session) && session.data?.mode==='installment' &&
      !['canceled','error'].includes(session.status) && Number(session.data.binding?.amount)===Number(record.amount) &&
      installmentApproved(session.id,session.provider_id,session.data.binding,receipt)
  })) return {status:'approved'}
  // Pending evidence belongs to a single selection. A late debit still wins
  // through the allocation ledger even when its payment version is retired.
  if (sessions.some(session => {
    if (!session.provider_id.startsWith('pp_oceanpayment') || !currentInvoiceSession(record,session)) return false
    const receipt = receipts[invoiceAttemptKey(session)]
    if (installmentProvider(session.provider_id)) {
      // A canceled payment session supersedes an old pending notice, never a success.
      if (session.status === 'canceled' && String(receipt?.payment_status) === '-1') return false
      const returned=record.installment_return_session_id ?? (session.provider_id===KLARNA_INVOICE_PROVIDER ? record.klarna_return_session_id : undefined)
      if (!receipt && session.id === returned && currentInvoiceSession(record, session))
        return !invoiceAttemptFailed(session, receipts)
    }
    return receipt && oceanFinality('notification',receipt,session.data?.binding)!=='declined'
  })) return {status:'on_hold'}
  const held = sessions.filter(s=>currentInvoiceSession(record,s)).map(session => receipts[invoiceAttemptKey(session)])
    .find(receipt => receipt?.status === 'pending' || receipt?.status === 'completed')
  if (held) return { status: 'on_hold', ...(held.reason === 'ECHECK' ? { payment_reason: 'echeck' } : {}) }

  const latest = latestInvoiceAttempt(record, sessions)
  if (latest?.provider_id.startsWith('pp_oceanpayment') && (receipts[invoiceAttemptKey(latest)]?.query_closed || isOceanCustomerCancellation(receipts[invoiceAttemptKey(latest)])))
    return { status: 'unpaid' }
  return { status: latest && invoiceAttemptFailed(latest, receipts) ? 'failed' : 'unpaid' }
}

export function canPayInvoice(status: string) {
  return status === 'unpaid' || status === 'failed'
}
