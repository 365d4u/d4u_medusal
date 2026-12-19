import type { CustomOrder } from './store'

export function orderRefundableCents(order: CustomOrder, pending: number) {
  const summary = order.cancellation_summary_json
  const approved = order.status === 'cancelled'
    ? (summary?.refunded_at_cancellation_cents ?? 0) + (summary?.approved_refund_cents ?? 0)
    : order.paid_total_cents
  return Math.max(0, Math.min(order.paid_total_cents, approved) - order.refunded_total_cents - pending)
}

export function eligibleForRefundClosure(refund: {
  status: string
  provider_refund_id: string | null
  created_at: Date | string
}, leaseUntil?: string | null) {
  const now = Date.now()
  return refund.status === 'pending' && !refund.provider_refund_id &&
    now - new Date(refund.created_at).getTime() >= 6 * 3600000 &&
    !(leaseUntil && Date.parse(leaseUntil) > now)
}
