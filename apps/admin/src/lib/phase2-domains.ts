import { catalogVideoDimensions } from '@d4u/contracts'
import type { UploadDimensions } from '@d4u/contracts/media-upload'
import type {
  AdminProductCategory,
  AdminProductCategoryRef,
  AdminProductSummary,
  AdminProductVariant,
  AdminProductVariantPrice,
  CustomProductPricingDisplay,
  CustomProductPricingMode,
  ProductAttributesRecord,
  ReviewStatus,
  StoreCustomProductPricing,
  StoreReviewRecord,
} from './admin-types'
import { formatMinorAmount, formatMoney, MAX_AMOUNT_CENTS, parseMajorToCents } from './format'
import {
  validateClientAdminR2UploadUrl,
  type AdminR2UploadKind,
} from './r2-upload-url'

export const MAX_ESTIMATED_PRICE_NOTE_LENGTH = 240
export const MAX_ORDER_CENTS = MAX_AMOUNT_CENTS
export const OFFICIAL_SUPPORT_NAME = '365D4U Support'
/** @deprecated Use OFFICIAL_SUPPORT_NAME instead. */
export const OFFICIAL_CONCIERGE_NAME = OFFICIAL_SUPPORT_NAME
export const MAX_R2_VIDEO_BYTES = 50 * 1024 * 1024 // 50 MiB matching apps/backend/src/lib/r2-video-upload.ts
export const MAX_RAW_BROWSER_VIDEO_BYTES = 500 * 1024 * 1024 // 500 MiB raw input safety ceiling before browser optimization
export const MIN_R2_VIDEO_BYTES = 12

export type ProductPricingSavePayload = StoreCustomProductPricing & {
  self_serve_deposit_enabled: boolean
}

export interface ProductPricingFormState {
  pricing_mode: CustomProductPricingMode
  currency_code: string
  deposit_major: string
  estimated_min_major: string
  estimated_max_major: string
  estimated_price_note: string
  self_serve_deposit_enabled: boolean
  self_serve_deposit_opted_out?: boolean
}

export type ProductPricingFieldErrorKey =
  | 'deposit'
  | 'estimated_min'
  | 'estimated_max'
  | 'range'
  | 'deposit_exceeds_min'
  | 'note'

export interface ProductPricingValidationResult {
  valid: boolean
  payload: ProductPricingSavePayload | null
  display: CustomProductPricingDisplay | null
  noteLength: number
  errors: Partial<Record<ProductPricingFieldErrorKey, string>>
}

export function formatCentsForPricingInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return ''
  const rounded = Math.trunc(cents)
  if (rounded <= 0) return ''
  if (rounded % 100 === 0) return String(rounded / 100)
  const whole = Math.floor(rounded / 100)
  const frac = String(rounded % 100).padStart(2, '0')
  return `${whole}.${frac}`
}

export function hasPositiveDepositMajor(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return parseMajorToCents(trimmed, { allowZero: false, maxCents: MAX_ORDER_CENTS }) !== null
}

export function isSelfServeDepositEligible(form: ProductPricingFormState): boolean {
  return form.pricing_mode === 'custom_quote' && hasPositiveDepositMajor(form.deposit_major)
}

export function isStoredSpecSelfServeEnabled(
  pricing: StoreCustomProductPricing | null | undefined
): boolean {
  if (!pricing || pricing.pricing_mode !== 'custom_quote') return false
  const depositCents = pricing.deposit_cents
  if (depositCents === null || depositCents === undefined || !Number.isFinite(depositCents)) {
    return false
  }
  if (Math.trunc(depositCents) <= 0) return false
  return pricing.self_serve_deposit_enabled ?? true
}

export function buildProductPricingFormState(
  pricing: StoreCustomProductPricing | null | undefined
): ProductPricingFormState {
  const currency = (pricing?.currency_code || 'usd').trim().toLowerCase() || 'usd'
  const pricingMode: CustomProductPricingMode =
    pricing?.pricing_mode === 'custom_quote' ? 'custom_quote' : 'standard'
  const depositMajor = formatCentsForPricingInput(pricing?.deposit_cents)
  const hasDeposit = pricingMode === 'custom_quote' && depositMajor !== ''
  const explicitOptOut = hasDeposit && pricing?.self_serve_deposit_enabled === false
  return {
    pricing_mode: pricingMode,
    currency_code: currency,
    deposit_major: depositMajor,
    estimated_min_major: formatCentsForPricingInput(pricing?.estimated_total_min_cents),
    estimated_max_major: formatCentsForPricingInput(pricing?.estimated_total_max_cents),
    estimated_price_note: pricing?.estimated_price_note ?? '',
    self_serve_deposit_enabled: hasDeposit ? !explicitOptOut : false,
    self_serve_deposit_opted_out: explicitOptOut,
  }
}

