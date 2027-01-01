import { ensureOptionValues } from '../catalog/pg-option-writes'
import { sharedPool } from '../../db/pool'
import { runPgTransaction } from '../../db/pg-reader'
import { upsertProductSpec } from '../../modules/customization/product-specs'
import { catalogProductsPg } from '../catalog/pg-catalog-reads'
import {
  catalogLocks,
  defaultLocation,
  linkChannel,
  lockProduct,
  writeProduct,
  CatalogConflict,
  CatalogValidationError,
} from '../catalog/pg-product-writes'
import { probeMediaDimensions } from '../media-dimensions'
import {
  ContractValidationError,
  normalizeCustomProductPricingInput,
  validateCatalogCliPublishPayload,
  validateCatalogCliUpsertPayload,
  type CliStaffUser,
  type CatalogCliPublishResult,
  type CatalogCliUpsertPayload,
  type CatalogCliUpsertResult,
} from '../../shared/contracts'
import { adminProductVideo, assertDistinctProductVideos } from '../admin-product-video'
import { genericHandle } from '../generic-custom-product-sql'
import { productMediaPatch, storedSize, type DimensionProbe } from '../product-media-dimensions'
import { snapshots, type CatalogProduct, type Snapshot } from './reads'
import { offer, writeVariants } from './variants'
import { internalProduct } from '../admin-product-status'
import { canPublishCatalog } from './auth'

type Actor = CliStaffUser
export class PublicationDenied extends Error {}
function requirePublication(actor: Actor) {
  if (!canPublishCatalog(actor)) throw new PublicationDenied('Missing CLI publication permission')
}
const actorFields = (actor: Actor) => ({ actor_id: actor.user_id, actor_name: actor.name })

function audit(actor: Actor, action: string, product: CatalogProduct) {
  console.info(
    JSON.stringify({
      event: 'catalog-cli',
      ...actorFields(actor),
      action,
      product_id: product.id,
      handle: product.handle,
    }),
  )
}

async function metadataPatch(
  input: CatalogCliUpsertPayload,
  probe: DimensionProbe,
  current?: Pick<CatalogProduct, 'thumbnail' | 'metadata'>,
) {
  const old = current?.metadata ?? {}
  const legacy = { ...old.legacy }
  if (input.fresh_drops_weight !== undefined) legacy.fresh_drops_weight = input.fresh_drops_weight
  if (input.categories !== undefined) legacy.category_slugs = input.categories
  const cover =
    input.catalog_cover_video === undefined ? old.catalog_cover_video : adminProductVideo(input.catalog_cover_video)
  if (input.video !== undefined) legacy.video = adminProductVideo(input.video) ?? ''
  assertDistinctProductVideos(cover, legacy.video ?? old.video)
  const dimensions = await productMediaPatch(
    {
      ...input,
      thumbnail: input.thumbnail !== undefined ? input.thumbnail : input.images && (input.images[0] ?? null),
    },
    current,
    probe,
  )
  return {
    ...old,
    ...dimensions.root,
    legacy: { ...legacy, ...dimensions.legacy },
    requires_quote: input.mode === 'custom_quote',
    ...(input.catalog_cover_video !== undefined && { catalog_cover_video: cover ?? '' }),
    ...(input.video !== undefined && old.video && { video: '' }),
  }
}

