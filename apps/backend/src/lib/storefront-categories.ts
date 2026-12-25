import { publicProductSql } from './generic-custom-product'
import type { Connection } from '../modules/customization/store'

// UNION also terminates if imported category data contains a cycle.
export const highCustomTree = `high_custom(id) AS (
  SELECT id FROM product_category WHERE handle='high-custom' AND is_active AND deleted_at IS NULL
  UNION SELECT c.id FROM product_category c JOIN high_custom h ON c.parent_category_id=h.id
    WHERE c.is_active AND c.deleted_at IS NULL
)`

export const hasActiveCategorySql = (id:'p.id'|'requested.id') => `EXISTS (
  SELECT 1 FROM product_category_product pc JOIN product_category c ON c.id=pc.product_category_id
  WHERE pc.product_id=${id} AND c.is_active AND c.deleted_at IS NULL) AS has_native_categories`

export async function checkoutPricing(db: Connection, ids: string[]) {
  const {rows} = await db.query(`WITH RECURSIVE ${highCustomTree}
    SELECT requested.id, spec.pricing_mode, ${hasActiveCategorySql('requested.id')}, EXISTS (
      SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
      WHERE pc.product_id=requested.id) AS is_high_custom
    FROM unnest($1::text[]) requested(id)
    LEFT JOIN d4u_custom_product_spec spec ON spec.product_id=requested.id AND spec.deleted_at IS NULL`,[[...new Set(ids)]])
  return new Map(rows.map(r=>[r.id,{has_native_categories:r.has_native_categories,is_high_custom:r.is_high_custom,product_spec:r.pricing_mode && {pricing_mode:r.pricing_mode}}]))
}

type ProductQuoteContext = {id:string; thumbnail:string | null; metadata:Record<string,any>; has_native_categories:boolean; is_high_custom:boolean; legacy_favorites:unknown; catalog_cover_video:unknown}

// Resolve ancestry even when Store callers omit categories/metadata from native fields.
export async function productQuoteContexts(db: Connection, ids: string[],publicOnly=false) {
  if (!ids.length) return new Map<string,ProductQuoteContext>()
  const {rows} = await db.query<ProductQuoteContext>(`WITH RECURSIVE ${highCustomTree}
    SELECT p.id,p.thumbnail,${hasActiveCategorySql('p.id')},p.metadata#>'{legacy,favorites_count}' AS legacy_favorites,
      p.metadata->'catalog_cover_video' AS catalog_cover_video,
      jsonb_build_object('requires_quote',p.metadata->'requires_quote',
      'is_ready_to_ship',p.metadata->'is_ready_to_ship',
      'catalog_cover_video_width',p.metadata->'catalog_cover_video_width','catalog_cover_video_height',p.metadata->'catalog_cover_video_height',
      'image_width',p.metadata->'image_width','image_height',p.metadata->'image_height',
      'video',p.metadata->'video','video_width',p.metadata->'video_width','video_height',p.metadata->'video_height',
      'legacy',jsonb_build_object('video',p.metadata#>'{legacy,video}','video_width',p.metadata#>'{legacy,video_width}',
        'video_height',p.metadata#>'{legacy,video_height}','gallery_images',p.metadata#>'{legacy,gallery_images}',
        'category_slugs',p.metadata#>'{legacy,category_slugs}',
        'is_ready_to_ship',p.metadata#>'{legacy,is_ready_to_ship}')) AS metadata,
      EXISTS (SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
        WHERE pc.product_id=p.id) AS is_high_custom
    FROM product p WHERE p.id=ANY($1::text[]) AND ${publicOnly?publicProductSql:'p.deleted_at IS NULL'}`, [[...new Set(ids)]])
  return new Map(rows.map(row=>[row.id,row]))
}