export function updateProductPricingMode(
  form: ProductPricingFormState,
  pricingMode: CustomProductPricingMode
): ProductPricingFormState {
  if (form.pricing_mode === pricingMode) return form
  const wasEligible = isSelfServeDepositEligible(form)
  const optedOut =
    form.self_serve_deposit_opted_out ?? (wasEligible && !form.self_serve_deposit_enabled)
  if (pricingMode === 'standard') {
    return {
      ...form,
      pricing_mode: 'standard',
      self_serve_deposit_enabled: false,
      self_serve_deposit_opted_out: optedOut,
    }
  }
  const nextEligible = hasPositiveDepositMajor(form.deposit_major)
  return {
    ...form,
    pricing_mode: 'custom_quote',
    self_serve_deposit_enabled: nextEligible ? !optedOut : false,
    self_serve_deposit_opted_out: optedOut,
  }
}

export function updateProductPricingDeposit(
  form: ProductPricingFormState,
  depositMajor: string
): ProductPricingFormState {
  const wasEligible = isSelfServeDepositEligible(form)
  const optedOut =
    form.self_serve_deposit_opted_out ?? (wasEligible && !form.self_serve_deposit_enabled)
  const nextEligible = form.pricing_mode === 'custom_quote' && hasPositiveDepositMajor(depositMajor)
  if (!nextEligible) {
    return {
      ...form,
      deposit_major: depositMajor,
      self_serve_deposit_enabled: false,
      self_serve_deposit_opted_out: optedOut,
    }
  }
  return {
    ...form,
    deposit_major: depositMajor,
    self_serve_deposit_enabled: !optedOut,
    self_serve_deposit_opted_out: optedOut,
  }
}

export function updateProductPricingSelfServe(
  form: ProductPricingFormState,
  enabled: boolean
): ProductPricingFormState {
  if (!isSelfServeDepositEligible(form)) {
    return {
      ...form,
      self_serve_deposit_enabled: false,
    }
  }
  return {
    ...form,
    self_serve_deposit_enabled: enabled,
    self_serve_deposit_opted_out: !enabled,
  }
}

export function formatCustomProductPricingDisplay(
  pricing: StoreCustomProductPricing
): CustomProductPricingDisplay {
  const currencyCode = (pricing.currency_code || 'usd').trim().toLowerCase() || 'usd'
  const money = (amount: number) =>
    formatMoney(amount, currencyCode, { compactWhole: amount % 100 === 0 })
  const deposit = pricing.deposit_cents === null ? null : money(pricing.deposit_cents)
  const min = pricing.estimated_total_min_cents
  const max = pricing.estimated_total_max_cents
  const estimate = min ?? max
  const isRange = min !== null && max !== null && min !== max
  const rangeLabel = isRange
    ? `${money(min)} – ${money(max)}`
    : estimate === null
      ? null
      : money(estimate)

  return {
    kind: isRange ? 'range' : rangeLabel ? 'single' : deposit ? 'deposit_only' : 'quote_only',
    primary_label: rangeLabel ? `Est. ${rangeLabel}` : 'Custom Quote',
    range_label: rangeLabel,
    deposit_label: deposit ? `Start with ${deposit} Deposit` : null,
    deposit_amount_label: deposit,
    deposit_credit_note: deposit ? '100% credited toward your final piece' : null,
    card_secondary_label: !deposit
      ? 'Made to order · Request a quote'
      : rangeLabel
        ? `${deposit} deposit to start`
        : `Start with ${deposit} deposit`,
  }
}

function parseOptionalPositiveMajor(raw: string): { valid: boolean; cents: number | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, cents: null }
  const parsed = parseMajorToCents(trimmed, { allowZero: false, maxCents: MAX_ORDER_CENTS })
  if (parsed === null) return { valid: false, cents: null }
  return { valid: true, cents: parsed }
}

function parseOptionalDepositMajor(raw: string): { valid: boolean; cents: number | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, cents: null }
  const nonNegative = parseMajorToCents(trimmed, { allowZero: true, maxCents: MAX_ORDER_CENTS })
  if (nonNegative !== null) {
    return { valid: true, cents: nonNegative > 0 ? nonNegative : null }
  }
  const negMatch = /^(?:-\s*\$?\s*|\$\s*-\s*)(\S.*)$/.exec(trimmed)
  if (negMatch && !negMatch[1].startsWith('$')) {
    const magnitude = parseMajorToCents(negMatch[1], {
      allowZero: true,
      maxCents: MAX_ORDER_CENTS,
    })
    if (magnitude !== null) {
      return { valid: true, cents: null }
    }
  }
  return { valid: false, cents: null }
}

