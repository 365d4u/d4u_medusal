/**
 * Server-side read-only public storefront data loader for the homepage `/`.
 *
 * Security & caching guarantees:
 * - NEVER reads or forwards incoming request `Cookie` headers (zero edge cache cross-user leak).
 * - Computes exact `s-maxage` truncated to `min(60, nextChangeAt - serverNow)` seconds.
 * - Detects preview hosts (`*.workers.dev`, `*.pages.dev`, localhost, or non-allowlisted hosts)
 *   to force `X-Robots-Tag: noindex, nofollow` and disable tracking.
 * - Provides graceful deterministic offline fallback when upstream backend is unreachable or
 *   env vars are absent (e.g. isolated local preview or CI) so `/` never crashes or white-screens.
 */

import {
  PLACEHOLDER_JEWELRY_IMAGE,
  decodeHtmlEntities,
  toSafeCoverVideoUrl,
  toSafeImageUrl,
  toSafeInternalHref,
  toSafeVideoUrl,
} from './site-assets'
import type {
  SiteHeaderNavMenuItem,
  SiteHeaderNavSubItem,
  SiteTopAnnouncement,
} from './SiteHeaderIsland'
import { CANONICAL_CUSTOM_CHILDREN, DEFAULT_STOREFRONT_NAV_ITEMS } from './SiteHeaderIsland'

export type HeroSlideClickAction = 'link' | 'contact_menu' | 'none'

export interface HeroSlide {
  id: string
  desktopImage: string | null
  mobileImage: string | null
  desktopVideo: string | null
  mobileVideo: string | null
  clickAction: HeroSlideClickAction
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

export interface HomepageLiveAd {
  imageUrl: string | null
  videoUrl: string | null
  href: string | null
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
  hoverImage: string | null
  cover_video_url?: string | null
  video: string | null
  price: string | null
  compareAtPrice: string | null
  currencyCode: string
  hasFromPrefix: boolean
  requiresQuote: boolean
  customQuoteLabel?: string | null
  customQuoteSecondary?: string | null
  isReadyToShip: boolean
  discountPercent: number | null
  badge: string | null
  primaryTagName: string | null
  sale: CatalogProductSale | null
  favoritesCount: number
  isFlashSale: boolean
  flashEndTs: number | null
  flashRemaining: number | null
  flashSold: number | null
}

export interface HighCustomPinnedDailyStoryItem {
  pin_id: string
  position: number
  kind: 'daily_story'
  id: string
  category: string | null
  title: string
  cover_image_url: string | null
  cover_video_url: string | null
  full_video_url: string | null
  deposit_hint: string
}

export type WhatsHotShelfItem =
  | { kind: 'product'; key: string; product: CatalogProductCard }
  | { kind: 'daily_story'; key: string; story: HighCustomPinnedDailyStoryItem }

export interface ShelfTabItem {
  id: string
  key: string
  label: string
  moreHref: string
}

export interface HotStoryVideoItem {
  id: string
  name: string
  shortTitle: string
  category: string
  categoryUrl: string
  tones: readonly string[]
  primaryTone: string
  previewVideoUrl?: string | null
  videoUrl: string
  posterUrl: string
  width: number
  height: number
  ratio: number
  durationSec: number
  durationText: string
}

export interface VerifiedReviewItem {
  id: string
  reviewerName: string
  rating: number | null
  title: string | null
  content: string
  reviewDate: string | null
  sourcePlatform: string | null
  mediaType: 'image' | 'video' | 'none'
  mediaUrl: string
  previewImageUrl: string | null
}

export interface HomepageSsrData {
  announcements: SiteTopAnnouncement[]
  navItems: SiteHeaderNavMenuItem[]
  slides: HeroSlide[]
  bannerServerNow: string | null
  bannerNextChangeAt: string | null
  bannerIsLiveSale: boolean
  liveAd: HomepageLiveAd | null
  liveSaleProducts: CatalogProductCard[]
  stories: HotStoryVideoItem[]
  hotTags: ShelfTabItem[]
  initialHotTagItems: WhatsHotShelfItem[]
  collections: ShelfTabItem[]
  initialCollectionProducts: CatalogProductCard[]
  categoryBanners: HomepageCategoryBanner[]
  videos: HomepageVideoItem[]
  reviews: VerifiedReviewItem[]
  siteVerifications: Array<{ name: string; content: string }>
  cacheControl: string
  degraded: boolean
}

const DEFAULT_ALLOWED_PROD_HOSTS = new Set([
  'www.365d4u.com',
  '365d4u.com',
  'testmedusa.365d4u.com',
])

const NEW_ARRIVAL_TAG_SET = new Set([
  'new-arrival',
  'new-arrivals',
  'new-arrival-2026',
  'new-arrival-2025',
])

export function isNewArrivalTag(slug: string | null | undefined): boolean {
  if (!slug) return false
  const clean = slug.trim().toLowerCase()
  return NEW_ARRIVAL_TAG_SET.has(clean) || /^new-arrivals?(?:-\d{4})?$/.test(clean)
}

export function isPreviewHost(
  hostname: string,
  allowedHostsEnv?: string | null,
): boolean {
  const host = (hostname || '').trim().toLowerCase().replace(/:\d+$/, '')
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.workers.dev') ||
    host.endsWith('.pages.dev')
  ) {
    return true
  }
  const allowlist = new Set(DEFAULT_ALLOWED_PROD_HOSTS)
  if (allowedHostsEnv) {
    for (const part of allowedHostsEnv.split(',')) {
      const clean = part.trim().toLowerCase()
      if (clean) allowlist.add(clean)
    }
  }
  return !allowlist.has(host)
}

