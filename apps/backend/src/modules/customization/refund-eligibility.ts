import type { CustomOrder } from './store'

export function orderRefundableCents(order: CustomOrder, pending: number) {
  const summary = order.cancellation_summary_json
  const approved = order.status === 'cancelled'
    ? (summary?.refunded_at_cancellation_cents ?? 0) + (summary?.approved_refund_cents ?? 0)
    : order.paid_total_cents
  return Math.max(0, Math.min(order.paid_total_cents, approved) - order.refunded_total_cents - pending)
}