export function validateProductPricingForm(
  form: ProductPricingFormState,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): ProductPricingValidationResult {
  const currencyCode = (form.currency_code || 'usd').trim().toLowerCase() || 'usd'
  const trimmedNote = form.estimated_price_note.trim()
  const noteLength = Array.from(trimmedNote).length
  const isEn = locale === 'en'

  if (form.pricing_mode === 'standard') {
    return {
      valid: true,
      payload: {
        pricing_mode: 'standard',
        currency_code: currencyCode,
        deposit_cents: null,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      display: null,
      noteLength: 0,
      errors: {},
    }
  }

  const errors: Partial<Record<ProductPricingFieldErrorKey, string>> = {}
  const maxFormatted = formatMoney(MAX_ORDER_CENTS, currencyCode)

  const depositParsed = parseOptionalDepositMajor(form.deposit_major)
  if (!depositParsed.valid) {
    errors.deposit = isEn
      ? `Enter a valid deposit amount (up to ${maxFormatted}, max 2 decimals; 0 or empty clears deposit).`
      : `请输入合法的启动定金金额（上限 ${maxFormatted}，最多两位小数；填 0 或留空则不设启动定金）。`
  }

  const minParsed = parseOptionalPositiveMajor(form.estimated_min_major)
  if (!minParsed.valid) {
    errors.estimated_min = isEn
      ? `Estimated minimum must be a positive amount (up to ${maxFormatted}).`
      : `预估最低总价须为大于 0 的合法金额（上限 ${maxFormatted}）。`
  }

  const maxParsed = parseOptionalPositiveMajor(form.estimated_max_major)
  if (!maxParsed.valid) {
    errors.estimated_max = isEn
      ? `Estimated maximum must be a positive amount (up to ${maxFormatted}).`
      : `预估最高总价须为大于 0 的合法金额（上限 ${maxFormatted}）。`
  }

  if (
    minParsed.valid &&
    maxParsed.valid &&
    minParsed.cents !== null &&
    maxParsed.cents !== null &&
    minParsed.cents > maxParsed.cents
  ) {
    errors.range = isEn
      ? 'Estimated minimum cannot exceed estimated maximum.'
      : '预估最低总价不能大于预估最高总价。'
  }

  const lowerBound =
    minParsed.valid && minParsed.cents !== null
      ? minParsed.cents
      : maxParsed.valid && maxParsed.cents !== null
        ? maxParsed.cents
        : null

  if (
    depositParsed.valid &&
    depositParsed.cents !== null &&
    lowerBound !== null &&
    !errors.range &&
    depositParsed.cents > lowerBound
  ) {
    const minStr = formatMoney(lowerBound, currencyCode)
    errors.deposit_exceeds_min = isEn
      ? `Deposit cannot exceed the estimated minimum (${minStr}).`
      : `启动定金不能高于预估最低总价（${minStr}）。`
  }

  if (noteLength > MAX_ESTIMATED_PRICE_NOTE_LENGTH) {
    errors.note = isEn
      ? `Price note must be at most ${MAX_ESTIMATED_PRICE_NOTE_LENGTH} characters (currently ${noteLength}).`
      : `估价备注最多 ${MAX_ESTIMATED_PRICE_NOTE_LENGTH} 字符（当前 ${noteLength}）。`
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      payload: null,
      display: null,
      noteLength,
      errors,
    }
  }

  const minFinal = minParsed.cents ?? maxParsed.cents
  const maxFinal = maxParsed.cents ?? minParsed.cents
  const payload: ProductPricingSavePayload = {
    pricing_mode: 'custom_quote',
    currency_code: currencyCode,
    deposit_cents: depositParsed.cents,
    estimated_total_min_cents: minFinal,
    estimated_total_max_cents: maxFinal,
    estimated_price_note: trimmedNote || null,
    self_serve_deposit_enabled:
      depositParsed.cents !== null && Boolean(form.self_serve_deposit_enabled),
  }

  return {
    valid: true,
    payload,
    display: formatCustomProductPricingDisplay(payload),
    noteLength,
    errors: {},
  }
}

export const PRODUCT_ATTRIBUTE_TEXT_KEYS = [
  'specifications',
  'short_description',
  'personal_summary',
  'checkout_summary',
  'cd_no',
] as const

export const PRODUCT_ATTRIBUTE_FLAG_KEYS = [
  'is_semi',
  'is_ready_to_ship',
  'semi_deposit',
  'full_payment_only',
  'show_on_checkout',
] as const

export function storedMediaSize(width: unknown, height: unknown) {
  const pair = catalogVideoDimensions(width, height)
  return { width: pair.video_width, height: pair.video_height }
}

export function videoSlotPatch(slot: 'catalog_cover_video' | 'video', url: string, size?: UploadDimensions) {
  const pair = storedMediaSize(url.trim() ? size?.width : null, size?.height)
  return slot === 'video'
    ? { video: url, detailSizeUrl: url, video_width: pair.width, video_height: pair.height }
    : { catalog_cover_video: url, coverSizeUrl: url, cover_video_width: pair.width, cover_video_height: pair.height }
}