export function computeHomepageCacheControl(
  serverNowIso: string | null | undefined,
  nextChangeAtIso: string | null | undefined,
): string {
  const defaultMaxAge = 60
  if (!serverNowIso || !nextChangeAtIso) {
    return `public, max-age=0, s-maxage=${defaultMaxAge}, stale-while-revalidate=60`
  }
  const nowMs = Date.parse(serverNowIso)
  const nextMs = Date.parse(nextChangeAtIso)
  if (!Number.isFinite(nowMs) || !Number.isFinite(nextMs)) {
    return `public, max-age=0, s-maxage=${defaultMaxAge}, stale-while-revalidate=60`
  }
  const ttlSec = Math.max(0, Math.floor((nextMs - nowMs) / 1000))
  const sMaxAge = Math.min(defaultMaxAge, ttlSec)
  return `public, max-age=0, s-maxage=${sMaxAge}, stale-while-revalidate=60`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asString(value: unknown, maxLen = 240): string | null {
  if (typeof value !== 'string') return null
  const clean = decodeHtmlEntities(value.trim())
  if (!clean) return null
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return parsed > 0 ? parsed : null
  }
  return null
}

function normalizePriceString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value.toFixed(2)
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '')
    if (!cleaned) return null
    const num = Number(cleaned)
    if (Number.isFinite(num) && num >= 0) return num.toFixed(2)
  }
  return null
}

