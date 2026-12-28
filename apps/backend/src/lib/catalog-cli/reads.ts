import type { MedusaContainer } from '@medusajs/framework/types'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import type CustomizationService from '../../modules/customization/service'
import {
  CATALOG_CLI_CHANNEL, storefrontProductVideoUrl, type CatalogCliStatusItem, type CatalogCliTaxonomyResponse, type CustomProductPricingSpec,
} from '../../shared/contracts'
import { catalogMediaFields } from '../storefront-catalog-media'
import { bad, managementDb } from '../store-management'
import { allowedSalesChannels, catalogRegion } from '../storefront-catalog-reads'
import { productQuoteContexts } from '../storefront-categories'
import { pagination, type Query } from './content'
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
      dimensions: 'Display pixels 1..8192 in pairs: cover_video_*, detail_video_*, image_*, gallery_images[{url,width,height}]',
    },
  }
}

export interface CatalogProduct {
  id: string
  handle: string
  title: string
  status: string
  thumbnail?: string | null
  categories?: { id: string; handle: string; name: string }[]
  images: { id: string; url: string }[]
  metadata?: Record<string, any> | null
  options: { id: string; title: string; is_exclusive: boolean; values: { value: string }[] }[]
  variants: {
    id: string; title: string; sku?: string | null; metadata?: Record<string, any> | null
    price_set?: { id: string }
    inventory_items?: { inventory_item_id: string; required_quantity: number }[]
  }[]
}

export async function loadProducts(scope: MedusaContainer, filters: { handle: string[] } | { id: string[] }, detail = false) {
  const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: 'product', filters,
    fields: [...(detail ? ['categories.id','categories.name','categories.handle'] : []), 'id','handle','title','status','metadata','thumbnail','images.id','images.url',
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
  variantPrices: (number | null)[]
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
    const context = { ...product, is_high_custom: contexts.get(id)?.is_high_custom,
      has_native_categories: contexts.get(id)?.has_native_categories, product_spec: spec }
    const quote = quoteOnlyProduct(context)
    const amounts = variants.filter(v => standardVariant(v, context))
      .map(v => usd.get(v.price_set?.id ?? '') ?? 0).filter(n => Number.isFinite(n) && n > 0)
    return {
      product, spec, variantPrices: variants.map(v => usd.get(v.price_set?.id ?? '') ?? null),
      item: {
        ...catalogMediaFields(metadata,product.thumbnail,storefrontProductVideoUrl(metadata?.catalog_cover_video)),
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

export async function productDetail(scope: MedusaContainer, lookup: unknown) {
  if (typeof lookup !== 'string' || !lookup.trim()) throw bad('Expected product ID or handle')
  const byId = await loadProducts(scope, { id: [lookup] }, true)
  const products = byId.length ? byId : await loadProducts(scope, { handle: [lookup] }, true)
  const result = (await snapshots(scope, products))[0]
  if (!result) return null
  const { product, item, variantPrices } = result
  const metadata = product.metadata
  const videos = [
    { slot: 'cover', url: metadata?.catalog_cover_video },
    { slot: 'detail', url: metadata?.legacy?.video || metadata?.video },
  ].filter(v => typeof v.url === 'string' && v.url)
  return {
    ...item, id: product.id, thumbnail: product.thumbnail, videos,
    images: product.images.map(({ id, url }) => ({ id, url })),
    categories: product.categories?.map(({ id, name, handle }) => ({ id, name, handle })) ?? [],
    variants: product.variants.map(({ id, title, sku }, i) => ({ id, title, sku, price_usd: variantPrices[i] })),
  }
}

export async function productList(query: Query) {
  const { limit, offset } = pagination(query, 20)
  const { q = '', category = '', status = 'all' } = query
  if (typeof q !== 'string' || typeof category !== 'string' || typeof status !== 'string' ||
      !['all','draft','proposed','published','rejected'].includes(status)) throw bad('Invalid product filters')
  const { rows } = await managementDb().query(`
    WITH matches AS (
      SELECT p.id,p.title,p.handle,p.status,p.created_at FROM product p
      WHERE p.deleted_at IS NULL AND ($1 = 'all' OR p.status::text = $1)
        AND ($2 = '' OR strpos(lower(concat_ws(' ',p.id,p.title,p.handle)),lower($2)) > 0)
        AND ($3 = '' OR EXISTS (
          SELECT 1 FROM product_category_product pc JOIN product_category c ON c.id=pc.product_category_id
          WHERE pc.product_id=p.id AND c.deleted_at IS NULL AND (c.handle=$3 OR c.id=$3)))
    ), page AS (
      SELECT m.*,p.thumbnail,p.metadata FROM matches m JOIN product p ON m.id=p.id ORDER BY m.created_at DESC,m.id LIMIT $4 OFFSET $5
    )
    SELECT (SELECT count(*)::int FROM matches) AS count,
      (SELECT json_agg(page ORDER BY created_at DESC,id) FROM page) AS products`,
    [status, q, category, limit, offset])
  const products = (rows[0].products ?? []).map(({metadata,thumbnail,...item})=>({
    ...item,...catalogMediaFields(metadata,thumbnail,storefrontProductVideoUrl(metadata?.catalog_cover_video)),
  }))
  return { products, count: rows[0].count, limit, offset }
}