export function normalizeProductAttributes(
  raw: Record<string, unknown> | null | undefined
): ProductAttributesRecord {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const fullPaymentOnly =
    src.semi_full_payment_only !== undefined
      ? Boolean(src.semi_full_payment_only)
      : Boolean(src.full_payment_only)
  const sortNum = Number(src.sort)
  const freshWeight = src.fresh_drops_weight
  const cover = typeof src.catalog_cover_video === 'string' ? src.catalog_cover_video : ''
  const detail = typeof src.video === 'string' ? src.video : ''
  const coverSize = src.coverSizeUrl == null || src.coverSizeUrl === cover
    ? storedMediaSize(src.cover_video_width, src.cover_video_height) : undefined
  const detailSize = src.detailSizeUrl == null || src.detailSizeUrl === detail
    ? storedMediaSize(src.video_width, src.video_height) : undefined
  return {
    specifications: typeof src.specifications === 'string' ? src.specifications : '',
    short_description: typeof src.short_description === 'string' ? src.short_description : '',
    personal_summary: typeof src.personal_summary === 'string' ? src.personal_summary : '',
    checkout_summary: typeof src.checkout_summary === 'string' ? src.checkout_summary : '',
    cd_no: typeof src.cd_no === 'string' ? src.cd_no : '',
    is_semi: Boolean(src.is_semi),
    is_ready_to_ship: Boolean(src.is_ready_to_ship),
    semi_deposit: Boolean(src.semi_deposit),
    full_payment_only: fullPaymentOnly,
    semi_full_payment_only: fullPaymentOnly,
    show_on_checkout: Boolean(src.show_on_checkout),
    sort: Number.isFinite(sortNum) ? sortNum : 0,
    fresh_drops_weight: typeof freshWeight === 'number' && Number.isSafeInteger(freshWeight) && freshWeight >= 0 ? freshWeight : 0,
    catalog_cover_video: cover,
    coverSizeUrl: cover,
    cover_video_width: cover.trim() ? coverSize?.width ?? null : null,
    cover_video_height: cover.trim() ? coverSize?.height ?? null : null,
    video: detail,
    detailSizeUrl: detail,
    video_width: detail.trim() ? detailSize?.width ?? null : null,
    video_height: detail.trim() ? detailSize?.height ?? null : null,
  }
}

export interface ProductVideoBaseline {
  catalog_cover_video: string
  video: string
}

function normalizeUnreservedPercentEncoding(pathname: string): string {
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

export function normalizeComparableVideoUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !/^https:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    parsed.hash = ''
    return `${parsed.origin}${normalizeUnreservedPercentEncoding(parsed.pathname)}${parsed.search}`
  } catch {
    return null
  }
}

export function areProductVideoUrlsDuplicate(
  coverVideo: string | null | undefined,
  detailVideo: string | null | undefined
): boolean {
  const normCover = normalizeComparableVideoUrl(coverVideo)
  const normDetail = normalizeComparableVideoUrl(detailVideo)
  return Boolean(normCover && normDetail && normCover === normDetail)
}

/**
 * Builds a partial-video save payload for `POST /api/admin/store-management/product-attributes`:
 * - Always submits non-video extended attributes.
 * - Includes `catalog_cover_video` + `expected_catalog_cover_video` ONLY if the cover slot changed
 *   relative to its loaded baseline (never silently clears another session's newly saved cover).
 * - Includes `video` + `expected_video` ONLY if the detail showcase slot changed relative to baseline.
 */
export function buildProductAttributesSavePayload(
  current: ProductAttributesRecord,
  baseline: ProductVideoBaseline
): Record<string, unknown> {
  const normalized = normalizeProductAttributes(current)
  const payload: Record<string, unknown> = {
    specifications: normalized.specifications,
    short_description: normalized.short_description,
    personal_summary: normalized.personal_summary,
    checkout_summary: normalized.checkout_summary,
    cd_no: normalized.cd_no,
    is_semi: normalized.is_semi,
    is_ready_to_ship: normalized.is_ready_to_ship,
    semi_deposit: normalized.semi_deposit,
    full_payment_only: normalized.full_payment_only,
    semi_full_payment_only: normalized.semi_full_payment_only,
    show_on_checkout: normalized.show_on_checkout,
    sort: normalized.sort,
    fresh_drops_weight: normalized.fresh_drops_weight,
  }

  const nextCover = normalized.catalog_cover_video.trim()
  const baseCover = baseline.catalog_cover_video.trim()
  if (nextCover !== baseCover) {
    payload.catalog_cover_video = nextCover
    payload.expected_catalog_cover_video = baseCover
    payload.cover_video_width = normalized.cover_video_width
    payload.cover_video_height = normalized.cover_video_height
  }

  const nextDetail =
    normalized.video === baseline.video ? normalized.video : normalized.video.trim()
  if (nextDetail !== baseline.video) {
    payload.video = nextDetail
    payload.expected_video = baseline.video
    payload.video_width = normalized.video_width
    payload.video_height = normalized.video_height
  }

  return payload
}

export function resolveSavedProductAttributesFromResponse(
  submittedAttrs: ProductAttributesRecord,
  previousBaseline: ProductVideoBaseline,
  responseProduct: Pick<AdminProductSummary, 'metadata'> | undefined
): { attrs: ProductAttributesRecord; baseline: ProductVideoBaseline } {
  const normalized = normalizeProductAttributes(submittedAttrs)
  const meta =
    responseProduct?.metadata &&
    typeof responseProduct.metadata === 'object' &&
    !Array.isArray(responseProduct.metadata)
      ? (responseProduct.metadata as Record<string, unknown>)
      : null
  const legacy =
    meta?.legacy && typeof meta.legacy === 'object' && !Array.isArray(meta.legacy)
      ? (meta.legacy as Record<string, unknown>)
      : null

  const coverVideo = meta
    ? typeof meta.catalog_cover_video === 'string'
      ? meta.catalog_cover_video
      : ''
    : normalized.catalog_cover_video.trim()

  const detailVideo = legacy
    ? typeof legacy.video === 'string'
      ? legacy.video
      : ''
    : normalized.video === previousBaseline.video
      ? previousBaseline.video
      : normalized.video.trim()

  return {
    attrs: {
      ...normalized,
      ...videoSlotPatch('catalog_cover_video', coverVideo, meta
        ? storedMediaSize(meta.catalog_cover_video_width, meta.catalog_cover_video_height)
        : storedMediaSize(normalized.cover_video_width, normalized.cover_video_height)),
      ...videoSlotPatch('video', detailVideo, legacy
        ? storedMediaSize(legacy.video_width, legacy.video_height)
        : storedMediaSize(normalized.video_width, normalized.video_height)),
    },
    baseline: {
      catalog_cover_video: coverVideo,
      video: detailVideo,
    },
  }
}

