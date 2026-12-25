import type { MedusaContainer } from '@medusajs/framework/types'
import {
  LANDING_COMPONENTS, LANDING_REFERENCE, LANDING_SORTS, catalogVideoDimensions, storefrontProductVideoUrl,
  type CatalogListResponse, type CatalogProductCard, type CatalogProductSummary, type CatalogSelectionItem,
  type CatalogUnavailableItem, type LandingFilters, type CatalogListQuery, type StorefrontConfigResponse,
} from '../../shared/contracts'
import { LandingError } from '../../modules/landing/service'
import { contentRecord, managementDb } from '../store-management'
import { catalogRegion } from '../storefront-catalog-reads'
import { storefrontCatalog } from '../storefront-catalog'
import { mediaGallery } from '../storefront-catalog-media'
import { storefrontChannel } from './reads'

export function invalid(): never { throw new LandingError(400,'INVALID_LANDING_REQUEST') }
export function storefrontUrl() {
  const url = new URL(process.env.STOREFRONT_URL || process.env.STOREFRONT_ORIGIN || 'https://www.365d4u.com')
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new LandingError(503,'INVALID_STOREFRONT_URL')
  return url.origin
}

export async function landingContext(scope: MedusaContainer) {
  const [channel,region] = await Promise.all([storefrontChannel(scope),catalogRegion(managementDb())])
  if (!region) throw new LandingError(503,'NO_STOREFRONT_REGION')
  return { scope, channel: channel.id, region: region.id, regionName: region.name, currency: region.currency_code }
}
export type LandingContext = Awaited<ReturnType<typeof landingContext>>

const safeText = (value: unknown) => typeof value === 'string' ? value.replace(/[<>\x00-\x1f\x7f]/g,' ').trim() : ''
export async function storefrontConfig(ctx: LandingContext): Promise<StorefrontConfigResponse> {
  const settings = await contentRecord('homepage_settings')
  const ads = (settings?.data ?? settings)?.top_ads
  const announcements = (Array.isArray(ads) ? ads : []).flatMap(ad => {
    const text = safeText(ad?.text ?? ad?.title).slice(0,180)
    const href = ad?.link_url
    const internal = typeof href === 'string' && /^\/(?!\/)[\w/-]*(?:\?[\w=&-]+)?$/.test(href)
    return text ? [{ text, href: internal ? href : null }] : []
  })
  return {
    site_key: 'www', region: { id: ctx.region, name: ctx.regionName }, currency_code: ctx.currency,
    locale: 'en-US', storefront_url: storefrontUrl(), frontend_version: process.env.STOREFRONT_VERSION || '0.1.0',
    navigation: { announcements, links: [
      { label: 'Custom', href: '/full-custom' }, { label: 'Ready To Ship', href: '/product-category/ready-to-ship' },
      { label: 'Woman', href: '/shop?tag=woman' },
    ] },
    brand: { colors: { canvas: '#ffffff', ink: '#111111', gold: '#c9a96e', border: '#e8e8e8' },
      fonts: { sans: 'DM Sans', serif: 'Georgia' } },
    components: LANDING_COMPONENTS,
  }
}

interface Selection extends CatalogListQuery {
  limit: number; offset: number; excluded?: string[]; filterCategory?: string; filterTag?: string
}

export const identifier = (v: unknown) =>
  typeof v === 'string' && LANDING_REFERENCE.test(v) ? v : invalid()
export function integer(v: unknown, min: number, max: number) {
  if (typeof v !== 'string' || !/^\d+$/.test(v) || Number(v)<min || Number(v)>max) invalid()
  return Number(v)
}
export function sortOrder(value: unknown) {
  return LANDING_SORTS.find(s => s === value) ?? invalid()
}
function list(v: unknown) {
  if (v === undefined) return
  const values = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : invalid()
  if (!values.length || values.length > 100) invalid()
  return values.map(identifier)
}

