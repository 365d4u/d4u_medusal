import type { MedusaContainer } from '@medusajs/framework/types'
import { dispatcher } from '../lib/tracking/dispatcher'

export default async function run(container: MedusaContainer) {
  await dispatcher(container).dispatch()
}
export const config = { name:'d4u-tracking-outbox', schedule:'* * * * *' }
