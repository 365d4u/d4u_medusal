import { model } from '@medusajs/framework/utils'

export default model.define('d4u_custom_threshold_policy', {
  id: model.id().primaryKey(),
  code: model.text().unique(),
  name: model.text(),
  mode: model.text(),
  stages_json: model.json(),
  lock_final_shipment_full_payment: model.boolean().default(true),
  is_default: model.boolean().default(false),
  active: model.boolean().default(true),
}).checks([
  { name: 'chk_custom_threshold_policy_lock_final_shipment_full_payment', expression: "lock_final_shipment_full_payment = true" },
])
