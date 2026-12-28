import { highCustomPinMediaUrl, highCustomPinProductMedia, pinScope } from '@d4u/contracts/high-custom-pins'
import {
  readBoundedJson,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bounded-json.ts'
import {
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeVideoUrl,
} from './media-url.ts'
import {
  projectProductCard,
  resolveStorefrontUpstreamConfig,
  type CatalogProductCard,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

export const PINS_STOREFRONT_TIMEOUT_MS = 2500
const MIN_PINS_STOREFRONT_TIMEOUT_MS = 100
const MAX_PINS_STOREFRONT_TIMEOUT_MS = 15_000
export const HIGH_CUSTOM_PINS_REVALIDATE_SECONDS = 30
export const MAX_HIGH_CUSTOM_PINS_BYTES = 1024 * 1024 // 1 MiB
export const MAX_HIGH_CUSTOM_PIN_ITEMS = 60
export const MAX_HIGH_CUSTOM_ALL_PIN_ITEMS = 120
export const DEFAULT_DAILY_STORY_DEPOSIT_HINT = 'Start with $100 deposit'

export function resolveMaxHighCustomPinItems(
  category: string | null | undefined
): number {
  if (category === null || category === undefined) {
    return MAX_HIGH_CUSTOM_ALL_PIN_ITEMS
  }
  const trimmed = category.trim()
  if (trimmed === '' || trimmed === 'all') {
    return MAX_HIGH_CUSTOM_ALL_PIN_ITEMS
  }
  return MAX_HIGH_CUSTOM_PIN_ITEMS
}

export function resolvePinsStorefrontTimeoutMs(
  env: Record<string, string | undefined> = process.env,
  overrideMs?: number
): number {
  if (
    typeof overrideMs === 'number' &&
    Number.isFinite(overrideMs) &&
    overrideMs > 0
  ) {
    return overrideMs
  }
  const raw = env.HIGH_CUSTOM_PINS_TIMEOUT_MS?.trim()
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10)
    if (
      Number.isSafeInteger(parsed) &&
      parsed >= MIN_PINS_STOREFRONT_TIMEOUT_MS &&
      parsed <= MAX_PINS_STOREFRONT_TIMEOUT_MS
    ) {
      return parsed
    }
  }
  return PINS_STOREFRONT_TIMEOUT_MS
}

const CANONICAL_PRODUCT_ID = /^prod_[A-Za-z0-9_-]{1,120}$/
const SAFE_OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/
const SENSITIVE_TEXT_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Cc}\p{Cf}]|c[dt]\d{2}[a-z]{3}\d+|(?:^|[^a-z0-9])(?:ai(?:generated|prompt|tags?|labels?|score|title|caption)?|daily[_ -]?record[_ -]?id|internal|prompt|adme)(?![a-z0-9])/iu

export interface HighCustomPinnedProductItem {
  readonly pin_id: string
  readonly position: number
  readonly kind: 'product'
  readonly product: CatalogProductCard
}

export interface HighCustomPinnedDailyStoryItem {
  readonly pin_id: string
  readonly position: number
  readonly kind: 'daily_story'
  readonly id: string
  readonly category: string | null
  readonly title: string
  readonly cover_image_url: string | null
  readonly cover_video_url: string | null
  readonly full_video_url: string | null
  readonly cover_video_width: number | null
  readonly cover_video_height: number | null
  readonly cover_image_width: number | null
  readonly cover_image_height: number | null
  readonly full_video_width: number | null
  readonly full_video_height: number | null
  readonly duration_sec: number | null
  readonly quote_cta: true
  readonly deposit_hint: string
}

export type HighCustomPinItem =
  | HighCustomPinnedProductItem
  | HighCustomPinnedDailyStoryItem

export interface HighCustomPinsResult {
  readonly enabled: boolean
  readonly degraded: boolean
  readonly category: string | null
  readonly pinned_product_ids: string[]
  readonly pinned_product_handles: string[]
  readonly items: HighCustomPinItem[]
}

