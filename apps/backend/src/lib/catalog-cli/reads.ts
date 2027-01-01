import { sharedPool } from '../../db/pool'
import { catalogProductsPg, type CatalogProduct } from '../catalog/pg-catalog-reads'
import { calculatePricesPg } from '../catalog/pg-pricing'
import { customizationService } from '../../modules/customization/service'
import {
  CATALOG_CLI_CHANNEL, storefrontProductVideoUrl, type CatalogCliStatusItem, type CatalogCliTaxonomyResponse, type CustomProductPricingSpec,
} from '../../shared/contracts'
import { catalogMediaFields } from '../storefront-catalog-media'
import { bad } from '../store-management'
import { catalogRegion } from '../storefront-catalog-reads'
import { productQuoteContexts } from '../storefront-categories'
import { pagination, type Query } from './content'
import { quoteOnlyProduct, standardVariant } from '../storefront-pricing'

type Scope = Parameters<typeof customizationService>[0]

export function origins() {
  const env = process.env
  return {
    environment: env.BUSINESS_ENVIRONMENT || env.NODE_ENV || 'development',
    storefront_origin: new URL(env.STOREFRONT_ORIGIN || env.STOREFRONT_URL || 'https://www.365d4u.com').origin,
    admin_origin: new URL(env.STAFF_CONSOLE_ORIGIN || 'https://madmin.365d4u.com').origin,
  }
}

export async function storefrontChannel(_scope?: Scope) {
  const { rows } = await sharedPool().query<{id: string; name: string}>(`
    SELECT id,name FROM sales_channel WHERE name=$1 AND deleted_at IS NULL AND NOT is_disabled LIMIT 2`,
    [CATALOG_CLI_CHANNEL])
  if (rows.length !== 1) throw bad('Expected one active ' + CATALOG_CLI_CHANNEL + ' sales channel')
  return rows[0]
}

export async function taxonomy(scope?: Scope): Promise<CatalogCliTaxonomyResponse> {
  const db = sharedPool()
  const [sales_channel, location, categories, tags, collections] = await Promise.all([
    storefrontChannel(scope),
    db.query(`SELECT l.id,l.name FROM store s
      LEFT JOIN stock_location l ON l.id=s.default_location_id AND l.deleted_at IS NULL
      WHERE s.deleted_at IS NULL ORDER BY s.created_at,s.id LIMIT 1`),
    db.query('SELECT id,name,handle,parent_category_id FROM product_category WHERE deleted_at IS NULL AND is_active ORDER BY id'),
    db.query('SELECT id,value FROM product_tag WHERE deleted_at IS NULL ORDER BY id'),
    db.query('SELECT id,title,handle FROM product_collection WHERE deleted_at IS NULL ORDER BY id'),
  ])
  const default_location = location.rows[0]
  if (!default_location?.id) throw bad('The store has no default stock location')
  return {
    sales_channel, default_location,
    categories: categories.rows, tags: tags.rows, collections: collections.rows,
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

export type { CatalogProduct } from '../catalog/pg-catalog-reads'

export async function loadProducts(_scope: Scope, filters: { handle: string[] } | { id: string[] }, detail = false) {
  return catalogProductsPg(sharedPool(), filters, detail)
}

export const customization = (scope: Scope) => customizationService(scope)

export interface Snapshot {
  product: CatalogProduct
  spec?: CustomProductPricingSpec
  variantPrices: (number | null)[]
  item: CatalogCliStatusItem
}

export async function snapshots(scope: Scope, products: CatalogProduct[]): Promise<Snapshot[]> {
  if (!products.length) return []
  const ids = products.map(p => p.id)
  const priceSets = products.flatMap(p => p.variants.flatMap(v => v.price_set ? [v.price_set.id] : []))
  const db = sharedPool()
  const [specs, contexts, region] = await Promise.all([
    customization(scope).listProductSpecsByProductIds(ids), productQuoteContexts(db, ids), catalogRegion(db),
  ])
  const prices = await calculatePricesPg(db, priceSets, { currency_code: 'usd', ...(region && { region_id: region.id }) })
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

export async function productDetail(scope: Scope, lookup: unknown) {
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
  const { rows } = await sharedPool().query(`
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
