import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { storefrontHttpsUrl, storefrontProductVideoUrl } from '../shared/contracts'
import { bad, managementDb, validAdminMediaUrl } from './store-management'

export const SAME_PRODUCT_VIDEO_ERROR =
  'Home & catalog cover video and product detail showcase video cannot use the same video URL.'

/**
 * Decodes RFC 3986 unreserved percent-encoded octets (ALPHA / DIGIT / "-" / "." / "_" / "~")
 * while preserving path case and keeping reserved/non-ASCII octets percent-encoded in uppercase hex.
 */
export function normalizeUnreservedPercentEncoding(pathname: string): string {
  return pathname.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
    const code = Number.parseInt(hex, 16)
    const isUnreserved =
      (code >= 0x41 && code <= 0x5a) || // A-Z
      (code >= 0x61 && code <= 0x7a) || // a-z
      (code >= 0x30 && code <= 0x39) || // 0-9
      code === 0x2d || // -
      code === 0x2e || // .
      code === 0x5f || // _
      code === 0x7e // ~
    return isUnreserved ? String.fromCharCode(code) : `%${hex.toUpperCase()}`
  })
}

export function normalizeComparableVideoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const url = storefrontHttpsUrl(trimmed)
  if (!url) return null
  url.hash = ''
  return `${url.origin}${normalizeUnreservedPercentEncoding(url.pathname)}${url.search}`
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

type StoredVideoMetadata = {
  catalog_cover_video?: unknown
  video?: unknown
  legacy?: { video?: unknown } | null
}
type ProductInput = {
  id?: unknown
  metadata?: { catalog_cover_video?: unknown; video?: unknown; legacy?: { video?: unknown } | null }
}

function parseEntryVideos(product: ProductInput) {
  const metadata = product?.metadata
  if (!metadata || typeof metadata !== 'object') return null
  const legacyObj =
    metadata.legacy && typeof metadata.legacy === 'object' ? metadata.legacy : null
  const hasCover = metadata.catalog_cover_video !== undefined
  const hasLegacy = metadata.legacy !== undefined
  const hasLegacyVideo = Boolean(legacyObj && legacyObj.video !== undefined)
  const detail = hasLegacyVideo ? adminProductVideo(legacyObj!.video) : undefined
  const cover = hasCover ? adminProductVideo(metadata.catalog_cover_video) : undefined
  return { metadata, hasCover, hasLegacy, hasLegacyVideo, cover, detail }
}

function applyCheckedMetadata(
  product: ProductInput,
  create: boolean,
  existing?: StoredVideoMetadata
): StoredVideoMetadata | undefined {
  const parsed = parseEntryVideos(product)
  if (!parsed) return existing
  const { metadata, hasCover, hasLegacy, cover, detail } = parsed

  const effectiveCover = hasCover ? cover : (existing?.catalog_cover_video ?? null)
  const effectiveDetail = hasLegacy
    ? detail ?? null
    : (existing?.legacy?.video ?? existing?.video ?? null)

  assertDistinctProductVideos(effectiveCover, effectiveDetail)

  if (hasCover) {
    // Medusa's shallow metadata merge removes a key on an empty string, not null.
    if (create && !cover) delete metadata.catalog_cover_video
    else metadata.catalog_cover_video = cover ?? ''
  }

  return {
    catalog_cover_video: effectiveCover,
    video: metadata.video !== undefined ? metadata.video : existing?.video,
    legacy: hasLegacy ? { video: detail ?? null } : existing?.legacy,
  }
}

function needsExistingLookup(product: ProductInput): boolean {
  const parsed = parseEntryVideos(product)
  if (!parsed) return false
  // Only need DB lookup when setting a non-empty video on one side while the other side is omitted.
  return (Boolean(parsed.cover) && !parsed.hasLegacy) || (Boolean(parsed.detail) && !parsed.hasCover)
}

async function loadStoredProductMetadata(ids: string[]): Promise<Map<string, StoredVideoMetadata>> {
  const uniqueIds = [...new Set(ids.filter(id => typeof id === 'string' && id.trim().length > 0))]
  if (!uniqueIds.length) return new Map()
  const client = await managementDb().connect()
  try {
    const { rows } = await client.query<{ id: string; metadata: StoredVideoMetadata | null }>(
      'SELECT id, metadata FROM product WHERE id = ANY($1::text[]) AND deleted_at IS NULL',
      [uniqueIds]
    )
    return new Map(rows.map(row => [row.id, row.metadata ?? {}]))
  } finally {
    client.release()
  }
}

// Native create/update and batch routes also accept arbitrary product metadata.
export async function validateNativeProductVideos(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: () => void
) {
  const body = (req.validatedBody ?? req.body) as ProductInput & {
    create?: ProductInput[]
    update?: ProductInput[]
  }
  const rawPath = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  const lowerPath = rawPath.toLowerCase()

  if (lowerPath === '/admin/products/batch') {
    if (Array.isArray(body?.create)) {
      for (const product of body.create) applyCheckedMetadata(product, true)
    }
    if (Array.isArray(body?.update)) {
      // Pre-validate syntax on all entries first, then batch-load existing metadata for partial updates.
      const lookupIds: string[] = []
      for (const product of body.update) {
        if (needsExistingLookup(product) && typeof product?.id === 'string' && product.id.trim()) {
          lookupIds.push(product.id.trim())
        }
      }
      const storedById = await loadStoredProductMetadata(lookupIds)
      for (const product of body.update) {
        const id = typeof product?.id === 'string' && product.id.trim() ? product.id.trim() : null
        const nextStored = applyCheckedMetadata(product, false, id ? storedById.get(id) : undefined)
        if (id && nextStored) storedById.set(id, nextStored)
      }
    }
  } else if (lowerPath === '/admin/products') {
    applyCheckedMetadata(body, true)
  } else {
    const idParam =
      typeof req.params?.id === 'string' && req.params.id.trim()
        ? req.params.id.trim()
        : lowerPath.startsWith('/admin/products/')
          ? decodeURIComponent(rawPath.slice('/admin/products/'.length))
          : null
    let existing: StoredVideoMetadata | undefined
    if (needsExistingLookup(body) && idParam) {
      existing = (await loadStoredProductMetadata([idParam])).get(idParam)
    }
    applyCheckedMetadata(body, false, existing)
  }
  next()
}