export function parseSelection(query: Record<string,unknown>): Selection {
  const { ids, handles, q, category_id, category_handle, tag_ids, collection_id, new_arrivals, sort,
    limit = '24', offset = '0', ...extra } = query
  if (Object.keys(extra).length || (ids !== undefined && handles !== undefined) ||
      (q !== undefined && (typeof q !== 'string' || q.length>200 || /[\x00-\x1f<>]/.test(q))) ||
      (new_arrivals !== undefined && (typeof new_arrivals !== 'string' || !['true','false','1','0'].includes(new_arrivals)))) invalid()
  return {
    ids: list(ids), handles: list(handles), q, tag_ids: list(tag_ids),
    category_id: category_id === undefined ? undefined : identifier(category_id),
    category_handle: category_handle === undefined ? undefined : identifier(category_handle),
    collection_id: collection_id === undefined ? undefined : identifier(collection_id),
    new_arrivals: new_arrivals === 'true' || new_arrivals === '1', sort: sort === undefined ? undefined : sortOrder(sort),
    limit: integer(limit,1,100), offset: integer(offset,0,Number.MAX_SAFE_INTEGER),
  }
}

const order = { featured: 'menu_order', date: 'date', price_asc: 'price', price_desc: 'price-desc' } as const
const reasons = {
  not_found: 'Product not found', unpublished: 'Product is not published',
  channel_unavailable: 'Product unavailable in this sales channel', out_of_stock: 'Out of stock',
}
const cents = (value: string | null) => value == null ? null : Math.round(Number(value)*100)
const publicImage = (value: unknown) => mediaGallery([value]).find(m => m.type==='image')?.url ?? null

async function summaries(ctx: LandingContext, cards: CatalogProductCard[]): Promise<CatalogProductSummary[]> {
  if (!cards.length) return []
  // Batch the remaining public fields. A visibility change between the two reads invalidates the entire read.
  const { rows } = await managementDb().query(`SELECT p.id,
    p.metadata#>'{legacy,gallery_images}' AS gallery,
    ARRAY(SELECT i.url FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL ORDER BY i.rank,i.id) AS images,
    ARRAY(SELECT jsonb_build_object('id',c.id,'name',c.name,'handle',c.handle)
      FROM product_category_product pc JOIN product_category c ON c.id=pc.product_category_id
      WHERE pc.product_id=p.id AND c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal ORDER BY c.rank,c.id) AS categories,
    ARRAY(SELECT jsonb_build_object('id',t.id,'value',t.value) FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
      WHERE pt.product_id=p.id AND t.deleted_at IS NULL ORDER BY t.value,t.id) AS tags,
    ARRAY(SELECT jsonb_build_object('id',c.id,'title',c.title,'handle',c.handle)
      FROM product_collection c WHERE c.id=p.collection_id AND c.deleted_at IS NULL) AS collections
    FROM product p WHERE p.id=ANY($1::text[]) AND p.deleted_at IS NULL AND p.status='published'
      AND EXISTS(SELECT 1 FROM product_sales_channel sc JOIN sales_channel s ON s.id=sc.sales_channel_id
        WHERE sc.product_id=p.id AND sc.sales_channel_id=$2 AND sc.deleted_at IS NULL AND s.deleted_at IS NULL AND NOT s.is_disabled)`,
    [cards.map(c => c.id),ctx.channel])
  const extras = new Map(rows.map(r => [r.id,r]))
  return cards.map(c => {
    const r = extras.get(c.id)
    if (!r) throw new LandingError(503,'CATALOG_CHANGED')
    const cover = storefrontProductVideoUrl(c.cover_video_url)
    const detail = mediaGallery([c.video_url],cover).find(item => item.type === 'video')?.url ?? null
    const gallery = Array.isArray(r.gallery) ? r.gallery : []
    const media = mediaGallery([c.thumbnail,...r.images,...gallery,detail],cover)
    const thumbnail = publicImage(c.thumbnail)
    const image = thumbnail ?? media.find(m => m.type==='image')?.url ?? null
    const first = gallery.find(m => m?.url === image)
    const size = thumbnail ? catalogVideoDimensions(c.image_width,c.image_height)
      : catalogVideoDimensions(first?.width,first?.height)
    const video = catalogVideoDimensions(c.cover_video_width,c.cover_video_height)
    // A quote-only card can be ordered without a standard priced stock variant.
    const available = c.in_stock || c.requires_quote
    return {
      id: c.id, handle: identifier(c.handle), title: safeText(c.title), subtitle: safeText(c.subtitle) || null,
      href: '/product/' + encodeURIComponent(c.handle), image, hover_image: publicImage(c.hover_image),
      image_width: image ? size.video_width : null, image_height: image ? size.video_height : null,
      cover_video_url: cover, cover_video_width: cover ? video.video_width : null, cover_video_height: cover ? video.video_height : null,
      video_width: detail ? c.video_width : null, video_height: detail ? c.video_height : null,
      detail_video_url: detail, detail_video_width: detail ? c.video_width : null, detail_video_height: detail ? c.video_height : null,
      media, categories: r.categories, tags: r.tags, collections: r.collections, currency_code: c.currency_code,
      price_cents: cents(c.from_price), compare_at_price_cents: cents(c.compare_at_price), has_from_prefix: c.has_price_range,
      in_stock: c.in_stock, is_ready_to_ship: c.is_ready_to_ship, requires_quote: c.requires_quote, custom_pricing: c.custom_pricing,
      availability_status: available ? 'available' : 'out_of_stock', unavailable_reason: available ? null : reasons.out_of_stock,
    }
  })
}

