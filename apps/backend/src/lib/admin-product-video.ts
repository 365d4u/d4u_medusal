import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { storefrontHttpsUrl, storefrontProductVideoUrl } from '../shared/contracts'
import { bad, validAdminMediaUrl } from './store-management'

export const SAME_PRODUCT_VIDEO_ERROR =
  'Home & catalog cover video and product detail showcase video cannot use the same video URL.'

export function normalizeComparableVideoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const url = storefrontHttpsUrl(trimmed)
  if (!url) return null
  url.hash = ''
  return url.href
}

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

type ProductInput = {metadata?: {catalog_cover_video?:unknown; legacy?:{video?:unknown}}}

function checkMetadata(product: ProductInput, create: boolean) {
  const metadata = product?.metadata
  if (!metadata) return
  const detail = metadata.legacy?.video === undefined ? undefined : adminProductVideo(metadata.legacy.video)
  if (metadata.catalog_cover_video === undefined) return
  const cover = adminProductVideo(metadata.catalog_cover_video)
  assertDistinctProductVideos(cover, detail)
  // Medusa's shallow metadata merge removes a key on an empty string, not null.
  if (create && !cover) delete metadata.catalog_cover_video
  else metadata.catalog_cover_video = cover ?? ''
}

// Native create/update and batch routes also accept arbitrary product metadata.
export function validateNativeProductVideos(req: MedusaRequest, _res: MedusaResponse, next: () => void) {
  const body = (req.validatedBody ?? req.body) as ProductInput & {create?:ProductInput[]; update?:ProductInput[]}
  const path = req.originalUrl.split('?')[0].replace(/\/+$/,'').toLowerCase()
  if (path === '/admin/products/batch') {
    if (Array.isArray(body?.create)) for (const product of body.create) checkMetadata(product,true)
    if (Array.isArray(body?.update)) for (const product of body.update) checkMetadata(product,false)
  } else {
    checkMetadata(body,path === '/admin/products')
  }
  next()
}
