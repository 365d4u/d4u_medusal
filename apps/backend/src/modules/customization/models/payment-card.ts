import { model } from '@medusajs/framework/utils'
import { allPaymentRows, cardCaptureRows } from '../index-scopes'

export default model.define('d4u_custom_payment_card', {
  id: model.id().primaryKey(),
  card_no: model.text().unique(),
  access_token: model.text().unique(),
  customer_id: model.text(),
  customer_email: model.text(),
  crm_contact_id: model.text().nullable(),
  crm_channel: model.text().nullable(),
  crm_conversation_id: model.text().nullable(),
  source: model.text().nullable(),
  crm_agent_id: model.text().nullable(),
  currency_code: model.text(),
  status: model.text().default('open'),
  total_amount_cents: model.bigNumber(),
  ocean_over_limit: model.boolean(),
  ocean_exempt_by_staff_id: model.text().nullable(),
  items_json: model.json(),
  idempotency_key: model.text().nullable(),
  provider: model.text().nullable(),
  provider_payment_id: model.text().nullable(),
  paid_at: model.dateTime().nullable(),
  expires_at: model.dateTime().nullable(),
  created_by_staff_id: model.text(),
  version: model.number().default(1),
  receipt_json: model.json().nullable(),
}).checks([
  { name: 'chk_custom_payment_card_status', expression: "status in ('open','processing','paid','cancelled','expired')" },
  { name: 'chk_custom_payment_card_total_amount_cents', expression: "total_amount_cents > 0 and total_amount_cents = trunc(total_amount_cents) and total_amount_cents <= 9007199254740991" },
]).indexes([
  { name: 'idx_custom_payment_card_provider_provider_payment_id', on: ['provider', 'provider_payment_id'], unique: true, where: cardCaptureRows + ' AND ' + allPaymentRows },
])