export interface HighCustomPinsFetchOptions extends StorefrontFetchOptions {
  revalidate?: number
  noStore?: boolean
  maxResponseBytes?: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

export function isValidHighCustomPinSlug(value: unknown): value is string {
  return typeof value === 'string' && pinScope(value) !== null
}

export function parseHighCustomPinCategoryParam(
  raw: string | null | undefined
): { ok: true; category: string | null } | { ok: false } {
  if (raw === null || raw === undefined) {
    return { ok: true, category: null }
  }
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === 'all') {
    return { ok: true, category: null }
  }
  if (!isValidHighCustomPinSlug(trimmed)) {
    return { ok: false }
  }
  return { ok: true, category: trimmed }
}

export function createEmptyHighCustomPinsResult(
  category: string | null,
  options: { enabled?: boolean; degraded?: boolean } = {}
): HighCustomPinsResult {
  return {
    enabled: options.enabled ?? false,
    degraded: options.degraded ?? false,
    category,
    pinned_product_ids: [],
    pinned_product_handles: [],
    items: [],
  }
}

function sanitizePublicPinText(value: unknown, maxLen = 240): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) return ''
  if (
    SENSITIVE_TEXT_PATTERN.test(trimmed.normalize('NFKC')) ||
    /[<>]|%[\da-f]{2}|&#/i.test(trimmed)
  ) {
    return ''
  }
  return trimmed
}

function parsePairedDimensions(
  mediaUrl: string | null,
  rawWidth: unknown,
  rawHeight: unknown
): { width: number | null; height: number | null } {
  if (!mediaUrl) return { width: null, height: null }
  if (
    typeof rawWidth === 'number' &&
    typeof rawHeight === 'number' &&
    Number.isInteger(rawWidth) &&
    Number.isInteger(rawHeight) &&
    rawWidth >= 1 &&
    rawWidth <= 8192 &&
    rawHeight >= 1 &&
    rawHeight <= 8192
  ) {
    return { width: rawWidth, height: rawHeight }
  }
  return { width: null, height: null }
}

function parsePositiveDuration(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 36000) {
    return null
  }
  return raw
}

function projectHighCustomPinEntry(
  raw: unknown
): HighCustomPinItem | null {
  const rec = asRecord(raw)
  if (!rec) return null

  const pinId = typeof rec.pin_id === 'string' ? rec.pin_id.trim() : ''
  const position = rec.position
  if (
    !pinId ||
    !SAFE_OPAQUE_ID.test(pinId) ||
    typeof position !== 'number' ||
    !Number.isSafeInteger(position) ||
    position < 0
  ) {
    return null
  }

  if (rec.kind === 'product') {
    const product = asRecord(rec.product)
    if (!product || product.handle === '.' || product.handle === '..') return null
    // Validate original URL paths before the generic adapter normalizes them.
    // Pins are Store cards, so legacy gallery aliases cannot supply fallback URLs.
    const projected = projectProductCard({
      ...product,
      ...highCustomPinProductMedia(product),
      image: null,
      images: null,
      gallery_images: null,
      video: null,
    })
    if (!projected) return null
    if (
      !CANONICAL_PRODUCT_ID.test(projected.id) ||
      !projected.href.startsWith('/product/')
    ) {
      return null
    }
    const cleanTitle = sanitizePublicPinText(projected.title, 180)
    if (!cleanTitle) return null
    return {
      pin_id: pinId,
      position,
      kind: 'product',
      product:
        cleanTitle === projected.title
          ? projected
          : { ...projected, title: cleanTitle },
    }
  }

  if (rec.kind === 'daily_story') {
    const storyId = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!storyId || !SAFE_OPAQUE_ID.test(storyId)) return null

    const coverImageUrl = toSafeImageUrl(highCustomPinMediaUrl(rec.cover_image_url))
    const cover = highCustomPinMediaUrl(rec.cover_video_url)
    const coverVideoUrl =
      toSafeCoverVideoUrl(cover) ?? toSafeVideoUrl(cover)
    const fullVideoUrl = toSafeVideoUrl(highCustomPinMediaUrl(rec.full_video_url))

    if (!coverImageUrl && !coverVideoUrl && !fullVideoUrl) {
      return null
    }

    const coverImageDims = parsePairedDimensions(
      coverImageUrl,
      rec.cover_image_width,
      rec.cover_image_height
    )
    const coverVideoDims = parsePairedDimensions(
      coverVideoUrl,
      rec.cover_video_width,
      rec.cover_video_height
    )
    const fullVideoDims = parsePairedDimensions(
      fullVideoUrl,
      rec.full_video_width,
      rec.full_video_height
    )

    const category = isValidHighCustomPinSlug(rec.category) ? rec.category : null
    const title = sanitizePublicPinText(rec.title, 180)
    const depositHint =
      sanitizePublicPinText(rec.deposit_hint, 120) ||
      DEFAULT_DAILY_STORY_DEPOSIT_HINT

    return {
      pin_id: pinId,
      position,
      kind: 'daily_story',
      id: storyId,
      category,
      title,
      cover_image_url: coverImageUrl,
      cover_video_url: coverVideoUrl,
      full_video_url: fullVideoUrl,
      cover_video_width: coverVideoDims.width,
      cover_video_height: coverVideoDims.height,
      cover_image_width: coverImageDims.width,
      cover_image_height: coverImageDims.height,
      full_video_width: fullVideoDims.width,
      full_video_height: fullVideoDims.height,
      duration_sec: parsePositiveDuration(rec.duration_sec),
      quote_cta: true,
      deposit_hint: depositHint,
    }
  }

  return null
}