/**
 * Safely shallow-merges a metadata patch (and nested `legacy` patch) into existing product metadata,
 * guaranteeing unrelated top-level keys and unknown `metadata.legacy.*` keys are NEVER wiped.
 */
export function mergeProductMetadataSafely(
  existingMetadata: Record<string, unknown> | null | undefined,
  patch: {
    topLevel?: Record<string, unknown>
    legacy?: Record<string, unknown>
  }
): Record<string, unknown> {
  const base =
    existingMetadata && typeof existingMetadata === 'object' && !Array.isArray(existingMetadata)
      ? { ...existingMetadata }
      : {}
  if (patch.topLevel) {
    Object.assign(base, patch.topLevel)
  }
  if (patch.legacy) {
    const existingLegacy =
      base.legacy && typeof base.legacy === 'object' && !Array.isArray(base.legacy)
        ? (base.legacy as Record<string, unknown>)
        : {}
    base.legacy = {
      ...existingLegacy,
      ...patch.legacy,
    }
  }
  return base
}

export interface CategoryTreeNode {
  category: AdminProductCategory
  depth: number
  hasChildren: boolean
  ancestorIds: string[]
  productCount: number
  visibilityKind: 'public_active' | 'inactive' | 'internal'
}

export function classifyCategoryVisibility(
  cat: Pick<AdminProductCategory, 'is_active' | 'is_internal'>
): 'public_active' | 'inactive' | 'internal' {
  if (cat.is_internal === true) return 'internal'
  if (cat.is_active === false) return 'inactive'
  return 'public_active'
}

/**
 * Projects a flat or partially nested Medusa product-categories list into a deterministic,
 * cycle-safe indented tree array ordered by `rank` asc then `name` asc.
 */
export function projectCategoryTree(categories: readonly AdminProductCategory[]): CategoryTreeNode[] {
  const byId = new Map<string, AdminProductCategory>()
  for (const cat of categories) {
    if (cat?.id) byId.set(cat.id, cat)
  }

  const childrenByParent = new Map<string | null, AdminProductCategory[]>()
  for (const cat of byId.values()) {
    const parentId =
      cat.parent_category_id && byId.has(cat.parent_category_id) && cat.parent_category_id !== cat.id
        ? cat.parent_category_id
        : null
    const bucket = childrenByParent.get(parentId)
    if (bucket) bucket.push(cat)
    else childrenByParent.set(parentId, [cat])
  }

  const sortBucket = (list: AdminProductCategory[]) =>
    list.sort((a, b) => {
      const rankA = typeof a.rank === 'number' && Number.isFinite(a.rank) ? a.rank : Number.MAX_SAFE_INTEGER
      const rankB = typeof b.rank === 'number' && Number.isFinite(b.rank) ? b.rank : Number.MAX_SAFE_INTEGER
      if (rankA !== rankB) return rankA - rankB
      return (a.name || '').localeCompare(b.name || '')
    })

  for (const list of childrenByParent.values()) {
    sortBucket(list)
  }

  const result: CategoryTreeNode[] = []
  const visited = new Set<string>()

  const visit = (cat: AdminProductCategory, depth: number, ancestorIds: string[]) => {
    if (visited.has(cat.id)) return
    visited.add(cat.id)
    const kids = childrenByParent.get(cat.id) || []
    result.push({
      category: cat,
      depth,
      hasChildren: kids.length > 0,
      ancestorIds,
      productCount: Array.isArray(cat.products) ? cat.products.length : 0,
      visibilityKind: classifyCategoryVisibility(cat),
    })
    for (const child of kids) {
      visit(child, depth + 1, [...ancestorIds, cat.id])
    }
  }

  for (const root of childrenByParent.get(null) || []) {
    visit(root, 0, [])
  }
  // Safety net: if a cycle prevented any node from being reached from root, append at depth 0
  for (const cat of byId.values()) {
    if (!visited.has(cat.id)) {
      visit(cat, 0, [])
    }
  }

  return result
}

export interface PendingQueueItem {
  source: 'reviews' | 'product-reviews'
  key: string
  review: StoreReviewRecord
}

export function buildPendingModerationQueue(
  storeReviews: readonly StoreReviewRecord[],
  productReviews: readonly StoreReviewRecord[]
): PendingQueueItem[] {
  const merged: PendingQueueItem[] = []
  for (const r of storeReviews) {
    if ((r.status || 'approved') === 'pending') {
      merged.push({ source: 'reviews', key: `reviews:${r.id}`, review: r })
    }
  }
  for (const r of productReviews) {
    if ((r.status || 'approved') === 'pending') {
      merged.push({ source: 'product-reviews', key: `product-reviews:${r.id}`, review: r })
    }
  }
  return merged.sort((a, b) =>
    String(b.review.review_date || '').localeCompare(String(a.review.review_date || ''))
  )
}