export async function upsert(actor: Actor, body: unknown): Promise<CatalogCliUpsertResult> {
  const input = validateCatalogCliUpsertPayload(body)
  const { handle, mode, images } = input
  if (handle === genericHandle || (input.mode === 'standard' && internalProduct({ variants: input.variants })))
    throw new CatalogValidationError('Reserved internal product')
  // Probe outside the transaction. Recompute the delta against locked metadata,
  // including gallery entries and dimensions that another editor just saved.
  const media = new Map<string, Awaited<ReturnType<DimensionProbe>>>()
  const {
    rows: [before],
  } = await sharedPool().query('SELECT thumbnail,metadata FROM product WHERE handle=$1 AND deleted_at IS NULL', [
    handle,
  ])
  await metadataPatch(
    input,
    async url => {
      const result = await probeMediaDimensions(url)
      media.set(url, result)
      return result
    },
    before,
  )
  const result = await runPgTransaction(async db => {
    await catalogLocks(db, [
      'catalog-handle:' + handle,
      ...(input.mode === 'standard' ? input.variants.map(v => 'catalog-sku:' + v.sku) : []),
    ])
    const { rows } = await db.query('SELECT id FROM product WHERE handle=$1 AND deleted_at IS NULL', [handle])
    let current: CatalogProduct | undefined
    if (rows.length) {
      const id = rows[0].id
      await lockProduct(db, id)
      current = (await catalogProductsPg(db, { id: [id] }, false))[0]
      if (current?.handle !== handle) throw new CatalogConflict('Product changed. Please retry.')
      if (internalProduct(current)) throw new CatalogValidationError('Reserved internal product')
      if (input.status === 'draft' && current.status !== 'draft') {
        requirePublication(actor)
        if (current.status !== 'published') throw new CatalogValidationError('Cannot change this product status')
      }
    }
    const action = current ? ('updated' as const) : ('created' as const)
    const metadata = await metadataPatch(input, async url => media.get(url) ?? null, current)
    const location = await defaultLocation(db)
    const id = await writeProduct(db, input, current)
    if (!current || canPublishCatalog(actor)) await linkChannel(db, id)
    if (input.mode === 'standard') await writeVariants(db, id, input, location, current)
    else if (!current) await ensureOptionValues(db, id, 'Customization', ['Custom quote'])
    await upsertProductSpec(db, {
      ...normalizeCustomProductPricingInput({ ...input, pricing_mode: mode }),
      product_id: id,
      updated_by: actor.user_id,
    })
    const [product] = await catalogProductsPg(db, { id: [id] }, false)
    if (input.mode === 'standard') Object.assign(metadata.legacy, await offer(db, product, input))
    product.metadata = {
      ...metadata,
      cli_audit: {
        ...current?.metadata?.cli_audit,
        ...actorFields(actor),
        last_actor: actor.user_id,
        last_action: action,
        last_pushed_at: new Date().toISOString(),
      },
    }
    await db.query('UPDATE product SET metadata=$2,updated_at=now() WHERE id=$1', [id, product.metadata])
    const [snapshot] = await snapshots([product], db)
    const gallery = metadata.legacy.gallery_images
    const gallery_images = Array.isArray(gallery)
      ? gallery.flatMap(item => {
          const size = storedSize(item)
          return size && images?.includes(item.url) ? [{ url: item.url, ...size }] : []
        })
      : []
    return { product, response: { action, ...snapshot.item, gallery_images } }
  })
  audit(actor, result.response.action, result.product)
  return result.response
}

function issue({ product, spec, item }: Snapshot) {
  if (internalProduct(product)) return 'Internal products cannot be published'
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

export async function publish(actor: Actor, body: unknown): Promise<CatalogCliPublishResult> {
  requirePublication(actor)
  const { handles = [], product_ids = [] } = validateCatalogCliPublishPayload(body)
  const result: CatalogCliPublishResult = { published: [], failed: [] }
  // Resolve only identity here. A corrupt price link on one product must not
  // prevent unrelated items in the batch from being published.
  const { rows: targets } = await sharedPool().query<{ id: string; handle: string }>(
    `
    SELECT id,handle FROM product WHERE deleted_at IS NULL AND (handle=ANY($1::text[]) OR id=ANY($2::text[]))
    ORDER BY (handle=ANY($1::text[])) DESC,id`,
    [handles, product_ids],
  )
  for (const handle of handles)
    if (!targets.some(p => p.handle === handle)) result.failed.push({ handle, message: 'Product not found' })
  for (const product_id of product_ids)
    if (!targets.some(p => p.id === product_id)) result.failed.push({ product_id, message: 'Product not found' })
  for (const { id, handle } of targets) {
    try {
      const outcome = await runPgTransaction(async db => {
        await catalogLocks(db, ['catalog-handle:' + handle])
        await lockProduct(db, id)
        const [product] = await catalogProductsPg(db, { id: [id] }, false)
        if (!product || product.handle !== handle) return { message: 'Product changed. Check handle and retry.' }
        await db.query('SELECT id FROM d4u_custom_product_spec WHERE product_id=$1 AND deleted_at IS NULL FOR SHARE', [
          id,
        ])
        const [snapshot] = await snapshots([product], db)
        const message = issue(snapshot)
        if (message) return { message }
        await linkChannel(db, id)
        const cli_audit = {
          ...product.metadata?.cli_audit,
          ...actorFields(actor),
          last_actor: actor.user_id,
          last_action: 'published',
          last_published_by: actor.user_id,
          last_published_at: new Date().toISOString(),
        }
        await db.query("UPDATE product SET status='published',metadata=$2,updated_at=now() WHERE id=$1", [
          id,
          { ...product.metadata, cli_audit },
        ])
        return { snapshot }
      })
      if (!outcome.snapshot) {
        result.failed.push({ product_id: id, handle, message: outcome.message })
        continue
      }
      result.published.push({ ...outcome.snapshot.item, status: 'published' })
      audit(actor, 'published', outcome.snapshot.product)
    } catch {
      result.failed.push({ product_id: id, handle, message: 'Publication failed. Check product status and retry.' })
    }
  }
  return result
}
