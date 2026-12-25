import type { MedusaContainer } from '@medusajs/framework/types'
import { ContainerRegistrationKeys, MedusaError, Modules, ProductStatus } from '@medusajs/framework/utils'
import {
  ContractValidationError, normalizeCustomProductPricingInput, validateCatalogCliPublishPayload, validateCatalogCliUpsertPayload,
  type CliStaffUser, type CatalogCliPublishResult, type CatalogCliUpsertPayload, type CatalogCliUpsertResult,
} from '../../shared/contracts'
import { adminProductVideo, assertDistinctProductVideos } from '../admin-product-video'
import { genericHandle } from '../generic-custom-product'
import { productMediaPatch, storedSize } from '../product-media-dimensions'
import { bad } from '../store-management'
import { customization, loadProducts, snapshots, storefrontChannel, taxonomy, type CatalogProduct, type Snapshot } from './reads'
import { planVariantEdits, flows, offer, stock, variantInput } from './variants'
import { internalProduct } from '../admin-product-status'
import { canPublishCatalog } from './auth'

type Actor = CliStaffUser
function requirePublication(actor: Actor) {
  if (!canPublishCatalog(actor)) throw new MedusaError(MedusaError.Types.FORBIDDEN, 'Missing CLI publication permission')
}
const actorFields = (actor: Actor) => ({ actor_id: actor.user_id, actor_name: actor.name })

function audit(scope: MedusaContainer, actor: Actor, action: string, product: CatalogProduct) {
  scope.resolve(ContainerRegistrationKeys.LOGGER).info(JSON.stringify({
    event: 'catalog-cli', ...actorFields(actor), action, product_id: product.id, handle: product.handle,
  }))
}

async function metadataPatch(input: CatalogCliUpsertPayload, current?: CatalogProduct) {
  const old = current?.metadata ?? {}
  const legacy = { ...old.legacy }
  if (input.fresh_drops_weight !== undefined) legacy.fresh_drops_weight = input.fresh_drops_weight
  if (input.categories !== undefined) legacy.category_slugs = input.categories
  const cover = input.catalog_cover_video === undefined ? old.catalog_cover_video : adminProductVideo(input.catalog_cover_video)
  if (input.video !== undefined) legacy.video = adminProductVideo(input.video) ?? ''
  assertDistinctProductVideos(cover, legacy.video ?? old.video)
  const dimensions = await productMediaPatch({...input,
    thumbnail:input.thumbnail !== undefined ? input.thumbnail : input.images && (input.images[0] ?? null),
  },current)
  return {
    ...dimensions.root, legacy:{...legacy,...dimensions.legacy}, requires_quote: input.mode === 'custom_quote',
    ...(input.catalog_cover_video !== undefined && { catalog_cover_video: cover ?? '' }),
    ...(input.video !== undefined && old.video && { video: '' }),
  }
}

function reference(rows: { id: string }[], name: string) {
  if (rows.length !== 1) throw bad('Unknown or ambiguous catalog reference: ' + name)
  return rows[0].id
}

export async function upsert(scope: MedusaContainer, actor: Actor, body: unknown): Promise<CatalogCliUpsertResult> {
  const input = validateCatalogCliUpsertPayload(body)
  if (input.handle===genericHandle || (input.mode==='standard' && internalProduct({variants:input.variants}))) throw bad('Reserved internal product')
  // Concurrent retries must re-read the handle after the first write finishes.
  return scope.resolve(Modules.LOCKING).execute('catalog-cli:' + input.handle,
    () => saveProduct(scope, actor, input), { timeout: 30 })
}