export interface ProductCommentThread {
  root: StoreReviewRecord
  replies: StoreReviewRecord[]
  missingParentId?: string
}

export function buildProductCommentThreads(
  comments: readonly StoreReviewRecord[]
): ProductCommentThread[] {
  const byId = new Map<string, StoreReviewRecord>()
  for (const c of comments) byId.set(c.id, c)

  const repliesByRoot = new Map<string, StoreReviewRecord[]>()
  const roots: Array<{ record: StoreReviewRecord; missingParentId?: string }> = []

  for (const c of comments) {
    const parentId = c.parent_id?.trim() || ''
    if (!parentId || parentId === c.id) {
      roots.push({ record: c })
    } else if (!byId.has(parentId)) {
      // Cross-page reply whose parent is not on this page: preserve parent reference explicitly!
      roots.push({ record: c, missingParentId: parentId })
    } else {
      let ancestorId = parentId
      const seen = new Set<string>([c.id])
      while (ancestorId) {
        if (seen.has(ancestorId)) break
        seen.add(ancestorId)
        const parent = byId.get(ancestorId)
        const nextParentId = parent?.parent_id?.trim() || ''
        if (!nextParentId || !byId.has(nextParentId)) break
        ancestorId = nextParentId
      }
      const bucket = repliesByRoot.get(ancestorId)
      if (bucket) bucket.push(c)
      else repliesByRoot.set(ancestorId, [c])
    }
  }

  return roots.map(({ record, missingParentId }) => ({
    root: record,
    replies: (repliesByRoot.get(record.id) || []).sort((a, b) =>
      String(a.review_date || '').localeCompare(String(b.review_date || ''))
    ),
    ...(missingParentId ? { missingParentId } : {}),
  }))
}

const LEGACY_WP_OFFICIAL_AUTHOR_NAMES: ReadonlySet<string> = new Set([
  'customer service',
  '365d4u',
  'custom365d',
])

/**
 * Strictly mirrors `apps/web/src/lib/catalog-api.ts` `isTrustedOfficialDiscussionAuthor`:
 * Trusted ONLY when backend sets `is_official === true` / `author_role === 'official'`,
 * OR historical WooCommerce import (`id.startsWith('wp-comment-')`) with exact legacy author name.
 * NEVER infers official status from arbitrary display-name substrings.
 */
export function isTrustedOfficialDiscussionAuthor(
  review: Pick<StoreReviewRecord, 'id' | 'reviewer_name' | 'is_official' | 'author_role'>
): boolean {
  if (review.is_official === true) return true
  if (
    typeof review.author_role === 'string' &&
    review.author_role.trim().toLowerCase() === 'official'
  ) {
    return true
  }
  if (
    typeof review.id === 'string' &&
    review.id.startsWith('wp-comment-') &&
    typeof review.reviewer_name === 'string'
  ) {
    return LEGACY_WP_OFFICIAL_AUTHOR_NAMES.has(review.reviewer_name.trim().toLowerCase())
  }
  return false
}

// ---------------------------------------------------------------------------
// P0-1: Lossless Variant Base USD Price Detection & Replacement Payload Builder
// ---------------------------------------------------------------------------

const ZERO_DECIMAL_CURRENCIES = new Set(['jpy', 'krw', 'vnd', 'clp', 'twd', 'bif', 'gnf'])
const THREE_DECIMAL_CURRENCIES = new Set(['bhd', 'jod', 'kwd', 'omr', 'tnd'])

export function getCurrencyMinorDigits(currencyCode: string): number {
  const code = currencyCode.trim().toLowerCase()
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3
  return 2
}

/**
 * Formats a Medusa native order total (major units) with exact currency precision.
 * P1-4: When `currency_code` is missing or empty, NEVER guess USD!
 */
export function formatNativeOrderMajorAmount(
  total: number | null | undefined,
  currencyCode: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  if (total === null || total === undefined || !Number.isFinite(total)) return '—'
  const cleanCode = typeof currencyCode === 'string' ? currencyCode.trim().toLowerCase() : ''
  if (!cleanCode) {
    const formattedNum = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: Number.isInteger(total) ? 0 : 2,
      maximumFractionDigits: 3,
    }).format(total)
    return locale === 'en' ? `${formattedNum} (Missing currency)` : `${formattedNum}（缺失币种）`
  }
  const digits = getCurrencyMinorDigits(cleanCode)
  const minor = Math.round(total * 10 ** digits)
  return formatMinorAmount(minor, cleanCode, digits)
}

export function isPlainBaseUsdPrice(price: AdminProductVariantPrice): boolean {
  if ((price.currency_code || '').trim().toLowerCase() !== 'usd') return false
  if (price.price_list_id !== undefined && price.price_list_id !== null) return false
  if (price.min_quantity !== undefined && price.min_quantity !== null) return false
  if (price.max_quantity !== undefined && price.max_quantity !== null) return false
  if (price.rules && typeof price.rules === 'object' && Object.keys(price.rules).length > 0) {
    return false
  }
  return true
}

