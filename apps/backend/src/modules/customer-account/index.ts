import { Module } from '@medusajs/framework/utils'

// Credential data is accessed through the account service's fixed projections.
class CustomerAccountModule {
  __joinerConfig() { return { serviceName: 'customerAccount', primaryKeys: ['id'], linkableKeys: {} } }
}

export default Module('customerAccount', { service: CustomerAccountModule })