export function projectHeroSlides(raw: unknown): HeroSlide[] {
  if (!Array.isArray(raw)) return []
  const slides: HeroSlide[] = []
  raw.forEach((entry, idx) => {
    const rec = asRecord(entry)
    if (!rec || rec.enabled === false) return
    const desktopImage =
      toSafeImageUrl(rec.pc_image_url) ?? toSafeImageUrl(rec.image_url)
    const mobileImage = toSafeImageUrl(rec.mobile_image_url) ?? desktopImage
    const genericVideo = toSafeVideoUrl(rec.video_url)
    const desktopVideo = toSafeVideoUrl(rec.pc_video_url) ?? genericVideo
    const mobileVideo = toSafeVideoUrl(rec.mobile_video_url) ?? genericVideo
    if (!desktopImage && !mobileImage && !desktopVideo && !mobileVideo) return

    const rawLink = typeof rec.link_url === 'string' ? rec.link_url.trim() : ''
    let clickAction: HeroSlideClickAction = 'none'
    if (
      rec.click_action === 'link' ||
      rec.click_action === 'contact_menu' ||
      rec.click_action === 'none'
    ) {
      clickAction = rec.click_action
    } else if (rawLink === '#open-contact' || rawLink === '/contact#open-contact') {
      clickAction = 'contact_menu'
    } else if (rawLink) {
      clickAction = 'link'
    }

    const href =
      clickAction === 'contact_menu'
        ? '/contact#open-contact'
        : clickAction === 'link'
          ? toSafeInternalHref(rawLink, '/shop')
          : ''

    slides.push({
      id: asString(rec.id, 64) ?? `hero-slide-${idx + 1}`,
      desktopImage,
      mobileImage,
      desktopVideo,
      mobileVideo,
      clickAction,
      href,
      alt: asString(rec.alt, 160) ?? undefined,
      showDuringLiveSale: rec.show_during_live_sale === true,
      startsAt: typeof rec.starts_at === 'string' ? rec.starts_at : null,
      endsAt: typeof rec.ends_at === 'string' ? rec.ends_at : null,
      eyebrow: asString(rec.eyebrow, 80) ?? '',
      title: asString(rec.title, 140) ?? '',
      subtitle: asString(rec.subtitle, 260) ?? '',
      ctaLabel: asString(rec.cta_label, 40) ?? '',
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
  return {
    slides: projectHeroSlides(rec?.slides),
    serverNow,
    nextChangeAt,
    isLiveSale: rec?.is_live_sale === true,
  }
}

export function composeHomepageHeroSlides(
  cmsSlides: readonly HeroSlide[],
  options: { hasLiveSaleProducts?: boolean } = {},
): HeroSlide[] {
  if (options.hasLiveSaleProducts) {
    return cmsSlides.filter((slide) => slide.showDuringLiveSale === true)
  }
  return [...cmsSlides]
}

function projectProductCard(
  raw: unknown,
  opts: { isFlashSale?: boolean } = {},
): CatalogProductCard | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = asString(rec.id, 128)
  const handle = asString(rec.handle ?? rec.slug, 140)
  const title = asString(rec.title ?? rec.name, 180)
  if (!id || !title) return null

  const image =
    toSafeImageUrl(rec.thumbnail) ??
    toSafeImageUrl(rec.image) ??
    toSafeImageUrl(rec.image_url) ??
    (Array.isArray(rec.images) ? toSafeImageUrl(asRecord(rec.images[0])?.url) : null)

  const hoverImage =
    toSafeImageUrl(rec.hover_image) ??
    toSafeImageUrl(rec.hoverImage) ??
    (Array.isArray(rec.images) ? toSafeImageUrl(asRecord(rec.images[1])?.url) : null)

  const coverVideoUrl =
    toSafeCoverVideoUrl(rec.cover_video_url) ??
    toSafeCoverVideoUrl(asRecord(rec.metadata)?.cover_video_url)
  const video = toSafeVideoUrl(rec.video_url) ?? toSafeVideoUrl(rec.video)

  const customPricing = asRecord(rec.custom_pricing)
  const requiresQuote =
    rec.requires_quote === true ||
    rec.requiresQuote === true ||
    customPricing?.pricing_mode === 'custom_quote'

  const price = normalizePriceString(
    rec.price ??
      rec.min_price ??
      asRecord(asRecord(Array.isArray(rec.variants) ? rec.variants[0] : null)?.calculated_price)
        ?.calculated_amount,
  )
  const compareAtPrice = normalizePriceString(rec.compare_at_price ?? rec.compareAtPrice)
  const currencyCode = asString(rec.currency_code ?? rec.currencyCode, 6)?.toUpperCase() || 'USD'

  let customQuoteLabel: string | null = null
  let customQuoteSecondary: string | null = null
  if (requiresQuote && customPricing) {
    const depCents = asPositiveInt(customPricing.deposit_cents)
    if (depCents) {
      customQuoteLabel = `Start with $${Math.round(depCents / 100)} Deposit`
      customQuoteSecondary = 'Made to order · 48h 3D CAD'
    }
  }

  const saleRec = asRecord(rec.sale)
  const sale: CatalogProductSale | null = saleRec
    ? {
        active: saleRec.active === true,
        label: asString(saleRec.label, 40),
        endsAt: typeof saleRec.ends_at === 'string' ? saleRec.ends_at : null,
        remaining: asPositiveInt(saleRec.remaining),
        isLive: saleRec.is_live === true,
      }
    : null

  const primaryTag = asRecord(rec.primary_tag)
  const discountPercent = asPositiveInt(rec.discount_percent ?? rec.discountPercent)

  return {
    id,
    handle: handle || id,
    title,
    subtitle: asString(rec.subtitle, 220),
    href: handle ? `/product/${encodeURIComponent(handle)}` : '/shop',
    image,
    hoverImage,
    cover_video_url: coverVideoUrl,
    video,
    price,
    compareAtPrice,
    currencyCode,
    hasFromPrefix: rec.has_from_prefix === true || rec.hasFromPrefix === true,
    requiresQuote,
    customQuoteLabel,
    customQuoteSecondary,
    isReadyToShip: rec.is_ready_to_ship === true || rec.isReadyToShip === true,
    discountPercent,
    badge: asString(rec.badge, 40),
    primaryTagName: asString(primaryTag?.name, 40),
    sale,
    favoritesCount: asPositiveInt(rec.favorites_count ?? rec.favoritesCount) ?? 0,
    isFlashSale: Boolean(opts.isFlashSale || rec.is_flash_sale === true || sale?.active),
    flashEndTs: asPositiveInt(rec.flash_end_ts),
    flashRemaining: asPositiveInt(rec.flash_remaining ?? sale?.remaining),
    flashSold: asPositiveInt(rec.flash_sold),
  }
}

function extractProductsArray(raw: unknown): CatalogProductCard[] {
  const rec = asRecord(raw)
  const list = Array.isArray(rec?.products)
    ? rec.products
    : Array.isArray(rec?.items)
      ? rec.items
      : Array.isArray(asRecord(rec?.data)?.products)
        ? (asRecord(rec?.data)?.products as unknown[])
        : []
  return list
    .map((entry) => projectProductCard(entry))
    .filter((card): card is CatalogProductCard => card !== null)
}

function projectTopAnnouncements(raw: unknown): SiteTopAnnouncement[] {
  const rec = asRecord(raw)
  const data = asRecord(rec?.data) ?? rec
  const rawList = Array.isArray(data?.top_ads)
    ? data.top_ads
    : Array.isArray(data?.announcements)
      ? data.announcements
      : Array.isArray(raw)
        ? raw
        : []
  const out: SiteTopAnnouncement[] = []
  for (const item of rawList) {
    const entry = asRecord(item)
    if (!entry) continue
    const text = asString(entry.text ?? entry.title ?? entry.content, 200)
    if (!text) continue
    const rawHref = entry.href ?? entry.url ?? entry.link
    out.push({
      text,
      href: typeof rawHref === 'string' && rawHref.trim() ? toSafeInternalHref(rawHref, '/shop') : null,
    })
  }
  return out
}

function projectNavCategoryTree(raw: unknown): SiteHeaderNavMenuItem[] {
  const rec = asRecord(raw)
  const data = asRecord(rec?.data) ?? rec
  const tree = Array.isArray(data?.categories)
    ? data.categories
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(raw)
        ? raw
        : []

  const customNode = tree.find((entry) => {
    const r = asRecord(entry)
    const slug = typeof r?.slug === 'string' ? r.slug.trim().toLowerCase() : ''
    return slug === 'high-custom' || slug === 'full-custom' || slug === 'custom'
  })

  const customRec = asRecord(customNode)
  const rawChildren = Array.isArray(customRec?.children) ? customRec.children : []
  const projectedChildren: SiteHeaderNavSubItem[] = []

  for (const child of rawChildren) {
    const cRec = asRecord(child)
    const name = asString(cRec?.name, 60)
    const slug = typeof cRec?.slug === 'string' ? cRec.slug.trim().toLowerCase() : ''
    if (!name || !slug) continue
    const grandChildrenRaw = Array.isArray(cRec?.children) ? cRec.children : []
    const grandChildren = grandChildrenRaw
      .map((gc) => {
        const gcRec = asRecord(gc)
        const gcName = asString(gcRec?.name, 60)
        const gcSlug = typeof gcRec?.slug === 'string' ? gcRec.slug.trim().toLowerCase() : ''
        if (!gcName || !gcSlug) return null
        return {
          name: gcName,
          slug: gcSlug,
          href: `/product-category/high-custom/${encodeURIComponent(slug)}/${encodeURIComponent(gcSlug)}`,
        }
      })
      .filter((x): x is { name: string; slug: string; href: string } => x !== null)
      .slice(0, 12)

    projectedChildren.push({
      name,
      slug,
      href: `/product-category/high-custom/${encodeURIComponent(slug)}`,
      children: grandChildren,
    })
  }

  return [
    {
      key: 'full-custom',
      name: 'Custom',
      href: '/product-category/high-custom',
      subtitle: 'Bespoke fine jewelry crafted to your exact specification',
      children:
        projectedChildren.length > 0 ? projectedChildren.slice(0, 8) : CANONICAL_CUSTOM_CHILDREN,
    },
    {
      key: 'ready-to-ship',
      name: 'Ready To Ship',
      href: '/product-category/ready-to-ship',
      subtitle: 'In-stock favorites with insured express dispatch',
      children: [],
    },
    {
      key: 'woman',
      name: 'Woman',
      href: '/shop?tag=woman',
      hideShopAll: true,
      subtitle: null,
      children: [],
    },
  ]
}

function projectHighCustomPins(raw: unknown): WhatsHotShelfItem[] {
  const rec = asRecord(raw)
  if (!rec || rec.enabled !== true || !Array.isArray(rec.items)) return []
  const items: WhatsHotShelfItem[] = []
  const seenProd = new Set<string>()
  const seenStory = new Set<string>()

  for (const entry of rec.items) {
    const r = asRecord(entry)
    if (!r) continue
    const pinId = asString(r.pin_id, 80)
    if (!pinId) continue
    if (r.kind === 'product') {
      const card = projectProductCard(r.product)
      if (!card || seenProd.has(card.id)) continue
      seenProd.add(card.id)
      items.push({ kind: 'product', key: `pin:${pinId}`, product: card })
    } else if (r.kind === 'daily_story') {
      const storyId = asString(r.id, 80)
      if (!storyId || seenStory.has(storyId)) continue
      const coverImageUrl = toSafeImageUrl(r.cover_image_url)
      const coverVideoUrl =
        toSafeCoverVideoUrl(r.cover_video_url) ?? toSafeVideoUrl(r.cover_video_url)
      const fullVideoUrl = toSafeVideoUrl(r.full_video_url)
      if (!coverImageUrl && !coverVideoUrl && !fullVideoUrl) continue
      seenStory.add(storyId)
      items.push({
        kind: 'daily_story',
        key: `pin:${pinId}`,
        story: {
          pin_id: pinId,
          position: typeof r.position === 'number' ? r.position : items.length,
          kind: 'daily_story',
          id: storyId,
          category: asString(r.category, 40),
          title: asString(r.title, 140) || 'Custom Jewelry',
          cover_image_url: coverImageUrl,
          cover_video_url: coverVideoUrl,
          full_video_url: fullVideoUrl,
          deposit_hint: asString(r.deposit_hint, 80) || 'Start with $100 deposit',
        },
      })
    }
    if (items.length >= 12) break
  }

  return items
}

function projectStories(raw: unknown): HotStoryVideoItem[] | null {
  const rec = asRecord(raw)
  if (!rec || rec.status !== 'published' || !Array.isArray(rec.items)) return null
  const out: HotStoryVideoItem[] = []
  for (const entry of rec.items) {
    const r = asRecord(entry)
    if (!r) continue
    const id = asString(r.id, 64)
    const name = asString(r.name, 120)
    const shortTitle = asString(r.shortTitle, 40)
    const videoUrl = toSafeVideoUrl(r.videoUrl)
    const posterUrl = toSafeImageUrl(r.posterUrl)
    if (!id || !name || !shortTitle || !videoUrl || !posterUrl) continue
    out.push({
      id,
      name,
      shortTitle,
      category: asString(r.category, 40) || 'Custom',
      categoryUrl: toSafeInternalHref(r.categoryUrl, '/product-category/high-custom'),
      tones: Array.isArray(r.tones)
        ? r.tones.filter((t): t is string => typeof t === 'string').slice(0, 4)
        : ['Gold'],
      primaryTone: asString(r.primaryTone, 30) || 'Gold',
      previewVideoUrl: toSafeVideoUrl(r.previewVideoUrl ?? r.preview_video_url),
      videoUrl,
      posterUrl,
      width: asPositiveInt(r.width) ?? 720,
      height: asPositiveInt(r.height) ?? 1280,
      ratio: typeof r.ratio === 'number' && r.ratio > 0 ? r.ratio : 0.5625,
      durationSec: typeof r.durationSec === 'number' ? r.durationSec : 15,
      durationText: asString(r.durationText, 12) || '0:15',
    })
  }
  return out
}

function projectReviews(raw: unknown): VerifiedReviewItem[] {
  const rec = asRecord(raw)
  const data = asRecord(rec?.data) ?? rec
  const list = Array.isArray(data?.reviews)
    ? data.reviews
    : Array.isArray(data?.items)
      ? data.items
      : []
  const out: VerifiedReviewItem[] = []
  list.forEach((entry, idx) => {
    const r = asRecord(entry)
    if (!r) return
    const content = asString(r.content ?? r.review ?? r.comment, 1200)
    if (!content) return
    const rawRating = typeof r.rating === 'number' ? r.rating : Number(r.rating)
    const rating =
      Number.isFinite(rawRating) && rawRating >= 1 && rawRating <= 5
        ? Math.round(rawRating)
        : null
    const videoUrl = toSafeVideoUrl(r.video_url ?? r.media_url)
    const imageUrl = toSafeImageUrl(r.image_url ?? r.media_url)
    const previewImageUrl = toSafeImageUrl(r.preview_image_url ?? r.poster_url)

    let mediaType: 'image' | 'video' | 'none' = 'none'
    let mediaUrl = ''
    if (videoUrl) {
      mediaType = 'video'
      mediaUrl = videoUrl
    } else if (imageUrl) {
      mediaType = 'image'
      mediaUrl = imageUrl
    }

    out.push({
      id: asString(r.id, 64) ?? `rev-${idx + 1}`,
      reviewerName: asString(r.reviewer_name ?? r.author ?? r.name, 80) ?? 'Verified Client',
      rating,
      title: asString(r.title, 120),
      content,
      reviewDate: asString(r.review_date ?? r.created_at ?? r.date, 40),
      sourcePlatform: asString(r.source_platform, 30),
      mediaType,
      mediaUrl,
      previewImageUrl,
    })
  })
  return out
}

function sanitizeSiteVerifications(
  raw: unknown,
): Array<{ name: string; content: string }> {
  const out: Array<{ name: string; content: string }> = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const r = asRecord(entry)
      const name = typeof r?.name === 'string' ? r.name.trim() : ''
      const content = typeof r?.content === 'string' ? r.content.trim() : ''
      if (
        name &&
        content &&
        /^[a-z0-9_.:-]{1,64}$/i.test(name) &&
        /^[a-z0-9_.:/+= -]{1,256}$/i.test(content)
      ) {
        out.push({ name, content })
      }
    }
  }
  return out.slice(0, 12)
}

/**
 * Deterministic brand-accurate fallback dataset used only when the upstream
 * backend is unreachable or env vars are omitted (offline preview / sandbox QA).
 */
function buildOfflineFallbackData(): HomepageSsrData {
  const fallbackProducts: CatalogProductCard[] = [
    {
      id: 'fallback_pendant_crest',
      handle: 'custom-family-crest-pendant',
      title: 'Bespoke Crest Medallion Pendant',
      subtitle: '14K Solid Yellow Gold · VVS Moissanite',
      href: '/product-category/high-custom/pendant',
      image: '/_site/images/pendant-crest.svg',
      hoverImage: '/_site/images/pendant-monogram.svg',
      cover_video_url: null,
      video: null,
      price: null,
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: false,
      requiresQuote: true,
      customQuoteLabel: 'Start with $100 Deposit',
      customQuoteSecondary: 'Made to order · 48h 3D CAD',
      isReadyToShip: false,
      discountPercent: null,
      badge: 'CUSTOM',
      primaryTagName: 'New Arrival',
      sale: null,
      favoritesCount: 248,
      isFlashSale: false,
      flashEndTs: null,
      flashRemaining: null,
      flashSold: null,
    },
    {
      id: 'fallback_pendant_monogram',
      handle: 'custom-3d-monogram-pendant',
      title: 'Sculpted 3D Two-Tone Monogram',
      subtitle: '18K Solid Gold · VVS Lab-Grown Diamonds',
      href: '/product-category/high-custom/pendant',
      image: '/_site/images/pendant-monogram.svg',
      hoverImage: '/_site/images/pendant-portrait.svg',
      cover_video_url: null,
      video: null,
      price: '2450.00',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: true,
      requiresQuote: false,
      isReadyToShip: false,
      discountPercent: null,
      badge: 'SIGNATURE',
      primaryTagName: 'New Arrival',
      sale: null,
      favoritesCount: 192,
      isFlashSale: false,
      flashEndTs: null,
      flashRemaining: null,
      flashSold: null,
    },
    {
      id: 'fallback_ring_signet',
      handle: 'custom-architectural-signet-ring',
      title: 'Architectural Cushion Signet Ring',
      subtitle: '14K Solid Gold · Satin Shoulders',
      href: '/product-category/high-custom/ring',
      image: '/_site/images/ring-signet.svg',
      hoverImage: '/_site/images/ring-legacy.svg',
      cover_video_url: null,
      video: null,
      price: '1290.00',
      compareAtPrice: '1490.00',
      currencyCode: 'USD',
      hasFromPrefix: false,
      requiresQuote: false,
      isReadyToShip: true,
      discountPercent: 13,
      badge: 'READY TO SHIP',
      primaryTagName: 'Best Sellers',
      sale: null,
      favoritesCount: 164,
      isFlashSale: false,
      flashEndTs: null,
      flashRemaining: null,
      flashSold: null,
    },
    {
      id: 'fallback_ring_eternity',
      handle: 'custom-baguette-eternity-band',
      title: 'Emerald & Baguette Eternity Band',
      subtitle: '18K White Gold · VVS Channel Set',
      href: '/product-category/high-custom/ring',
      image: '/_site/images/ring-eternity.svg',
      hoverImage: '/_site/images/ring-sculptural.svg',
      cover_video_url: null,
      video: null,
      price: '1850.00',
      compareAtPrice: null,
      currencyCode: 'USD',
      hasFromPrefix: true,
      requiresQuote: false,
      isReadyToShip: true,
      discountPercent: null,
      badge: 'SIGNATURE',
      primaryTagName: 'Best Sellers',
      sale: null,
      favoritesCount: 138,
      isFlashSale: false,
      flashEndTs: null,
      flashRemaining: null,
      flashSold: null,
    },
  ]

  return {
    announcements: [
      {
        text: 'Bespoke High-Custom Fine Jewelry · 48h 3D CAD · Start with $100 Deposit',
        href: '/product-category/high-custom',
      },
    ],
    navItems: [...DEFAULT_STOREFRONT_NAV_ITEMS],
    slides: [
      {
        id: 'fallback-hero-1',
        desktopImage: '/_site/images/pendant-hero.svg',
        mobileImage: '/_site/images/pendant-hero.svg',
        desktopVideo: null,
        mobileVideo: null,
        clickAction: 'link',
        href: '/product-category/high-custom',
        alt: '365D4U Bespoke High-Custom Fine Jewelry Atelier',
        eyebrow: '365D4U ATELIER',
        title: 'Custom Fine Jewelry Crafted To Order',
        subtitle: 'Hallmarked 14K/18K solid gold, VVS moissanite & lab diamonds — 48h 3D CAD.',
        ctaLabel: 'Explore Custom Atelier',
      },
      {
        id: 'fallback-hero-2',
        desktopImage: '/_site/images/ring-hero.svg',
        mobileImage: '/_site/images/ring-hero.svg',
        desktopVideo: null,
        mobileVideo: null,
        clickAction: 'contact_menu',
        href: '/contact#open-contact',
        alt: 'Start Your Bespoke Custom Ring Consultation',
        eyebrow: 'PRIVATE CONCIERGE',
        title: 'Made-To-Measure Rings & Chains',
        subtitle: 'Message our jewelers 24/7 for a same-day specification quote.',
        ctaLabel: 'Message Us',
      },
    ],
    bannerServerNow: new Date().toISOString(),
    bannerNextChangeAt: null,
    bannerIsLiveSale: false,
    liveAd: null,
    liveSaleProducts: [],
    stories: [
      {
        id: 'story-fallback-1',
        name: 'Custom Crest Medallion in 14K Gold',
        shortTitle: 'Crest Medallion',
        category: 'Logos',
        categoryUrl: '/product-category/high-custom/pendant',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: '',
        posterUrl: '/_site/images/pendant-crest.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 12,
        durationText: '0:12',
      },
      {
        id: 'story-fallback-2',
        name: 'Sculpted Two-Tone Monogram Pendant',
        shortTitle: '3D Monogram',
        category: 'Initials',
        categoryUrl: '/product-category/high-custom/pendant',
        tones: ['Gold', 'Silver'],
        primaryTone: 'Gold',
        videoUrl: '',
        posterUrl: '/_site/images/pendant-monogram.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 14,
        durationText: '0:14',
      },
      {
        id: 'story-fallback-3',
        name: 'Heirloom Portrait Frame Pendant',
        shortTitle: 'Portrait Frame',
        category: 'Photo & Charms',
        categoryUrl: '/product-category/high-custom/pendant',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: '',
        posterUrl: '/_site/images/pendant-portrait.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 16,
        durationText: '0:16',
      },
      {
        id: 'story-fallback-4',
        name: 'Architectural Cushion Signet Ring',
        shortTitle: 'Cushion Signet',
        category: 'Custom Logos',
        categoryUrl: '/product-category/high-custom/ring',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: '',
        posterUrl: '/_site/images/ring-signet.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 11,
        durationText: '0:11',
      },
      {
        id: 'story-fallback-5',
        name: 'Emerald & Baguette Eternity Band',
        shortTitle: 'Baguette Eternity',
        category: 'Vertical',
        categoryUrl: '/product-category/high-custom/ring',
        tones: ['Silver'],
        primaryTone: 'Silver',
        videoUrl: '',
        posterUrl: '/_site/images/ring-eternity.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 15,
        durationText: '0:15',
      },
      {
        id: 'story-fallback-6',
        name: 'Legacy Milestone Championship Ring',
        shortTitle: 'Legacy Ring',
        category: 'Studio Live',
        categoryUrl: '/product-category/high-custom/ring',
        tones: ['Gold'],
        primaryTone: 'Gold',
        videoUrl: '',
        posterUrl: '/_site/images/ring-legacy.svg',
        width: 720,
        height: 1080,
        ratio: 0.667,
        durationSec: 18,
        durationText: '0:18',
      },
    ],
    hotTags: [
      { id: 'tag-new', key: 'new-arrival-2026', label: 'New Arrival', moreHref: '/product-category/high-custom' },
      { id: 'tag-best', key: 'best-sellers', label: 'Best Sellers', moreHref: '/shop?tag=best-sellers' },
      { id: 'tag-woman', key: 'woman', label: 'For HER', moreHref: '/shop?tag=woman' },
      { id: 'tag-under-500', key: 'under-500', label: 'Under $500', moreHref: '/shop?tag=under-500' },
    ],
    initialHotTagItems: fallbackProducts.map((product) => ({
      kind: 'product',
      key: product.id,
      product,
    })),
    collections: [
      { id: 'col-custom', key: 'high-custom', label: 'High Custom', moreHref: '/product-category/high-custom' },
      { id: 'col-chains', key: 'chains', label: 'Iced Chains', moreHref: '/shop?collection=chains' },
      { id: 'col-rings', key: 'rings', label: 'Signature Rings', moreHref: '/shop?collection=rings' },
    ],
    initialCollectionProducts: [...fallbackProducts].reverse(),
    categoryBanners: [
      {
        id: 'cat-custom-pendant',
        name: 'Custom Pendants',
        slug: 'pendant',
        href: '/product-category/high-custom/pendant',
        desktopImage: '/_site/images/pendant-hero.svg',
        mobileImage: '/_site/images/pendant-hero.svg',
        desktopVideo: null,
        mobileVideo: null,
      },
      {
        id: 'cat-custom-rings',
        name: 'Custom Rings',
        slug: 'ring',
        href: '/product-category/high-custom/ring',
        desktopImage: '/_site/images/ring-hero.svg',
        mobileImage: '/_site/images/ring-hero.svg',
        desktopVideo: null,
        mobileVideo: null,
      },
    ],
    videos: [],
    reviews: [
      {
        id: 'fallback-rev-1',
        reviewerName: 'Marcus T.',
        rating: 5,
        title: 'Photoreal 3D CAD in 48 hours',
        content:
          'Sent a rough sketch on Tuesday and had a photoreal 3D render by Thursday. The stone setting under natural light is cleaner than pieces I paid twice as much for locally.',
        reviewDate: '2026-12-10T12:00:00Z',
        sourcePlatform: 'instagram',
        mediaType: 'image',
        mediaUrl: '/_site/images/pendant-crest.svg',
        previewImageUrl: null,
      },
      {
        id: 'fallback-rev-2',
        reviewerName: 'Elena R.',
        rating: 5,
        title: 'Exact hallmark & balance',
        content:
          'They adjusted the shank thickness twice during the 3D stage until the balance felt exact. Arrived hallmarked and insured ahead of our anniversary.',
        reviewDate: '2026-12-02T12:00:00Z',
        sourcePlatform: 'whatsapp',
        mediaType: 'image',
        mediaUrl: '/_site/images/ring-signet.svg',
        previewImageUrl: null,
      },
      {
        id: 'fallback-rev-3',
        reviewerName: 'Devon K.',
        rating: 5,
        title: 'Workshop photos at every milestone',
        content:
          'Every milestone had real workshop photos — wax mold, raw casting, and final polish. Zero guesswork from deposit to insured delivery.',
        reviewDate: '2026-11-24T12:00:00Z',
        sourcePlatform: 'imessage',
        mediaType: 'image',
        mediaUrl: '/_site/images/ring-legacy.svg',
        previewImageUrl: null,
      },
      {
        id: 'fallback-rev-4',
        reviewerName: 'Sophia M.',
        rating: 5,
        title: 'Clean micro-pavé craftsmanship',
        content:
          'Ordered a matching monogram pendant and eternity ring in 18K gold. Communication was fast 24/7 and the final sparkle exceeded expectations.',
        reviewDate: '2026-11-18T12:00:00Z',
        sourcePlatform: 'trustpilot',
        mediaType: 'image',
        mediaUrl: '/_site/images/pendant-monogram.svg',
        previewImageUrl: null,
      },
    ],
    siteVerifications: [],
    cacheControl: 'public, max-age=0, s-maxage=60, stale-while-revalidate=60',
    degraded: true,
  }
}

async function fetchPublicJson(
  backendUrl: string,
  path: string,
  publishableKey: string,
  timeoutMs = 2800,
): Promise<unknown | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // Strictly public fetch: NEVER send Cookie or Authorization headers!
    const res = await fetch(`${backendUrl}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(publishableKey ? { 'x-publishable-api-key': publishableKey } : {}),
      },
      signal: controller.signal,
    })
    if (!res.ok) return null
    return await res.json().catch(() => null)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function loadHomepageSsrData(options: {
  runtimeEnv?: Record<string, string | undefined>
  isPreview: boolean
}): Promise<HomepageSsrData> {
  const env = options.runtimeEnv ?? {}
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.PUBLIC_MEDUSA_BACKEND_URL ||
    import.meta.env.MEDUSA_BACKEND_URL ||
    import.meta.env.PUBLIC_MEDUSA_BACKEND_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')

  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    import.meta.env.MEDUSA_PUBLISHABLE_KEY ||
    import.meta.env.PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()

  if (!backendUrl) {
    return buildOfflineFallbackData()
  }

  const [
    bannersRaw,
    settingsRaw,
    topAdsRaw,
    navTreeRaw,
    reviewsRaw,
    liveSaleRaw,
    pinsRaw,
    homepageStoriesRaw,
    highCustomStoriesRaw,
    trackingConfigRaw,
  ] = await Promise.all([
    fetchPublicJson(backendUrl, '/store/homepage-banners', publishableKey, 3500),
    fetchPublicJson(backendUrl, '/store/legacy?action=homepage_settings&is_mobile=0', publishableKey, 3500),
    fetchPublicJson(backendUrl, '/store/legacy?action=top_ads', publishableKey, 2000),
    fetchPublicJson(
      backendUrl,
      '/store/legacy?action=category_tree_all&only_with_products=1&hide_empty=false&orderby=name&order=ASC',
      publishableKey,
      2500,
    ),
    fetchPublicJson(
      backendUrl,
      '/store/legacy?action=reviews&per_page=24&page=1&sort_by=date_desc&context=home',
      publishableKey,
      3000,
    ),
    fetchPublicJson(backendUrl, '/store/catalog/products?feed=live&limit=12', publishableKey, 2500),
    fetchPublicJson(backendUrl, '/store/catalog/high-custom-pins', publishableKey, 2500),
    fetchPublicJson(backendUrl, '/store/stories/homepage', publishableKey, 2000),
    fetchPublicJson(backendUrl, '/store/stories/high-custom', publishableKey, 2000),
    options.isPreview
      ? Promise.resolve(null)
      : fetchPublicJson(backendUrl, '/store/tracking/config', publishableKey, 2000),
  ])

  const fallback = buildOfflineFallbackData()
  const allFailed = !bannersRaw && !settingsRaw && !liveSaleRaw && !reviewsRaw
  if (allFailed) {
    return fallback
  }

  const banners = bannersRaw ? projectHomepageBanners(bannersRaw) : null
  const settingsRoot = asRecord(settingsRaw)
  const settingsPayload = asRecord(settingsRoot?.data) ?? settingsRoot ?? {}

  const announcements = topAdsRaw
    ? projectTopAnnouncements(topAdsRaw)
    : projectTopAnnouncements(settingsPayload)
  const navItems = navTreeRaw ? projectNavCategoryTree(navTreeRaw) : [...DEFAULT_STOREFRONT_NAV_ITEMS]

  const liveSaleProducts = extractProductsArray(liveSaleRaw).slice(0, 12)
  const rawSlides = banners ? banners.slides : projectHeroSlides(settingsPayload.slides)
  const slides = composeHomepageHeroSlides(rawSlides, {
    hasLiveSaleProducts: banners?.isLiveSale ?? liveSaleProducts.length > 0,
  })

  const hotTagsRaw = Array.isArray(settingsPayload.hot_tags) ? settingsPayload.hot_tags : []
  const hotTags: ShelfTabItem[] = []
  for (const item of hotTagsRaw) {
    const r = asRecord(item)
    const name = asString(r?.name, 60)
    const slug = typeof r?.slug === 'string' ? r.slug.trim() : ''
    if (!name || !slug) continue
    hotTags.push({
      id: String(r?.id ?? slug),
      key: slug,
      label: isNewArrivalTag(slug) ? 'New Arrival' : name,
      moreHref: isNewArrivalTag(slug)
        ? '/product-category/high-custom'
        : `/shop?tag=${encodeURIComponent(slug)}`,
    })
  }

  const collectionsRaw = Array.isArray(settingsPayload.collections) ? settingsPayload.collections : []
  const collections: ShelfTabItem[] = []
  for (const item of collectionsRaw) {
    const r = asRecord(item)
    const name = asString(r?.name, 60)
    const slug = typeof r?.slug === 'string' ? r.slug.trim() : ''
    if (!name || !slug) continue
    collections.push({
      id: String(r?.id ?? slug),
      key: slug,
      label: name,
      moreHref: `/shop?collection=${encodeURIComponent(slug)}`,
    })
  }

  const firstHotTag = hotTags[0]?.key ?? null
  const firstCollection = collections[0]?.key ?? null
  const isFirstNewArrival = isNewArrivalTag(firstHotTag)

  const pinnedItems = projectHighCustomPins(pinsRaw)
  const needNewArrivalBackfill = isFirstNewArrival && pinnedItems.length < 12

  const [hotShelfRaw, collectionShelfRaw] = await Promise.all([
    firstHotTag && (!isFirstNewArrival || needNewArrivalBackfill)
      ? fetchPublicJson(
          backendUrl,
          isFirstNewArrival
            ? '/store/catalog/products?category=high-custom&sort=date&limit=12'
            : `/store/catalog/products?tag=${encodeURIComponent(firstHotTag)}&limit=12`,
          publishableKey,
          2500,
        )
      : Promise.resolve(null),
    firstCollection
      ? fetchPublicJson(
          backendUrl,
          `/store/catalog/products?collection=${encodeURIComponent(firstCollection)}&limit=12`,
          publishableKey,
          2500,
        )
      : Promise.resolve(null),
  ])

  let initialHotTagItems: WhatsHotShelfItem[] = []
  if (isFirstNewArrival) {
    const seen = new Set<string>(
      pinnedItems
        .filter((i): i is Extract<WhatsHotShelfItem, { kind: 'product' }> => i.kind === 'product')
        .map((i) => i.product.id),
    )
    initialHotTagItems = [...pinnedItems]
    for (const prod of extractProductsArray(hotShelfRaw)) {
      if (initialHotTagItems.length >= 12) break
      if (seen.has(prod.id)) continue
      seen.add(prod.id)
      initialHotTagItems.push({ kind: 'product', key: prod.id, product: prod })
    }
  } else {
    initialHotTagItems = extractProductsArray(hotShelfRaw)
      .slice(0, 12)
      .map((product) => ({ kind: 'product', key: product.id, product }))
  }

  const initialCollectionProducts = extractProductsArray(collectionShelfRaw).slice(0, 12)

  // Category banners
  const categoryBanners: HomepageCategoryBanner[] = []
  const catsRaw = Array.isArray(settingsPayload.categories) ? settingsPayload.categories : []
  catsRaw.forEach((item, idx) => {
    const r = asRecord(item)
    const name = asString(r?.name, 80)
    if (!r || !name) return
    const slug =
      typeof r.slug === 'string' && r.slug.trim()
        ? r.slug.trim().toLowerCase()
        : name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const desktopImage = toSafeImageUrl(r.pc_image_url) ?? toSafeImageUrl(r.image_url)
    const mobileImage = toSafeImageUrl(r.mobile_image_url) ?? desktopImage
    const genericVideo = toSafeVideoUrl(r.video_url)
    const desktopVideo = toSafeVideoUrl(r.pc_video_url) ?? genericVideo
    const mobileVideo = toSafeVideoUrl(r.mobile_video_url) ?? genericVideo
    if (!desktopImage && !mobileImage && !desktopVideo && !mobileVideo) return
    categoryBanners.push({
      id: String(r.id ?? `cat-banner-${idx + 1}`),
      name,
      slug,
      href: toSafeInternalHref(r.link_url ?? r.url, `/product-category/${encodeURIComponent(slug)}`),
      desktopImage,
      mobileImage,
      desktopVideo,
      mobileVideo,
    })
  })

  // Video showcase
  const videos: HomepageVideoItem[] = []
  const videosRaw = Array.isArray(settingsPayload.videos) ? settingsPayload.videos : []
  videosRaw.forEach((item, idx) => {
    const r = asRecord(item)
    const videoUrl = toSafeVideoUrl(r?.video_url)
    if (!r || !videoUrl) return
    videos.push({
      id: `video-${idx + 1}`,
      title: asString(r.title, 120) ?? `365D4U Showcase ${idx + 1}`,
      videoUrl,
      posterUrl: toSafeImageUrl(r.poster_url),
    })
  })

  // Live ad
  let liveAd: HomepageLiveAd | null = null
  const liveAdRec = asRecord(settingsPayload.live_ad)
  if (liveAdRec) {
    const imageUrl = toSafeImageUrl(liveAdRec.image_url)
    const videoUrl = toSafeVideoUrl(liveAdRec.video_url)
    if (imageUrl || videoUrl) {
      liveAd = {
        imageUrl,
        videoUrl,
        href: liveAdRec.link_url ? toSafeInternalHref(liveAdRec.link_url, '/shop') : null,
      }
    }
  }

  // Stories resolution: published homepage -> published high-custom -> fallback baseline
  const homepageStories = projectStories(homepageStoriesRaw)
  const highCustomStories = projectStories(highCustomStoriesRaw)
  const stories =
    homepageStories !== null
      ? homepageStories
      : highCustomStories !== null
        ? highCustomStories
        : fallback.stories

  const reviews = projectReviews(reviewsRaw)
  const trackingRec = asRecord(trackingConfigRaw)
  const siteVerifications = options.isPreview
    ? []
    : sanitizeSiteVerifications(trackingRec?.site_verifications)

  const cacheControl = computeHomepageCacheControl(
    banners?.serverNow ?? null,
    banners?.nextChangeAt ?? null,
  )

  return {
    announcements,
    navItems,
    slides: slides.length > 0 ? slides : fallback.slides,
    bannerServerNow: banners?.serverNow ?? null,
    bannerNextChangeAt: banners?.nextChangeAt ?? null,
    bannerIsLiveSale: banners?.isLiveSale ?? false,
    liveAd,
    liveSaleProducts,
    stories,
    hotTags: hotTags.length > 0 ? hotTags : fallback.hotTags,
    initialHotTagItems:
      initialHotTagItems.length > 0 ? initialHotTagItems : fallback.initialHotTagItems,
    collections: collections.length > 0 ? collections : fallback.collections,
    initialCollectionProducts:
      initialCollectionProducts.length > 0
        ? initialCollectionProducts
        : fallback.initialCollectionProducts,
    categoryBanners: categoryBanners.length > 0 ? categoryBanners : fallback.categoryBanners,
    videos,
    reviews: reviews.length > 0 ? reviews : fallback.reviews,
    siteVerifications,
    cacheControl,
    degraded: false,
  }
}

export { PLACEHOLDER_JEWELRY_IMAGE }