export type EditableVariantBaseUsdResolution =
  | { kind: 'found'; price: AdminProductVariantPrice; index: number }
  | { kind: 'ambiguous'; matchCount: number }
  | { kind: 'no_base_usd'; existingPrices: AdminProductVariantPrice[] }

export function resolveEditableVariantBaseUsdPrice(
  variant: Pick<AdminProductVariant, 'prices'>
): EditableVariantBaseUsdResolution {
  const prices = Array.isArray(variant.prices) ? variant.prices : []
  const matches: Array<{ price: AdminProductVariantPrice; index: number }> = []
  prices.forEach((price, index) => {
    if (isPlainBaseUsdPrice(price)) {
      matches.push({ price, index })
    }
  })

  if (matches.length === 1) {
    return { kind: 'found', price: matches[0].price, index: matches[0].index }
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous', matchCount: matches.length }
  }
  return { kind: 'no_base_usd', existingPrices: prices }
}

function serializePreservedVariantPrice(
  price: AdminProductVariantPrice,
  overrideAmount?: number
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    currency_code: price.currency_code.trim().toLowerCase(),
    amount: overrideAmount !== undefined ? overrideAmount : price.amount,
  }
  if (price.id) out.id = price.id
  if (price.min_quantity !== undefined && price.min_quantity !== null) {
    out.min_quantity = price.min_quantity
  }
  if (price.max_quantity !== undefined && price.max_quantity !== null) {
    out.max_quantity = price.max_quantity
  }
  // P0-1: Strictly OMIT `rules` on existing prices with `id` (and edited plain base USD price).
  // Medusa pricing-module preserves all original multi-condition / operator rules (e.g. item_subtotal >= 200 && < 400)
  // when `id` is retained and `rules` is omitted; re-sending a lossy single-value rules map would corrupt them!
  if (!price.id && overrideAmount === undefined && price.rules && typeof price.rules === 'object' && Object.keys(price.rules).length > 0) {
    out.rules = price.rules
  }
  return out
}

export type VariantPricePayloadBuildResult =
  | { ok: true; prices: Array<Record<string, unknown>> }
  | { ok: false; reason: 'no_base_usd' | 'ambiguous' | 'price_list_present' }

/**
 * P0-1: Builds a lossless `prices[]` replacement payload for `POST /admin/products/:id/variants/:vid`.
 * Preserves ALL unedited base prices (EUR, JPY, regional USD with rules, tiered quantity prices)
 * including their `id`, `min_quantity`, `max_quantity`, and `rules`, and updates ONLY the uniquely
 * identified plain base USD price while preserving its `id`.
 */
export function buildVariantPriceUpdatePayload(
  variant: Pick<AdminProductVariant, 'prices'>,
  newUsdMajorAmount: number
): VariantPricePayloadBuildResult {
  const resolution = resolveEditableVariantBaseUsdPrice(variant)
  if (resolution.kind === 'ambiguous') {
    return { ok: false, reason: 'ambiguous' }
  }
  if (resolution.kind === 'no_base_usd') {
    return { ok: false, reason: 'no_base_usd' }
  }

  const allPrices = Array.isArray(variant.prices) ? variant.prices : []
  // Exclude price-list overrides from base-price replacement payload; keep all base prices intact
  const basePrices: Array<Record<string, unknown>> = []
  allPrices.forEach((p, idx) => {
    if (p.price_list_id !== undefined && p.price_list_id !== null) return
    if (idx === resolution.index) {
      basePrices.push(serializePreservedVariantPrice(p, newUsdMajorAmount))
    } else {
      basePrices.push(serializePreservedVariantPrice(p))
    }
  })

  return { ok: true, prices: basePrices }
}

export function formatVariantPriceSummary(
  price: AdminProductVariantPrice,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const base = formatNativeOrderMajorAmount(price.amount, price.currency_code, locale)
  const tags: string[] = []
  if (price.min_quantity != null || price.max_quantity != null) {
    tags.push(
      locale === 'en'
        ? `qty ${price.min_quantity ?? 1}–${price.max_quantity ?? '∞'}`
        : `阶梯 ${price.min_quantity ?? 1}–${price.max_quantity ?? '∞'}`
    )
  }
  if (price.rules && Object.keys(price.rules).length > 0) {
    tags.push(locale === 'en' ? 'Rule' : '规则价')
  }
  return tags.length > 0 ? `${base} (${tags.join(', ')})` : base
}

/**
 * Computes the set of active category IDs belonging to the `high-custom` category tree
 * (cycle-safe BFS matching `apps/backend/src/lib/storefront-categories.ts` `highCustomTree`).
 */
