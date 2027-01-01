import type { Connection } from '../../modules/customization/store'
import { ensureOptionValues } from '../catalog/pg-option-writes'
import { newVariant, ownedPriceSet, writePrice, writeSale, writeStock } from '../catalog/pg-variant-writes'
import { CatalogConflict, CatalogValidationError } from '../catalog/pg-product-writes'
import type { CatalogCliUpsertPayload, CatalogCliVariant } from '../../shared/contracts'
import { activeSale, variantPrice } from '../catalog-pricing'
import { standardVariant } from '../storefront-pricing'
import type { CatalogProduct } from './reads'

type Standard = Extract<CatalogCliUpsertPayload, { mode: 'standard' }>
function variantInput(v: CatalogCliVariant, previous?: CatalogProduct['variants'][number]) {
  const title = v.title || Object.values(v.options).join(' / ')
  const catalog_pricing = {
    title,
    options: v.options,
    regular_price: v.price_usd,
    price: v.price_usd,
    sale: { price: v.sale_price_usd ?? null },
  }
  // Use the live inventory level. A stale Woo stock flag would block later restocks.
  const metadata = {
    ...previous?.metadata,
    catalog_pricing,
    requires_quote: false,
    ...(previous?.metadata?.source_stock_status && { source_stock_status: '' }),
  }
  if (!standardVariant({ title, sku: v.sku, metadata }, {}))
    throw new CatalogValidationError('Deposit variants cannot be standard SKUs: ' + v.sku)
  return { title, metadata }
}

export async function writeVariants(
  db: Connection,
  id: string,
  input: Standard,
  location: string,
  current?: CatalogProduct,
) {
  const options = new Map<string, Map<string, string>>()
  for (const opt of input.options) {
    const match = current?.options.find(o => o.title === opt.title)
    if (current && (!match || current.options.length !== input.options.length))
      throw new CatalogValidationError('Match existing option names when updating ' + input.handle)
    const { ids } = await ensureOptionValues(db, id, opt.title, opt.values, match?.id)
    options.set(opt.title, ids)
  }
  let rank = current?.variants.length ?? 0
  for (const v of input.variants) {
    const existing = current?.variants.find(row => row.sku === v.sku)
    const { title, metadata } = variantInput(v, existing)
    const variant = existing?.id ?? (await newVariant(db, id, v.sku, title, rank++))
    await db.query(
      `UPDATE product_variant SET title=$2,metadata=$3,manage_inventory=true,allow_backorder=false,
      updated_at=now() WHERE id=$1`,
      [variant, title, metadata],
    )
    const values = input.options.map(o => options.get(o.title)!.get(v.options[o.title])!)
    await db.query('DELETE FROM product_variant_option WHERE variant_id=$1 AND NOT option_value_id=ANY($2::text[])', [
      variant,
      values,
    ])
    await db.query(
      `INSERT INTO product_variant_option(variant_id,option_value_id)
      SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [variant, values],
    )
    await writePrice(db, await ownedPriceSet(db, variant), v.price_usd)
    await writeStock(db, variant, v.sku, location, v.stocked_quantity)
  }
  // Include omitted SKUs in the final check, while allowing swaps within one manifest.
  const duplicates = await db.query(
    `SELECT 1 FROM (
    SELECT array_agg(vo.option_value_id ORDER BY vo.option_value_id) AS combo
    FROM product_variant v JOIN product_variant_option vo ON vo.variant_id=v.id
    WHERE v.product_id=$1 AND v.deleted_at IS NULL GROUP BY v.id
  ) combinations GROUP BY combo HAVING count(*)>1 LIMIT 1`,
    [id],
  )
  if (duplicates.rows.length) throw new CatalogConflict('Duplicate variant combination')
}

// Match import-storefront-parity: regular USD base, native sale list and
// metadata consumed by catalogOffer, variantPrice and the sales subscriber.
export async function offer(db: Connection, product: CatalogProduct, input: Standard) {
  const legacy = product.metadata?.legacy ?? {}
  const previous = legacy.seckill
  // An incremental SKU edit without a campaign block must not reset an
  // omitted SKU's quota, extend its expiry, or revive a sold-out campaign.
  const keepCampaign = !input.seckill && previous && input.variants.length < product.variants.length
  const end_ts = keepCampaign ? previous.end_ts : (input.seckill?.end_ts ?? 0)
  const sold = previous?.end_ts === end_ts ? Number(previous.sold ?? 0) : 0
  const sale = {
    ...(previous?.end_ts === end_ts ? previous : {}),
    enabled:
      (!keepCampaign || previous.enabled) &&
      product.variants.some(v => v.metadata?.catalog_pricing?.sale?.price != null),
    // The subscriber maintains remaining quota and sold units for the current campaign.
    total: keepCampaign
      ? previous.total
      : input.seckill?.total == null
        ? null
        : Math.max(0, input.seckill.total - sold),
    end_ts,
    for_live: keepCampaign ? previous.for_live : (input.seckill?.for_live ?? false),
    sold,
  }
  sale.enabled = activeSale(sale)
  const pricing_variants = product.variants.flatMap(v =>
    v.metadata?.catalog_pricing ? [{ ...v.metadata.catalog_pricing, id: v.id }] : [],
  )
  const prices = product.variants.flatMap(v => {
    const variant = v.metadata?.catalog_pricing
    if (!variant || !v.price_set?.id || !standardVariant(v, {})) return []
    const amount = variantPrice(variant, sale)
    return amount > 0 && amount < variant.regular_price ? [{ amount, price_set_id: v.price_set.id }] : []
  })
  if (!prices.length && !legacy.sale_price_list_id && !previous) return {}
  const id = await writeSale(db, product, sale.end_ts ? new Date(sale.end_ts * 1000) : null, prices)
  return { parity_version: 1, pricing_variants, seckill: sale, sale_price_list_id: id }
}
