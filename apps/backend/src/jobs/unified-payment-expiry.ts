import type { MedusaContainer } from '@medusajs/framework/types'
import { isCustomNativeAnchorEnabled } from '../adapters/pg-customization-acl'
import { isUnifiedInvoiceDirectSettleLegacyEnabled } from '../lib/invoice-pg'
import { paymentCore } from '../modules/unified-payment/runtime'
import { workerUnifiedNonCartSweepEnabled } from '../modules/unified-payment/worker-runtime'

// In-flight intents outlive the per-entry rollout flags.
export default async function unifiedPaymentExpiry(container:MedusaContainer) {
  const core = paymentCore(container)
  if (workerUnifiedNonCartSweepEnabled()) {
    await core.sweep(true, {
      onlyContainerBound: {
        includeLegacyPostLocallyInvoices: !isUnifiedInvoiceDirectSettleLegacyEnabled(),
        includeDraftCustomIntents: isCustomNativeAnchorEnabled(),
      },
    })
    return
  }
  await core.sweep(true)
}
export const config={name:'unified-payment-expiry',schedule:'* * * * *'}