/**
 * Projects and validates a raw `GET /store/catalog/high-custom-pins` payload into
 * the storefront DTO, ensuring `pinned_product_ids` strictly mirrors rendered product pins.
 */
export function projectStoreHighCustomPinsResponse(
  raw: unknown,
  requestedCategory: string | null
): HighCustomPinsResult | null {
  const rec = asRecord(raw)
  if (!rec || typeof rec.enabled !== 'boolean') {
    return null
  }

  const degraded = rec.degraded === true
  const rawResponseCategory =
    typeof rec.category === 'string' ? rec.category.trim() : null
  const responseCategory =
    rawResponseCategory === 'all'
      ? null
      : isValidHighCustomPinSlug(rawResponseCategory)
        ? rawResponseCategory
        : requestedCategory
  const maxItems = resolveMaxHighCustomPinItems(responseCategory)

  if (!rec.enabled) {
    return createEmptyHighCustomPinsResult(responseCategory, {
      enabled: false,
      degraded,
    })
  }

  const rawItems = Array.isArray(rec.items) ? rec.items : []
  const indexed = rawItems
    .map((entry, idx) => ({ entry: projectHighCustomPinEntry(entry), idx }))
    .filter(
      (
        item
      ): item is { entry: HighCustomPinItem; idx: number } => item.entry !== null
    )

  indexed.sort((a, b) =>
    a.entry.position !== b.entry.position
      ? a.entry.position - b.entry.position
      : a.idx - b.idx
  )

  const items: HighCustomPinItem[] = []
  const seenPinIds = new Set<string>()
  const seenProductIds = new Set<string>()
  const seenStoryIds = new Set<string>()
  const pinnedProductIds: string[] = []
  const pinnedProductHandles: string[] = []

  for (const { entry } of indexed) {
    if (seenPinIds.has(entry.pin_id)) continue
    if (entry.kind === 'product') {
      if (seenProductIds.has(entry.product.id)) continue
      seenProductIds.add(entry.product.id)
      pinnedProductIds.push(entry.product.id)
      pinnedProductHandles.push(entry.product.handle)
    } else {
      if (seenStoryIds.has(entry.id)) continue
      seenStoryIds.add(entry.id)
    }
    seenPinIds.add(entry.pin_id)
    items.push(entry)
    if (items.length >= maxItems) break
  }

  return {
    enabled: true,
    degraded,
    category: responseCategory,
    pinned_product_ids: pinnedProductIds,
    pinned_product_handles: pinnedProductHandles,
    items,
  }
}

/**
 * Fetches curated `high-custom` pins from `GET /store/catalog/high-custom-pins`
 * using the storefront publishable key with a hard timeout (`2500ms` default,
 * overridable via `HIGH_CUSTOM_PINS_TIMEOUT_MS`) and silent fail-open
 * degradation so the primary catalog never blocks or errors.
 */
