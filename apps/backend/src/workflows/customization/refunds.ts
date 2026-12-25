import { denyAutomaticRefund } from '../../modules/payment-shared/refund-guard'
import type { CustomizationRuntime } from '../../modules/customization/store'
import type { Command } from './orders'

// Reject before reserving funds, looking up a gateway or replaying an old
// receipt. Finance records completed external refunds through manual-refunds.
export async function refundOrder(_rt: CustomizationRuntime, _command: Command): Promise<never> {
  denyAutomaticRefund()
}
export const refundUnallocatedIntent = refundOrder
export const refundShippingFeeBill = refundOrder

// A missing provider ID is not proof of failure. Keep every pending amount
// reserved, including old leases that used to qualify for manual closure.
export const closePendingRefund = refundOrder

export async function recoverPendingRefunds(rt: CustomizationRuntime) {
  const { rows } = await rt.reader.query(`SELECT id, 'reconciliation_required' AS review
    FROM d4u_custom_refund WHERE status='pending' AND deleted_at IS NULL
    ORDER BY updated_at,id LIMIT 10`)
  return rows
}
