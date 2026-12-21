import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import {
  createInventoryLevelsWorkflow, updateInventoryLevelsWorkflow, createProductVariantsWorkflow, updateProductVariantsWorkflow,
  createProductsWorkflow, updateProductsWorkflow,
} from '@medusajs/medusa/core-flows'
import type { CatalogCliUpsertPayload, CatalogCliVariant } from '../../shared/contracts'
import { activeSale, variantPrice } from '../catalog-pricing'
import { bad } from '../store-management'
import { standardVariant } from '../storefront-pricing'
import type { CatalogProduct } from './reads'

type Standard = Extract<CatalogCliUpsertPayload, { mode: 'standard' }>
export const flows = {
  createProductsWorkflow, updateProductsWorkflow, createProductVariantsWorkflow, updateProductVariantsWorkflow,
  createInventoryLevelsWorkflow, updateInventoryLevelsWorkflow,
}

function usd(amount: number) {
  return { currency_code: 'usd', amount, min_quantity: null, max_quantity: null }
}

export function variantInput(v: CatalogCliVariant, previous?: CatalogProduct['variants'][number]) {
  const title = v.title || Object.values(v.options).join(' / ')
  const catalog_pricing = {
    title, options: v.options, regular_price: v.price_usd, price: v.price_usd,
    sale: { price: v.sale_price_usd ?? null },
  }
  // Use the live inventory level. A stale Woo stock flag would block later restocks.
  const metadata = { ...previous?.metadata, catalog_pricing, requires_quote: false,
    ...(previous?.metadata?.source_stock_status && { source_stock_status: '' }) }
  if (!standardVariant({ title, sku: v.sku, metadata }, {})) throw bad('Deposit variants cannot be standard SKUs: ' + v.sku)
  return { sku: v.sku, title, options: v.options, manage_inventory: true, allow_backorder: false,
    metadata, prices: [usd(v.price_usd)] }
}

// updateProductsWorkflow replaces the entire variant array. Edit by SKU instead,
// so a partial manifest cannot delete the other variants or their price sets.
export function planVariantEdits(scope: MedusaContainer, product: CatalogProduct, input: Standard) {
  const options = input.options.map(o => {
    const existing = product.options.find(e => e.title === o.title)
    if (!existing || product.options.length !== input.options.length)
      throw bad('Match existing option names when updating ' + product.handle)
    const add = o.values.filter(v => !existing.values.some(e => e.value === v)).map(value => ({ value }))
    return { product_id: product.id, product_option_id: existing.id, add }
  }).filter(o => o.add.length)
  const edits = input.variants.map(v => {
    const existing = product.variants.find(e => e.sku === v.sku)
    if (existing && !existing.price_set?.id) throw bad('Missing price set: ' + v.sku)
    return { existing, data: variantInput(v, existing) }
  })
  const updates = edits.flatMap(({ existing, data: { prices, ...fields } }) => existing ? [{ ...fields, id: existing.id }] : [])
  const creates = edits.flatMap(({ existing, data }) => existing ? [] : [{ ...data, product_id: product.id }])
  return async () => {
    if (options.length) await scope.resolve(Modules.PRODUCT).updateProductOptionValuesOnProduct(options)
    if (updates.length) {
      await flows.updateProductVariantsWorkflow(scope).run({ input: { product_variants: updates } })
      // Upsert just the unrestricted USD base price, preserving other price rules and currencies.
      await scope.resolve(Modules.PRICING).addPrices(edits.flatMap(({ existing, data }) => existing
        ? [{ priceSetId: existing.price_set!.id, prices: data.prices }] : []))
    }
    if (creates.length) await flows.createProductVariantsWorkflow(scope).run({ input: { product_variants: creates } })
  }
}

export async function stock(scope: MedusaContainer, product: CatalogProduct, input: Standard, location_id: string) {
  const levels = input.variants.map(v => {
    const items = product.variants.find(row => row.sku === v.sku)?.inventory_items
    if (items?.length !== 1 || !items[0].inventory_item_id || Number(items[0].required_quantity) !== 1)
      throw bad('Expected one stock item for SKU ' + v.sku)
    return { inventory_item_id: items[0].inventory_item_id, location_id, stocked_quantity: v.stocked_quantity }
  })
  const existing = await scope.resolve(Modules.INVENTORY).listInventoryLevels({
    location_id, inventory_item_id: levels.map(l => l.inventory_item_id),
  }, { take: null })
  const current = new Set(existing.map(l => l.inventory_item_id))
  const inventory_levels = levels.filter(l => !current.has(l.inventory_item_id))
  const updates = levels.filter(l => current.has(l.inventory_item_id))
  if (inventory_levels.length) await flows.createInventoryLevelsWorkflow(scope).run({ input: { inventory_levels } })
  if (updates.length) await flows.updateInventoryLevelsWorkflow(scope).run({ input: { updates } })
}

// Match import-storefront-parity: regular USD base, native sale list and
// metadata consumed by catalogOffer, variantPrice and the sales subscriber.
export async function offer(scope: MedusaContainer, product: CatalogProduct, input: Standard) {
  const pricing = scope.resolve(Modules.PRICING)
  const legacy = product.metadata?.legacy ?? {}
  const previous = legacy.seckill
  const end_ts = input.seckill?.end_ts ?? 0
  const sold = previous?.end_ts === end_ts ? Number(previous.sold ?? 0) : 0
  const sale = {
    enabled: product.variants.some(v => v.metadata?.catalog_pricing?.sale?.price != null),
    // The subscriber maintains remaining quota and sold units for the current campaign.
    total: input.seckill?.total == null ? null : Math.max(0, input.seckill.total - sold),
    end_ts, for_live: input.seckill?.for_live ?? false, sold,
  }
  sale.enabled = activeSale(sale)
  const pricing_variants = product.variants.flatMap(v => v.metadata?.catalog_pricing
    ? [{ ...v.metadata.catalog_pricing, id: v.id }] : [])
  const prices = product.variants.flatMap(v => {
    const variant = v.metadata?.catalog_pricing
    if (!variant || !v.price_set?.id || !standardVariant(v, {})) return []
    const amount = variantPrice(variant, sale)
    return amount > 0 && amount < variant.regular_price ? [{ ...usd(amount), price_set_id: v.price_set.id }] : []
  })
  const title = '365D catalog offer ' + product.id
  const saved = legacy.sale_price_list_id
  if (!prices.length && !saved && !previous) return {}
  const lists = await pricing.listPriceLists(saved ? { id: [saved] } : { q: title }, { relations: ['prices'] })
  const list = lists.find(row => saved ? row.id === saved : row.title === title)
  if (list && list.metadata?.d4u_product_id !== product.id) throw bad('Sale list does not belong to this product')
  const ends_at = sale.end_ts ? new Date(sale.end_ts * 1000).toISOString() : null
  let id = list?.id
  if (list) {
    const stale = (list.prices ?? []).filter(p => !prices.some(a => a.price_set_id === p.price_set_id))
    if (prices.length) await pricing.addPriceListPrices([{ price_list_id: list.id, prices }])
    if (stale.length) await pricing.removePrices(stale.map(p => p.id))
    await pricing.updatePriceLists([{ id: list.id, status: prices.length ? 'active' : 'draft', ends_at }])
  } else if (prices.length) {
    const [created] = await pricing.createPriceLists([{ title, description: title, type: 'sale', status: 'active',
      prices, ends_at, metadata: { d4u_product_id: product.id } }])
    id = created.id
  }
  return { parity_version: 1, pricing_variants, seckill: sale, sale_price_list_id: id ?? null }
}
