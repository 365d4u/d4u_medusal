import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { recoverCapturedIntents } from '../workflows/customization/intents'
import { recoverPendingRefunds } from '../workflows/customization/refunds'

export default async function run(container: MedusaContainer) {
  const runtime = customizationRuntime(container)
  await recoverCapturedIntents(runtime)
  await recoverPendingRefunds(runtime)
}
export const config = { name: 'd4u-custom-payment-recovery', schedule: '* * * * *' }
