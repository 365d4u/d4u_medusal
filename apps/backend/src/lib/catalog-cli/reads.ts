import type { MedusaContainer } from '@medusajs/framework/types'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import type CustomizationService from '../../modules/customization/service'
import {
  CATALOG_CLI_CHANNEL, type CatalogCliStatusItem, type CatalogCliTaxonomyResponse, type CustomProductPricingSpec,
} from '../../shared/contracts'
import { bad, managementDb } from '../store-management'
import { allowedSalesChannels, catalogRegion } from '../storefront-catalog-reads'
import { productQuoteContexts } from '../storefront-categories'
import { quoteOnlyProduct, standardVariant } from '../storefront-pricing'

export function origins() {
  const env = process.env
  return {
    environment: env.BUSINESS_ENVIRONMENT || env.NODE_ENV || 'development',
    storefront_origin: new URL(env.STOREFRONT_ORIGIN || env.STOREFRONT_URL || 'https://www.365d4u.com').origin,
    admin_origin: new URL(env.STAFF_CONSOLE_ORIGIN || 'https://madmin.365d4u.com').origin,
  }
}

export async function storefrontChannel(scope: MedusaContainer) {
  const candidates = await scope.resolve(Modules.SALES_CHANNEL).listSalesChannels({ name: CATALOG_CLI_CHANNEL })
  const ids = await allowedSalesChannels(managementDb(), candidates.filter(c => c.name === CATALOG_CLI_CHANNEL).map(c => c.id))
  if (ids.length !== 1) throw bad('Expected one active ' + CATALOG_CLI_CHANNEL + ' sales channel')
  return { id: ids[0], name: CATALOG_CLI_CHANNEL }
}

export async function taxonomy(scope: MedusaContainer): Promise<CatalogCliTaxonomyResponse> {
  const products = scope.resolve(Modules.PRODUCT)
  const [sales_channel, [store], categories, tags, collections] = await Promise.all([
    storefrontChannel(scope), scope.resolve(Modules.STORE).listStores(),
    products.listProductCategories({ is_active: true }, { take: null }),
    products.listProductTags({}, { take: null }),
    products.listProductCollections({}, { take: null }),
  ])
  if (!store?.default_location_id) throw bad('The store has no default stock location')
  const { id, name } = await scope.resolve(Modules.STOCK_LOCATION).retrieveStockLocation(store.default_location_id)
  return {
    sales_channel, default_location: { id, name },
    categories: categories.map(({ id, name, handle, parent_category_id }) => ({ id, name, handle, parent_category_id: parent_category_id ?? null })),
    tags: tags.map(({ id, value }) => ({ id, value })),
    collections: collections.map(({ id, title, handle }) => ({ id, title, handle })),
    fields: {
      categories: 'active handles', tags: 'tag values', collection: 'collection handle',
      price_usd: 'USD regular price', sale_price_usd: 'USD sale price below regular price',
      stocked_quantity: 'units at default_location', seckill: 'optional total, end_ts (Unix seconds), for_live',
      custom_quote: 'USD integer cents for deposit_cents and estimated_total_min_cents / estimated_total_max_cents',
      images: 'HTTPS images', catalog_cover_video: 'store MP4', video: 'distinct store MP4 for detail',
      fresh_drops_weight: 'non-negative integer',
    },
  }
}

export interface CatalogProduct {
  id: string
  handle: string
  title: string
  status: string
  thumbnail?: string | null
  images: { id: string; url: string }[]
  metadata?: Record<string, any> | null
  options: { id: string; title: string; is_exclusive: boolean; values: { value: string }[] }[]
  variants: {
    id: string; title: string; sku?: string | null; metadata?: Record<string, any> | null
    price_set?: { id: string }
    inventory_items?: { inventory_item_id: string; required_quantity: number }[]
  }[]
}

export async function loadProducts(scope: MedusaContainer, filters: { handle: string[] } | { id: string[] }) {
  const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'product', filters,
    fields: ['id','handle','title','status','metadata','thumbnail','images.id','images.url',
      'options.id','options.title','options.is_exclusive','options.values.value',
      'variants.id','variants.sku','variants.title','variants.metadata','variants.price_set.id',
      'variants.options.value','variants.options.option_id',
      'variants.inventory_items.inventory_item_id','variants.inventory_items.required_quantity'],
  })
  return data as unknown as CatalogProduct[]
}

export const customization = (scope: MedusaContainer) => scope.resolve<CustomizationService>('customization')

export interface Snapshot {
  product: CatalogProduct
  spec?: CustomProductPricingSpec
  item: CatalogCliStatusItem
}

export async function snapshots(scope: MedusaContainer, products: CatalogProduct[]): Promise<Snapshot[]> {
  if (!products.length) return []
  const ids = products.map(p => p.id)
  const priceSets = products.flatMap(p => p.variants.flatMap(v => v.price_set ? [v.price_set.id] : []))
  const db = managementDb()
  const [specs, contexts, region] = await Promise.all([
    customization(scope).listProductSpecsByProductIds(ids), productQuoteContexts(db, ids), catalogRegion(db),
  ])
  const prices = priceSets.length ? await scope.resolve(Modules.PRICING).calculatePrices({ id: priceSets },
    { context: { currency_code: 'usd', ...(region && { region_id: region.id }) } }) : []
  const usd = new Map(prices.map(p => [p.id, Number(p.calculated_amount)]))
  const { storefront_origin, admin_origin } = origins()
  const consoleBase = admin_origin + (process.env.STAFF_CONSOLE_BASE_PATH || '').replace(/\/$/, '')
  return products.map(product => {
    const { id, title, handle, status, metadata, variants } = product
    const spec = specs.get(id)
    const context = { ...product, is_high_custom: contexts.get(id)?.is_high_custom, product_spec: spec }
    const quote = quoteOnlyProduct(context)
    const amounts = variants.filter(v => standardVariant(v, context))
      .map(v => usd.get(v.price_set?.id ?? '') ?? 0).filter(n => Number.isFinite(n) && n > 0)
    return {
      product, spec,
      item: {
        product_id: id, title, handle, status, mode: quote ? 'custom_quote' : 'standard',
        price_usd: !quote && amounts.length ? Math.min(...amounts) : null,
        deposit_cents: quote ? spec?.deposit_cents ?? null : null,
        image_count: product.images.filter(i => i.url?.trim()).length, variant_count: variants.length,
        has_cover_video: !!metadata?.catalog_cover_video, has_detail_video: !!(metadata?.legacy?.video || metadata?.video),
        admin_url: consoleBase + '/products?product_id=' + encodeURIComponent(id),
        storefront_url: storefront_origin + '/product/' + encodeURIComponent(handle),
      },
    }
  })
}
