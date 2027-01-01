import { readBoundedJson } from './bounded-json.ts'
import { catalogShelfHref, catalogShelfQuery, CUSTOM_CATEGORY, isNewArrivalTag } from './catalog-shelf-query.ts'
import {
  hasConflictingCustomQuotePricing,
  parseStoreCustomProductPricing,
  type StoreCustomProductPricing,
} from './custom-product-pricing.ts'
import {
  CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS,
  isLegacyRetiredCategoryHandle,
  lookupLegacyCustomCategoryPath,
  resolveStaticCanonicalCustomSegments,
} from './custom-taxonomy-map.ts'
import {
  normalizeReviewSourcePlatform,
  type ReviewSourcePlatform,
} from './customer-says.ts'
import { isOpenFloatingContactHref } from './floating-contact-bus.ts'
import { normalizeFavoritesCount, toSafeHttpUrl } from './format.ts'
import {
  decodeHtmlEntities,
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeInternalHref,
  toSafeVideoUrl,
} from './media-url.ts'
import {
  extractSmsRotationFromHomepageSettings,
  type PublicSmsRotationConfig,
} from './sms-rotation.ts'
import type { WhatsHotShelfItem } from './whats-hot.ts'

const MAX_STOREFRONT_UPSTREAM_BYTES = 2 * 1024 * 1024 // 2 MiB

export const DEFAULT_TOP_ANNOUNCEMENT =
  '🎊 CNY Factory Break in Feb. — Start ASAP! Only $100 Down!'

export const DEFAULT_TOP_ANNOUNCEMENT_HREF = '/product-category/high-custom'

export interface TopAnnouncement {
  text: string
  href: string | null
}

export interface LivestreamLink {
  label: string
  url: string
}

export interface NavSubItem {
  name: string
  slug: string
  href: string
  children: Array<{
    name: string
    slug: string
    href: string
  }>
}

export interface NavMenuItem {
  key: string
  name: string
  href: string
  hideShopAll?: boolean
  children: NavSubItem[]
}

export type HeroSlideClickAction = 'link' | 'contact_menu' | 'none'

export interface HeroSlide {
  id: string
  desktopImage: string | null
  mobileImage: string | null
  desktopVideo: string | null
  mobileVideo: string | null
  clickAction?: HeroSlideClickAction
  href: string
  alt?: string
  showDuringLiveSale?: boolean
  startsAt?: string | null
  endsAt?: string | null
  eyebrow: string
  title: string
  subtitle: string
  ctaLabel: string
}

export interface HomepageBannersWireResponse {
  slides: unknown[]
  server_now: string
  next_change_at: string | null
  is_live_sale: boolean
}

export interface HomepageBannersPayload {
  slides: HeroSlide[]
  serverNow: string
  nextChangeAt: string | null
  isLiveSale: boolean
}

export interface HomepageCategoryBanner {
  id: string
  name: string
  slug: string
  href: string
  desktopImage: string | null
  mobileImage: string | null
  desktopVideo: string | null
  mobileVideo: string | null
}

export interface HomepageVideoItem {
  id: string
  title: string
  videoUrl: string
  posterUrl: string | null
}

export interface HomepageStatementVideo {
  previewUrl: string
  videoUrl: string
}

export interface HomepageLiveAd {
  imageUrl: string | null
  videoUrl: string | null
  href: string | null
}

export interface CategorySpotlight {
  id: string
  name: string
  handle: string
  href: string
  image: string | null
  subtitle: string
}

export interface ProductTagBadge {
  name: string
  type: number
}

export interface CatalogProductSale {
  active: boolean
  label: string | null
  endsAt: string | null
  remaining: number | null
  isLive: boolean
}

export interface CatalogProductCard {
  id: string
  handle: string
  title: string
  subtitle: string | null
  href: string
  image: string | null
  image_width?: number | null
  image_height?: number | null
  hoverImage: string | null
  cover_video_url?: string | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  video: string | null
  video_url: string | null
  video_width: number | null
  video_height: number | null
  detail_video_width?: number | null
  detail_video_height?: number | null
  price: string | null
  compareAtPrice: string | null
  currencyCode: string
  hasFromPrefix: boolean
  requiresQuote: boolean
  customPricing?: StoreCustomProductPricing | null
  isReadyToShip: boolean
  inStock: boolean
  discountPercent: number | null
  badge: string | null
  primaryTag: ProductTagBadge | null
  sale: CatalogProductSale | null
  ratingAvg: number | null
  reviewCount: number
  favoritesCount: number
  isFlashSale: boolean
  flashEndTs: number | null
  flashRemaining: number | null
  flashSold: number | null
  isSemiCustom: boolean
  salesChannelId?: string | null
  regionId?: string | null
}

export interface VerifiedReviewItem {
  id: string
  reviewerName: string
  rating: number | null
  title: string | null
  content: string
  reviewDate: string | null
  sourcePlatform?: ReviewSourcePlatform | null
  mediaType: 'image' | 'video' | 'none'
  mediaUrl: string
  previewImageUrl: string | null
}

export interface CuratedTagLink {
  id: string
  name: string
  slug: string
  href: string
  count: number
}

export interface CuratedCollectionLink {
  id: string
  name: string
  slug: string
  href: string
}

export interface HomepageData {
  announcement: TopAnnouncement
  announcements: TopAnnouncement[]
  slides: HeroSlide[]
  bannerServerNow?: string | null
  bannerNextChangeAt?: string | null
  bannerIsLiveSale?: boolean
  categories: CategorySpotlight[]
  categoryBanners: HomepageCategoryBanner[]
  videos: HomepageVideoItem[]
  statementVideo: HomepageStatementVideo | null
  liveAd: HomepageLiveAd | null
  liveSaleProducts: CatalogProductCard[]
  flashSale: CatalogProductCard[]
  bestSellers: CatalogProductCard[]
  collections: CuratedCollectionLink[]
  hotTags: CuratedTagLink[]
  initialHotTagSlug: string | null
  initialHotTagProducts: CatalogProductCard[]
  initialHotTagItems: WhatsHotShelfItem[]
  initialCollectionId: string | null
  initialCollectionProducts: CatalogProductCard[]
  totalCatalogCount: number
  smsRotation?: PublicSmsRotationConfig | null
}

export interface StorefrontFetchOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
}

interface StorefrontUpstreamConfig {
  backendUrl: string
  publishableKey: string
}

export const CANONICAL_CUSTOM_NAV_CATEGORIES: ReadonlyArray<{
  slug: string
  name: string
}> = [
  { slug: 'pendant', name: 'Pendant' },
  { slug: 'chain', name: 'Chain' },
  { slug: 'ring', name: 'Ring' },
  { slug: 'bracelet', name: 'Bracelet' },
  { slug: 'earrings', name: 'Earrings' },
  { slug: 'grillz', name: 'Grillz' },
  { slug: 'watch', name: 'Watch' },
  { slug: 'glasses', name: 'Glasses' },
]

export const CANONICAL_CUSTOM_NAV_CHILDREN: NavSubItem[] =
  CANONICAL_CUSTOM_NAV_CATEGORIES.map((cat) => ({
    name: cat.name,
    slug: cat.slug,
    href: `/full-custom?type=${encodeURIComponent(cat.slug)}`,
    children: [],
  }))

export const DEFAULT_NAV_MENU: NavMenuItem[] = [
  {
    key: 'full-custom',
    name: 'Custom',
    href: '/product-category/high-custom',
    children: CANONICAL_CUSTOM_NAV_CHILDREN,
  },
  {
    key: 'ready-to-ship',
    name: 'Ready To Ship',
    href: '/product-category/ready-to-ship',
    children: [],
  },
  {
    key: 'woman',
    name: 'Woman',
    href: '/shop?tag=woman',
    hideShopAll: true,
    children: [],
  },
]

const DIRTY_NAV_NAME_PATTERN =
  /\b(?:signature\s+designs?|semi[-\s]?custom|fullsemi)\b/i

function isDirtyNavName(rawName: string): boolean {
  const clean = rawName.trim()
  if (!clean) return true
  return DIRTY_NAV_NAME_PATTERN.test(clean)
}

