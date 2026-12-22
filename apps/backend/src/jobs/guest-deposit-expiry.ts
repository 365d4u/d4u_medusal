import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { expireGuestDeposits } from '../modules/customization/guest-deposit-expiry'

export default async function run(container: MedusaContainer) {
  await expireGuestDeposits(customizationRuntime(container))
}
export const config = { name: 'd4u-guest-deposit-expiry', schedule: '13 * * * *' }