function response(products: CatalogSelectionItem[], count: number, {limit,offset}: Selection): CatalogListResponse {
  const unavailable_items: CatalogUnavailableItem[] = products.flatMap(p => p.availability_status === 'available' ? [] : [{
    id: p.id, handle: p.handle, availability_status: p.availability_status, unavailable_reason: reasons[p.availability_status],
  }])
  return { products,count,limit,offset,unavailable_items }
}

async function explicit(ctx: LandingContext, input: Selection, requested: string[]) {
  const keys = requested.slice(input.offset,input.offset+input.limit)
  const field = input.ids ? 'id' : 'handle'
  const { rows } = await managementDb().query(`SELECT p.id,p.${field} AS key,
    CASE WHEN p.status IS DISTINCT FROM 'published' THEN 'unpublished'
      WHEN NOT EXISTS(SELECT 1 FROM product_sales_channel sc JOIN sales_channel s ON s.id=sc.sales_channel_id
        WHERE sc.product_id=p.id AND sc.sales_channel_id=$2 AND sc.deleted_at IS NULL AND s.deleted_at IS NULL AND NOT s.is_disabled)
      THEN 'channel_unavailable' ELSE 'available' END AS status
    FROM product p WHERE p.${field}=ANY($1::text[]) AND p.deleted_at IS NULL`,[keys,ctx.channel])
  const ids = rows.filter(r => r.status === 'available').map(r => r.id)
  const result = await storefrontCatalog(ctx.scope,[ctx.channel],{ ids,region_id:ctx.region,limit:keys.length,offset:0 })
  if (!result || result.products.length !== ids.length) throw new LandingError(503,'CATALOG_CHANGED')
  const items = await summaries(ctx,result.products)
  const products = keys.map(key => {
    const match = rows.find(r => r.key === key)
    if (match?.status === 'available') {
      const item = items.find(p => p.id === match.id && p[field] === key)
      if (!item) throw new LandingError(503,'CATALOG_CHANGED')
      return item
    }
    const status: CatalogUnavailableItem['availability_status'] = match?.status ?? 'not_found'
    return { [field]: key, availability_status: status, unavailable_reason: reasons[status] }
  })
  return response(products,requested.length,input)
}

