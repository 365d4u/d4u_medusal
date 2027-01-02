/**
 * Server-side read-only public PDP data loader, JSON-LD serializer, and Cache-Control
 * calculator for `apps/site/src/pages/product/[handle].astro`.
 *
 * Security & SEO guarantees:
 * - NEVER reads or forwards incoming request `Cookie` or `Authorization` headers.
 * - Handles canonical product match, legacy alias 308 redirect (`redirect_to`),
 *   honest 404 (`not_found`), and customer-safe error fallback.
 * - Custom Quote Product JSON-LD strictly OMITS `offers`, `price`, `lowPrice`,
 *   `availability`, and `deposit_cents` (100% parity with `apps/web`).
 */

import type { RuntimeEnvMap } from './catalog-api'
import type { StoreCustomProductPricing } from './catalog-shared'
import {
  formatOptionValueDisplayLabel,
  type GlobalPoliciesView,
  type PolicyFaqItem,
  type ProductDetailView,
  type ProductDiscussionComment,
  type ProductDiscussionPage,
  type ProductMediaItem,
  type ProductOptionGroup,
  type ProductVariantView,
  type PublicMediaAttachment,
  type PublicReviewsPage,
  type PublicStoreReview,
  type StructuredContentBlock,
} from './pdp-shared'
import {
  decodeHtmlEntities,
  toSafeImageUrl,
  toSafeVideoUrl,
} from './site-assets'

const SAFE_PRODUCT_HANDLE = /^[A-Za-z0-9._-]{1,160}$/
const PAYMENT_TYPE_TITLE_PATTERN = /payment[\s_-]*type/i

export type ProductDetailResolution =
  | { kind: 'match'; product: ProductDetailView }
  | { kind: 'redirect'; destination: string }
  | { kind: 'not_found' }
  | { kind: 'error'; status: number; message: string }

function resolveUpstreamConfig(runtimeEnv?: RuntimeEnvMap): {
  backendUrl: string
  publishableKey: string
} | null {
  const env = runtimeEnv ?? {}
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

  if (!backendUrl) return null
  return { backendUrl, publishableKey }
}

