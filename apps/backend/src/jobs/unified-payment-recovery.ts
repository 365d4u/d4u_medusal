import type { MedusaContainer } from '@medusajs/framework/types'
import { paymentCore } from '../modules/unified-payment/runtime'

// In-flight intents outlive the per-entry rollout flags.
export default async function unifiedPaymentRecovery(container:MedusaContainer) {
  await paymentCore(container).sweep(false)
}
export const config={name:'unified-payment-recovery',schedule:'* * * * *'}