export async function fetchHighCustomPins(
  category?: string | null,
  options: HighCustomPinsFetchOptions = {}
): Promise<HighCustomPinsResult> {
  const parsedCategory = parseHighCustomPinCategoryParam(category)
  if (!parsedCategory.ok) {
    return createEmptyHighCustomPinsResult(null, {
      enabled: false,
      degraded: true,
    })
  }
  const cleanCategory = parsedCategory.category

  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return createEmptyHighCustomPinsResult(cleanCategory, {
      enabled: false,
      degraded: true,
    })
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = resolvePinsStorefrontTimeoutMs(options.env, options.timeoutMs)
  const maxBytes = options.maxResponseBytes ?? MAX_HIGH_CUSTOM_PINS_BYTES
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const qs = new URLSearchParams()
    if (cleanCategory) {
      qs.set('category', cleanCategory)
    }
    const path = qs.toString()
      ? `/store/catalog/high-custom-pins?${qs.toString()}`
      : '/store/catalog/high-custom-pins'

    const init: RequestInit & { next?: { revalidate?: number; tags: string[] } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      redirect: 'manual',
      signal: controller.signal,
    }
    if (!options.noStore) {
      init.next = {
        revalidate: options.revalidate ?? HIGH_CUSTOM_PINS_REVALIDATE_SECONDS,
        tags: ['high-custom-pins'],
      }
    } else {
      init.cache = 'no-store'
    }

    const response = await fetchImpl(`${config.backendUrl}${path}`, init)
    if (!response.ok) {
      return createEmptyHighCustomPinsResult(cleanCategory, {
        enabled: false,
        degraded: true,
      })
    }

    const parsed = await readBoundedJson(response, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    const projected = projectStoreHighCustomPinsResponse(parsed, cleanCategory)
    if (!projected) {
      return createEmptyHighCustomPinsResult(cleanCategory, {
        enabled: false,
        degraded: true,
      })
    }
    return projected
  } catch (err) {
    if (
      err instanceof UpstreamTimeoutError ||
      err instanceof UpstreamResponseTooLargeError ||
      timedOut
    ) {
      return createEmptyHighCustomPinsResult(cleanCategory, {
        enabled: false,
        degraded: true,
      })
    }
    return createEmptyHighCustomPinsResult(cleanCategory, {
      enabled: false,
      degraded: true,
    })
  } finally {
    clearTimeout(timer)
  }
}

function jsonBffResponse(
  body: Record<string, unknown>,
  status: number,
  cacheable = false
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cacheable
        ? 'public, s-maxage=15, stale-while-revalidate=30'
        : 'no-store, max-age=0',
    },
  })
}

/**
 * Same-origin read-only BFF handler for `/shop/api/high-custom-pins`.
 * Validates optional `?category=<slug>` (empty or `all` resolves to `null`),
 * projects storefront cards & sanitized daily stories, and never leaks upstream details.
 */
export async function handleHighCustomPinsQuery(
  request: Request,
  options: HighCustomPinsFetchOptions = {}
): Promise<Response> {
  const url = new URL(request.url)
  const rawValues = url.searchParams.getAll('category')
  if (rawValues.length > 1) {
    return jsonBffResponse({ error: 'Invalid category parameter.' }, 400, false)
  }

  const parsedCategory = parseHighCustomPinCategoryParam(rawValues[0])
  if (!parsedCategory.ok) {
    return jsonBffResponse({ error: 'Invalid category parameter.' }, 400, false)
  }

  const rawFreshValues = url.searchParams.getAll('fresh')
  if (rawFreshValues.length > 1) {
    return jsonBffResponse({ error: 'Invalid fresh parameter.' }, 400, false)
  }
  const rawFresh = rawFreshValues[0]?.trim().toLowerCase()
  let forceFresh = options.noStore === true
  if (rawFresh !== undefined && rawFresh !== '') {
    if (rawFresh === '1' || rawFresh === 'true') {
      forceFresh = true
    } else if (rawFresh !== '0' && rawFresh !== 'false') {
      return jsonBffResponse({ error: 'Invalid fresh parameter.' }, 400, false)
    }
  }
  const reqCacheControl = request.headers.get('cache-control')?.toLowerCase() ?? ''
  if (
    reqCacheControl.includes('no-store') ||
    reqCacheControl.includes('no-cache')
  ) {
    forceFresh = true
  }

  const result = await fetchHighCustomPins(
    parsedCategory.category,
    forceFresh ? { ...options, noStore: true } : options
  )
  return jsonBffResponse(
    {
      enabled: result.enabled,
      degraded: result.degraded,
      category: result.category,
      pinned_product_ids: result.pinned_product_ids,
      pinned_product_handles: result.pinned_product_handles,
      items: result.items,
    },
    200,
    !result.degraded && !forceFresh
  )
}
