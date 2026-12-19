import { model } from '@medusajs/framework/utils'
import CustomOrder from './order'

export default model.define('d4u_custom_quote_revision', {
  id: model.id().primaryKey(),
  custom_order: model.belongsTo(() => CustomOrder),
  revision_no: model.number(),
  prev_product_total_cents: model.number(),
  new_product_total_cents: model.number(),
  prev_shipping_fee_cents: model.number(),
  new_shipping_fee_cents: model.number(),
  delta_cents: model.number(),
  reason: model.text(),
  customer_agreed: model.boolean(),
  agreed_at: model.dateTime().nullable(),
  actor_staff_id: model.text(),
  snapshot_json: model.json(),
}).indexes([
  { name: 'idx_custom_quote_revision_custom_order_id_revision_no', on: ['custom_order_id', 'revision_no'], unique: true },
])
