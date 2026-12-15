import { model } from '@medusajs/framework/utils'

export default model.define('d4u_custom_product_spec', {
  id: model.id().primaryKey(),
  product_id: model.text(),
  pricing_mode: model.text().default('custom_quote'),
  currency_code: model.text().default('usd'),
  deposit_cents: model.number().nullable(),
  estimated_total_min_cents: model.number().nullable(),
  estimated_total_max_cents: model.number().nullable(),
  estimated_price_note: model.text().nullable(),
  self_serve_deposit_enabled: model.boolean().default(false),
  updated_by: model.text().nullable(),
  metadata: model.json().nullable(),
}).indexes([
  { name: 'UQ_d4u_custom_product_spec_product_id', on: ['product_id'], unique: true },
])
