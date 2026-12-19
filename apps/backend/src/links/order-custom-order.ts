import { defineLink } from '@medusajs/framework/utils'
import NativeModule from '@medusajs/medusa/order'
import Customization from '../modules/customization'

export default defineLink(
  { linkable: Customization.linkable.d4uCustomOrder, field: 'medusa_order_id' },
  NativeModule.linkable.order,
  { readOnly: true },
)

export const customOrders = defineLink(
  { linkable: NativeModule.linkable.order, field: 'id' },
  { ...Customization.linkable.d4uCustomOrder.toJSON(), primaryKey: 'medusa_order_id', alias: 'custom_order' },
  { readOnly: true },
)