async function fetchPublicDetailed(
  path: string,
  runtimeEnv?: RuntimeEnvMap,
  timeoutMs = 4500,
): Promise<{ ok: true; status: number; data: unknown } | { ok: false; status: number; code?: string }> {
  const cfg = resolveUpstreamConfig(runtimeEnv)
  if (!cfg) return { ok: false, status: 503, code: 'CONFIG_UNAVAILABLE' }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // Strictly public GET — never send Cookie or Authorization headers!
    const res = await fetch(`${cfg.backendUrl}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(cfg.publishableKey ? { 'x-publishable-api-key': cfg.publishableKey } : {}),
      },
      signal: controller.signal,
    })
    const parsed = await res.json().catch(() => null)
    if (!res.ok) {
      const code =
        parsed && typeof parsed === 'object' && typeof (parsed as { code?: unknown }).code === 'string'
          ? String((parsed as { code: string }).code)
          : undefined
      return { ok: false, status: res.status, code }
    }
    return { ok: true, status: res.status, data: parsed }
  } catch {
    return { ok: false, status: 503, code: 'FETCH_ERROR' }
  } finally {
    clearTimeout(timer)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asCleanText(value: unknown, maxLen = 400): string | null {
  if (typeof value !== 'string') return null
  const clean = decodeHtmlEntities(value.trim())
  if (!clean) return null
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10)
    return n > 0 ? n : null
  }
  return null
}

function parseNonNegInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value)
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  return null
}

function parseCanonicalPrice(value: unknown): string | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) {
    return null
  }
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? amount.toFixed(2) : null
}

function parsePositiveAmount(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value.toFixed(2) : null
  }
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) return null
  const num = Number(cleaned)
  return Number.isFinite(num) && num > 0 ? num.toFixed(2) : null
}

function parseCustomPricing(raw: unknown): StoreCustomProductPricing | null {
  const rec = asRecord(raw)
  if (!rec || rec.pricing_mode !== 'custom_quote') return null
  const currency =
    typeof rec.currency_code === 'string' && /^[A-Za-z]{3}$/.test(rec.currency_code.trim())
      ? rec.currency_code.trim().toUpperCase()
      : 'USD'
  const depositCents = parsePositiveInt(rec.deposit_cents)
  const minCents = parsePositiveInt(rec.estimated_total_min_cents)
  const maxCents = parsePositiveInt(rec.estimated_total_max_cents)
  return {
    pricing_mode: 'custom_quote',
    currency_code: currency,
    deposit_cents: depositCents,
    estimated_total_min_cents: minCents ?? maxCents,
    estimated_total_max_cents: maxCents ?? minCents,
    estimated_price_note: asCleanText(rec.estimated_price_note, 240),
    self_serve_deposit_enabled: depositCents !== null && rec.self_serve_deposit_enabled === true,
  }
}

function stripTagsToPlainText(raw: string): string {
  return decodeHtmlEntities(
    raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function sanitizeLegacyHtmlToBlocks(
  raw: unknown,
  maxBlocks = 40,
): StructuredContentBlock[] {
  if (typeof raw !== 'string') return []
  const cleaned = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (!cleaned) return []

  const blocks: StructuredContentBlock[] = []

  const tableRows: Array<{ label: string; value: string }> = []
  const trMatches = cleaned.match(/<tr[\s\S]*?<\/tr>/gi) ?? []
  for (const rowHtml of trMatches) {
    const cellMatches = rowHtml.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) ?? []
    if (cellMatches.length >= 2) {
      const label = stripTagsToPlainText(cellMatches[0] ?? '')
      const value = stripTagsToPlainText(cellMatches.slice(1).join(' · '))
      if (label && value) tableRows.push({ label, value })
    }
  }
  if (tableRows.length > 0) {
    blocks.push({ type: 'kv', rows: tableRows })
  }

  const withoutTables = cleaned.replace(/<table[\s\S]*?<\/table>/gi, '\n')
  const tokenRegex = /<(h[1-6]|li|p|div)[^>]*>([\s\S]*?)<\/\1>/gi
  let match: RegExpExecArray | null
  let pendingList: string[] = []
  let matchedAnyTag = false

  const flushList = () => {
    if (pendingList.length > 0) {
      blocks.push({ type: 'list', items: pendingList })
      pendingList = []
    }
  }

  while ((match = tokenRegex.exec(withoutTables)) !== null) {
    matchedAnyTag = true
    const tag = match[1]!.toLowerCase()
    const inner = match[2]!
    if (tag === 'div' && /<(h[1-6]|li|p|ul|ol)\b/i.test(inner)) continue
    const text = stripTagsToPlainText(inner)
    if (!text) continue
    if (tag.startsWith('h')) {
      flushList()
      blocks.push({ type: 'heading', text })
    } else if (tag === 'li') {
      pendingList.push(text)
    } else {
      flushList()
      for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
        blocks.push({ type: 'paragraph', text: line })
      }
    }
    if (blocks.length >= maxBlocks) break
  }
  flushList()

  if (!matchedAnyTag) {
    const plain = stripTagsToPlainText(withoutTables)
    if (plain) {
      for (const line of plain.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, maxBlocks)) {
        blocks.push({ type: 'paragraph', text: line })
      }
    }
  }

  return blocks.slice(0, maxBlocks)
}

function projectCanonicalProductDetail(
  rawDetail: unknown,
  rawRegion?: unknown,
): ProductDetailView | null {
  const prod = asRecord(rawDetail)
  const regionRec = asRecord(rawRegion)
  if (!prod || !regionRec) return null

  const id = typeof prod.id === 'string' ? prod.id.trim() : ''
  const handle = typeof prod.handle === 'string' ? prod.handle.trim() : ''
  const title = asCleanText(prod.title, 200)
  if (!id || !handle || !title) return null

  if (!Object.prototype.hasOwnProperty.call(prod, 'from_price')) return null
  const fromPrice = parseCanonicalPrice(prod.from_price)
  if (prod.from_price !== null && fromPrice === null) return null
  if (typeof prod.requires_quote !== 'boolean') return null

  const rawCustomPricing = asRecord(prod.custom_pricing)
  if (!prod.requires_quote && rawCustomPricing?.pricing_mode === 'custom_quote') {
    return null
  }

  const salesChannelId =
    typeof prod.sales_channel_id === 'string' ? prod.sales_channel_id.trim() : ''
  const regionId = typeof prod.region_id === 'string' ? prod.region_id.trim() : ''
  const rawCurrency = typeof prod.currency_code === 'string' ? prod.currency_code.trim() : 'usd'
  const currencyCode = /^[a-z]{3}$/i.test(rawCurrency) ? rawCurrency.toUpperCase() : 'USD'

  if (!Array.isArray(prod.variants)) return null

  const categories: Array<{ id: string; handle: string; name: string }> = []
  if (Array.isArray(prod.categories)) {
    for (const item of prod.categories) {
      const c = asRecord(item)
      const cid = typeof c?.id === 'string' ? c.id.trim() : ''
      const chandle = typeof c?.handle === 'string' ? c.handle.trim().toLowerCase() : ''
      const cname = asCleanText(c?.name, 100)
      if (cid && chandle && cname) categories.push({ id: cid, handle: chandle, name: cname })
    }
  }

  const tags: Array<{ id: string; value: string }> = []
  if (Array.isArray(prod.tags)) {
    for (const item of prod.tags) {
      const t = asRecord(item)
      const tid = typeof t?.id === 'string' ? t.id.trim() : ''
      const tval = asCleanText(t?.value, 60)
      if (tid && tval) tags.push({ id: tid, value: tval })
    }
  }

  const media: ProductMediaItem[] = []
  const seenUrls = new Set<string>()
  let firstSafeImage: string | null = null

  const pushImage = (candidate: unknown) => {
    const safe = toSafeImageUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    if (!firstSafeImage) firstSafeImage = safe
    media.push({ id: `img-${media.length + 1}`, type: 'image', url: safe, posterUrl: null, alt: title })
  }
  const pushVideo = (candidate: unknown, explicitPoster?: unknown) => {
    const safe = toSafeVideoUrl(candidate)
    if (!safe || seenUrls.has(safe)) return
    seenUrls.add(safe)
    media.push({
      id: `vid-${media.length + 1}`,
      type: 'video',
      url: safe,
      posterUrl: toSafeImageUrl(explicitPoster) ?? firstSafeImage,
      alt: `${title} showcase video`,
    })
  }

  if (Array.isArray(prod.media)) {
    for (const item of prod.media) {
      const m = asRecord(item)
      if (!m) continue
      if (m.type === 'video') pushVideo(m.url, m.poster_url ?? m.posterUrl ?? m.preview_url)
      else if (m.type === 'image') pushImage(m.url)
    }
  }
  pushImage(prod.thumbnail)
  pushImage(prod.hover_image)
  if (firstSafeImage) {
    for (const m of media) {
      if (m.type === 'video' && !m.posterUrl) m.posterUrl = firstSafeImage
    }
  }

  const isCustomQuote = prod.requires_quote
  const customPricing = isCustomQuote ? parseCustomPricing(prod.custom_pricing) : null
  const isReadyToShip = Boolean(prod.is_ready_to_ship)
  const categoryHandleSet = new Set([
    ...categories.map((c) => c.handle),
    ...(Array.isArray(prod.category_handles)
      ? prod.category_handles
          .filter((h): h is string => typeof h === 'string')
          .map((h) => h.trim().toLowerCase())
      : []),
  ])
  const isSemiCustom = categoryHandleSet.has('semi-custom')

  const saleRec = asRecord(prod.sale)
  const isFlashSale = Boolean(saleRec?.active)
  const saleLabel =
    typeof saleRec?.label === 'string' && saleRec.label.trim()
      ? saleRec.label.trim()
      : isFlashSale
        ? saleRec?.is_live === true
          ? 'Live Offer'
          : 'Flash Offer'
        : null

  const canonicalVariants: ProductVariantView[] = []
  for (const item of prod.variants) {
    const v = asRecord(item)
    if (!v) return null
    const vid = typeof v.id === 'string' ? v.id.trim() : ''
    const vtitle = asCleanText(v.title, 160)
    const price = parseCanonicalPrice(v.price)
    if (!vid || !vtitle || !price || typeof v.in_stock !== 'boolean') return null
    if (isCustomQuote) continue
    const compareRaw = parsePositiveAmount(v.compare_at_price)
    const compareAtPrice =
      compareRaw && Number(compareRaw) > Number(price) + 0.005 ? compareRaw : null
    const optMap: Record<string, string> = {}
    if (Array.isArray(v.options)) {
      for (const voItem of v.options) {
        const vo = asRecord(voItem)
        const optId = typeof vo?.option_id === 'string' ? vo.option_id.trim() : ''
        const val = typeof vo?.value === 'string' ? vo.value.trim() : ''
        if (optId && val) optMap[optId] = val
      }
    }
    canonicalVariants.push({
      id: vid,
      title: vtitle,
      sku: typeof v.sku === 'string' && v.sku.trim() ? v.sku.trim() : null,
      price,
      compareAtPrice,
      currencyCode,
      inStock: v.in_stock,
      inventoryQuantity: null,
      image: toSafeImageUrl(v.image),
      options: optMap,
    })
  }

  canonicalVariants.sort((a, b) => Number(a.price) - Number(b.price))
  const finalVariants = isCustomQuote ? [] : canonicalVariants

  const optionOrder: Array<{ id: string; title: string; rawValues: string[] }> = []
  if (Array.isArray(prod.options)) {
    for (const item of prod.options) {
      const o = asRecord(item)
      const oid = typeof o?.id === 'string' ? o.id.trim() : ''
      const otitle = asCleanText(o?.title, 80)
      if (!oid || !otitle) continue
      const values = Array.isArray(o?.values)
        ? o.values
            .map((val) => {
              if (typeof val === 'string') return val.trim()
              const vr = asRecord(val)
              return typeof vr?.value === 'string' ? vr.value.trim() : ''
            })
            .filter(Boolean)
        : []
      optionOrder.push({ id: oid, title: otitle, rawValues: values })
    }
  }

  const optionGroups: ProductOptionGroup[] = []
  const defaultSelection: Record<string, string> = {}
  const preferredVariant = finalVariants.find((v) => v.inStock) ?? finalVariants[0] ?? null

  if (!isCustomQuote && preferredVariant) {
    for (const opt of optionOrder) {
      const availableSet = new Set<string>()
      for (const v of finalVariants) {
        const val = v.options[opt.id]
        if (val) availableSet.add(val)
      }
      if (availableSet.size === 0) continue

      const orderedValues = [
        ...opt.rawValues.filter((v) => availableSet.has(v)),
        ...[...availableSet].filter((v) => !opt.rawValues.includes(v)),
      ]
      if (orderedValues.every((v) => /^\d+(?:\.\d+)?$/.test(v))) {
        orderedValues.sort((a, b) => Number(a) - Number(b))
      }

      defaultSelection[opt.id] = preferredVariant.options[opt.id] ?? orderedValues[0]!

      const isSinglePaymentType =
        PAYMENT_TYPE_TITLE_PATTERN.test(opt.title) && orderedValues.length <= 1
      const isTrivialDefault =
        orderedValues.length <= 1 &&
        (opt.title.toLowerCase() === 'option' ||
          orderedValues[0]!.toLowerCase() === 'default' ||
          orderedValues[0]!.toLowerCase() === 'default option')

      if (isSinglePaymentType || isTrivialDefault) continue

      optionGroups.push({
        id: opt.id,
        title: opt.title,
        values: orderedValues.map((val) => ({
          value: val,
          label: formatOptionValueDisplayLabel(val),
        })),
      })
    }
  }

  const prices = finalVariants.map((v) => Number(v.price)).filter(Number.isFinite)
  const fallbackFromPrice = !isCustomQuote ? fromPrice : null
  const minPrice = prices.length > 0 ? Math.min(...prices).toFixed(2) : fallbackFromPrice
  const maxPrice = prices.length > 0 ? Math.max(...prices).toFixed(2) : fallbackFromPrice

  return {
    id,
    legacyId: null,
    handle,
    title,
    subtitle: asCleanText(prod.subtitle, 200),
    salesChannelId: salesChannelId || null,
    regionId: regionId || null,
    descriptionBlocks: sanitizeLegacyHtmlToBlocks(prod.description),
    shortDescriptionBlocks: [],
    specificationBlocks: sanitizeLegacyHtmlToBlocks(prod.specifications),
    media,
    categories,
    tags,
    isCustomQuote,
    customPricing,
    isReadyToShip,
    isSemiCustom,
    isFlashSale,
    saleLabel,
    favoritesCount: parseNonNegInt(prod.favorites_count) ?? 0,
    currencyCode,
    minPrice,
    maxPrice,
    optionGroups,
    defaultSelection,
    variants: finalVariants,
  }
}

export async function fetchProductDetailByHandle(
  rawHandle: string,
  runtimeEnv?: RuntimeEnvMap,
): Promise<ProductDetailResolution> {
  const handle = typeof rawHandle === 'string' ? rawHandle.trim() : ''
  if (!SAFE_PRODUCT_HANDLE.test(handle)) {
    return { kind: 'not_found' }
  }

  const res = await fetchPublicDetailed(
    `/store/catalog/products/${encodeURIComponent(handle)}`,
    runtimeEnv,
    5000,
  )

  if (!res.ok) {
    if (res.status === 404 && res.code !== 'CATALOG_CONTEXT_NOT_FOUND') {
      return { kind: 'not_found' }
    }
    return {
      kind: 'error',
      status: res.status,
      message: 'We are unable to load this piece right now. Please try again shortly.',
    }
  }

  const body = asRecord(res.data)
  if (!body) {
    return {
      kind: 'error',
      status: 502,
      message: 'We ran into a temporary issue loading details for this piece.',
    }
  }

  if (typeof body.redirect_to === 'string') {
    const rawDest = body.redirect_to.trim()
    const match = /^\/product\/([A-Za-z0-9._%-]{1,200})\/?$/.exec(rawDest)
    if (match?.[1]) {
      let decoded = match[1]
      try {
        decoded = decodeURIComponent(match[1])
      } catch {
        // use raw segment
      }
      if (SAFE_PRODUCT_HANDLE.test(decoded)) {
        return { kind: 'redirect', destination: `/product/${encodeURIComponent(decoded)}` }
      }
    }
    return { kind: 'error', status: 502, message: 'Unable to redirect to product.' }
  }

  const projected = projectCanonicalProductDetail(body.product, body.region)
  if (!projected) {
    return {
      kind: 'error',
      status: 502,
      message: 'We ran into a temporary issue loading details for this piece.',
    }
  }

  return { kind: 'match', product: projected }
}

export function createEmptyGlobalPolicies(): GlobalPoliciesView {
  return {
    processStandard: [],
    processCustom: [],
    shipping: [],
    refundReturns: [],
    faqs: [],
    readyToShipFaqs: [],
  }
}

export async function fetchGlobalPolicies(
  runtimeEnv?: RuntimeEnvMap,
): Promise<GlobalPoliciesView> {
  const res = await fetchPublicDetailed('/store/legacy?action=global_policies', runtimeEnv, 2800)
  if (!res.ok) return createEmptyGlobalPolicies()
  const rec = asRecord(res.data) ?? {}
  const parseFaqList = (list: unknown): PolicyFaqItem[] => {
    if (!Array.isArray(list)) return []
    const out: PolicyFaqItem[] = []
    for (const item of list) {
      const f = asRecord(item)
      const q = asCleanText(f?.question, 240)
      const a = sanitizeLegacyHtmlToBlocks(f?.answer, 12)
      if (q && a.length > 0) out.push({ question: q, answerBlocks: a })
    }
    return out
  }
  const faqsRec = asRecord(rec.faqs)
  const readyRec = asRecord(rec.ready_to_ship)
  return {
    processStandard: sanitizeLegacyHtmlToBlocks(rec.process_details),
    processFlashSale: sanitizeLegacyHtmlToBlocks(rec.process_details_for_flash_sale),
    processSemiDeposit: sanitizeLegacyHtmlToBlocks(rec.process_details_for_semi_deposit),
    faqDescription: sanitizeLegacyHtmlToBlocks(faqsRec?.description),
    processCustom: sanitizeLegacyHtmlToBlocks(rec.process_details_for_full_custom),
    shipping: sanitizeLegacyHtmlToBlocks(rec.shipping_policy),
    refundReturns: sanitizeLegacyHtmlToBlocks(rec.refund_returns),
    faqs: parseFaqList(faqsRec?.items ?? rec.faqs),
    readyToShipFaqs: parseFaqList(readyRec?.faqs),
  }
}

function redactPublicContact(text: string): string {
  return text
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted]')
}

function projectPublicMedia(rawMedia: unknown): PublicMediaAttachment[] {
  if (!Array.isArray(rawMedia)) return []
  const media: PublicMediaAttachment[] = []
  for (const item of rawMedia) {
    const m = asRecord(item)
    if (!m) continue
    const safeImg = toSafeImageUrl(m.url)
    const safeVid = toSafeVideoUrl(m.url)
    const safePreview = toSafeImageUrl(m.preview_url)
    if (m.type === 'video' && safeVid) {
      media.push({ type: 'video', url: safeVid, previewUrl: safePreview })
    } else if (safeImg) {
      media.push({ type: 'image', url: safeImg, previewUrl: null })
    } else if (safeVid) {
      media.push({ type: 'video', url: safeVid, previewUrl: safePreview })
    }
  }
  return media
}

export async function fetchStoreReviews(
  runtimeEnv?: RuntimeEnvMap,
  options: { page?: number; perPage?: number } = {},
): Promise<PublicReviewsPage> {
  const page = Math.max(1, options.page ?? 1)
  const perPage = Math.max(1, Math.min(36, options.perPage ?? 18))
  const res = await fetchPublicDetailed(
    `/store/legacy?action=reviews&page=${page}&per_page=${perPage}&sort_by=date_desc`,
    runtimeEnv,
    3000,
  )
  if (!res.ok) return { reviews: [], total: 0, currentPage: page, maxPages: 0 }
  const rec = asRecord(res.data)
  const data = asRecord(rec?.data) ?? rec
  const rawList = Array.isArray(data?.reviews)
    ? data.reviews
    : Array.isArray(data?.items)
      ? data.items
      : []

  const reviews: PublicStoreReview[] = []
  rawList.forEach((item, idx) => {
    const r = asRecord(item)
    if (!r) return
    const rawContent = asCleanText(r.content ?? r.comment ?? r.review, 3000)
    if (!rawContent) return
    const content = redactPublicContact(rawContent)
    const rawRating = typeof r.rating === 'number' ? r.rating : Number(r.rating)
    const rating =
      Number.isFinite(rawRating) && rawRating >= 1 && rawRating <= 5 ? Math.round(rawRating) : null
    const media = projectPublicMedia(r.media)
    if (media.length === 0) {
      const vid = toSafeVideoUrl(r.video_url ?? r.media_url)
      const img = toSafeImageUrl(r.image_url ?? r.media_url)
      const preview = toSafeImageUrl(r.preview_image_url ?? r.poster_url)
      if (vid) media.push({ type: 'video', url: vid, previewUrl: preview })
      else if (img) media.push({ type: 'image', url: img, previewUrl: null })
    }
    reviews.push({
      id: asCleanText(r.id, 64) ?? `rev-${idx + 1}`,
      reviewerName: asCleanText(r.reviewer_name ?? r.author ?? r.name, 80) ?? 'Verified Client',
      rating,
      title: asCleanText(r.title, 140),
      content,
      reviewDate: asCleanText(r.review_date ?? r.created_at ?? r.date, 40),
      sourcePlatform: asCleanText(r.source_platform, 30),
      media,
      helpfulCount: parseNonNegInt(r.helpful_count) ?? 0,
    })
  })

  const total = parseNonNegInt(data?.total) ?? reviews.length
  const maxPages = parseNonNegInt(data?.max_pages) ?? (total > 0 ? Math.ceil(total / perPage) : 0)
  return { reviews, total, currentPage: page, maxPages }
}

export async function fetchProductDiscussion(
  runtimeEnv: RuntimeEnvMap | undefined,
  options: { productId: string; page?: number; perPage?: number },
): Promise<ProductDiscussionPage> {
  const page = Math.max(1, options.page ?? 1)
  const perPage = Math.max(1, Math.min(20, options.perPage ?? 10))
  const res = await fetchPublicDetailed(
    `/store/legacy?action=product_discussion&product_id=${encodeURIComponent(options.productId)}&page=${page}&per_page=${perPage}`,
    runtimeEnv,
    2800,
  )
  if (!res.ok) return { threads: [], total: 0, currentPage: page, maxPages: 0 }
  const rec = asRecord(res.data)
  const data = asRecord(rec?.data) ?? rec
  const rawList = Array.isArray(data?.threads)
    ? data.threads
    : Array.isArray(data?.comments)
      ? data.comments
      : []

  const mapComment = (entry: unknown, idx: number): ProductDiscussionComment | null => {
    const c = asRecord(entry)
    if (!c) return null
    const rawContent = asCleanText(c.content ?? c.comment, 2000)
    if (!rawContent) return null
    const childrenRaw = Array.isArray(c.children)
      ? c.children
      : Array.isArray(c.replies)
        ? c.replies
        : []
    const children = childrenRaw
      .map((child, ci) => mapComment(child, ci))
      .filter((x): x is ProductDiscussionComment => x !== null)
    return {
      id: asCleanText(c.id, 64) ?? `qa-${idx + 1}`,
      productId: options.productId,
      parentId: asCleanText(c.parent_id, 64),
      reviewerName: asCleanText(c.reviewer_name ?? c.author ?? c.name, 80) ?? 'Client',
      isOfficial: c.is_official === true || c.is_admin === true,
      content: redactPublicContact(rawContent),
      reviewDate: asCleanText(c.review_date ?? c.created_at ?? c.date, 40),
      media: projectPublicMedia(c.media),
      children,
    }
  }

  const threads = rawList
    .map((entry, idx) => mapComment(entry, idx))
    .filter((x): x is ProductDiscussionComment => x !== null)
  const total = parseNonNegInt(data?.total) ?? threads.length
  const maxPages = parseNonNegInt(data?.max_pages) ?? (total > 0 ? Math.ceil(total / perPage) : 0)
  return { threads, total, currentPage: page, maxPages }
}

/**
 * Builds Schema.org Product / ProductGroup JSON-LD with strict custom-quote SEO safety:
 * - Custom Quote items (`isCustomQuote === true` OR `customPricing.pricing_mode === 'custom_quote'`)
 *   emit descriptive `Product` metadata ONLY and NEVER emit `offers`, `price`,
 *   `lowPrice`, `availability`, or `deposit_cents`.
 */
export function buildProductJsonLdString(
  product: ProductDetailView,
  siteOrigin = 'https://www.365d4u.com',
): string {
  const cleanOrigin = siteOrigin.replace(/\/+$/, '')
  const canonicalUrl = `${cleanOrigin}/product/${encodeURIComponent(product.handle)}`
  const images = product.media
    .filter((m) => m.type === 'image' && m.url.startsWith('https://'))
    .map((m) => m.url)
  const isQuoteProduct =
    product.isCustomQuote || product.customPricing?.pricing_mode === 'custom_quote'
  const description =
    product.subtitle?.trim() ||
    (isQuoteProduct
      ? `${product.title} — bespoke custom fine jewelry crafted to order by 365D4U with 48h 3D CAD approval and 1.5-year warranty.`
      : `${product.title} — fine jewelry by 365D4U backed by our 1.5-year free warranty and insured express shipping.`)

  const brand = { '@type': 'Brand', name: '365D4U' }

  let payload: Record<string, unknown>

  if (isQuoteProduct) {
    // STRICT INVARIANT: ZERO offers / price / lowPrice / availability on Custom Quote products
    payload = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      description,
      url: canonicalUrl,
      ...(images.length > 0 ? { image: images } : {}),
      brand,
    }
  } else {
    const payableVariants = product.variants.filter((v) => {
      const n = Number(v.price)
      return Number.isFinite(n) && n > 0
    })

    const buildOffer = (v: ProductVariantView) => ({
      '@type': 'Offer',
      url: canonicalUrl,
      priceCurrency: (v.currencyCode || product.currencyCode || 'USD').toUpperCase(),
      price: v.price,
      itemCondition: 'https://schema.org/NewCondition',
      availability: v.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
    })

    if (payableVariants.length === 1) {
      const v = payableVariants[0]!
      payload = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        productID: v.id,
        ...(v.sku ? { sku: v.sku } : {}),
        name: product.title,
        description,
        url: canonicalUrl,
        ...(images.length > 0 ? { image: images } : {}),
        brand,
        offers: buildOffer(v),
      }
    } else if (payableVariants.length > 1) {
      payload = {
        '@context': 'https://schema.org',
        '@type': 'ProductGroup',
        productGroupID: product.id,
        name: product.title,
        description,
        url: canonicalUrl,
        ...(images.length > 0 ? { image: images } : {}),
        brand,
        hasVariant: payableVariants.map((v) => ({
          '@type': 'Product',
          productID: v.id,
          ...(v.sku ? { sku: v.sku } : {}),
          name: `${product.title} - ${v.title}`,
          description,
          url: canonicalUrl,
          ...(images.length > 0 ? { image: images } : {}),
          brand,
          offers: buildOffer(v),
        })),
      }
    } else {
      payload = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.title,
        description,
        url: canonicalUrl,
        ...(images.length > 0 ? { image: images } : {}),
        brand,
      }
    }
  }

  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function computePdpCacheControl(options: {
  isPreview: boolean
  isFlashSale: boolean
}): string {
  if (options.isPreview) return 'private, no-store, max-age=0'
  if (options.isFlashSale) {
    return 'public, max-age=0, s-maxage=30, stale-while-revalidate=60'
  }
  return 'public, max-age=0, s-maxage=60, stale-while-revalidate=120'
}
