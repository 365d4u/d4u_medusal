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
