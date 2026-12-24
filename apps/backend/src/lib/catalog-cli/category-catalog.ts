import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogProductCard, CatalogProductsQuery } from '../../shared/contracts'
import type { CategoryPageConfigV1 } from '../../shared/contracts/category-page'
import CategoryPageService, { CategoryError, type Draft, type Entity } from '../../modules/category-page/service'
import { storefrontCatalog } from '../storefront-catalog'
import { storefrontChannel } from './reads'

export async function resolveCarousels(scope: MedusaContainer, category: Entity, config: CategoryPageConfigV1,
  channels: string[], strict = false) {
  const rails = config.sections.filter(section => section.type === 'featured_carousel')
  const db = scope.resolve<CategoryPageService>('categoryPage').db
  const results: Record<string, CatalogProductCard[]> = Object.create(null)
  if (!rails.length) return results
  if (!channels.length) throw new CategoryError(403,'SALES_CHANNEL_REQUIRED')
  for (const { source, limit, id } of rails) {
    const query: CatalogProductsQuery = { limit, offset:0 }
    results[id] = []
    const unavailable = () => {
      if (strict) throw new CategoryError(400,'INVALID_CAROUSEL_SOURCE',{ section_id:id })
    }
    switch (source.kind) {
      case 'manual_handles': {
        const { rows } = await db.query(`SELECT id FROM product WHERE handle=ANY($1::text[])
          AND deleted_at IS NULL AND status='published'`,[source.handles])
        if (!rows.length) { unavailable(); continue }
        query.ids = rows.map(row => row.id)
        query.limit = source.handles.length
        break
      }
      case 'subcategory': {
        const { rows } = await db.query(`SELECT id FROM product_category WHERE handle=$1 AND parent_category_id=$2
          AND is_active AND NOT is_internal AND deleted_at IS NULL`,[source.category_handle,category.id])
        if (!rows.length) { unavailable(); continue }
        query.category_id = rows[0].id
        break
      }
      case 'collection': {
        const { rows } = await db.query('SELECT id FROM product_collection WHERE handle=$1 AND deleted_at IS NULL',[source.collection_handle])
        if (!rows.length) { unavailable(); continue }
        query.collection_id = rows[0].id
        break
      }
      case 'tag': query.tag = source.tag_slug; break
      case 'sort_top': query.category_id = category.id; query.sort = source.sort; break
    }
    const page = await storefrontCatalog(scope,channels,query)
    if (!page) throw new CategoryError(503,'NO_STOREFRONT_REGION')
    if (source.kind === 'manual_handles') {
      const byHandle = new Map(page.products.map(p => [p.handle,p]))
      if (source.handles.some(h => !byHandle.has(h))) unavailable()
      results[id] = source.handles.flatMap(h => byHandle.get(h) ?? []).slice(0,limit)
    } else {
      if (source.kind === 'tag' && !page.count) unavailable()
      results[id] = page.products
    }
  }
  return results
}

export async function checkReferences(scope: MedusaContainer, category: Entity, config: CategoryPageConfigV1) {
  const db = scope.resolve<CategoryPageService>('categoryPage').db
  for (const section of config.sections) {
    if (section.type === 'sub_category_pills' && section.pinned_handles?.length) {
      const { rows } = await db.query(`SELECT handle FROM product_category WHERE parent_category_id=$1
        AND handle=ANY($2::text[]) AND deleted_at IS NULL AND is_active AND NOT is_internal`,[category.id,section.pinned_handles])
      if (rows.length !== section.pinned_handles.length) throw new CategoryError(400,'INVALID_SUBCATEGORY',{section_id:section.id})
    }
  }
  if (config.sections.some(s => s.type === 'featured_carousel'))
    await resolveCarousels(scope,category,config,[(await storefrontChannel(scope)).id],true)
}

export async function categoryPreviewData(scope: MedusaContainer, draft: Draft, channels: string[]) {
  const page = await scope.resolve<CategoryPageService>('categoryPage').page(draft.category_id)
  const { draft_json: config,entity_patch_json: entity_patch,...metadata } = draft
  const category = { ...page.category,...entity_patch }
  return { draft:metadata,category,config,entity_patch,live_version:page.live_version,
    featured_carousels:await resolveCarousels(scope,category,config,channels) }
}
