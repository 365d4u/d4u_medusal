import { publicProductSql } from './generic-custom-product'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import type { CatalogFeedItem } from '../shared/contracts'
import { catalogFeed, feedEligible, feedItems, type FeedProduct } from './catalog-feed'
import { managementDb } from './store-management'
import { catalogVariantBatch } from './storefront-catalog'
import { catalogContext } from './storefront-catalog-detail'

export const feedPageSize = 200

// Keyset pagination bounds the large descriptions and media arrays. Traverse
// internal ancestors for exclusions, but only expose public category names.
// UNION (not UNION ALL) also terminates on cycles in imported categories.
export async function feedHeaders(db: Pool, channels: string[], after:string, audit=false) {
  const {rows} = await db.query<FeedProduct>(`WITH RECURSIVE page AS (
    SELECT p.id,p.title,p.handle,p.status,left(p.description,20000) AS description,p.thumbnail,
      visible.channel_ids,p.metadata
    FROM product p JOIN LATERAL (
      SELECT array_agg(c.id ORDER BY c.created_at,c.id) AS channel_ids
      FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
      WHERE sc.product_id=p.id AND sc.sales_channel_id=ANY($1::text[]) AND sc.deleted_at IS NULL
        AND c.deleted_at IS NULL AND NOT c.is_disabled
    ) visible ON ${audit ? 'true' : 'visible.channel_ids IS NOT NULL'}
    WHERE ${audit ? 'p.deleted_at IS NULL' : publicProductSql} AND p.id>$2
    ORDER BY p.id LIMIT $3
  ), categories AS (
    SELECT p.id AS product_id,c.id,c.parent_category_id,c.name,c.handle,c.rank,c.is_internal
    FROM page p JOIN product_category_product pc ON pc.product_id=p.id
    JOIN product_category c ON c.id=pc.product_category_id AND c.deleted_at IS NULL AND c.is_active
  ), ancestors AS (
    SELECT product_id,id,parent_category_id,handle FROM categories
    UNION SELECT a.product_id,c.id,c.parent_category_id,c.handle
      FROM ancestors a JOIN product_category c ON c.id=a.parent_category_id AND c.deleted_at IS NULL AND c.is_active
  )
  SELECT p.id,p.title,p.handle,p.status,p.description,p.thumbnail,coalesce(p.channel_ids,'{}') AS channel_ids,
    CASE WHEN spec.pricing_mode IS NOT NULL THEN jsonb_build_object('pricing_mode',spec.pricing_mode,
      'estimated_total_min_cents',spec.estimated_total_min_cents,'currency_code',spec.currency_code) END AS product_spec,
    jsonb_build_object('internal_only',p.metadata->'internal_only','is_generic_fallback',p.metadata->'is_generic_fallback',
      'd4u_generic_custom_product',p.metadata->'d4u_generic_custom_product',
      'featured',p.metadata->'featured','is_featured',p.metadata->'is_featured','is_ready_to_ship',p.metadata->'is_ready_to_ship','requires_quote',p.metadata->'requires_quote',
      'pricing_mode',p.metadata->'pricing_mode','product_classification',p.metadata->'product_classification',
      'is_semi',p.metadata->'is_semi','semi_deposit',p.metadata->'semi_deposit',
      'is_semi_custom',p.metadata->'is_semi_custom','semi_full_payment_only',p.metadata->'semi_full_payment_only',
      'legacy',jsonb_build_object('category_slugs',p.metadata#>'{legacy,category_slugs}',
        'internal_only',p.metadata#>'{legacy,internal_only}','d4u_generic_custom_product',p.metadata#>'{legacy,d4u_generic_custom_product}',
        'is_generic_fallback',p.metadata#>'{legacy,is_generic_fallback}','featured',p.metadata#>'{legacy,featured}',
        'is_featured',p.metadata#>'{legacy,is_featured}','is_ready_to_ship',p.metadata#>'{legacy,is_ready_to_ship}','requires_quote',p.metadata#>'{legacy,requires_quote}',
        'is_semi',p.metadata#>'{legacy,is_semi}','semi_deposit',p.metadata#>'{legacy,semi_deposit}',
        'is_semi_custom',p.metadata#>'{legacy,is_semi_custom}','semi_full_payment_only',p.metadata#>'{legacy,semi_full_payment_only}',
        'seckill',p.metadata#>'{legacy,seckill}','sale_price_list_id',p.metadata#>'{legacy,sale_price_list_id}')) AS metadata,
    ARRAY(SELECT a.handle FROM ancestors a WHERE a.product_id=p.id) AS category_handles,
    ${audit ? `ARRAY(SELECT jsonb_build_object('name',c.name,'handle',c.handle,'id',c.id,'parent_category_id',c.parent_category_id)
      FROM ancestors a JOIN product_category c ON c.id=a.id WHERE a.product_id=p.id AND NOT c.is_internal) AS ancestors,` : ''}
    ARRAY(SELECT jsonb_build_object('name',c.name,'handle',c.handle,'id',c.id,'parent_category_id',c.parent_category_id) FROM categories c
      WHERE c.product_id=p.id AND NOT c.is_internal ORDER BY c.rank,c.id) AS categories,
    ARRAY(SELECT i.url FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL ORDER BY i.rank,i.id LIMIT 64) AS images,
    p.metadata#>>'{legacy,image}' AS legacy_image,
    CASE WHEN jsonb_typeof(p.metadata#>'{legacy,gallery_images}')='array'
      THEN jsonb_path_query_array(p.metadata#>'{legacy,gallery_images}','$[0 to 63]') END AS gallery
  FROM page p LEFT JOIN d4u_custom_product_spec spec ON spec.product_id=p.id AND spec.deleted_at IS NULL
  ORDER BY p.id`,[channels,after,feedPageSize])
  return rows
}

export async function storefrontCatalogFeed(scope:MedusaContainer, channels:string[]) {
  const context = await catalogContext(channels,{fresh:true})
  if (!context) return null
  const db = managementDb()
  const now = Date.now()
  const items: CatalogFeedItem[] = []
  let after = ''
  let bytes = 0
  for (;;) {
    const page = await feedHeaders(db,context.sales_channel_ids,after)
    const products = page.filter(feedEligible)
    if (products.length) {
      const {grouped,stock,holds} = await catalogVariantBatch(scope,db,products,context.sales_channel_ids,context.region,'feed')
      for (const p of products) {
        const rows = feedItems(p,grouped.get(p.id) ?? [],now,stock,holds.filter(h=>h.product_id===p.id))
        // Fail the entire read rather than publish a truncated replacement catalog.
        for (const row of rows) {
          bytes += Buffer.byteLength(JSON.stringify(row))+1
          if (items.length>=10000 || bytes>48*1024*1024) throw new Error('Catalog feed capacity exceeded')
          items.push(row)
        }
      }
    }
    if (page.length<feedPageSize) break
    after = page[page.length-1].id
  }
  return catalogFeed(items,now)
}