async function saveProduct(scope: MedusaContainer, actor: Actor, input: CatalogCliUpsertPayload): Promise<CatalogCliUpsertResult> {
  const { handle, title, mode, categories, collection, tags, images, thumbnail, description, subtitle } = input
  const [[current], tax] = await Promise.all([loadProducts(scope, { handle: [handle] }), taxonomy(scope)])
  if (current && internalProduct(current)) throw bad('Reserved internal product')
  if (current && input.status === 'draft' && current.status !== 'draft') {
    requirePublication(actor)
    if (current.status !== 'published') throw bad('Cannot change this product status')
  }
  const action = current ? 'updated' : 'created'
  const metadata = await metadataPatch(input, current)
  const data = {
    handle, title, metadata,
    // A content edit must not make an existing live product visible on another channel.
    ...((!current || canPublishCatalog(actor)) && { sales_channels: [{ id: tax.sales_channel.id }] }),
    ...(description !== undefined && { description }),
    ...(subtitle !== undefined && { subtitle }),
    ...(categories && { category_ids: categories.map(c => reference(tax.categories.filter(r => r.handle === c), c)) }),
    ...(tags && { tag_ids: tags.map(t => reference(tax.tags.filter(r => r.value === t), t)) }),
    ...(collection !== undefined && { collection_id: collection === null ? null :
      reference(tax.collections.filter(r => r.handle === collection), collection) }),
    ...(images && { images: images.map(url => {
      const image = current?.images.find(i => i.url === url)
      return image ? { id: image.id, url } : { url }
    }) }),
    ...((thumbnail !== undefined || images) && { thumbnail: thumbnail !== undefined ? thumbnail : images?.[0] ?? null }),
  }
  let id: string
  if (current) {
    id = current.id
    const edit = input.mode === 'standard' ? planVariantEdits(scope, current, input) : undefined
    // Omission preserves even non-draft states, including concurrent admin edits.
    await flows.updateProductsWorkflow(scope).run({ input: { products: [
      { ...data, id, ...(input.status === 'draft' && current.status !== 'draft' && { status: ProductStatus.DRAFT }) },
    ] } })
    if (edit) await edit()
  } else {
    const [profile] = await scope.resolve(Modules.FULFILLMENT).listShippingProfiles({ type: 'default' })
    if (!profile) throw bad('Missing default shipping profile')
    const standard = input.mode === 'standard'
    const { result } = await flows.createProductsWorkflow(scope).run({ input: { products: [{
      ...data, status: ProductStatus.DRAFT, shipping_profile_id: profile.id,
      // Medusa requires an option on create. A quote has no retail variant or price.
      options: standard ? input.options : [{ title: 'Customization', values: ['Custom quote'] }],
      variants: standard ? input.variants.map(v => variantInput(v)) : [],
    }] } })
    id = result[0].id
  }
  await customization(scope).upsertProductSpec({
    ...normalizeCustomProductPricingInput({ ...input, pricing_mode: mode }), product_id: id, updated_by: actor.user_id,
  })
  const [product] = await loadProducts(scope, { id: [id] })
  const patch: Record<string, unknown> = { cli_audit: { ...product.metadata?.cli_audit,
    ...actorFields(actor), last_actor: actor.user_id, last_action: action, last_pushed_at: new Date().toISOString() } }
  if (input.mode === 'standard') {
    await stock(scope, product, input, tax.default_location.id)
    const sale = await offer(scope, product, input)
    if (Object.keys(sale).length) patch.legacy = { ...product.metadata?.legacy, ...sale }
  }
  await scope.resolve(Modules.PRODUCT).updateProducts(id, { metadata: patch })
  audit(scope, actor, action, product)
  const [snapshot] = await snapshots(scope, [product])
  const gallery = product.metadata?.legacy?.gallery_images
  const gallery_images = Array.isArray(gallery) ? gallery.flatMap(item=>{
    const size = storedSize(item)
    return size && images?.includes(item.url) ? [{url:item.url,...size}] : []
  }) : []
  return { action, ...snapshot.item, gallery_images }
}

function issue({ product, spec, item }: Snapshot) {
  if (internalProduct(product))
    return 'Internal products cannot be published'
  if (product.status !== 'draft' && product.status !== 'published') return 'Cannot change this product status'
  if (!item.title?.trim()) return 'Missing product title'
  if (!product.thumbnail?.trim() && !item.image_count) return 'Missing thumbnail or product image'
  if (item.mode === 'standard') return item.price_usd ? null : 'Missing a positive USD variant price'
  if (spec?.pricing_mode !== 'custom_quote') return 'Missing custom quote specification'
  try {
    normalizeCustomProductPricingInput(spec)
  } catch (error) {
    if (error instanceof ContractValidationError) return error.message
    throw error
  }
  return null
}

export async function publish(scope: MedusaContainer, actor: Actor, body: unknown): Promise<CatalogCliPublishResult> {
  requirePublication(actor)
  const { handles = [], product_ids = [] } = validateCatalogCliPublishPayload(body)
  const result: CatalogCliPublishResult = { published: [], failed: [] }
  const [channel, byHandle, byId] = await Promise.all([
    storefrontChannel(scope), handles.length ? loadProducts(scope, { handle: handles }) : [] as CatalogProduct[],
    product_ids.length ? loadProducts(scope, { id: product_ids }) : [] as CatalogProduct[],
  ])
  for (const handle of handles) if (!byHandle.some(p => p.handle === handle)) result.failed.push({ handle, message: 'Product not found' })
  for (const product_id of product_ids) if (!byId.some(p => p.id === product_id)) result.failed.push({ product_id, message: 'Product not found' })
  const unique = new Map([...byHandle, ...byId].map(p => [p.id, p]))
  for (const snapshot of await snapshots(scope, [...unique.values()])) {
    const { product, item } = snapshot
    const { id, handle } = product
    const message = issue(snapshot)
    if (message) {
      result.failed.push({ product_id: id, handle, message })
      continue
    }
    try {
      await flows.updateProductsWorkflow(scope).run({ input: { products: [{
        id, status: ProductStatus.PUBLISHED, sales_channels: [{ id: channel.id }],
        metadata: { cli_audit: { ...product.metadata?.cli_audit, ...actorFields(actor), last_actor: actor.user_id, last_action: 'published',
          last_published_by: actor.user_id, last_published_at: new Date().toISOString() } },
      }] } })
    } catch {
      result.failed.push({ product_id: id, handle, message: 'Publication failed. Check product status and retry.' })
      continue
    }
    result.published.push({ ...item, status: 'published' })
    audit(scope, actor, 'published', product)
  }
  return result
}
