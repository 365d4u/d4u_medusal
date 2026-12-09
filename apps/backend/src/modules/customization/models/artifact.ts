import { model } from '@medusajs/framework/utils'
import CustomOrder from './order'

export default model.define('d4u_custom_artifact', {
  id: model.id().primaryKey(),
  custom_order: model.belongsTo(() => CustomOrder),
  stage: model.number(),
  kind: model.text(),
  url: model.text(),
  title: model.text(),
  media_urls: model.json(),
  uploaded_by_staff_id: model.text(),
  customer_confirmed_at: model.dateTime().nullable(),
  review_json: model.json().nullable(),
  notes: model.text().nullable(),
}).checks([
  { name: 'chk_custom_artifact_stage', expression: "stage between 1 and 4" },
])