// Resolve dimensions from the whole published selection before interactive filters or pagination.
export async function catalogList(ctx: LandingContext, input: Selection): Promise<CatalogListResponse & { filters?: LandingFilters }> {
  const requested = input.ids ?? input.handles
  if (requested) return explicit(ctx,input,requested)
  const { rows } = await managementDb().query(`WITH RECURSIVE subtree(id) AS (
    SELECT id FROM product_category WHERE ($2::text IS NOT NULL OR $3::text IS NOT NULL)
      AND ($2 IS NULL OR id=$2) AND ($3 IS NULL OR handle=$3) AND deleted_at IS NULL AND is_active AND NOT is_internal
    UNION SELECT c.id FROM product_category c JOIN subtree s ON c.parent_category_id=s.id
      WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal
  )
  SELECT p.id,ARRAY(SELECT jsonb_build_object('id',c.id,'handle',c.handle,'name',c.name)
      FROM product_category_product pc JOIN product_category c ON c.id=pc.product_category_id
      WHERE pc.product_id=p.id AND c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal ORDER BY c.id) AS categories,
    ARRAY(SELECT jsonb_build_object('id',t.id,'value',t.value)
      FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
      WHERE pt.product_id=p.id AND t.deleted_at IS NULL ORDER BY t.id) AS tags
    FROM product p JOIN product_sales_channel sc ON sc.product_id=p.id JOIN sales_channel s ON s.id=sc.sales_channel_id
    WHERE sc.sales_channel_id=$1 AND sc.deleted_at IS NULL AND s.deleted_at IS NULL AND NOT s.is_disabled
      AND p.deleted_at IS NULL AND p.status='published' AND NOT (p.id=ANY($4::text[]))
      AND ($5::text IS NULL OR p.collection_id=$5)
      AND ($2 IS NULL AND $3 IS NULL OR EXISTS(SELECT 1 FROM product_category_product pc
        JOIN subtree ON subtree.id=pc.product_category_id WHERE pc.product_id=p.id))
      AND (NOT $6::boolean OR (coalesce(p.metadata->>'is_ready_to_ship',p.metadata#>>'{legacy,is_ready_to_ship}','false')<>'true'
        AND NOT coalesce(p.metadata#>'{legacy,category_slugs}' ? 'ready-to-ship',false)))
    ORDER BY p.id`,[ctx.channel,input.category_id,input.category_handle,input.excluded ?? [],input.collection_id,!!input.new_arrivals])
  const categories = new Map<string,LandingFilters['categories'][number]>()
  const tags = new Map<string,LandingFilters['tags'][number]>()
  const ids: string[] = []
  for (const row of rows) {
    if (input.new_arrivals && row.categories.some(c => c.handle === 'ready-to-ship')) continue
    if (input.tag_ids && !row.tags.some(t => input.tag_ids!.includes(t.id))) continue
    for (const c of row.categories) categories.set(c.id,c)
    for (const t of row.tags) tags.set(t.id,t)
    if (input.filterCategory && !row.categories.some(c => c.id === input.filterCategory)) continue
    if (input.filterTag && !row.tags.some(t => t.id === input.filterTag)) continue
    ids.push(row.id)
  }
  const page = await storefrontCatalog(ctx.scope,[ctx.channel],{ ids,q:input.q,region_id:ctx.region,
    limit:input.limit,offset:input.offset,sort:order[input.sort ?? (input.new_arrivals ? 'date' : 'featured')] })
  if (!page || (!input.q && page.count !== ids.length) ||
      page.products.length !== Math.max(0,Math.min(input.limit,page.count-input.offset)))
    throw new LandingError(503,'CATALOG_UNAVAILABLE')
  const filters = { categories: [...categories.values()], tags: [...tags.values()], sorts: LANDING_SORTS }
  return { ...response(await summaries(ctx,page.products),page.count,input), filters }
}