function cleanNavDisplayName(rawName: string): string {
  return rawName
    .replace(/\s*\(?\s*personalized\s*\)?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isDirtyNavHref(href: string): boolean {
  const lower = href.trim().toLowerCase()
  return (
    lower.includes('/semi-custom') ||
    lower.includes('/fullsemi') ||
    lower.includes('-personalized') ||
    /[?&](?:category|type|subtype)=(?:semi-custom|fullsemi|big-pointer|[^&]*-personalized)(?:&|$)/i.test(
      lower
    )
  )
}

function isDirtyNavEntry(entry: {
  slug?: string
  name?: string
  href?: string
}): boolean {
  if (entry.slug && isLegacyRetiredCategoryHandle(entry.slug)) return true
  if (entry.name && isDirtyNavName(entry.name)) return true
  if (entry.href && isDirtyNavHref(entry.href)) return true
  return false
}

const CANONICAL_CUSTOM_NAME_BY_SLUG = new Map(
  CANONICAL_CUSTOM_NAV_CATEGORIES.map((c) => [c.slug, c.name])
)
const CANONICAL_CUSTOM_ORDER_BY_SLUG = new Map(
  CANONICAL_CUSTOM_NAV_CATEGORIES.map((c, idx) => [c.slug, idx])
)

function sanitizeCustomChildrenList(rawChildren: NavSubItem[]): NavSubItem[] {
  const childMap = new Map<
    string,
    {
      name: string
      slug: string
      href: string
      grandChildrenMap: Map<string, { name: string; slug: string; href: string }>
    }
  >()

  const ensureChild = (slug: string, fallbackName: string) => {
    let entry = childMap.get(slug)
    if (!entry) {
      entry = {
        name: CANONICAL_CUSTOM_NAME_BY_SLUG.get(slug) ?? fallbackName,
        slug,
        href: `/full-custom?type=${encodeURIComponent(slug)}`,
        grandChildrenMap: new Map(),
      }
      childMap.set(slug, entry)
    }
    return entry
  }

  for (const child of rawChildren) {
    const rawSlug = (child.slug ?? '').trim().toLowerCase()
    const rawName = (child.name ?? '').trim()
    if (!rawSlug || isDirtyNavName(rawName)) continue

    const mappedPath =
      lookupLegacyCustomCategoryPath(rawSlug) ??
      resolveStaticCanonicalCustomSegments(rawSlug)

    let topSlug: string | null = null
    let leafSlug: string | null = null

    if (mappedPath && mappedPath.length >= 2) {
      topSlug = mappedPath[1]
      if (mappedPath.length >= 3) {
        leafSlug = mappedPath[mappedPath.length - 1]
      }
    } else if (
      !isLegacyRetiredCategoryHandle(rawSlug) &&
      CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS.has(rawSlug)
    ) {
      topSlug = rawSlug
    }

    if (!topSlug || topSlug === 'high-custom' || !CANONICAL_CUSTOM_NAME_BY_SLUG.has(topSlug)) {
      continue
    }

    const entry = ensureChild(topSlug, cleanNavDisplayName(rawName) || topSlug)

    if (leafSlug && leafSlug !== topSlug) {
      const leafLabel = cleanNavDisplayName(rawName) || leafSlug
      if (!isDirtyNavName(leafLabel) && !entry.grandChildrenMap.has(leafSlug)) {
        entry.grandChildrenMap.set(leafSlug, {
          name: leafLabel,
          slug: leafSlug,
          href: `/full-custom?type=${encodeURIComponent(topSlug)}&subtype=${encodeURIComponent(leafSlug)}`,
        })
      }
    }

    for (const gc of child.children ?? []) {
      const gcRawSlug = (gc.slug ?? '').trim().toLowerCase()
      const gcRawName = (gc.name ?? '').trim()
      if (!gcRawSlug || !gcRawName || isDirtyNavName(gcRawName)) continue
      const gcMapped = lookupLegacyCustomCategoryPath(gcRawSlug)
      let gcSlug: string | null = null
      if (gcMapped && gcMapped.length >= 3 && gcMapped[1] === topSlug) {
        gcSlug = gcMapped[gcMapped.length - 1]
      } else if (!isLegacyRetiredCategoryHandle(gcRawSlug)) {
        gcSlug = gcRawSlug
      }
      if (!gcSlug || gcSlug === topSlug || gcSlug === 'high-custom') continue
      const gcLabel = cleanNavDisplayName(gcRawName)
      if (!gcLabel || isDirtyNavName(gcLabel)) continue
      if (!entry.grandChildrenMap.has(gcSlug)) {
        entry.grandChildrenMap.set(gcSlug, {
          name: gcLabel,
          slug: gcSlug,
          href: `/full-custom?type=${encodeURIComponent(topSlug)}&subtype=${encodeURIComponent(gcSlug)}`,
        })
      }
    }
  }

  for (const cat of CANONICAL_CUSTOM_NAV_CATEGORIES) {
    ensureChild(cat.slug, cat.name)
  }

  return Array.from(childMap.values())
    .sort((a, b) => {
      const ia = CANONICAL_CUSTOM_ORDER_BY_SLUG.get(a.slug) ?? 999
      const ib = CANONICAL_CUSTOM_ORDER_BY_SLUG.get(b.slug) ?? 999
      if (ia !== ib) return ia - ib
      return a.name.localeCompare(b.name)
    })
    .map((entry) => ({
      name: entry.name,
      slug: entry.slug,
      href: entry.href,
      children: Array.from(entry.grandChildrenMap.values()),
    }))
}

export function isHiddenReadyToShipGroup(slug: string, name: string): boolean {
  return /^(ready-to-ship-113|group-product)$/i.test(slug.trim()) || /^group[\s_-]+product$/i.test(name.trim())
}

function sanitizeReadyToShipChildrenList(rawChildren: NavSubItem[]): NavSubItem[] {
  const out: NavSubItem[] = []
  const seenSlugs = new Set<string>()
  for (const child of rawChildren) {
    const slug = (child.slug ?? '').trim().toLowerCase()
    const name = (child.name ?? '').trim()
    if (!slug || !name || seenSlugs.has(slug)) continue
    if (isHiddenReadyToShipGroup(slug, name)) continue
    if (isDirtyNavEntry({ slug, name, href: child.href })) continue
    seenSlugs.add(slug)

    const cleanGrandChildren: NavSubItem['children'] = []
    const seenGc = new Set<string>()
    for (const gc of child.children ?? []) {
      const gcSlug = (gc.slug ?? '').trim().toLowerCase()
      const gcName = (gc.name ?? '').trim()
      if (!gcSlug || !gcName || seenGc.has(gcSlug)) continue
      if (isDirtyNavEntry({ slug: gcSlug, name: gcName, href: gc.href })) continue
      seenGc.add(gcSlug)
      cleanGrandChildren.push({
        name: gcName,
        slug: gcSlug,
        href: `/ready-to-ship?type=${encodeURIComponent(slug)}&subtype=${encodeURIComponent(gcSlug)}`,
      })
    }

    out.push({
      name,
      slug,
      href: `/ready-to-ship?type=${encodeURIComponent(slug)}`,
      children: cleanGrandChildren,
    })
  }
  return out
}

/**
 * Ensures header navigation always enforces the unified 3-item primary bar in exact order
 * (`Custom` · `Ready To Ship` · `Woman`), recursively sanitizes dirty children/labels
 * across every dropdown (including `Ready To Ship`), and never leaks retired
 * `Signature Designs` / `semi-custom` / `fullsemi` / `*-personalized` entries.
 */
export function sanitizeNavMenuItems(items?: NavMenuItem[]): NavMenuItem[] {
  if (!items || items.length === 0) {
    return DEFAULT_NAV_MENU
  }

  let customChildren: NavSubItem[] = []
  let readyToShipChildren: NavSubItem[] = []
  let womanItem: NavMenuItem | null = null

  for (const item of items) {
    const key = (item.key ?? '').trim().toLowerCase()
    const name = (item.name ?? '').trim()
    const href = (item.href ?? '').trim().toLowerCase()

    if (
      key === 'semi-custom' ||
      key === 'fullsemi' ||
      isDirtyNavName(name) ||
      href.startsWith('/semi-custom') ||
      href.includes('/fullsemi')
    ) {
      continue
    }

    if (key === 'full-custom' || key === 'high-custom') {
      customChildren = [...customChildren, ...(item.children ?? [])]
      continue
    }

    if (key === 'ready-to-ship') {
      readyToShipChildren = [...readyToShipChildren, ...(item.children ?? [])]
      continue
    }

    if (key === 'woman') {
      womanItem = {
        key: 'woman',
        name: 'Woman',
        href: '/shop?tag=woman',
        hideShopAll: true,
        children: [],
      }
    }
  }

  return [
    {
      key: 'full-custom',
      name: 'Custom',
      href: '/product-category/high-custom',
      children: sanitizeCustomChildrenList(customChildren),
    },
    {
      key: 'ready-to-ship',
      name: 'Ready To Ship',
      href: '/product-category/ready-to-ship',
      children: sanitizeReadyToShipChildrenList(readyToShipChildren),
    },
    womanItem ?? {
      key: 'woman',
      name: 'Woman',
      href: '/shop?tag=woman',
      hideShopAll: true,
      children: [],
    },
  ]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asNonEmptyString(value: unknown, maxLen = 400): string | null {
  if (typeof value !== 'string') return null
  const trimmed = decodeHtmlEntities(value.trim())
  if (!trimmed) return null
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function parseNonNegativeDecimalString(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    return value.toFixed(2)
  }
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) return null
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num < 0) return null
  return num.toFixed(2)
}

function parsePositiveDecimalString(value: unknown): string | null {
  const parsed = parseNonNegativeDecimalString(value)
  if (parsed === null) return null
  return Number(parsed) > 0 ? parsed : null
}

function parseVideoDimension(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 8192 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const parsed = Number.parseInt(trimmed, 10)
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 8192 ? parsed : null
  }
  return null
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function parseSeckillEndTs(
  rec: Record<string, unknown>,
  seckillRec: Record<string, unknown> | null,
  saleRec: Record<string, unknown> | null
): number | null {
  if (typeof saleRec?.ends_at === 'string' && saleRec.ends_at.trim()) {
    const parsed = Date.parse(saleRec.ends_at.trim())
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed / 1000)
    }
  }
  if (typeof rec.seckill_end_text === 'string' && rec.seckill_end_text.trim()) {
    const parsed = Date.parse(rec.seckill_end_text.trim().replace(' ', 'T'))
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed / 1000)
    }
  }
  return (
    parsePositiveInt(rec.seckill_end_ts) ??
    parsePositiveInt(seckillRec?.end_ts) ??
    parsePositiveInt(saleRec?.end_ts)
  )
}

