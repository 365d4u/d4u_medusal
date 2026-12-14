import { deliveryChannels } from '../schema-fulfillment-v5'
import { model } from '@medusajs/framework/utils'
import { allPaymentRows } from '../index-scopes'

export default model.define('d4u_custom_outbox_event', {
  id: model.id().primaryKey(),
  event_key: model.text(),
  aggregate_type: model.text(),
  aggregate_id: model.text(),
  event_type: model.text(),
  schema_version: model.text().default('1.0'),
  payload_json: model.json(),
  delivery_channel: model.text().default('webhook'),
  status: model.text().default('pending'),
  attempts: model.number().default(0),
  max_attempts: model.number().default(8),
  next_retry_at: model.dateTime(),
  last_error: model.text().nullable(),
  delivered_at: model.dateTime().nullable(),
  locked_at: model.dateTime().nullable(),
  lock_token: model.text().nullable(),
}).checks([
  { name: 'chk_custom_outbox_delivery_channel', expression: deliveryChannels },
  { name: 'chk_custom_outbox_status', expression: "status IN ('pending','processing','delivered','dead_letter','suppressed')" },
  { name: 'chk_custom_outbox_aggregate', expression: "aggregate_type IN ('custom_order','custom_payment_card','custom_payment_intent')" },
]).indexes([
  { name: 'idx_custom_outbox_event_key', on: ['delivery_channel','event_key'], unique: true, where: allPaymentRows },
  { name: 'idx_custom_outbox_dispatch', on: ['delivery_channel','status','next_retry_at'] },
  { name: 'idx_custom_outbox_aggregate', on: ['aggregate_type','aggregate_id','created_at'] },
])
