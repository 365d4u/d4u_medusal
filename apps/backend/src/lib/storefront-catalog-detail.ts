import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogContextResponse, CatalogProductDetail, CatalogProductDetailResponse } from '../shared/contracts'
import { managementDb } from './store-management'
import { catalogRegion, productHeaders } from './storefront-catalog-reads'
import { detailCard } from './storefront-catalog'

export async function catalogContext(channels: string[]): Promise<CatalogContextResponse | null> {
  const db = managementDb()
  const [region, {rows:allowed}] = await Promise.all([
    catalogRegion(db),
    db.query<{id:string}>(`SELECT id FROM sales_channel WHERE id=ANY($1::text[]) AND deleted_at IS NULL AND NOT is_disabled
      ORDER BY created_at,id`,[channels]),
  ])
  if (!region || !allowed.length) return null
  return {region,sales_channel_ids:allowed.map(c=>c.id),default_sales_channel_id:allowed[0].id}
}

// These fields are plain text in the public contract, including imported HTML.
function plainText(value: unknown) {
  if (typeof value !== 'string') return ''
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/[<>\x00-\x1f\x7f]/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&')
    .replace(/\s+/g,' ').trim().slice(0,20000)
}

function mediaGallery(values: unknown[]): CatalogProductDetail['media'] {
  const urls = new Set<string>()
  for (const value of values) {
    const raw = typeof value==='object' && value ? (value as {url?:unknown}).url : value
    if (typeof raw !== 'string' || /[\\\s]/.test(raw)) continue
    let url: URL
    try { url = new URL(raw) } catch { continue }
    if (!['https://img.365d4u.com','https://img.3654u.top'].includes(url.origin) ||
        url.username || url.password || url.search || url.pathname==='/') continue
    url.hash = ''
    urls.add(url.href)
  }
  return [...urls].map(url=>({url,type:/\.(?:mp4|webm|mov|m4v)$/i.test(url) ? 'video' : 'image'}))
}

export async function catalogDetail(scope: MedusaContainer, context: CatalogContextResponse, handle: string,
  preferred?: string): Promise<CatalogProductDetailResponse | null> {
  const db = managementDb()
  const channels = context.sales_channel_ids
  const [header] = await productHeaders(db,channels,{limit:1,offset:0},handle,preferred)
  if (!header) {
    // The compatibility resolve_handle action matches decoded legacy.original_url.
    // Resolve against published products visible to this key before disclosing a redirect.
    const {rows:[alias]} = await db.query(`SELECT p.handle FROM product p WHERE p.status='published' AND p.deleted_at IS NULL
      AND p.metadata#>>'{legacy,original_url}'=ANY($1::text[]) AND EXISTS(SELECT 1 FROM product_sales_channel sc
        WHERE sc.product_id=p.id AND sc.sales_channel_id=ANY($2::text[]) AND sc.deleted_at IS NULL)
      ORDER BY p.created_at,p.id LIMIT 1`,[[`/product/${handle}/`,`/product/${encodeURIComponent(handle)}/`],channels])
    if (!alias || !alias.handle || /^[.]{1,2}$|[\\\/?#\x00-\x1f\x7f]/.test(alias.handle)) return null
    return {redirect_to:'/product/'+encodeURIComponent(alias.handle)}
  }
  const [card,{rows:[details]}] = await Promise.all([
    detailCard(scope,db,header,channels,context.region),
    db.query(`SELECT p.description,coalesce(p.metadata->>'specifications',p.metadata#>>'{legacy,specifications}') AS specifications,
      p.metadata#>'{legacy,gallery_images}' AS gallery,p.metadata#>>'{legacy,image}' AS legacy_image,
      p.metadata#>>'{legacy,video}' AS video,
      ARRAY(SELECT i.url FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL ORDER BY i.rank,i.id) AS images,
      ARRAY(SELECT jsonb_build_object('id',o.id,'title',o.title,'values',ARRAY(
        SELECT DISTINCT val.value FROM product_variant v JOIN product_variant_option vo ON vo.variant_id=v.id
        JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
        WHERE v.product_id=p.id AND v.deleted_at IS NULL AND val.option_id=o.id ORDER BY val.value))
        FROM product_product_option po JOIN product_option o ON o.id=po.product_option_id AND o.deleted_at IS NULL
        WHERE po.product_id=p.id AND po.deleted_at IS NULL ORDER BY po.created_at,o.id) AS options,
      ARRAY(SELECT jsonb_build_object('id',c.id,'name',c.name,'handle',c.handle) FROM product_category_product pc
        JOIN product_category c ON c.id=pc.product_category_id WHERE pc.product_id=p.id AND c.deleted_at IS NULL
        AND c.is_active AND NOT c.is_internal ORDER BY c.rank,c.id) AS categories,
      ARRAY(SELECT jsonb_build_object('id',t.id,'value',t.value) FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
        WHERE pt.product_id=p.id AND t.deleted_at IS NULL ORDER BY t.value,t.id) AS tags
      FROM product p WHERE p.id=$1 AND p.deleted_at IS NULL AND p.status='published'
        AND EXISTS (SELECT 1 FROM product_sales_channel sc WHERE sc.product_id=p.id AND sc.sales_channel_id=$2 AND sc.deleted_at IS NULL)`,
      [header.id,header.sales_channel_id]),
  ])
  if (!details) return null
  return {region:context.region,product:{...card,description:plainText(details.description),specifications:plainText(details.specifications),
    media:mediaGallery([card.thumbnail,...details.images,details.legacy_image,...(Array.isArray(details.gallery) ? details.gallery : []),details.video]),
    options:details.options,categories:details.categories,tags:details.tags}}
}
