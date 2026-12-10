import type { MedusaContainer } from '@medusajs/framework/types'
import { accounts } from '../modules/customer-account/account'

export default async function run(container: MedusaContainer) {
  const service = accounts(container)
  await service.purgeExpiredAccountRecords({ now: new Date(), batchSize: 200 })
  service.resumeExpiryTimers()
  await service.scheduleOutboxDrain()
}

export const config = { name: 'd4u-customer-auth-maintenance', schedule: '* * * * *' }