export function resolveHighCustomCategoryIds(
  categories: readonly AdminProductCategory[]
): Set<string> {
  const active = categories.filter(c => c && c.id && c.is_active !== false)
  const childrenByParent = new Map<string, string[]>()
  const result = new Set<string>()
  const queue: string[] = []

  for (const cat of active) {
    if (cat.handle === 'high-custom') {
      result.add(cat.id)
      queue.push(cat.id)
    }
    if (cat.parent_category_id) {
      const bucket = childrenByParent.get(cat.parent_category_id)
      if (bucket) bucket.push(cat.id)
      else childrenByParent.set(cat.parent_category_id, [cat.id])
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!
    for (const childId of childrenByParent.get(current) || []) {
      if (!result.has(childId)) {
        result.add(childId)
        queue.push(childId)
      }
    }
  }
  return result
}

/**
 * Detects whether a product without an explicit saved `product_specs` row matches backend
 * quote-only heuristics (`apps/backend/src/lib/storefront-pricing.ts` `quoteOnlyProduct` +
 * `legacyHighCustom`), including `requires_quote`, `high-custom` category/descendants, and
 * `metadata.legacy.category_slugs` containing `'high-custom'` (P1-9).
 */
export function productHintsCustomQuote(
  product: Pick<AdminProductSummary, 'metadata' | 'tags'> & {
    categories?: Array<AdminProductCategoryRef & { is_active?: boolean; deleted_at?: string | null }> | null
  },
  highCustomCategoryIds?: ReadonlySet<string>
): boolean {
  const meta =
    product.metadata && typeof product.metadata === 'object'
      ? (product.metadata as Record<string, unknown>)
      : null
  const legacy =
    meta?.legacy && typeof meta.legacy === 'object'
      ? (meta.legacy as Record<string, unknown>)
      : null

  if (
    meta?.requires_quote === true ||
    meta?.pricing_mode === 'custom_quote' ||
    legacy?.requires_quote === true
  ) {
    return true
  }

  // Strictly match apps/backend/src/lib/storefront-pricing.ts:16-28:
  // ready-to-ship items (including `legacy.is_semi === true` with `is_ready_to_ship === true`)
  // are treated as standard retail by storefront unless `requires_quote` is explicitly true.
  const readyToShip = meta?.is_ready_to_ship ?? legacy?.is_ready_to_ship
  if (readyToShip === true) return false

  if (Array.isArray(legacy?.category_slugs) && legacy.category_slugs.includes('high-custom')) {
    return true
  }

  for (const cat of product.categories || []) {
    if (cat.is_active === false || cat.deleted_at) continue
    if (cat.handle === 'high-custom') return true
    if (highCustomCategoryIds && highCustomCategoryIds.has(cat.id)) return true
  }

  return false
}

export function buildModerationReviewPayload(
  review: StoreReviewRecord,
  nextStatus: ReviewStatus,
  isProductReview: boolean
): Record<string, unknown> {
  return {
    id: review.id,
    reviewer_name: review.reviewer_name,
    content: review.content,
    title: review.title || '',
    rating: isProductReview && (review.rating == null || review.parent_id) ? null : review.rating,
    status: nextStatus,
    ...(isProductReview ? { product_id: review.product_id || '' } : {}),
    ...(isProductReview && review.parent_id ? { parent_id: review.parent_id } : {}),
    review_date: review.review_date,
    media: Array.isArray(review.media) ? review.media : [],
    helpful_count: review.helpful_count ?? 0,
  }
}

export function validateR2PresignedPutUrl(
  rawUrl: string,
  kind: AdminR2UploadKind = 'video'
): boolean {
  return validateClientAdminR2UploadUrl(rawUrl, kind) !== null
}

export function validateVideoFileForBrowserPreprocess(
  file: Pick<File, 'name' | 'type' | 'size'>,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string | null {
  const rawType = (file.type || '').trim().toLowerCase()
  const isNonVideoMime =
    rawType !== '' && /^(image|text|audio|font|application)\//i.test(rawType)
  const isSupportedVideo =
    !isNonVideoMime &&
    (/\.(mp4|m4v|mov|webm)$/i.test(file.name) ||
      /^video\/(mp4|quicktime|x-m4v|webm)$/i.test(rawType))
  if (!isSupportedVideo) {
    return locale === 'en'
      ? 'Please choose an MP4, MOV, or WebM video file.'
      : '请选择 MP4、MOV 或 WebM 格式的视频文件。'
  }
  if (!Number.isSafeInteger(file.size) || file.size < MIN_R2_VIDEO_BYTES) {
    return locale === 'en' ? 'Video file is empty or corrupted.' : '视频文件为空或已损坏。'
  }
  if (file.size > MAX_RAW_BROWSER_VIDEO_BYTES) {
    return locale === 'en'
      ? 'Video file exceeds the 500 MB limit. Please trim it before uploading.'
      : '视频文件超过 500 MB 上限，请先适当裁剪后再上传。'
  }
  return null
}

export function validateVideoFileForR2(
  file: Pick<File, 'name' | 'type' | 'size'>,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string | null {
  const isMp4OrMov =
    /\.(mp4|m4v|mov)$/i.test(file.name) || /^video\/(mp4|quicktime|x-m4v)$/i.test(file.type)
  if (!isMp4OrMov) {
    return locale === 'en'
      ? 'Please choose an MP4 or MOV video file.'
      : '请选择 MP4 或 MOV 格式的视频文件。'
  }
  if (!Number.isSafeInteger(file.size) || file.size < MIN_R2_VIDEO_BYTES) {
    return locale === 'en' ? 'Video file is empty or corrupted.' : '视频文件为空或已损坏。'
  }
  if (file.size > MAX_R2_VIDEO_BYTES) {
    return locale === 'en'
      ? 'Video file must be 50 MB or smaller.'
      : '视频文件大小不能超过 50 MB。'
  }
  return null
}

export function generateSlugHandle(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
