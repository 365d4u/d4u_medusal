import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime, isCustomNativeAnchorEnabled } from '../adapters/medusa-customization-acl'
import { workerCustomPaymentRecoveryEnabled } from '../modules/unified-payment/worker-runtime'
import { recoverCapturedIntents } from '../workflows/customization/intents'
import { recoverPendingRefunds } from '../workflows/customization/refunds'

export default async function run(container: MedusaContainer) {
  const workerEnabled = workerCustomPaymentRecoveryEnabled()
  if (workerEnabled && !isCustomNativeAnchorEnabled()) return
  const runtime = customizationRuntime(container)
  await recoverCapturedIntents(runtime, workerEnabled ? { onlyDraftPromotions: true } : undefined)
  if (workerEnabled) return
  // Never lease, retry or release old refund reservations.
  const pending = await recoverPendingRefunds(runtime)
  if (pending.length) container.resolve('logger').warn('Custom refunds require manual reconciliation: ' +
    pending.map(row => row.id).join(', '))
}
export const config = { name: 'd4u-custom-payment-recovery', schedule: '* * * * *' }
