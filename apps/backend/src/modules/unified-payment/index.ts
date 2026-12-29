import { Module } from '@medusajs/framework/utils'

class UnifiedPaymentModule {
  __joinerConfig() { return {serviceName:'unifiedPayment',primaryKeys:['id'],linkableKeys:{}} }
}
export default Module('unifiedPayment',{service:UnifiedPaymentModule})
