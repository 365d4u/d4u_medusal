import { model } from '@medusajs/framework/utils'
import CustomOrder from './order'
import PaymentTranche from './payment-tranche'
import PaymentIntent from './payment-intent'
import { allPaymentRows } from '../index-scopes'
import { refundFamilyExpression } from '../refund-provider'

export default model.define('d4u_custom_refund', {
  id: model.id().primaryKey(),
  refund_no: model.text(),
  custom_order: model.belongsTo(() => CustomOrder).nullable(),
  tranche: model.belongsTo(() => PaymentTranche).nullable(),
  payment_intent: model.belongsTo(() => PaymentIntent).nullable(),
  idempotency_key: model.text(),
  amount_cents: model.bigNumber(),
  currency_code: model.text(),
  provider: model.text(),
  provider_family: model.text(),
  provider_refund_id: model.text().nullable(),
  status: model.text().default('pending'),
  reason: model.text(),
  actor_staff_id: model.text(),
  failure_reason: model.text().nullable(),
  completed_at: model.dateTime().nullable(),
  metadata_json: model.json(),
}).checks([
  { name: 'chk_custom_refund_family', expression: 'provider_family = (' + refundFamilyExpression + ')' },
  { name: 'chk_custom_refund_target', expression: '(custom_order_id IS NOT NULL AND tranche_id IS NOT NULL) OR (custom_order_id IS NULL AND tranche_id IS NULL AND payment_intent_id IS NOT NULL)' },
  { name: 'chk_custom_refund_amount', expression: 'amount_cents > 0 AND amount_cents = trunc(amount_cents) AND amount_cents <= 9007199254740991' },
  { name: 'chk_custom_refund_status', expression: "status IN ('pending','succeeded','failed')" },
]).indexes([
  { name: 'idx_custom_refund_number', on: ['refund_no'], unique: true, where: allPaymentRows },
  { name: 'idx_custom_refund_order_key', on: ['custom_order_id','idempotency_key'], unique: true, where: allPaymentRows },
  { name: 'idx_custom_refund_intent_key', on: ['payment_intent_id','idempotency_key'], unique: true, where: 'custom_order_id IS NULL AND ' + allPaymentRows },
  { name: 'idx_custom_refund_external_id', on: ['provider_family','provider_refund_id'], unique: true, where: 'provider_refund_id IS NOT NULL AND ' + allPaymentRows },
])
