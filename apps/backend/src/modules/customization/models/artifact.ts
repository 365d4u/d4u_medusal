import { reviewStatuses, reviewChannels } from '../schema-fulfillment-v5'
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
  review_status: model.text().default('pending_review'),
  review_channel: model.text().nullable(),
  reviewed_by: model.text().nullable(),
  reviewed_at: model.dateTime().nullable(),
  review_note: model.text().nullable(),
  review_json: model.json().nullable(),
  notes: model.text().nullable(),
}).checks([
  { name: 'chk_custom_artifact_review_channel', expression: reviewChannels },
  { name: 'chk_custom_artifact_review_status', expression: reviewStatuses },
  { name: 'chk_custom_artifact_stage', expression: "stage between 1 and 4" },
])
