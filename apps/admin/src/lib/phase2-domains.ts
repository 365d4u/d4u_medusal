import type {
  AdminProductCategory,
  CustomProductPricingDisplay,
  CustomProductPricingMode,
  ProductAttributesRecord,
  ReviewStatus,
  StoreCustomProductPricing,
  StoreReviewRecord,
} from './admin-types'
import { formatMoney, MAX_AMOUNT_CENTS, parseMajorToCents } from './format'

export const MAX_ESTIMATED_PRICE_NOTE_LENGTH = 240
export const MAX_ORDER_CENTS = MAX_AMOUNT_CENTS
export const OFFICIAL_CONCIERGE_NAME = '365D4U Concierge'
export const MAX_R2_VIDEO_BYTES = 50 * 1024 * 1024 // 50 MiB matching apps/backend/src/lib/r2-video-upload.ts
export const MIN_R2_VIDEO_BYTES = 12

export interface ProductPricingFormState {
  pricing_mode: CustomProductPricingMode
  currency_code: string
  deposit_major: string
  estimated_min_major: string
  estimated_max_major: string
  estimated_price_note: string
  self_serve_deposit_enabled: boolean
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
  payload: StoreCustomProductPricing | null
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

export function buildProductPricingFormState(
  pricing: StoreCustomProductPricing | null | undefined
): ProductPricingFormState {
  const currency = (pricing?.currency_code || 'usd').trim().toLowerCase() || 'usd'
  return {
    pricing_mode: pricing?.pricing_mode === 'custom_quote' ? 'custom_quote' : 'standard',
    currency_code: currency,
    deposit_major: formatCentsForPricingInput(pricing?.deposit_cents),
    estimated_min_major: formatCentsForPricingInput(pricing?.estimated_total_min_cents),
    estimated_max_major: formatCentsForPricingInput(pricing?.estimated_total_max_cents),
    estimated_price_note: pricing?.estimated_price_note ?? '',
    self_serve_deposit_enabled: Boolean(pricing?.self_serve_deposit_enabled),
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

  const depositParsed = parseOptionalPositiveMajor(form.deposit_major)
  if (!depositParsed.valid) {
    errors.deposit = isEn
      ? `Deposit must be a positive amount (up to ${maxFormatted}, max 2 decimals).`
      : `启动定金须为大于 0 的合法金额（上限 ${maxFormatted}，最多两位小数）。`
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
  const payload: StoreCustomProductPricing = {
    pricing_mode: 'custom_quote',
    currency_code: currencyCode,
    deposit_cents: depositParsed.cents,
    estimated_total_min_cents: minFinal,
    estimated_total_max_cents: maxFinal,
    estimated_price_note: trimmedNote || null,
    self_serve_deposit_enabled: Boolean(form.self_serve_deposit_enabled),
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

export function normalizeProductAttributes(
  raw: Record<string, unknown> | null | undefined
): ProductAttributesRecord {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const fullPaymentOnly =
    src.semi_full_payment_only !== undefined
      ? Boolean(src.semi_full_payment_only)
      : Boolean(src.full_payment_only)
  const sortNum = Number(src.sort)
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
    video: typeof src.video === 'string' ? src.video : '',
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
}

export function buildProductCommentThreads(
  comments: readonly StoreReviewRecord[]
): ProductCommentThread[] {
  const byId = new Map<string, StoreReviewRecord>()
  for (const c of comments) byId.set(c.id, c)

  const repliesByRoot = new Map<string, StoreReviewRecord[]>()
  const roots: StoreReviewRecord[] = []

  for (const c of comments) {
    const parentId = c.parent_id?.trim() || ''
    if (!parentId || !byId.has(parentId) || parentId === c.id) {
      roots.push(c)
    } else {
      // Walk up to top-most visible ancestor in this page to avoid dropping nested replies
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

  return roots.map(root => ({
    root,
    replies: (repliesByRoot.get(root.id) || []).sort((a, b) =>
      String(a.review_date || '').localeCompare(String(b.review_date || ''))
    ),
  }))
}

export function isOfficialConciergeReply(review: Pick<StoreReviewRecord, 'reviewer_name' | 'parent_id'>): boolean {
  const name = (review.reviewer_name || '').trim().toLowerCase()
  return Boolean(
    review.parent_id &&
      (name === OFFICIAL_CONCIERGE_NAME.toLowerCase() || name === '365d4u store' || name.includes('concierge'))
  )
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

export function validateR2PresignedPutUrl(rawUrl: string): boolean {
  try {
    const target = new URL(rawUrl)
    if (
      target.protocol === 'https:' &&
      /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(target.hostname)
    ) {
      return true
    }
    // Allow local loopback presigned PUT endpoint for local dev & E2E verification
    if (
      (target.protocol === 'http:' || target.protocol === 'https:') &&
      (target.hostname === '127.0.0.1' || target.hostname === 'localhost')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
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
