import type { MedusaContainer } from '@medusajs/framework/types'
import { isCustomNativeAnchorEnabled } from '../adapters/pg-customization-acl'
import { isUnifiedInvoiceDirectSettleLegacyEnabled } from '../lib/invoice-pg'
import { paymentCore } from '../modules/unified-payment/runtime'
import { workerUnifiedNonCartSweepEnabled } from '../modules/unified-payment/worker-runtime'

// In-flight intents outlive the per-entry rollout flags.
export default async function unifiedPaymentRecovery(container:MedusaContainer) {
  const core = paymentCore(container)
  if (workerUnifiedNonCartSweepEnabled()) {
    await core.sweep(false, {
      onlyContainerBound: {
        includeLegacyPostLocallyInvoices: !isUnifiedInvoiceDirectSettleLegacyEnabled(),
        includeDraftCustomIntents: isCustomNativeAnchorEnabled(),
      },
    })
    return
  }
  await core.sweep(false)
}
export const config={name:'unified-payment-recovery',schedule:'* * * * *'}
