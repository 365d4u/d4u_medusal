import { Module } from '@medusajs/framework/utils'

class StaffIamModule {
  __joinerConfig() { return { serviceName: 'staffIam', primaryKeys: ['id'], linkableKeys: {} } }
}

export default Module('staffIam', { service: StaffIamModule })
