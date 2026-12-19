import { model } from '@medusajs/framework/utils'
import CustomOrder from './order'

export default model.define('d4u_custom_stage_override', {
  id: model.id().primaryKey(),
  custom_order: model.belongsTo(() => CustomOrder),
  target_stage: model.number().nullable(),
  override_type: model.text(),
  reason: model.text(),
  approval_ref: model.text().nullable(),
  actor_staff_id: model.text(),
  actor_role: model.text(),
  snapshot_json: model.json(),
})
