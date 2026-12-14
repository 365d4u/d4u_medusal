import type { MedusaContainer } from '@medusajs/framework/types'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { reconcileOrderEvents } from '../modules/customization/order-events'
import { dispatchOrderEvents } from '../modules/customization/order-delivery'

export default async function run(container:MedusaContainer) {
  const rt=customizationRuntime(container),logger=container.resolve('logger')
  try { await reconcileOrderEvents(rt,logger) }
  finally { await dispatchOrderEvents(rt,logger) }
}
export const config={name:'d4u-order-center-events',schedule:'* * * * *'}
