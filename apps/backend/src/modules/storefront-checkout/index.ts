import { checkProductionRuntime } from '../../lib/runtime-preflight'
import { Module } from '@medusajs/framework/utils'

class StorefrontCheckoutModule {
  __joinerConfig() { return { serviceName: 'storefrontCheckout', primaryKeys: ['id'], linkableKeys: {} } }
}
export default Module('storefrontCheckout', { service: StorefrontCheckoutModule, loaders: [checkProductionRuntime] })
