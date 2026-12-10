import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { dispatchPendingCustomOutboxEvents } from '../modules/customization/outbox'

export default async function run(container: MedusaContainer) {
  await dispatchPendingCustomOutboxEvents(customizationRuntime(container))
}
export const config = { name: 'd4u-custom-order-outbox', schedule: '* * * * *' }
