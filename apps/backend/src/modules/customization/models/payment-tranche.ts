import { model } from '@medusajs/framework/utils'
import { allPaymentRows, singleCaptureRows } from '../index-scopes'
import CustomOrder from './order'
import PaymentCard from './payment-card'

export default model.define('d4u_custom_payment_tranche', {
  id: model.id().primaryKey(),
  custom_order: model.belongsTo(() => CustomOrder),
  payment_card: model.belongsTo(() => PaymentCard).nullable(),
  idempotency_key: model.text(),
  amount_cents: model.number(),
  currency_code: model.text(),
  provider: model.text(),
  payment_method: model.text(),
  provider_payment_id: model.text().nullable(),
  status: model.text(),
  paid_at: model.dateTime(),
  actor_type: model.text(),
  actor_id: model.text(),
  metadata_json: model.json(),
}).checks([
  { name: 'chk_custom_payment_tranche_amount_cents', expression: "amount_cents > 0" },
]).indexes([
  { name: 'idx_custom_payment_tranche_custom_order_id_idempotency_key', on: ['custom_order_id', 'idempotency_key'], unique: true, where: allPaymentRows },
  { name: 'idx_custom_payment_tranche_provider_provider_payment_id', on: ['provider', 'provider_payment_id'], unique: true, where: singleCaptureRows + ' AND ' + allPaymentRows },
])
