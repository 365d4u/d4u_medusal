import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { normalizeComparableVideoUrl, storefrontProductVideoUrl } from '../shared/contracts'
import { productMediaPatch } from './product-media-dimensions'
import { bad, validAdminMediaUrl, withContentLocks } from './store-management'

export const SAME_PRODUCT_VIDEO_ERROR =
  'Home & catalog cover video and product detail showcase video cannot use the same video URL.'

export { normalizeComparableVideoUrl, normalizeUnreservedPercentEncoding } from '../shared/contracts'

export function assertDistinctProductVideos(cover: unknown, detail: unknown) {
  const normCover = normalizeComparableVideoUrl(cover)
  const normDetail = normalizeComparableVideoUrl(detail)
  if (normCover && normDetail && normCover === normDetail) {
    throw bad(SAME_PRODUCT_VIDEO_ERROR)
  }
}

export function adminProductVideo(value: unknown): string | null {
  if (value === null || value === '') return null
  const url = storefrontProductVideoUrl(value)
  if (!url || !validAdminMediaUrl(value)) {
    throw bad('Use a valid HTTPS MP4 video link from the store media library.')
  }
  return url
}

type ProductInput = {
  id?: string
  thumbnail?: string | null
  images?: {url:string}[]
  metadata?: Record<string,any> | null
}

function mediaEdit(product: ProductInput) {
  const m = product?.metadata
  return product?.thumbnail !== undefined || Array.isArray(product?.images) ||
    m?.catalog_cover_video !== undefined || m?.video !== undefined ||
    m?.legacy?.video !== undefined || m?.legacy === null || Array.isArray(m?.legacy?.gallery_images)
}

async function applyCheckedMetadata(product: ProductInput, existing?: ProductInput, create = false) {
  if (!mediaEdit(product) && (!existing || product?.metadata?.legacy === undefined)) return existing
  const old = existing?.metadata ?? {}
  const metadata = product.metadata ??= {}
  const cover = metadata.catalog_cover_video === undefined ? undefined : adminProductVideo(metadata.catalog_cover_video)
  const raw = metadata.legacy === null ? null : metadata.legacy?.video !== undefined ? metadata.legacy.video : metadata.video
  const video = raw === undefined ? undefined : adminProductVideo(raw)
  assertDistinctProductVideos(cover === undefined ? old.catalog_cover_video : cover,
    video === undefined ? old.legacy?.video || old.video : video)
  const detailSource = metadata.legacy?.video !== undefined ? metadata.legacy : metadata
  const dimensions = await productMediaPatch({
    ...metadata,catalog_cover_video:cover,video,
    video_width:detailSource.video_width,video_height:detailSource.video_height,
    thumbnail:product.thumbnail === undefined && create ? product.images?.[0]?.url : product.thumbnail,
    images:product.images?.map(i=>i.url),
    gallery_images:Array.isArray(metadata.legacy?.gallery_images)
      ? metadata.legacy.gallery_images.filter(item=>item?.url && item.type !== 'video') : undefined,
  },existing)
  if (cover !== undefined) {
    // An empty string removes a root key in Medusa's shallow merge.
    if (create && !cover) delete metadata.catalog_cover_video
    else metadata.catalog_cover_video = cover ?? ''
  }
  Object.assign(metadata,dimensions.root)
  if (video !== undefined) {
    if (metadata.video !== undefined) metadata.video = ''
    dimensions.legacy.video = video ?? ''
  }
  if (Object.keys(dimensions.legacy).length || metadata.legacy !== undefined) {
    const {seckill, sale_price_list_id, ...editable} = metadata.legacy ?? {}
    metadata.legacy = {...old.legacy,...editable,...dimensions.legacy}
  }
  return {thumbnail:product.thumbnail === undefined ? existing?.thumbnail : product.thumbnail,
    metadata:{...old,...metadata}}
}

// Native create/update and batch routes also accept arbitrary product metadata.
export async function validateNativeProductVideos(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const body = (req.validatedBody ?? req.body) as ProductInput & {create?:ProductInput[]; update?:ProductInput[]}
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  const batch = path.toLowerCase() === '/admin/products/batch'
  const create = path.toLowerCase() === '/admin/products'
  const creates = batch ? body?.create : create ? [body] : []
  if (Array.isArray(creates)) for (const product of creates) await applyCheckedMetadata(product,undefined,true)
  const updates = batch ? body?.update : create ? [] : [body]
  if (Array.isArray(updates)) {
    const idFor = (p: ProductInput) => batch ? p?.id : req.params?.id || decodeURIComponent(path.slice('/admin/products/'.length))
    const ids = [...new Set(updates.filter(p=>mediaEdit(p) || p?.metadata !== undefined)
      .map(idFor).filter((id):id is string=>!!id))].sort()
    if (ids.length) {
      // Medusa shallow-merges legacy as a single object. Serialize the read through
      // the native save with catalog-sales, without locking Medusa's product row.
      return withContentLocks(ids.map(id=>'catalog-metadata:'+id),async client=>{
        const {rows} = await client.query<ProductInput & {id:string}>(
          'SELECT id,thumbnail,metadata FROM product WHERE id=ANY($1::text[]) AND deleted_at IS NULL',[ids])
        const stored = new Map<string,ProductInput>(rows.map(row=>[row.id,row]))
        for (const product of updates) {
          const id = idFor(product)
          const result = await applyCheckedMetadata(product,id ? stored.get(id) : undefined)
          if (id && result) stored.set(id,result)
        }
        if (res.destroyed || res.writableEnded) return
        await new Promise<void>(resolve=>{
          res.once('finish',resolve)
          res.once('close',resolve)
          next()
        })
      })
    }
    // Malformed batches without IDs still pass through media validation.
    for (const product of updates) await applyCheckedMetadata(product)
  }
  next()
}