function extractHandleFromUrl(urlValue: unknown): string | null {
  if (typeof urlValue !== 'string') return null
  const match = /\/product\/([^/?#]+)\/?/i.exec(urlValue.trim())
  if (!match?.[1]) return null
  const slug = match[1].trim()
  return /^[A-Za-z0-9._-]{1,160}$/.test(slug) ? slug : null
}

function extractPrimaryTag(tagsRaw: unknown): ProductTagBadge | null {
  if (!Array.isArray(tagsRaw) || tagsRaw.length === 0) return null
  const first = asRecord(tagsRaw[0])
  if (!first) return null
  const name = asNonEmptyString(first.name, 60)
  const type = typeof first.type === 'number' ? first.type : Number(first.type)
  if (!name || !Number.isFinite(type)) return null
  if (type === 0 || type === 1) {
    return { name, type }
  }
  return null
}

function extractProductBadge(
  tagsRaw: unknown,
  options: {
    isFlashSale?: boolean
    isFreshDrop?: boolean
    isReadyToShip?: boolean
    sale?: CatalogProductSale | null
    discountPercent: number | null
  }
): string | null {
  if (options.sale?.active && options.sale.label) {
    return options.sale.label
  }
  if (options.isFlashSale) {
    if (options.discountPercent && options.discountPercent >= 5) {
      return `Flash -${options.discountPercent}%`
    }
    return options.sale?.isLive ? 'Live Offer' : 'Flash Drop'
  }
  if (options.discountPercent && options.discountPercent >= 5) {
    return `Save ${options.discountPercent}%`
  }
  if (options.isReadyToShip) {
    return 'Ready to Ship'
  }
  if (Array.isArray(tagsRaw)) {
    for (const item of tagsRaw) {
      const rec = asRecord(item)
      const name = asNonEmptyString(rec?.name, 40)
      const slug = typeof rec?.slug === 'string' ? rec.slug.trim().toLowerCase() : ''
      if (!name) continue
      if (slug === 'best-sellers' || /best\s*seller/i.test(name)) {
        return 'Best Seller'
      }
      if (slug === '8xx-set' || /free chain/i.test(name)) {
        return 'Free Chain Deal'
      }
      if (slug === 'new-arrival-2026' || /new arrival/i.test(name)) {
        return 'New Arrival'
      }
    }
  }
  if (options.isFreshDrop) return 'New Arrival'
  return null
}

/**
 * Projects a Step 2A `/store/catalog/products` item (or legacy product payload) into a
 * strictly typed, safe public ProductCard DTO with validated CDN imagery and normalized pricing.
 */
export function projectProductCard(
  raw: unknown,
  options: { isFlashSale?: boolean; isFreshDrop?: boolean } = {}
): CatalogProductCard | null {
  const rec = asRecord(raw)
  if (!rec) return null

  const title = asNonEmptyString(rec.title ?? rec.name, 180)
  if (!title) return null

  const subtitle = asNonEmptyString(rec.subtitle, 160)

  const rawHandle =
    typeof rec.handle === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(rec.handle.trim())
      ? rec.handle.trim()
      : extractHandleFromUrl(rec.url)

  const idSource = rec.medusa_id ?? rec.id ?? rawHandle
  const id = idSource !== undefined && idSource !== null ? String(idSource).trim() : ''
  if (!id) return null

  const handle = rawHandle ?? id
  const href = rawHandle
    ? `/product/${encodeURIComponent(rawHandle)}`
    : toSafeInternalHref(rec.url, '/shop')

  // Primary & secondary studio images strictly validated against ALLOWED_MEDIA_HOSTS
  const candidateImages: string[] = []
  const pushUniqueImage = (candidate: unknown) => {
    const safe = toSafeImageUrl(candidate)
    if (safe && !candidateImages.includes(safe)) {
      candidateImages.push(safe)
    }
  }

  pushUniqueImage(rec.thumbnail)
  pushUniqueImage(rec.image)

  const explicitHover = toSafeImageUrl(rec.hover_image)
  if (explicitHover && !candidateImages.includes(explicitHover)) {
    candidateImages.push(explicitHover)
  }

  if (Array.isArray(rec.gallery_images)) {
    for (const item of rec.gallery_images) {
      if (typeof item === 'string') {
        pushUniqueImage(item)
      } else {
        const media = asRecord(item)
        if (!media) continue
        if (media.type === undefined || media.type === 'image') {
          pushUniqueImage(media.url)
        }
      }
    }
  }

  if (Array.isArray(rec.images)) {
    for (const item of rec.images) {
      const media = asRecord(item)
      pushUniqueImage(media?.url ?? item)
    }
  }

  const image = candidateImages[0] ?? null
  const hoverImage =
    explicitHover && explicitHover !== image
      ? explicitHover
      : candidateImages.find((img) => img !== image) ?? null
  const coverVideoUrl = toSafeCoverVideoUrl(rec.cover_video_url)
  let coverVideoWidth: number | null = null
  let coverVideoHeight: number | null = null
  if (coverVideoUrl) {
    const parsedCoverWidth = parseVideoDimension(rec.cover_video_width)
    const parsedCoverHeight = parseVideoDimension(rec.cover_video_height)
    if (parsedCoverWidth !== null && parsedCoverHeight !== null) {
      coverVideoWidth = parsedCoverWidth
      coverVideoHeight = parsedCoverHeight
    }
  }
  let imageWidth: number | null = null
  let imageHeight: number | null = null
  if (image) {
    const parsedImageWidth = parseVideoDimension(rec.image_width)
    const parsedImageHeight = parseVideoDimension(rec.image_height)
    if (parsedImageWidth !== null && parsedImageHeight !== null) {
      imageWidth = parsedImageWidth
      imageHeight = parsedImageHeight
    }
  }
  const videoUrl = toSafeVideoUrl(rec.video_url) ?? toSafeVideoUrl(rec.video)
  let videoWidth: number | null = null
  let videoHeight: number | null = null
  if (videoUrl) {
    const parsedWidth = parseVideoDimension(rec.video_width)
    const parsedHeight = parseVideoDimension(rec.video_height)
    if (parsedWidth !== null && parsedHeight !== null) {
      videoWidth = parsedWidth
      videoHeight = parsedHeight
    } else {
      const parsedDetailWidth = parseVideoDimension(rec.detail_video_width)
      const parsedDetailHeight = parseVideoDimension(rec.detail_video_height)
      if (parsedDetailWidth !== null && parsedDetailHeight !== null) {
        videoWidth = parsedDetailWidth
        videoHeight = parsedDetailHeight
      }
    }
  }

  // Pricing projection (Step 2A `from_price`/`compare_at_price`/`requires_quote` + legacy fallback)
  const isStep2aPayload =
    'from_price' in rec || 'requires_quote' in rec || 'hover_image' in rec
  const seckillRec = asRecord(rec.seckill)
  const saleRec = asRecord(rec.sale)
  const sale: CatalogProductSale | null =
    saleRec && saleRec.active === true
      ? {
          active: true,
          label: asNonEmptyString(saleRec.label, 48),
          endsAt:
            typeof saleRec.ends_at === 'string' &&
            Number.isFinite(Date.parse(saleRec.ends_at.trim()))
              ? saleRec.ends_at.trim()
              : null,
          remaining: parsePositiveInt(saleRec.remaining),
          isLive: Boolean(saleRec.is_live),
        }
      : null

  const isFlashSale = Boolean(
    options.isFlashSale ||
      rec.seckill_enabled === true ||
      seckillRec?.active === 1 ||
      sale?.active === true
  )

  const parsedFromPrice = parseNonNegativeDecimalString(rec.from_price)
  const rawEffectivePrice = isStep2aPayload
    ? parsedFromPrice
    : parsedFromPrice ??
      (isFlashSale ? parsePositiveDecimalString(rec.seckill_price ?? seckillRec?.price) : null) ??
      parsePositiveDecimalString(rec.price)

  const requiresQuote =
    typeof rec.requires_quote === 'boolean'
      ? rec.requires_quote
      : rawEffectivePrice === null
  // Contract parity (`packages/contracts/src/storefront.ts:280`): fail closed if
  // `requires_quote: false` conflicts with `custom_pricing.pricing_mode === 'custom_quote'`.
  if (hasConflictingCustomQuotePricing(requiresQuote, rec.custom_pricing)) {
    return null
  }
  const customPricing = requiresQuote
    ? parseStoreCustomProductPricing(rec.custom_pricing)
    : null
  const effectivePrice = requiresQuote ? null : rawEffectivePrice

  const rawCompareAt =
    parsePositiveDecimalString(rec.compare_at_price) ??
    parsePositiveDecimalString(rec.compare_at) ??
    parsePositiveDecimalString(rec.regular_price)

  let compareAtPrice: string | null = null
  let discountPercent: number | null = null

  if (effectivePrice !== null && rawCompareAt) {
    const effNum = Number(effectivePrice)
    const cmpNum = Number(rawCompareAt)
    if (Number.isFinite(effNum) && Number.isFinite(cmpNum) && cmpNum > effNum + 0.005) {
      compareAtPrice = rawCompareAt
      const pct = Math.round(((cmpNum - effNum) / cmpNum) * 100)
      if (pct >= 1 && pct <= 95) {
        discountPercent = pct
      }
    }
  }

  const currencyCode =
    typeof rec.currency_code === 'string' && /^[a-z]{3}$/i.test(rec.currency_code.trim())
      ? rec.currency_code.trim().toUpperCase()
      : 'USD'

  const flashEndTs = parseSeckillEndTs(rec, seckillRec, saleRec)

  const flashRemaining =
    parsePositiveInt(rec.seckill_total) ??
    parsePositiveInt(seckillRec?.total) ??
    sale?.remaining ??
    null

  const flashSold =
    parsePositiveInt(rec.seckill_sold) ??
    parsePositiveInt(seckillRec?.sold)

  const isReadyToShip = Boolean(rec.is_ready_to_ship)
  const inStock = typeof rec.in_stock === 'boolean' ? rec.in_stock : true

  const ratingAvgRaw =
    typeof rec.rating_avg === 'number' ? rec.rating_avg : Number(rec.rating_avg)
  const ratingAvg =
    rec.rating_avg !== null &&
    rec.rating_avg !== undefined &&
    Number.isFinite(ratingAvgRaw) &&
    ratingAvgRaw >= 1 &&
    ratingAvgRaw <= 5
      ? Math.round(ratingAvgRaw * 10) / 10
      : null
  const reviewCount = parsePositiveInt(rec.review_count) ?? 0
  const favoritesCount = normalizeFavoritesCount(rec.favorites_count)

  const badge = extractProductBadge(rec.tags, {
    isFlashSale,
    isFreshDrop: options.isFreshDrop,
    isReadyToShip,
    sale,
    discountPercent,
  })
  const primaryTag = extractPrimaryTag(rec.tags)

  return {
    id,
    handle,
    title,
    subtitle,
    href,
    image,
    ...(imageWidth !== null && imageHeight !== null
      ? { image_width: imageWidth, image_height: imageHeight }
      : {}),
    hoverImage,
    cover_video_url: coverVideoUrl,
    ...(coverVideoWidth !== null && coverVideoHeight !== null
      ? { cover_video_width: coverVideoWidth, cover_video_height: coverVideoHeight }
      : {}),
    video: videoUrl,
    video_url: videoUrl,
    video_width: videoWidth,
    video_height: videoHeight,
    ...(videoWidth !== null && videoHeight !== null
      ? { detail_video_width: videoWidth, detail_video_height: videoHeight }
      : {}),
    price: effectivePrice,
    compareAtPrice,
    currencyCode,
    hasFromPrefix:
      typeof rec.has_price_range === 'boolean'
        ? rec.has_price_range
        : Boolean(rec.is_semi),
    requiresQuote,
    customPricing,
    isReadyToShip,
    inStock,
    discountPercent,
    badge,
    primaryTag,
    sale,
    ratingAvg,
    reviewCount,
    favoritesCount,
    isFlashSale,
    flashEndTs,
    flashRemaining,
    flashSold,
    isSemiCustom: Boolean(rec.is_semi),
    ...(typeof rec.sales_channel_id === 'string' && rec.sales_channel_id.trim()
      ? { salesChannelId: rec.sales_channel_id.trim() }
      : {}),
    ...(typeof rec.region_id === 'string' && rec.region_id.trim()
      ? { regionId: rec.region_id.trim() }
      : {}),
  }
}

export function projectTopAnnouncements(raw: unknown): TopAnnouncement[] {
  const root = asRecord(raw)
  const payload = asRecord(root?.data) ?? root
  const list = Array.isArray(payload?.top_ads) ? payload.top_ads : []
  const items: TopAnnouncement[] = []
  for (const item of list) {
    const rec = asRecord(item)
    const text = asNonEmptyString(rec?.text ?? rec?.title, 180)
    if (text) {
      const rawHref = typeof rec?.link_url === 'string' ? rec.link_url.trim() : ''
      const safeHref = rawHref ? toSafeInternalHref(rawHref, '') : ''
      items.push({ text, href: safeHref || null })
    }
  }
  return items
}

export function projectTopAnnouncement(raw: unknown): TopAnnouncement {
  const items = projectTopAnnouncements(raw)
  return (
    items[0] ?? {
      text: DEFAULT_TOP_ANNOUNCEMENT,
      href: DEFAULT_TOP_ANNOUNCEMENT_HREF,
    }
  )
}

/**
 * Projects `/store/legacy?action=category_tree_all` into the unified 3-item header
 * navigation hierarchy (`Custom`, `Ready To Ship`, `Woman`).
 * Merges retired `semi-custom` / `fullsemi` / `*-personalized` / `others-pendant`
 * into the canonical `Custom` dropdown (`Pendant`, `Chain`, `Ring`, `Bracelet`,
 * `Earrings`, `Grillz`, `Watch`, `Glasses`) and never emits `Signature Designs`.
 */
export function projectNavCategoryTree(raw: unknown): NavMenuItem[] {
  const list = Array.isArray(raw) ? raw : []
  const allowed = new Set([
    'full-custom',
    'high-custom',
    'semi-custom',
    'fullsemi',
    'ready-to-ship',
  ])
  const alias: Record<string, 'full-custom' | 'ready-to-ship'> = {
    'high-custom': 'full-custom',
    'full-custom': 'full-custom',
    'semi-custom': 'full-custom',
    fullsemi: 'full-custom',
    'ready-to-ship': 'ready-to-ship',
  }

  const norm = (value: unknown) =>
    String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')

  const resolveKey = (rec: Record<string, unknown>): string => {
    const s1 = norm(rec.slug)
    const s2 = norm(rec.name)
    const u = String(rec.url ?? '').toLowerCase()
    if (allowed.has(s1)) return s1
    if (allowed.has(s2)) return s2
    if (u.includes('/high-custom')) return 'high-custom'
    if (u.includes('/full-custom')) return 'full-custom'
    if (u.includes('/semi-custom')) return 'semi-custom'
    if (u.includes('/fullsemi')) return 'fullsemi'
    if (u.includes('/ready-to-ship')) return 'ready-to-ship'
    return ''
  }

  const canonicalNameBySlug = new Map(
    CANONICAL_CUSTOM_NAV_CATEGORIES.map((c) => [c.slug, c.name])
  )
  const canonicalOrder = new Map(
    CANONICAL_CUSTOM_NAV_CATEGORIES.map((c, idx) => [c.slug, idx])
  )

  const customChildMap = new Map<
    string,
    {
      name: string
      slug: string
      href: string
      grandChildrenMap: Map<string, { name: string; slug: string; href: string }>
    }
  >()
  let readyToShipChildren: NavSubItem[] = []
  let matchedAnyRoot = false

  const mergeCustomChild = (
    rawSlug: string,
    rawName: string,
    grandChildrenRaw: unknown[]
  ) => {
    const cleanRawSlug = rawSlug.trim().toLowerCase()
    if (!cleanRawSlug || isDirtyNavName(rawName)) return

    const mappedPath =
      lookupLegacyCustomCategoryPath(cleanRawSlug) ??
      resolveStaticCanonicalCustomSegments(cleanRawSlug)

    let topSlug: string | null = null
    let leafSlug: string | null = null
    if (mappedPath && mappedPath.length >= 2) {
      topSlug = mappedPath[1]
      if (mappedPath.length >= 3) {
        leafSlug = mappedPath[mappedPath.length - 1]
      }
    } else if (
      !isLegacyRetiredCategoryHandle(cleanRawSlug) &&
      CANONICAL_CUSTOM_TOP_CATEGORY_SLUGS.has(cleanRawSlug)
    ) {
      topSlug = cleanRawSlug
    }

    if (!topSlug || topSlug === 'high-custom' || !canonicalNameBySlug.has(topSlug)) {
      return
    }

    const displayName = canonicalNameBySlug.get(topSlug) ?? cleanNavDisplayName(rawName)
    let entry = customChildMap.get(topSlug)
    if (!entry) {
      entry = {
        name: displayName,
        slug: topSlug,
        href: `/full-custom?type=${encodeURIComponent(topSlug)}`,
        grandChildrenMap: new Map(),
      }
      customChildMap.set(topSlug, entry)
    }

    if (leafSlug && leafSlug !== topSlug) {
      const leafLabel = cleanNavDisplayName(rawName) || leafSlug
      if (!isDirtyNavName(leafLabel) && !entry.grandChildrenMap.has(leafSlug)) {
        entry.grandChildrenMap.set(leafSlug, {
          name: leafLabel,
          slug: leafSlug,
          href: `/full-custom?type=${encodeURIComponent(topSlug)}&subtype=${encodeURIComponent(leafSlug)}`,
        })
      }
    }

    for (const gcItem of grandChildrenRaw.slice(0, 15)) {
      const gc = asRecord(gcItem)
      if (!gc) continue
      const gcRawName = asNonEmptyString(gc.name, 60)
      const gcRawSlug = typeof gc.slug === 'string' ? gc.slug.trim().toLowerCase() : ''
      if (!gcRawName || !gcRawSlug || isDirtyNavName(gcRawName)) continue
      const gcMapped = lookupLegacyCustomCategoryPath(gcRawSlug)
      let gcSlug: string | null = null
      if (gcMapped && gcMapped.length >= 3 && gcMapped[1] === topSlug) {
        gcSlug = gcMapped[gcMapped.length - 1]
      } else if (!isLegacyRetiredCategoryHandle(gcRawSlug)) {
        gcSlug = gcRawSlug
      }
      if (!gcSlug || gcSlug === topSlug || gcSlug === 'high-custom') continue
      const gcLabel = cleanNavDisplayName(gcRawName)
      if (!gcLabel || isDirtyNavName(gcLabel)) continue
      if (!entry.grandChildrenMap.has(gcSlug)) {
        entry.grandChildrenMap.set(gcSlug, {
          name: gcLabel,
          slug: gcSlug,
          href: `/full-custom?type=${encodeURIComponent(topSlug)}&subtype=${encodeURIComponent(gcSlug)}`,
        })
      }
    }
  }

  for (const item of list) {
    const rec = asRecord(item)
    if (!rec) continue
    const kRaw = resolveKey(rec)
    const key = alias[kRaw]
    if (!key) continue
    matchedAnyRoot = true

    const childrenRaw = Array.isArray(rec.children) ? rec.children : []

    if (key === 'full-custom') {
      if (kRaw === 'fullsemi') {
        mergeCustomChild('ring', 'Ring', childrenRaw)
        continue
      }
      for (const childItem of childrenRaw.slice(0, 24)) {
        const ch = asRecord(childItem)
        if (!ch) continue
        const chName = asNonEmptyString(ch.name, 60)
        const chSlug = typeof ch.slug === 'string' ? ch.slug.trim() : ''
        if (!chName || !chSlug) continue
        const grandChildrenRaw = Array.isArray(ch.children) ? ch.children : []
        mergeCustomChild(chSlug, chName, grandChildrenRaw)
      }
      continue
    }

    if (key === 'ready-to-ship' && readyToShipChildren.length === 0) {
      const parsedChildren: NavSubItem[] = []
      for (const childItem of childrenRaw.slice(0, 12)) {
        const ch = asRecord(childItem)
        if (!ch) continue
        const chName = asNonEmptyString(ch.name, 60)
        const chSlug = typeof ch.slug === 'string' ? ch.slug.trim() : ''
        const chUrl = typeof ch.url === 'string' ? ch.url.trim() : ''
        if (!chName || !chSlug) continue
        if (isDirtyNavEntry({ slug: chSlug, name: chName, href: chUrl })) continue

        const chHref = `/ready-to-ship?type=${encodeURIComponent(chSlug)}`
        const grandChildrenRaw = Array.isArray(ch.children) ? ch.children : []
        const grandChildren: NavSubItem['children'] = []

        for (const gcItem of grandChildrenRaw.slice(0, 15)) {
          const gc = asRecord(gcItem)
          if (!gc) continue
          const gcName = asNonEmptyString(gc.name, 60)
          const gcSlug = typeof gc.slug === 'string' ? gc.slug.trim() : ''
          const gcUrl = typeof gc.url === 'string' ? gc.url.trim() : ''
          if (!gcName || !gcSlug) continue
          if (isDirtyNavEntry({ slug: gcSlug, name: gcName, href: gcUrl })) continue
          grandChildren.push({
            name: gcName,
            slug: gcSlug,
            href: `/ready-to-ship?type=${encodeURIComponent(chSlug)}&subtype=${encodeURIComponent(gcSlug)}`,
          })
        }

        parsedChildren.push({
          name: chName,
          slug: chSlug,
          href: chHref,
          children: grandChildren,
        })
      }
      readyToShipChildren = sanitizeReadyToShipChildrenList(parsedChildren)
    }
  }

  if (!matchedAnyRoot) {
    return DEFAULT_NAV_MENU
  }

  // Ensure all 8 canonical custom categories are available in the Custom dropdown
  for (const cat of CANONICAL_CUSTOM_NAV_CATEGORIES) {
    if (!customChildMap.has(cat.slug)) {
      customChildMap.set(cat.slug, {
        name: cat.name,
        slug: cat.slug,
        href: `/full-custom?type=${encodeURIComponent(cat.slug)}`,
        grandChildrenMap: new Map(),
      })
    }
  }

  const customChildren: NavSubItem[] = Array.from(customChildMap.values())
    .sort((a, b) => {
      const ia = canonicalOrder.get(a.slug) ?? 999
      const ib = canonicalOrder.get(b.slug) ?? 999
      if (ia !== ib) return ia - ib
      return a.name.localeCompare(b.name)
    })
    .map((entry) => ({
      name: entry.name,
      slug: entry.slug,
      href: entry.href,
      children: Array.from(entry.grandChildrenMap.values()),
    }))

  return [
    {
      key: 'full-custom',
      name: 'Custom',
      href: '/product-category/high-custom',
      children: customChildren,
    },
    {
      key: 'ready-to-ship',
      name: 'Ready To Ship',
      href: '/product-category/ready-to-ship',
      children: readyToShipChildren,
    },
    {
      key: 'woman',
      name: 'Woman',
      href: '/shop?tag=woman',
      hideShopAll: true,
      children: [],
    },
  ]
}

const HERO_LOCAL_IMAGE_PATH_RE = /^\/images\/[A-Za-z0-9._/-]+$/
const HERO_VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i

/**
 * Validates a hero banner image URL: allows trusted CDN HTTPS URLs (`toSafeImageUrl`)
 * as well as strict bundled site-relative `/images/...` paths (no traversal, query, or video).
 */
export function toSafeHeroImageUrl(raw: unknown): string | null {
  const cdnUrl = toSafeImageUrl(raw)
  if (cdnUrl) return cdnUrl
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    !HERO_LOCAL_IMAGE_PATH_RE.test(trimmed) ||
    HERO_VIDEO_EXT_RE.test(trimmed)
  ) {
    return null
  }
  return trimmed
}

function resolveHeroSlideClickAction(
  rawAction: unknown,
  rawLinkUrl: unknown
): HeroSlideClickAction {
  if (rawAction === 'link' || rawAction === 'contact_menu' || rawAction === 'none') {
    return rawAction
  }
  if (typeof rawLinkUrl === 'string' && rawLinkUrl.trim()) {
    return isOpenFloatingContactHref(rawLinkUrl) ? 'contact_menu' : 'link'
  }
  return 'none'
}

/**
 * Projects raw homepage hero banner slide rows into safe storefront `HeroSlide` DTOs:
 * - Preserves backend-issued stable `id`.
 * - Never injects default headline/subtitle/CTA text onto image-only slides.
 * - Never forces `/shop` onto `click_action === "none"` or empty-link slides.
 */
export function projectHeroSlides(slidesRaw: unknown): HeroSlide[] {
  const list = Array.isArray(slidesRaw) ? slidesRaw : []
  const slides: HeroSlide[] = []
  list.forEach((item, index) => {
    const rec = asRecord(item)
    if (!rec) return
    const desktopImage =
      toSafeHeroImageUrl(rec.pc_image_url) ?? toSafeHeroImageUrl(rec.image_url)
    const mobileImage =
      toSafeHeroImageUrl(rec.mobile_image_url) ?? desktopImage
    const genericVideo = toSafeVideoUrl(rec.video_url)
    const desktopVideo = toSafeVideoUrl(rec.pc_video_url) ?? genericVideo
    const mobileVideo = toSafeVideoUrl(rec.mobile_video_url) ?? genericVideo

    if (!desktopImage && !mobileImage && !desktopVideo) return

    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `slide-${index + 1}`

    const rawLink = typeof rec.link_url === 'string' ? rec.link_url.trim() : ''
    let clickAction = resolveHeroSlideClickAction(rec.click_action, rawLink)
    let href = ''
    if (clickAction === 'contact_menu') {
      href = isOpenFloatingContactHref(rawLink)
        ? toSafeInternalHref(rawLink, '/contact#open-contact')
        : '/contact#open-contact'
    } else if (clickAction === 'link') {
      href = toSafeInternalHref(rawLink, '')
      if (!href) {
        clickAction = 'none'
      }
    }

    const startsAt =
      typeof rec.starts_at === 'string' && Number.isFinite(Date.parse(rec.starts_at))
        ? rec.starts_at
        : null
    const endsAt =
      typeof rec.ends_at === 'string' && Number.isFinite(Date.parse(rec.ends_at))
        ? rec.ends_at
        : null

    const alt = asNonEmptyString(rec.alt, 180)
    slides.push({
      id,
      desktopImage,
      mobileImage,
      desktopVideo,
      mobileVideo,
      clickAction,
      href,
      ...(alt ? { alt } : {}),
      ...(rec.show_during_live_sale === true ? { showDuringLiveSale: true } : {}),
      startsAt,
      endsAt,
      eyebrow: asNonEmptyString(rec.eyebrow, 80) ?? '',
      title: asNonEmptyString(rec.title, 140) ?? '',
      subtitle: asNonEmptyString(rec.subtitle, 260) ?? '',
      ctaLabel: asNonEmptyString(rec.cta_label, 40) ?? '',
    })
  })
  return slides
}

export function projectHomepageBanners(raw: unknown): HomepageBannersPayload {
  const rec = asRecord(raw)
  const serverNow =
    typeof rec?.server_now === 'string' && Number.isFinite(Date.parse(rec.server_now))
      ? rec.server_now
      : new Date().toISOString()
  const nextChangeAt =
    typeof rec?.next_change_at === 'string' &&
    Number.isFinite(Date.parse(rec.next_change_at))
      ? rec.next_change_at
      : null
  const isLiveSale = rec?.is_live_sale === true
  return {
    slides: projectHeroSlides(rec?.slides),
    serverNow,
    nextChangeAt,
    isLiveSale,
  }
}

// The migrated homepage still references these three older clips. Match the asset
// rather than its position so subsequent CMS edits and reordering remain effective.
const MIGRATED_SHOWCASE_VIDEOS = new Map([
  ['/c365/2025/10/h265/thm/CD25MAY457%E8%A7%86%E9%A2%91.mp4', '/videos/showcase/ct26novl019744.mp4'],
  ['/c365/2025/10/h265/thm/PD-C0373%E8%A7%86%E9%A2%91.mp4', '/videos/showcase/ct26oct5256.mp4'],
  ['/c365/2025/09/h265/thm/PD-C0286%E8%A7%86%E9%A2%91.mp4', '/videos/showcase/20261218-170705.mp4'],
])

export function projectHomepageSettings(raw: unknown): {
  announcement: TopAnnouncement
  announcements: TopAnnouncement[]
  slides: HeroSlide[]
  cmsCategories: Array<{ name: string; handle: string; href: string; image: string | null }>
  categoryBanners: HomepageCategoryBanner[]
  videos: HomepageVideoItem[]
  statementVideo: HomepageStatementVideo | null
  liveAd: HomepageLiveAd | null
  collections: CuratedCollectionLink[]
  hotTags: CuratedTagLink[]
  smsRotation: PublicSmsRotationConfig | null
} {
  const root = asRecord(raw)
  const payload = asRecord(root?.data) ?? root ?? {}

  const announcements = projectTopAnnouncements(payload)
  const announcement = announcements[0] ?? {
    text: DEFAULT_TOP_ANNOUNCEMENT,
    href: DEFAULT_TOP_ANNOUNCEMENT_HREF,
  }

  const slides = projectHeroSlides(payload.slides)

  const cmsCategoriesRaw = Array.isArray(payload.categories) ? payload.categories : []
  const cmsCategories: Array<{
    name: string
    handle: string
    href: string
    image: string | null
  }> = []
  const categoryBanners: HomepageCategoryBanner[] = []

  cmsCategoriesRaw.forEach((item, index) => {
    const rec = asRecord(item)
    if (!rec) return
    const name = asNonEmptyString(rec.name, 80)
    if (!name) return
    const slug =
      typeof rec.slug === 'string' && rec.slug.trim()
        ? rec.slug.trim().toLowerCase()
        : name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const desktopImage =
      toSafeImageUrl(rec.pc_image_url) ?? toSafeImageUrl(rec.image_url)
    const mobileImage =
      toSafeImageUrl(rec.mobile_image_url) ?? desktopImage
    const genericVideo = toSafeVideoUrl(rec.video_url)
    const desktopVideo = toSafeVideoUrl(rec.pc_video_url) ?? genericVideo
    const mobileVideo = toSafeVideoUrl(rec.mobile_video_url) ?? genericVideo
    const image = desktopImage ?? mobileImage
    const href = toSafeInternalHref(
      rec.link_url ?? rec.url,
      `/product-category/${encodeURIComponent(slug)}`
    )
    cmsCategories.push({ name, handle: slug, href, image })
    if (desktopImage || mobileImage || desktopVideo || mobileVideo) {
      categoryBanners.push({
        id: String(rec.id ?? `cat-banner-${index + 1}`),
        name,
        slug,
        href,
        desktopImage,
        mobileImage,
        desktopVideo,
        mobileVideo,
      })
    }
  })

  const videosRaw = Array.isArray(payload.videos) ? payload.videos : []
  const videos: HomepageVideoItem[] = []
  videosRaw.forEach((item, index) => {
    const rec = asRecord(item)
    if (!rec) return
    const videoUrl = toSafeVideoUrl(rec.video_url)
    if (!videoUrl) return
    const clip = MIGRATED_SHOWCASE_VIDEOS.get(new URL(videoUrl).pathname)
    const title = asNonEmptyString(rec.title, 120) ?? `365D4U Showcase ${index + 1}`
    videos.push({
      id: `video-${index + 1}`,
      title,
      videoUrl: clip ?? videoUrl,
      posterUrl: clip ? null : toSafeImageUrl(rec.poster_url),
    })
  })

  const statement = asRecord(payload.statement_video)
  const statementPreviewUrl = toSafeVideoUrl(statement?.preview_url)
  const statementVideoUrl = toSafeVideoUrl(statement?.video_url)
  const statementVideo = statementPreviewUrl && statementVideoUrl
    ? { previewUrl: statementPreviewUrl, videoUrl: statementVideoUrl }
    : null

  let liveAd: HomepageLiveAd | null = null
  const liveAdRec = asRecord(payload.live_ad)
  if (liveAdRec) {
    const imageUrl = toSafeImageUrl(liveAdRec.image_url)
    const videoUrl = toSafeVideoUrl(liveAdRec.video_url)
    if (imageUrl || videoUrl) {
      liveAd = {
        imageUrl,
        videoUrl,
        href: liveAdRec.link_url
          ? toSafeInternalHref(liveAdRec.link_url, '/shop')
          : null,
      }
    }
  }

  const collectionsRaw = Array.isArray(payload.collections) ? payload.collections : []
  const collections: CuratedCollectionLink[] = []
  for (const item of collectionsRaw) {
    const rec = asRecord(item)
    const name = asNonEmptyString(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    if (!name || !slug) continue
    collections.push({
      id: String(rec?.id ?? slug),
      name,
      slug,
      href: catalogShelfHref('collection', slug),
    })
  }

  const hotTagsRaw = Array.isArray(payload.hot_tags) ? payload.hot_tags : []
  const hotTags: CuratedTagLink[] = []
  for (const item of hotTagsRaw) {
    const rec = asRecord(item)
    const name = asNonEmptyString(rec?.name, 60)
    const slug = typeof rec?.slug === 'string' ? rec.slug.trim() : ''
    if (!name || !slug) continue
    hotTags.push({
      id: String(rec?.id ?? slug),
      name: isNewArrivalTag(slug) ? 'New Arrival' : name,
      slug,
      href: catalogShelfHref('tag', slug),
      count: parsePositiveInt(rec?.count) ?? 0,
    })
  }

  const smsRotation = extractSmsRotationFromHomepageSettings(raw)

  return {
    announcement,
    announcements,
    slides,
    cmsCategories,
    categoryBanners,
    videos,
    statementVideo,
    liveAd,
    collections,
    hotTags,
    smsRotation,
  }
}

const CURATED_CATEGORY_DEFS: ReadonlyArray<{
  handle: string
  displayName: string
  subtitle: string
  matchHandles: readonly string[]
  productKeywords: readonly string[]
}> = [
  {
    handle: 'chain',
    displayName: 'Chains',
    subtitle: 'Cuban, Tennis & Iced Links',
    matchHandles: ['chain', 'chain-popular', 'chain-personalized'],
    productKeywords: ['chain', 'cuban', 'tennis', 'rope'],
  },
  {
    handle: 'pendant',
    displayName: 'Custom Pendants',
    subtitle: 'Letters, Logos & Photo Pieces',
    matchHandles: ['pendant', 'multiple-letters', 'pendant-popular'],
    productKeywords: ['pendant', 'letter', 'photo', 'cross', 'medallion'],
  },
  {
    handle: 'bracelet',
    displayName: 'Bracelets',
    subtitle: 'Clover, Tennis & Cuban Wrists',
    matchHandles: ['bracelet', 'bracelet-personalized'],
    productKeywords: ['bracelet', 'bangle', 'clover'],
  },
  {
    handle: 'ring',
    displayName: 'Rings',
    subtitle: 'Bespoke Signets & Iced Bands',
    matchHandles: ['ring', 'fullsemi'],
    productKeywords: ['ring', 'band', 'signet'],
  },
  {
    handle: 'earrings',
    displayName: 'Earrings',
    subtitle: 'VVS Studs & Iced Hoops',
    matchHandles: ['earrings'],
    productKeywords: ['earring', 'stud', 'hoop'],
  },
  {
    handle: 'grillz',
    displayName: 'Grillz & Watches',
    subtitle: 'Custom Grillz, Watches & Shades',
    matchHandles: ['grillz', 'watch', 'glasses', 'high-custom', 'ready-to-ship'],
    productKeywords: ['custom', 'iced', 'grillz', 'watch', 'glasses'],
  },
]

/**
 * Merges CMS visual category banners with native Medusa product-categories and
 * representative catalog studio photos into 4–6 clean, deduplicated category cards.
 */
export function projectCategorySpotlights(
  cmsCategories: Array<{ name: string; handle: string; href: string; image: string | null }>,
  nativeCategoriesRaw: unknown,
  catalogProducts: CatalogProductCard[]
): CategorySpotlight[] {
  const nativeRec = asRecord(nativeCategoriesRaw)
  const nativeList = Array.isArray(nativeRec?.product_categories)
    ? nativeRec.product_categories
    : Array.isArray(nativeCategoriesRaw)
      ? nativeCategoriesRaw
      : []

  const nativeByHandle = new Map<string, { id: string; name: string; handle: string }>()
  for (const item of nativeList) {
    const rec = asRecord(item)
    const handle = typeof rec?.handle === 'string' ? rec.handle.trim().toLowerCase() : ''
    const name = asNonEmptyString(rec?.name, 80)
    const id = typeof rec?.id === 'string' ? rec.id.trim() : handle
    if (handle && name && handle !== 'uncategorized' && handle !== 'default') {
      nativeByHandle.set(handle, { id, name, handle })
    }
  }

  const cmsByHandle = new Map(cmsCategories.map((c) => [c.handle.toLowerCase(), c]))
  const usedImages = new Set<string>()

  const pickProductPhoto = (keywords: readonly string[]): string | null => {
    for (const product of catalogProducts) {
      if (!product.image || usedImages.has(product.image)) continue
      const haystack = `${product.title} ${product.handle}`.toLowerCase()
      if (keywords.some((kw) => haystack.includes(kw))) {
        usedImages.add(product.image)
        return product.image
      }
    }
    for (const product of catalogProducts) {
      if (product.image && !usedImages.has(product.image)) {
        usedImages.add(product.image)
        return product.image
      }
    }
    return null
  }

  const results: CategorySpotlight[] = []
  const seenHandles = new Set<string>()

  for (const def of CURATED_CATEGORY_DEFS) {
    let matchedCms: { name: string; handle: string; href: string; image: string | null } | undefined
    for (const h of def.matchHandles) {
      if (cmsByHandle.has(h)) {
        matchedCms = cmsByHandle.get(h)
        break
      }
    }

    let matchedNative: { id: string; name: string; handle: string } | undefined
    for (const h of def.matchHandles) {
      if (nativeByHandle.has(h)) {
        matchedNative = nativeByHandle.get(h)
        break
      }
    }

    if (!matchedCms && !matchedNative) continue

    const handle = matchedNative?.handle ?? matchedCms?.handle ?? def.handle
    if (seenHandles.has(handle)) continue
    seenHandles.add(handle)

    const productPhoto = pickProductPhoto(def.productKeywords)
    const image = productPhoto ?? matchedCms?.image ?? null
    if (image) {
      usedImages.add(image)
    }

    results.push({
      id: matchedNative?.id ?? `cat-${handle}`,
      name: def.displayName,
      handle,
      href: `/product-category/${encodeURIComponent(handle)}`,
      image,
      subtitle: def.subtitle,
    })
  }

  return results.slice(0, 6)
}

/**
 * Detects legacy WordPress charset-corrupted mojibake strings (e.g., broken emojis
 * stored as repeated `???` / `????` or Unicode replacement chars).
 */
export function hasMojibakeCorruption(text: string | null | undefined): boolean {
  if (!text) return false
  return /\?{3,}/.test(text) || text.includes('\uFFFD')
}

function isSubstantiveReviewText(text: string | null | undefined): boolean {
  if (!text) return false
  if (hasMojibakeCorruption(text)) return false
  const stripped = text.replace(/[?!.,;:\s\-–—_'"`~*]+/g, '')
  return stripped.length >= 3
}

/**
 * Strictly projects public verified customer reviews with allowlisted media URLs.
 * - Never exposes reviewer_email, email, or ip_address.
 * - Drops reviews whose declared media URLs fail the CDN host allowlist.
 * - Filters out legacy WP charset-corrupted `????` mojibake or empty reviews from the homepage.
 * - Preserves honest ratings (`1..5` or `null` when unrated) without fabricating 5 stars.
 * - Prioritizes clean real-photo/video verified reviews ahead of text-only reviews.
 */
export function projectHomeReviews(raw: unknown): VerifiedReviewItem[] {
  const root = asRecord(raw)
  const payload = asRecord(root?.data) ?? root
  const list = Array.isArray(payload?.reviews) ? payload.reviews : []

  const projected: VerifiedReviewItem[] = []
  const seenKeys = new Set<string>()
  for (const item of list) {
    const rec = asRecord(item)
    if (!rec) continue

    const content = asNonEmptyString(rec.content, 480)
    if (!isSubstantiveReviewText(content)) continue
    if (!content) continue

    const title = asNonEmptyString(rec.title, 120)
    if (hasMojibakeCorruption(title)) continue

    const mediaList = Array.isArray(rec.media) ? rec.media : []
    let primaryImage: string | null = null
    let primaryVideo: string | null = null
    let chosenMediaType: 'image' | 'video' | 'none' = 'none'
    let chosenMediaUrl = ''

    for (const mediaItem of mediaList) {
      const m = asRecord(mediaItem)
      if (!m) continue
      const safePreview = toSafeImageUrl(m.preview_url)
      const safeImg = safePreview ?? toSafeImageUrl(m.url)
      const safeVid = toSafeVideoUrl(m.url)

      if (m.type === 'video' && safeVid) {
        if (!primaryVideo) primaryVideo = safeVid
        if (safePreview && !primaryImage) primaryImage = safePreview
        if (chosenMediaType === 'none') {
          chosenMediaType = 'video'
          chosenMediaUrl = safeVid
        }
      } else if (safeImg) {
        if (!primaryImage) primaryImage = safeImg
        if (chosenMediaType === 'none') {
          chosenMediaType = 'image'
          chosenMediaUrl = safeImg
        }
      } else if (safeVid) {
        if (!primaryVideo) primaryVideo = safeVid
        if (chosenMediaType === 'none') {
          chosenMediaType = 'video'
          chosenMediaUrl = safeVid
        }
      }
    }

    // Drop any review whose declared media URLs were all rejected by the CDN allowlist
    if (mediaList.length > 0 && chosenMediaType === 'none') {
      continue
    }

    const dedupKey = `${chosenMediaUrl}::${content.slice(0, 60).toLowerCase()}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    const ratingRaw =
      rec.rating === null || rec.rating === undefined || rec.rating === ''
        ? Number.NaN
        : typeof rec.rating === 'number'
          ? rec.rating
          : Number(rec.rating)
    const rating =
      Number.isFinite(ratingRaw) && ratingRaw >= 1 && ratingRaw <= 5
        ? Math.round(ratingRaw)
        : null

    const id =
      rec.id !== undefined && rec.id !== null ? String(rec.id) : `rev-${projected.length + 1}`

    const reviewerNameRaw = asNonEmptyString(rec.reviewer_name, 60)
    const reviewerName =
      reviewerNameRaw && !hasMojibakeCorruption(reviewerNameRaw)
        ? reviewerNameRaw
        : 'Verified Client'

    const sourcePlatform = normalizeReviewSourcePlatform(rec.source_platform)

    projected.push({
      id,
      reviewerName,
      rating,
      title,
      content,
      reviewDate: typeof rec.review_date === 'string' ? rec.review_date.trim() : null,
      ...(sourcePlatform ? { sourcePlatform } : {}),
      mediaType: chosenMediaType,
      mediaUrl: chosenMediaUrl,
      previewImageUrl: primaryImage,
    })
  }

  // Prioritize real-photo & poster-backed video verified reviews first, then un-postered videos, then rated reviews
  const ranked = projected
    .map((review, index) => ({
      review,
      index,
      mediaScore:
        review.mediaType === 'image' ||
        (review.mediaType === 'video' && Boolean(review.previewImageUrl))
          ? 3
          : review.mediaType === 'video'
            ? 2
            : 0,
      ratingScore: review.rating !== null ? 1 : 0,
    }))
    .sort((a, b) => {
      if (b.mediaScore !== a.mediaScore) return b.mediaScore - a.mediaScore
      if (b.ratingScore !== a.ratingScore) return b.ratingScore - a.ratingScore
      return a.index - b.index
    })
    .map((entry) => entry.review)

  return ranked.slice(0, 10)
}

export function resolveStorefrontUpstreamConfig(
  env: Record<string, string | undefined> = process.env
): StorefrontUpstreamConfig | null {
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    'http://localhost:9000'
  )
    .trim()
    .replace(/\/+$/, '')

  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()

  if (!publishableKey) return null
  return { backendUrl, publishableKey }
}

async function fetchStoreJson(
  config: StorefrontUpstreamConfig,
  path: string,
  options: {
    fetchImpl: typeof fetch
    timeoutMs: number
    revalidate?: number
    noStore?: boolean
    maxResponseBytes?: number
  }
): Promise<unknown | null> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  try {
    const fetchInit: RequestInit & { next?: { revalidate: number } } = {
      method: 'GET',
      headers: {
        'x-publishable-api-key': config.publishableKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }
    if (options.noStore) {
      fetchInit.cache = 'no-store'
    } else if (typeof options.revalidate === 'number') {
      fetchInit.next = { revalidate: options.revalidate }
    }
    const response = await options.fetchImpl(`${config.backendUrl}${path}`, fetchInit)
    if (!response.ok) return null
    return await readBoundedJson(
      response,
      options.maxResponseBytes ?? MAX_STOREFRONT_UPSTREAM_BYTES,
      {
        signal: controller.signal,
        isTimedOut: () => timedOut,
      }
    )
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Builds the canonical Step 2A `GET /store/catalog/products` upstream path for
 * homepage shelves ("What's Hot" tag tabs and "Collections" brand/collection tabs).
 */
export function buildCatalogShelfUpstreamPath(
  kind: 'tag' | 'collection',
  key: string,
  limit = 12,
  categoryId?: string
): string | null {
  const safeLimit = Math.max(1, Math.min(24, Math.floor(limit)))
  const params = catalogShelfQuery(kind, key, 'upstream', categoryId)
  if (!params) return null
  params.set('limit', String(safeLimit))
  return `/store/catalog/products?${params}`
}

export async function resolveCatalogShelfPath(
  kind: 'tag' | 'collection',
  key: string,
  options: StorefrontFetchOptions
): Promise<string | null> {
  if (kind !== 'tag' || !isNewArrivalTag(key)) return buildCatalogShelfUpstreamPath(kind, key)

  // catalog-api imports storefront helpers. Load it lazily only for this shelf.
  try {
    const { fetchCategoryIndex, resolveCategoryNode } = await import('./catalog-api.ts')
    const index = await fetchCategoryIndex({ ...options, timeoutMs: options.timeoutMs ?? 8000 })
    const category = resolveCategoryNode(CUSTOM_CATEGORY, index)
    // Legacy tree IDs cannot filter native products. Never fall back to sitewide results.
    if (!category || category.id.startsWith('legacy_')) return null
    return buildCatalogShelfUpstreamPath(kind, key, 12, category.id)
  } catch {
    return null
  }
}

export function extractProductsArray(raw: unknown): { items: unknown[]; total: number } {
  const root = asRecord(raw)
  const payload = asRecord(root?.data) ?? root
  const items = Array.isArray(payload?.products) ? payload.products : []
  const total =
    parsePositiveInt(payload?.total) ??
    parsePositiveInt(payload?.total_products) ??
    parsePositiveInt(payload?.count) ??
    items.length
  return { items, total }
}

export async function fetchLivestreamLink(
  options: StorefrontFetchOptions = {}
): Promise<LivestreamLink | null> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return null
  const root = asRecord(await fetchStoreJson(config, '/store/legacy?action=homepage_settings&is_mobile=0', {
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 2000,
    noStore: true,
  }))
  const settings = asRecord((asRecord(root?.data) ?? root)?.livestream)
  if (settings?.enabled !== true || typeof settings.label !== 'string') return null
  const label = settings.label.trim()
  const url = toSafeHttpUrl(settings.url)
  if (!label || label.length > 32 || /[<>\x00-\x1f]/.test(label) ||
      !url?.startsWith('https://') || url.length > 2048) return null
  return { label, url }
}

export async function fetchSmsRotationConfig(
  options: StorefrontFetchOptions = {}
): Promise<PublicSmsRotationConfig | null> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return null
  const raw = await fetchStoreJson(config, '/store/legacy?action=homepage_settings', {
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 2000,
    noStore: true,
  })
  return extractSmsRotationFromHomepageSettings(raw)
}

/**
 * Fetches all active top announcement items with fast timeout.
 * Returns `[]` when the backend has no active `top_ads` (so operations can disable
 * the banner cleanly) or when the upstream is unavailable (avoiding stale hardcoded copy).
 */
export async function fetchTopAnnouncements(
  options: StorefrontFetchOptions = {}
): Promise<TopAnnouncement[]> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return []
  }
  const raw = await fetchStoreJson(config, '/store/legacy?action=top_ads', {
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 2000,
    revalidate: 300,
  })
  if (!raw) {
    return []
  }
  return projectTopAnnouncements(raw)
}

/**
 * Fetches the top announcement bar content with fast timeout and graceful default fallback.
 */
export async function fetchTopAnnouncement(
  options: StorefrontFetchOptions = {}
): Promise<TopAnnouncement> {
  const items = await fetchTopAnnouncements(options)
  return (
    items[0] ?? {
      text: DEFAULT_TOP_ANNOUNCEMENT,
      href: DEFAULT_TOP_ANNOUNCEMENT_HREF,
    }
  )
}

/**
 * Fetches the header navigation category tree matching the original storefront menu.
 */
export async function fetchNavCategoryTree(
  options: StorefrontFetchOptions = {}
): Promise<NavMenuItem[]> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return DEFAULT_NAV_MENU

  const raw = await fetchStoreJson(
    config,
    '/store/legacy?action=category_tree_all&only_with_products=1&hide_empty=false&orderby=name&order=ASC',
    {
      fetchImpl: options.fetchImpl ?? fetch,
      timeoutMs: options.timeoutMs ?? 2500,
      revalidate: 300,
    }
  )
  return projectNavCategoryTree(raw)
}

/**
 * Fetches raw scheduled homepage hero banners from the dedicated `GET /store/homepage-banners`
 * endpoint strictly with `noStore: true` (zero 120s cache staleness).
 */
export async function fetchHomepageBannersRaw(
  options: StorefrontFetchOptions = {}
): Promise<HomepageBannersWireResponse | null> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return null
  const raw = await fetchStoreJson(config, '/store/homepage-banners', {
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 8000,
    noStore: true,
  })
  const rec = asRecord(raw)
  if (!rec || !Array.isArray(rec.slides)) return null
  const serverNow =
    typeof rec.server_now === 'string' && Number.isFinite(Date.parse(rec.server_now))
      ? rec.server_now
      : new Date().toISOString()
  const nextChangeAt =
    typeof rec.next_change_at === 'string' &&
    Number.isFinite(Date.parse(rec.next_change_at))
      ? rec.next_change_at
      : null
  return {
    slides: rec.slides,
    server_now: serverNow,
    next_change_at: nextChangeAt,
    is_live_sale: rec.is_live_sale === true,
  }
}

export async function fetchHomepageBanners(
  options: StorefrontFetchOptions = {}
): Promise<HomepageBannersPayload | null> {
  const raw = await fetchHomepageBannersRaw(options)
  if (!raw) return null
  return projectHomepageBanners(raw)
}

/**
 * Loads all primary public homepage sections in parallel with full fault isolation:
 * any single failing endpoint degrades cleanly without breaking the page.
 * Hero banners are fetched exclusively via `GET /store/homepage-banners` (`noStore: true`)
 * so scheduled go-live/take-down transitions never stall behind 120s ISR caches.
 */
export async function fetchHomepageData(
  options: StorefrontFetchOptions = {}
): Promise<HomepageData> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) {
    return {
      announcement: {
        text: DEFAULT_TOP_ANNOUNCEMENT,
        href: DEFAULT_TOP_ANNOUNCEMENT_HREF,
      },
      announcements: [],
      slides: [],
      bannerServerNow: null,
      bannerNextChangeAt: null,
      bannerIsLiveSale: false,
      statementVideo: null,
      categories: [],
      categoryBanners: [],
      videos: [],
      liveAd: null,
      liveSaleProducts: [],
      flashSale: [],
      bestSellers: [],
      collections: [],
      hotTags: [],
      initialHotTagSlug: null,
      initialHotTagProducts: [],
      initialHotTagItems: [],
      initialCollectionId: null,
      initialCollectionProducts: [],
      totalCatalogCount: 0,
      smsRotation: null,
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 30000

  const [banners, settingsRaw, liveSaleRaw] = await Promise.all([
    fetchHomepageBanners({
      fetchImpl,
      timeoutMs,
      env: options.env,
    }),
    fetchStoreJson(config, '/store/legacy?action=homepage_settings&is_mobile=0', {
      fetchImpl,
      timeoutMs,
      revalidate: 120,
    }),
    fetchStoreJson(config, '/store/catalog/products?feed=live&limit=12', {
      fetchImpl,
      timeoutMs,
      revalidate: 30,
    }),
  ])

  const settings = projectHomepageSettings(settingsRaw)

  const initialHotTagSlug = settings.hotTags[0]?.slug ?? null
  const initialCollectionId =
    settings.collections[0]?.slug ?? settings.collections[0]?.id ?? null

  const fetchShelf = async (kind: 'tag' | 'collection', key: string | null) => {
    if (!key) return null
    const path = await resolveCatalogShelfPath(kind, key, options)
    return path ? fetchStoreJson(config, path, { fetchImpl, timeoutMs, revalidate: 60 }) : null
  }
  const isInitialNewArrival = Boolean(
    initialHotTagSlug && isNewArrivalTag(initialHotTagSlug)
  )
  const [newArrivalShelf, hotTagRaw, collectionRaw] = await Promise.all([
    isInitialNewArrival && initialHotTagSlug
      ? import('./new-arrival-shelf.ts').then(({ fetchNewArrivalShelf }) =>
          fetchNewArrivalShelf(initialHotTagSlug, {
            fetchImpl,
            env: options.env,
            timeoutMs: options.timeoutMs,
            revalidate: 60,
          })
        )
      : Promise.resolve(null),
    isInitialNewArrival ? Promise.resolve(null) : fetchShelf('tag', initialHotTagSlug),
    fetchShelf('collection', initialCollectionId),
  ])

  const liveSaleExtracted = extractProductsArray(liveSaleRaw)
  const liveSaleProducts = liveSaleExtracted.items
    .map((item) => projectProductCard(item, { isFlashSale: true }))
    .filter((card): card is CatalogProductCard => card !== null)
    .slice(0, 12)

  let initialHotTagProducts: CatalogProductCard[]
  let initialHotTagItems: WhatsHotShelfItem[]
  let hotTagTotal = 0

  if (newArrivalShelf) {
    initialHotTagItems = newArrivalShelf.items
    initialHotTagProducts = newArrivalShelf.products
    hotTagTotal = newArrivalShelf.total
  } else {
    const hotTagExtracted = extractProductsArray(hotTagRaw)
    initialHotTagProducts = hotTagExtracted.items
      .map((item) => projectProductCard(item))
      .filter((card): card is CatalogProductCard => card !== null)
      .slice(0, 12)
    initialHotTagItems = initialHotTagProducts.map((product) => ({
      kind: 'product',
      key: product.id,
      product,
    }))
    hotTagTotal = hotTagExtracted.total
  }

  const collectionExtracted = extractProductsArray(collectionRaw)
  const initialCollectionProducts = collectionExtracted.items
    .map((item) => projectProductCard(item))
    .filter((card): card is CatalogProductCard => card !== null)
    .slice(0, 12)

  const allLoadedProducts = [
    ...liveSaleProducts,
    ...initialHotTagProducts,
    ...initialCollectionProducts,
  ]
  const categories = projectCategorySpotlights(
    settings.cmsCategories,
    [],
    allLoadedProducts
  )

  return {
    announcement: settings.announcement,
    announcements: settings.announcements,
    slides: banners ? banners.slides : [],
    bannerServerNow: banners?.serverNow ?? null,
    bannerNextChangeAt: banners?.nextChangeAt ?? null,
    bannerIsLiveSale: banners?.isLiveSale ?? false,
    categories,
    categoryBanners: settings.categoryBanners,
    videos: settings.videos,
    statementVideo: settings.statementVideo,
    liveAd: settings.liveAd,
    liveSaleProducts,
    flashSale: liveSaleProducts,
    bestSellers: initialHotTagProducts.slice(0, 8),
    collections: settings.collections,
    hotTags: settings.hotTags,
    initialHotTagSlug,
    initialHotTagProducts,
    initialHotTagItems,
    initialCollectionId,
    initialCollectionProducts,
    totalCatalogCount:
      hotTagTotal ||
      collectionExtracted.total ||
      liveSaleExtracted.total ||
      0,
    smsRotation: settings.smsRotation,
  }
}

/**
 * Fetches verified media reviews with `cache: 'no-store'` for the dynamic homepage reviews island.
 */
export async function fetchHomeReviews(
  options: StorefrontFetchOptions = {}
): Promise<VerifiedReviewItem[]> {
  const config = resolveStorefrontUpstreamConfig(options.env)
  if (!config) return []

  const raw = await fetchStoreJson(
    config,
    '/store/legacy?action=reviews&per_page=24&page=1&sort_by=date_desc&context=home',
    {
      fetchImpl: options.fetchImpl ?? fetch,
      timeoutMs: options.timeoutMs ?? 20000,
      noStore: true,
    }
  )

  return projectHomeReviews(raw)
}
