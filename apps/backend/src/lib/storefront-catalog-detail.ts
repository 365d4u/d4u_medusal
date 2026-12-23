import { publicProductSql } from './generic-custom-product'
import type { MedusaContainer } from '@medusajs/framework/types'
import { storefrontProductVideoUrl, type CatalogContextResponse, type CatalogProductDetailResponse } from '../shared/contracts'
import { managementDb } from './store-management'
import { allowedSalesChannels, catalogRegion, productDetail } from './storefront-catalog-reads'
import { cachedDetailContext } from './storefront-context-cache'
import { detailCard } from './storefront-catalog'
import { mediaGallery } from './storefront-catalog-media'

export async function catalogContext(channels: string[], options: {publishableKey?:string, fresh?:boolean} = {}): Promise<CatalogContextResponse | null> {
  const db = managementDb()
  const [region,allowed] = options.fresh
    ? await Promise.all([catalogRegion(db),allowedSalesChannels(db,channels)])
    : await cachedDetailContext(db,channels,options.publishableKey)
  if (!region || !allowed.length) return null
  return {region,sales_channel_ids:allowed,default_sales_channel_id:allowed[0]}
}

// These fields are plain text in the public contract, including imported HTML.
function plainText(value: unknown) {
  if (typeof value !== 'string') return ''
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/[<>\x00-\x1f\x7f]/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&')
    .replace(/\s+/g,' ').trim().slice(0,20000)
}

export async function catalogDetail(scope: MedusaContainer, context: CatalogContextResponse, handle: string,
  preferred?: string): Promise<CatalogProductDetailResponse | {code:'CATALOG_CONTEXT_NOT_FOUND'} | null> {
  const db = managementDb()
  const channels = context.sales_channel_ids
  const details = await productDetail(db,channels,handle,preferred)
  if (!details) {
    // Check live grants before disclosing an alias. No active channel is a
    // context miss even if the last channel was disabled during the cache TTL.
    const {rows:[alias]} = await db.query(`WITH active AS (
      SELECT id FROM sales_channel WHERE id=ANY($2::text[]) AND deleted_at IS NULL AND NOT is_disabled
    )
    SELECT (SELECT p.handle FROM product p WHERE ${publicProductSql}
      AND p.metadata#>>'{legacy,original_url}'=ANY($1::text[]) AND EXISTS(SELECT 1 FROM product_sales_channel sc
        JOIN active c ON c.id=sc.sales_channel_id WHERE sc.product_id=p.id AND sc.deleted_at IS NULL)
      ORDER BY p.created_at,p.id LIMIT 1) AS handle WHERE EXISTS(SELECT 1 FROM active)`,
      [[`/product/${handle}/`,`/product/${encodeURIComponent(handle)}/`],channels])
    if (!alias) return {code:'CATALOG_CONTEXT_NOT_FOUND'}
    if (!alias.handle || /^[.]{1,2}$|[\\\/?#\x00-\x1f\x7f]/.test(alias.handle)) return null
    return {redirect_to:'/product/'+encodeURIComponent(alias.handle)}
  }
  // Both standard and custom details reuse card pricing, never the listing-only cover.
  const excludedCover = storefrontProductVideoUrl(details.catalog_cover_video ?? details.metadata?.catalog_cover_video)
  const {cover_video_url: _cover, ...card} = await detailCard(scope,db,details,details.channel_ids,context.region)
  return {region:context.region,product:{...card,description:plainText(details.description),specifications:plainText(details.specifications),
    media:mediaGallery([card.thumbnail,...details.images,details.legacy_image,...(Array.isArray(details.gallery) ? details.gallery : []),details.video,card.video_url], excludedCover),
    options:details.options,categories:details.categories,tags:details.tags}}
}
