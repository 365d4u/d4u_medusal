import { defineLink } from '@medusajs/framework/utils'
import NativeModule from '@medusajs/medusa/customer'
import Customization from '../modules/customization'

export default defineLink(
  { linkable: Customization.linkable.d4uCustomOrder, field: 'customer_id' },
  NativeModule.linkable.customer,
  { readOnly: true },
)

export const customOrders = defineLink(
  { linkable: NativeModule.linkable.customer, field: 'id' },
  { ...Customization.linkable.d4uCustomOrder.toJSON(), primaryKey: 'customer_id', alias: 'custom_order' },
  { readOnly: true, isList: true },
)
