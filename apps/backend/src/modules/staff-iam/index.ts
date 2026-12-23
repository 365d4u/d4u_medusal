import { auditQueue } from './audit-queue'
import { Module } from '@medusajs/framework/utils'

class StaffIamModule {
  __hooks = { onApplicationShutdown: () => auditQueue.flush() }
  __joinerConfig() { return { serviceName: 'staffIam', primaryKeys: ['id'], linkableKeys: {} } }
}

export default Module('staffIam', { service: StaffIamModule })
