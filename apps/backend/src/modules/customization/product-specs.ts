import { normalizeCustomProductPricingInput, type CustomProductPricingSpec, type StoreCustomProductPricing } from '../../shared/contracts'
import { newId, type Connection } from './store'

const columns = `product_id, pricing_mode, currency_code, deposit_cents, estimated_total_min_cents,
  estimated_total_max_cents, estimated_price_note, self_serve_deposit_enabled, updated_by`
type SpecRow = Omit<CustomProductPricingSpec, 'updated_at'> & { updated_at: Date | string }
export type ProductSpecInput = Pick<CustomProductPricingSpec, 'product_id' | 'pricing_mode' | 'updated_by'> & Partial<StoreCustomProductPricing>

function dto(row: SpecRow): CustomProductPricingSpec {
  // Historical imports may use nonpositive amounts for an absent deposit.
  const deposit = row.deposit_cents !== null && row.deposit_cents > 0 ? row.deposit_cents : null
  return { ...row, deposit_cents: deposit, updated_at: new Date(row.updated_at).toISOString(),
    self_serve_deposit_enabled: row.pricing_mode === 'custom_quote' && deposit !== null && row.self_serve_deposit_enabled }
}

export async function listProductSpecsByProductIds(db: Connection, productIds: string[]) {
  const specs = new Map<string, CustomProductPricingSpec>()
  if (!productIds.length) return specs
  const {rows} = await db.query<SpecRow>(`SELECT ${columns}, updated_at FROM d4u_custom_product_spec
    WHERE product_id = ANY($1::text[]) AND deleted_at IS NULL`, [[...new Set(productIds)]])
  for (const row of rows) specs.set(row.product_id, dto(row))
  return specs
}

export async function getProductSpecByProductId(db: Connection, productId: string, lockForCheckout = false) {
  const {rows} = await db.query<SpecRow>(`SELECT ${columns}, updated_at FROM d4u_custom_product_spec
    WHERE product_id = $1 AND deleted_at IS NULL ${lockForCheckout ? 'FOR SHARE' : ''}`, [productId])
  return rows[0] ? dto(rows[0]) : null
}

export async function upsertProductSpec(db: Connection, input: ProductSpecInput): Promise<CustomProductPricingSpec>
export async function upsertProductSpec(db: Connection, input: ProductSpecInput, guard: true | 'standard-only'): Promise<CustomProductPricingSpec | null>
export async function upsertProductSpec(db: Connection, input: ProductSpecInput, guard?: true | 'standard-only') {
  const p = normalizeCustomProductPricingInput(input)
  const {rows} = await db.query<SpecRow>(`INSERT INTO d4u_custom_product_spec (id, ${columns})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (product_id) WHERE deleted_at IS NULL DO ${guard === true ? 'NOTHING' : `UPDATE SET
      pricing_mode=excluded.pricing_mode, currency_code=excluded.currency_code,
      deposit_cents=excluded.deposit_cents, estimated_total_min_cents=excluded.estimated_total_min_cents,
      estimated_total_max_cents=excluded.estimated_total_max_cents, estimated_price_note=excluded.estimated_price_note,
      self_serve_deposit_enabled=excluded.self_serve_deposit_enabled, updated_by=excluded.updated_by, updated_at=now()
      ${guard === 'standard-only' ? "WHERE d4u_custom_product_spec.pricing_mode='standard'" : ''}`}
    RETURNING ${columns}, updated_at`, [newId('cps'), input.product_id, p.pricing_mode, p.currency_code, p.deposit_cents,
      p.estimated_total_min_cents, p.estimated_total_max_cents, p.estimated_price_note, p.self_serve_deposit_enabled, input.updated_by])
  return rows[0] ? dto(rows[0]) : null
}
