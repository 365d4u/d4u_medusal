import { AdminApiError } from './api-client'
import { stripBasePath, withBasePath } from './base-path'
import { formatMoney, MAX_AMOUNT_CENTS, parseMajorToCents } from './format'
import type { AdminLocale } from './i18n'
import type { AdminProductSummary } from './admin-types'

// ============================================================================
// Constants & Strict Trusted IAM Portal URL
// ============================================================================

export const DEFAULT_365D_IAM_PORTAL_URL = 'https://iam.365d4u.com'
export const TRUSTED_IAM_PORTAL_HOSTS = new Set(['iam.365d4u.com'])

const CONTROL_CHAR_RE = /[\r\n\x00-\x1f\x7f]/
const PROMO_CODE_RE = /^[A-Za-z0-9_-]{2,64}$/

/**
 * Strictly derives the 365D IAM application portal URL from candidate config values.
 * Only permits `https:` URLs on the trusted 365D IAM host allowlist (`iam.365d4u.com`)
 * without credentials or control characters. Rejects arbitrary HTTPS domains and unsafe schemes,
 * always falling back to `https://iam.365d4u.com`.
 */
export function resolveSafeIamPortalUrl(
  ...candidates: Array<string | null | undefined>
): string {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) continue
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'https:') continue
      if (parsed.username || parsed.password) continue
      if (!TRUSTED_IAM_PORTAL_HOSTS.has(parsed.hostname.toLowerCase())) continue
      const normalized =
        parsed.pathname === '/' && !parsed.search && !parsed.hash
          ? parsed.origin
          : parsed.toString()
      return normalized
    } catch {
      continue
    }
  }
  return DEFAULT_365D_IAM_PORTAL_URL
}

// ============================================================================
// Medusa 2.23.2 Contracts — Promotions & Price Lists
// ============================================================================

export type PromotionType = 'standard' | 'buyget'
export type PromotionStatus = 'draft' | 'active' | 'inactive'
export type ApplicationMethodType = 'fixed' | 'percentage'
export type ApplicationMethodTargetType = 'order' | 'items' | 'shipping_methods'
export type ApplicationMethodAllocation = 'each' | 'across' | 'once'

export interface AdminPromotionRuleValue {
  id?: string
  value: string
}

export interface AdminPromotionRule {
  id?: string
  description?: string | null
  attribute: string
  operator: string
  values?: Array<AdminPromotionRuleValue | string>
}

export interface AdminPromotionApplicationMethod {
  id?: string
  description?: string | null
  value: number
  currency_code?: string | null
  max_quantity?: number | null
  type: ApplicationMethodType
  target_type: ApplicationMethodTargetType
  allocation?: ApplicationMethodAllocation | null
  apply_to_quantity?: number | null
  buy_rules_min_quantity?: number | null
  target_selection_strategy?: string | null
  target_rules?: AdminPromotionRule[]
  buy_rules?: AdminPromotionRule[]
}

export interface AdminPromotionCampaign {
  id: string
  name?: string | null
  campaign_identifier?: string | null
  starts_at?: string | null
  ends_at?: string | null
  budget?: {
    id?: string
    type?: string
    limit?: number | null
    used?: number | null
    currency_code?: string | null
  } | null
}

export interface AdminPromotion {
  id: string
  code: string
  is_automatic?: boolean
  is_tax_inclusive?: boolean
  type: PromotionType
  status: PromotionStatus
  limit?: number | null
  used?: number | null
  campaign?: AdminPromotionCampaign | null
  application_method?: AdminPromotionApplicationMethod | null
  rules?: AdminPromotionRule[]
  metadata?: Record<string, unknown> | null
  created_at?: string
  updated_at?: string
}

export interface AdminPromotionListResponse {
  promotions: AdminPromotion[]
  count: number
  offset: number
  limit: number
}

export interface AdminCreatePromotionPayload {
  code: string
  is_automatic?: boolean
  type: PromotionType
  status: PromotionStatus
  limit?: number | null
  application_method: {
    type: ApplicationMethodType
    target_type: ApplicationMethodTargetType
    value: number
    currency_code?: string | null
    allocation?: ApplicationMethodAllocation
    max_quantity?: number | null
  }
}

export interface AdminUpdatePromotionPayload {
  code?: string
  is_automatic?: boolean
  status?: PromotionStatus
  limit?: number | null
  application_method?: {
    type?: ApplicationMethodType
    target_type?: ApplicationMethodTargetType
    value?: number
    currency_code?: string | null
    allocation?: ApplicationMethodAllocation
    max_quantity?: number | null
  }
}

export type PriceListType = 'sale' | 'override'
export type PriceListStatus = 'active' | 'draft'

export interface AdminPriceListPriceRaw {
  id: string
  currency_code: string
  amount: number
  variant_id?: string | null
  min_quantity?: number | null
  max_quantity?: number | null
  rules?: Record<string, string> | null
  price_rules?: Array<{ attribute?: string; value?: string }> | null
  price_set?: {
    id?: string
    variant?: {
      id?: string
      title?: string | null
      sku?: string | null
      product?: {
        id?: string
        title?: string | null
      } | null
    } | null
  } | null
  created_at?: string
  updated_at?: string
}

export interface NormalizedPriceListPrice {
  id: string
  variant_id: string
  currency_code: string
  amount: number
  min_quantity: number | null
  max_quantity: number | null
  has_extra_rules: boolean
}

export interface AdminPriceList {
  id: string
  title: string
  description: string
  type: PriceListType
  status: PriceListStatus
  starts_at?: string | null
  ends_at?: string | null
  rules?: Record<string, string[]> | null
  prices?: AdminPriceListPriceRaw[]
  metadata?: Record<string, unknown> | null
  created_at?: string
  updated_at?: string
}

export interface AdminPriceListListResponse {
  price_lists: AdminPriceList[]
  count: number
  offset: number
  limit: number
}

export interface AdminPriceListPricesResponse {
  prices: AdminPriceListPriceRaw[]
  count: number
  offset: number
  limit: number
}

export interface AdminCreatePriceListPayload {
  title: string
  description: string
  type: PriceListType
  status: PriceListStatus
  starts_at: string | null
  ends_at: string | null
  prices?: Array<{
    variant_id: string
    currency_code: string
    amount: number
  }>
}

export interface AdminUpdatePriceListPayload {
  title?: string
  description?: string | null
  type?: PriceListType
  status?: PriceListStatus
  starts_at?: string | null
  ends_at?: string | null
}

export interface AdminBatchPriceListPricesPayload {
  create?: Array<{
    variant_id: string
    currency_code: string
    amount: number
  }>
  update?: Array<{
    id: string
    variant_id: string
    currency_code: string
    amount: number
  }>
  delete?: string[]
}

export interface AdminBatchPriceListPricesResponse {
  created: AdminPriceListPriceRaw[]
  updated: AdminPriceListPriceRaw[]
  deleted: {
    ids: string[]
    object: string
    deleted: boolean
  }
}

// ============================================================================
// Promotions Domain Validation, Lossless Editability & Diff-Only Builders
// ============================================================================

export type PromotionDiscountMode = 'percentage' | 'fixed' | 'free_shipping'

export type PromotionMethodReadOnlyReason =
  | 'buyget'
  | 'partial_shipping'
  | 'non_usd_fixed'
  | 'unsupported_allocation'
  | 'unsupported_value'
  | 'missing'

export interface PromotionMethodEditability {
  editable: boolean
  reason?: PromotionMethodReadOnlyReason
}

/**
 * Determines whether an existing promotion's `application_method` can be losslessly
 * represented and edited by the standard discount form.
 * Any complex scheme (BuyGet, partial/fixed shipping discount, non-USD fixed discount,
 * `once` allocation, or out-of-range/incompatible max_quantity) is strictly marked read-only
 * so editing code/status/limit NEVER silently clobbers the discount!
 */
export function classifyPromotionMethodEditability(
  promo: AdminPromotion
): PromotionMethodEditability {
  if (promo.type === 'buyget') {
    return { editable: false, reason: 'buyget' }
  }
  const am = promo.application_method
  if (!am) {
    return { editable: false, reason: 'missing' }
  }

  // Shipping discounts: only 100% percentage across (no max_quantity) maps losslessly to "Free shipping"
  if (am.target_type === 'shipping_methods') {
    const isLosslessFreeShipping =
      am.type === 'percentage' &&
      am.value === 100 &&
      (am.allocation === 'across' || !am.allocation) &&
      (am.max_quantity === null || am.max_quantity === undefined)
    if (!isLosslessFreeShipping) {
      return { editable: false, reason: 'partial_shipping' }
    }
    return { editable: true }
  }

  // Non-USD fixed discounts cannot be edited in the USD-only fixed input
  if (am.type === 'fixed') {
    if ((am.currency_code || '').trim().toLowerCase() !== 'usd') {
      return { editable: false, reason: 'non_usd_fixed' }
    }
    if (
      typeof am.value !== 'number' ||
      !Number.isFinite(am.value) ||
      am.value <= 0 ||
      Math.round(am.value * 100) > MAX_AMOUNT_CENTS ||
      Math.abs(am.value * 100 - Math.round(am.value * 100)) > 1e-6
    ) {
      return { editable: false, reason: 'unsupported_value' }
    }
  } else if (am.type === 'percentage') {
    if (typeof am.value !== 'number' || !Number.isFinite(am.value) || am.value < 1 || am.value > 100) {
      return { editable: false, reason: 'unsupported_value' }
    }
  } else {
    return { editable: false, reason: 'unsupported_value' }
  }

  // Allocation / target_type / max_quantity compatibility check
  if (am.target_type === 'order') {
    if (
      (am.allocation && am.allocation !== 'across') ||
      (am.max_quantity !== null && am.max_quantity !== undefined)
    ) {
      return { editable: false, reason: 'unsupported_allocation' }
    }
    return { editable: true }
  }

  if (am.target_type === 'items') {
    if (am.allocation === 'across') {
      if (am.max_quantity !== null && am.max_quantity !== undefined) {
        return { editable: false, reason: 'unsupported_allocation' }
      }
      return { editable: true }
    }
    if (am.allocation === 'each') {
      if (
        typeof am.max_quantity !== 'number' ||
        !Number.isSafeInteger(am.max_quantity) ||
        am.max_quantity < 1
      ) {
        return { editable: false, reason: 'unsupported_allocation' }
      }
      return { editable: true }
    }
    // `once` or unknown allocation on items
    return { editable: false, reason: 'unsupported_allocation' }
  }

  return { editable: false, reason: 'unsupported_allocation' }
}

export interface PromotionFormState {
  code: string
  is_automatic: boolean
  status: PromotionStatus
  limit: string
  discount_mode: PromotionDiscountMode
  target_type: 'order' | 'items'
  allocation: 'across' | 'each'
  max_quantity: string
  value: string
}

export function normalizePromotionCode(raw: string): string {
  return raw.replace(/\s+/g, '').trim()
}

export function validatePromotionCode(
  raw: string,
  locale: AdminLocale = 'zh-CN'
): { valid: boolean; code: string; error?: string } {
  const code = normalizePromotionCode(raw)
  const isEn = locale === 'en'
  if (!code) {
    return {
      valid: false,
      code,
      error: isEn ? 'Promotion code is required.' : '优惠码不能为空。',
    }
  }
  if (!PROMO_CODE_RE.test(code)) {
    return {
      valid: false,
      code,
      error: isEn
        ? 'Use 2–64 characters: letters, numbers, "-" or "_" only.'
        : '仅支持 2–64 位字母、数字、连字符（-）或下划线（_）。',
    }
  }
  return { valid: true, code }
}

export function promotionToFormState(promo?: AdminPromotion | null): PromotionFormState {
  if (!promo) {
    return {
      code: '',
      is_automatic: false,
      status: 'draft',
      limit: '',
      discount_mode: 'percentage',
      target_type: 'order',
      allocation: 'across',
      max_quantity: '1',
      value: '10',
    }
  }
  const am = promo.application_method
  const isFreeShipping = am?.target_type === 'shipping_methods'
  const discountMode: PromotionDiscountMode = isFreeShipping
    ? 'free_shipping'
    : am?.type === 'fixed'
      ? 'fixed'
      : 'percentage'
  const targetType: 'order' | 'items' = am?.target_type === 'items' ? 'items' : 'order'
  const allocation: 'across' | 'each' = am?.allocation === 'each' ? 'each' : 'across'

  return {
    code: promo.code || '',
    is_automatic: promo.is_automatic === true,
    status: promo.status || 'draft',
    limit:
      !promo.is_automatic && typeof promo.limit === 'number' && Number.isFinite(promo.limit)
        ? String(promo.limit)
        : '',
    discount_mode: discountMode,
    target_type: targetType,
    allocation,
    max_quantity:
      typeof am?.max_quantity === 'number' && am.max_quantity >= 1
        ? String(am.max_quantity)
        : '1',
    value:
      typeof am?.value === 'number' && Number.isFinite(am.value) ? String(am.value) : '',
  }
}

export interface PromotionValidationResult<T> {
  valid: boolean
  payload?: T
  hasChanges?: boolean
  errors: Partial<Record<'code' | 'limit' | 'value' | 'max_quantity' | 'general', string>>
}

function parseUsageLimit(
  raw: string,
  isAutomatic: boolean,
  locale: AdminLocale
): { valid: boolean; limit: number | null; error?: string } {
  if (isAutomatic) {
    return { valid: true, limit: null }
  }
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, limit: null }
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      limit: null,
      error:
        locale === 'en'
          ? 'Usage limit must be a positive integer.'
          : '使用次数上限须为正整数。',
    }
  }
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num) || num < 1 || num > 10_000_000) {
    return {
      valid: false,
      limit: null,
      error:
        locale === 'en'
          ? 'Usage limit must be at least 1.'
          : '使用次数上限须为不小于 1 的整数。',
    }
  }
  return { valid: true, limit: num }
}

function buildValidatedApplicationMethod(
  form: PromotionFormState,
  locale: AdminLocale,
  existing?: AdminPromotion | null
): {
  valid: boolean
  application_method?: AdminCreatePromotionPayload['application_method']
  errors: Partial<Record<'value' | 'max_quantity', string>>
} {
  const isEn = locale === 'en'
  const errors: Partial<Record<'value' | 'max_quantity', string>> = {}

  if (form.discount_mode === 'free_shipping') {
    const method: AdminCreatePromotionPayload['application_method'] = {
      type: 'percentage',
      target_type: 'shipping_methods',
      value: 100,
      allocation: 'across',
      currency_code: null,
    }
    if (
      existing?.application_method?.max_quantity !== null &&
      existing?.application_method?.max_quantity !== undefined
    ) {
      method.max_quantity = null
    }
    return { valid: true, application_method: method, errors }
  }

  if (form.discount_mode === 'percentage') {
    const trimmed = form.value.trim()
    if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
      errors.value = isEn
        ? 'Enter a percentage between 1 and 100.'
        : '请输入 1–100 之间的折扣百分比。'
    } else {
      const pct = Number(trimmed)
      if (!Number.isFinite(pct) || pct < 1 || pct > 100) {
        errors.value = isEn
          ? 'Percentage must be between 1 and 100.'
          : '百分比折扣须在 1–100% 之间。'
      }
    }
  } else {
    const cents = parseMajorToCents(form.value, { allowZero: false, maxCents: MAX_AMOUNT_CENTS })
    if (cents === null) {
      errors.value = isEn
        ? 'Enter a valid USD amount (> $0.00, up to 2 decimals).'
        : '请输入合法的 USD 减免金额（大于 $0.00，最多两位小数）。'
    }
  }

  let parsedMaxQuantity: number | null | undefined = undefined
  const effectiveAllocation: ApplicationMethodAllocation =
    form.target_type === 'items' ? form.allocation : 'across'

  if (form.target_type === 'items' && effectiveAllocation === 'each') {
    const mqTrim = form.max_quantity.trim()
    if (!/^\d+$/.test(mqTrim) || Number(mqTrim) < 1 || Number(mqTrim) > 100_000) {
      errors.max_quantity = isEn
        ? 'Max quantity per item must be an integer >= 1.'
        : '按件分摊（each）须填写不小于 1 的整数上限。'
    } else {
      parsedMaxQuantity = Number(mqTrim)
    }
  } else if (
    existing?.application_method?.max_quantity !== null &&
    existing?.application_method?.max_quantity !== undefined
  ) {
    // Medusa rejects non-null max_quantity when switching to `across` / `order`
    parsedMaxQuantity = null
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  const numericValue =
    form.discount_mode === 'percentage'
      ? Number(form.value.trim())
      : (parseMajorToCents(form.value, { allowZero: false, maxCents: MAX_AMOUNT_CENTS }) as number) /
        100

  const method: AdminCreatePromotionPayload['application_method'] = {
    type: form.discount_mode,
    target_type: form.target_type,
    value: numericValue,
    allocation: effectiveAllocation,
    ...(form.discount_mode === 'fixed' ? { currency_code: 'usd' } : { currency_code: null }),
    ...(parsedMaxQuantity !== undefined ? { max_quantity: parsedMaxQuantity } : {}),
  }

  return { valid: true, application_method: method, errors }
}

function isApplicationMethodUnchanged(
  existing: AdminPromotionApplicationMethod | null | undefined,
  candidate: AdminCreatePromotionPayload['application_method']
): boolean {
  if (!existing) return false
  const existingType = existing.type
  const existingTarget = existing.target_type
  const existingAlloc = existing.allocation ?? 'across'
  const candidateAlloc = candidate.allocation ?? 'across'
  const existingCurrency = (existing.currency_code || '').trim().toLowerCase() || null
  const candidateCurrency = (candidate.currency_code || '').trim().toLowerCase() || null
  const existingMaxQty = existing.max_quantity ?? null
  const candidateMaxQty = candidate.max_quantity ?? null
  const existingVal = Math.round(existing.value * 100)
  const candidateVal = Math.round(candidate.value * 100)

  return (
    existingType === candidate.type &&
    existingTarget === candidate.target_type &&
    existingAlloc === candidateAlloc &&
    existingCurrency === candidateCurrency &&
    existingMaxQty === candidateMaxQty &&
    existingVal === candidateVal
  )
}

export function validateAndBuildPromotionCreatePayload(
  form: PromotionFormState,
  locale: AdminLocale = 'zh-CN'
): PromotionValidationResult<AdminCreatePromotionPayload> {
  const errors: PromotionValidationResult<AdminCreatePromotionPayload>['errors'] = {}

  const codeCheck = validatePromotionCode(form.code, locale)
  if (!codeCheck.valid) errors.code = codeCheck.error

  const limitCheck = parseUsageLimit(form.limit, form.is_automatic, locale)
  if (!limitCheck.valid) errors.limit = limitCheck.error

  const methodCheck = buildValidatedApplicationMethod(form, locale)
  Object.assign(errors, methodCheck.errors)

  if (Object.keys(errors).length > 0 || !methodCheck.application_method) {
    return { valid: false, errors }
  }

  const payload: AdminCreatePromotionPayload = {
    code: codeCheck.code,
    is_automatic: form.is_automatic,
    type: 'standard',
    status: form.status,
    application_method: methodCheck.application_method,
    ...(limitCheck.limit !== null ? { limit: limitCheck.limit } : {}),
  }
  return { valid: true, payload, hasChanges: true, errors }
}

/**
 * Builds a minimal, diff-only Medusa 2.23.2 `POST /admin/promotions/:id` payload.
 * - Only sends fields actually modified compared to `existing` (never writes back unchanged `status`).
 * - Omits `application_method` completely whenever the discount configuration was not modified
 *   OR when the existing promotion uses a non-lossless complex scheme (partial shipping, non-USD,
 *   `once` allocation, or `buyget`).
 * - Never sends `rules` / `target_rules` / `buy_rules` so complex rules stay 100% intact.
 */
export function validateAndBuildPromotionUpdatePayload(
  form: PromotionFormState,
  existing: AdminPromotion,
  locale: AdminLocale = 'zh-CN'
): PromotionValidationResult<AdminUpdatePromotionPayload> {
  const errors: PromotionValidationResult<AdminUpdatePromotionPayload>['errors'] = {}

  const codeCheck = validatePromotionCode(form.code, locale)
  if (!codeCheck.valid) errors.code = codeCheck.error

  const limitCheck = parseUsageLimit(form.limit, form.is_automatic, locale)
  if (!limitCheck.valid) errors.limit = limitCheck.error

  const editability = classifyPromotionMethodEditability(existing)
  let nextMethod: AdminUpdatePromotionPayload['application_method'] | undefined = undefined

  if (editability.editable) {
    const methodCheck = buildValidatedApplicationMethod(form, locale, existing)
    Object.assign(errors, methodCheck.errors)
    if (
      methodCheck.valid &&
      methodCheck.application_method &&
      !isApplicationMethodUnchanged(existing.application_method, methodCheck.application_method)
    ) {
      nextMethod = methodCheck.application_method
    }
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  const payload: AdminUpdatePromotionPayload = {}

  if (codeCheck.code !== existing.code) {
    payload.code = codeCheck.code
  }

  const existingAuto = existing.is_automatic === true
  if (form.is_automatic !== existingAuto) {
    payload.is_automatic = form.is_automatic
  }

  // Only send `status` when explicitly changed so concurrent quick-toggles are never reverted
  if (form.status !== existing.status) {
    payload.status = form.status
  }

  const existingLimit = existing.limit ?? null
  const nextLimit = form.is_automatic ? null : limitCheck.limit
  if (nextLimit !== existingLimit || (form.is_automatic && !existingAuto && existingLimit !== null)) {
    payload.limit = nextLimit
  }

  if (nextMethod) {
    payload.application_method = nextMethod
  }

  const hasChanges = Object.keys(payload).length > 0
  return { valid: true, payload, hasChanges, errors }
}

export function countPromotionRules(promo: AdminPromotion): {
  total: number
  promotionRules: number
  targetRules: number
  buyRules: number
} {
  const promotionRules = Array.isArray(promo.rules) ? promo.rules.length : 0
  const targetRules = Array.isArray(promo.application_method?.target_rules)
    ? promo.application_method.target_rules.length
    : 0
  const buyRules = Array.isArray(promo.application_method?.buy_rules)
    ? promo.application_method.buy_rules.length
    : 0
  return {
    total: promotionRules + targetRules + buyRules,
    promotionRules,
    targetRules,
    buyRules,
  }
}

export function summarizePromotionRules(promo: AdminPromotion): string[] {
  const formatRule = (prefix: string, rule: AdminPromotionRule) => {
    const vals = Array.isArray(rule.values)
      ? rule.values
          .map(v => (typeof v === 'string' ? v : v?.value))
          .filter(Boolean)
          .join(', ')
      : ''
    return `${prefix}${rule.attribute} ${rule.operator} ${vals || '—'}`
  }
  const lines: string[] = []
  for (const r of promo.rules || []) {
    lines.push(formatRule('', r))
  }
  for (const r of promo.application_method?.target_rules || []) {
    lines.push(formatRule('[target] ', r))
  }
  for (const r of promo.application_method?.buy_rules || []) {
    lines.push(formatRule('[buy] ', r))
  }
  return lines
}

export function formatPromotionDiscountSummary(
  promo: AdminPromotion,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  const am = promo.application_method
  if (!am) return '—'

  if (am.target_type === 'shipping_methods') {
    if (am.type === 'percentage' && am.value === 100) {
      return isEn ? 'Free shipping (100%)' : '免运费（100%）'
    }
    if (am.type === 'percentage') {
      return isEn ? `${am.value}% off shipping` : `运费立减 ${am.value}%`
    }
    const amt = formatMoney(Math.round(am.value * 100), am.currency_code || 'usd')
    return isEn ? `${amt} off shipping` : `运费减 ${amt}`
  }

  const targetLabel =
    am.target_type === 'items'
      ? am.allocation === 'each'
        ? isEn
          ? 'Items (Each)'
          : '商品（按件）'
        : am.allocation === 'once'
          ? isEn
            ? 'Items (Once)'
            : '商品（单次）'
          : isEn
            ? 'Items (Across)'
            : '商品（均摊）'
      : isEn
        ? 'Order'
        : '整单'

  if (am.type === 'percentage') {
    return isEn ? `${am.value}% off · ${targetLabel}` : `${am.value}% 折扣 · ${targetLabel}`
  }

  const amt = formatMoney(Math.round(am.value * 100), am.currency_code || 'usd')
  return isEn ? `-${amt} · ${targetLabel}` : `立减 ${amt} · ${targetLabel}`
}

export function translatePromotionStatus(
  status: PromotionStatus | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  switch (status) {
    case 'active':
      return isEn ? 'Active' : '生效中'
    case 'draft':
      return isEn ? 'Draft' : '草稿'
    case 'inactive':
      return isEn ? 'Inactive' : '已停用'
    default:
      return status || '—'
  }
}

// ============================================================================
// Price Lists Domain Validation, Exact Timestamp Preservation & Batch Diff
// ============================================================================

export interface PriceListFormState {
  title: string
  description: string
  type: PriceListType
  status: PriceListStatus
  starts_at: string
  ends_at: string
}

export function isoToDateTimeLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function dateTimeLocalInputToIso(raw: string): { valid: boolean; iso: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, iso: null }
  const d = new Date(trimmed)
  if (Number.isNaN(d.getTime())) return { valid: false, iso: null }
  return { valid: true, iso: d.toISOString() }
}

export function priceListToFormState(pl?: AdminPriceList | null): PriceListFormState {
  if (!pl) {
    return {
      title: '',
      description: '',
      type: 'sale',
      status: 'draft',
      starts_at: '',
      ends_at: '',
    }
  }
  return {
    title: pl.title || '',
    description: pl.description || '',
    type: pl.type === 'override' ? 'override' : 'sale',
    status: pl.status === 'active' ? 'active' : 'draft',
    starts_at: isoToDateTimeLocalInput(pl.starts_at),
    ends_at: isoToDateTimeLocalInput(pl.ends_at),
  }
}

export function validateAndBuildPriceListPayload(
  form: PriceListFormState,
  locale: AdminLocale = 'zh-CN'
): {
  valid: boolean
  payload?: Omit<AdminCreatePriceListPayload, 'prices'>
  errors: Partial<Record<'title' | 'starts_at' | 'ends_at', string>>
} {
  const isEn = locale === 'en'
  const errors: Partial<Record<'title' | 'starts_at' | 'ends_at', string>> = {}
  const title = form.title.trim()
  if (!title) {
    errors.title = isEn ? 'Title is required.' : '价目表名称不能为空。'
  } else if (title.length > 120) {
    errors.title = isEn ? 'Title must be <= 120 characters.' : '名称不能超过 120 个字符。'
  }

  const startParsed = dateTimeLocalInputToIso(form.starts_at)
  if (!startParsed.valid) {
    errors.starts_at = isEn ? 'Invalid start date/time.' : '生效时间格式无效。'
  }
  const endParsed = dateTimeLocalInputToIso(form.ends_at)
  if (!endParsed.valid) {
    errors.ends_at = isEn ? 'Invalid end date/time.' : '失效时间格式无效。'
  }

  if (
    startParsed.valid &&
    endParsed.valid &&
    startParsed.iso &&
    endParsed.iso &&
    new Date(endParsed.iso).getTime() <= new Date(startParsed.iso).getTime()
  ) {
    errors.ends_at = isEn
      ? 'End time must be later than start time.'
      : '失效时间必须晚于生效时间。'
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors }
  }

  return {
    valid: true,
    payload: {
      title,
      description: form.description.trim(),
      type: form.type,
      status: form.status,
      starts_at: startParsed.iso,
      ends_at: endParsed.iso,
    },
    errors,
  }
}

/**
 * Builds a minimal, diff-only `POST /admin/price-lists/:id` payload.
 * - Preserves unmodified `starts_at` / `ends_at` original ISO precision (seconds & ms) by omitting them.
 * - Only sends `status` when explicitly modified so concurrent quick-toggles are never reverted.
 */
export function validateAndBuildPriceListUpdatePayload(
  form: PriceListFormState,
  existing: AdminPriceList,
  locale: AdminLocale = 'zh-CN'
): {
  valid: boolean
  payload?: AdminUpdatePriceListPayload
  hasMetadataChanges: boolean
  errors: Partial<Record<'title' | 'starts_at' | 'ends_at', string>>
} {
  const isEn = locale === 'en'
  const errors: Partial<Record<'title' | 'starts_at' | 'ends_at', string>> = {}
  const title = form.title.trim()
  if (!title) {
    errors.title = isEn ? 'Title is required.' : '价目表名称不能为空。'
  } else if (title.length > 120) {
    errors.title = isEn ? 'Title must be <= 120 characters.' : '名称不能超过 120 个字符。'
  }

  const initialStartsInput = isoToDateTimeLocalInput(existing.starts_at)
  const initialEndsInput = isoToDateTimeLocalInput(existing.ends_at)
  const startsChanged = form.starts_at.trim() !== initialStartsInput
  const endsChanged = form.ends_at.trim() !== initialEndsInput

  let effectiveStartsIso: string | null = existing.starts_at ?? null
  let effectiveEndsIso: string | null = existing.ends_at ?? null

  if (startsChanged) {
    const startParsed = dateTimeLocalInputToIso(form.starts_at)
    if (!startParsed.valid) {
      errors.starts_at = isEn ? 'Invalid start date/time.' : '生效时间格式无效。'
    } else {
      effectiveStartsIso = startParsed.iso
    }
  }

  if (endsChanged) {
    const endParsed = dateTimeLocalInputToIso(form.ends_at)
    if (!endParsed.valid) {
      errors.ends_at = isEn ? 'Invalid end date/time.' : '失效时间格式无效。'
    } else {
      effectiveEndsIso = endParsed.iso
    }
  }

  if (
    !errors.starts_at &&
    !errors.ends_at &&
    effectiveStartsIso &&
    effectiveEndsIso &&
    new Date(effectiveEndsIso).getTime() <= new Date(effectiveStartsIso).getTime()
  ) {
    errors.ends_at = isEn
      ? 'End time must be later than start time.'
      : '失效时间必须晚于生效时间。'
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, hasMetadataChanges: false, errors }
  }

  const payload: AdminUpdatePriceListPayload = {}
  if (title !== (existing.title || '').trim()) {
    payload.title = title
  }
  const desc = form.description.trim()
  if (desc !== (existing.description || '').trim()) {
    payload.description = desc
  }
  if (form.type !== existing.type) {
    payload.type = form.type
  }
  if (form.status !== existing.status) {
    payload.status = form.status
  }
  if (startsChanged) {
    payload.starts_at = effectiveStartsIso
  }
  if (endsChanged) {
    payload.ends_at = effectiveEndsIso
  }

  return {
    valid: true,
    payload,
    hasMetadataChanges: Object.keys(payload).length > 0,
    errors,
  }
}

/**
 * Normalizes a price record from either `GET /admin/price-lists/:id/prices`
 * (where `variant_id` lives under `price_set.variant.id`) or `GET /admin/price-lists/:id`.
 */
export function normalizePriceListPrice(
  raw: AdminPriceListPriceRaw
): NormalizedPriceListPrice | null {
  const variantId = (raw.variant_id || raw.price_set?.variant?.id || '').trim()
  if (!raw.id || !variantId) return null
  const currency = (raw.currency_code || 'usd').trim().toLowerCase()
  const amount = typeof raw.amount === 'number' ? raw.amount : Number(raw.amount)
  if (!Number.isFinite(amount)) return null
  const hasRulesObj = raw.rules && Object.keys(raw.rules).length > 0
  const hasPriceRules = Array.isArray(raw.price_rules) && raw.price_rules.length > 0
  const hasQtyBounds =
    (raw.min_quantity !== null && raw.min_quantity !== undefined) ||
    (raw.max_quantity !== null && raw.max_quantity !== undefined)
  return {
    id: raw.id,
    variant_id: variantId,
    currency_code: currency,
    amount,
    min_quantity: raw.min_quantity ?? null,
    max_quantity: raw.max_quantity ?? null,
    has_extra_rules: Boolean(hasRulesObj || hasPriceRules || hasQtyBounds),
  }
}

export interface PriceListDraftRow {
  /** Existing price id (undefined for newly added rows) */
  id?: string
  variant_id: string
  currency_code: string
  amount_input: string
  product_title?: string
  variant_title?: string
  sku?: string | null
  base_usd_amount?: number | null
  /** True if marked for removal in the editor */
  marked_deleted?: boolean
}

export interface PriceListBatchDiffResult {
  valid: boolean
  hasChanges: boolean
  batch: AdminBatchPriceListPricesPayload
  errors: Record<string, string>
  summary: {
    createCount: number
    updateCount: number
    deleteCount: number
  }
}

/**
 * Computes a minimal, exact Medusa 2.23.2 `POST /admin/price-lists/:id/prices/batch`
 * payload from loaded USD rows vs edited draft rows.
 * Non-USD or rule-scoped prices outside `originalEditablePrices` are never touched.
 */
export function diffPriceListPricesForBatch(
  originalEditablePrices: readonly NormalizedPriceListPrice[],
  draftRows: readonly PriceListDraftRow[],
  locale: AdminLocale = 'zh-CN'
): PriceListBatchDiffResult {
  const isEn = locale === 'en'
  const errors: Record<string, string> = {}
  const originalById = new Map(originalEditablePrices.map(p => [p.id, p]))

  const create: NonNullable<AdminBatchPriceListPricesPayload['create']> = []
  const update: NonNullable<AdminBatchPriceListPricesPayload['update']> = []
  const del: string[] = []

  const activeVariantKeys = new Set<string>()

  for (const row of draftRows) {
    const key = row.id || `new:${row.variant_id}`
    if (row.marked_deleted) {
      if (row.id && originalById.has(row.id)) {
        del.push(row.id)
      }
      continue
    }

    const currency = (row.currency_code || 'usd').trim().toLowerCase() || 'usd'
    const dedupKey = `${row.variant_id}::${currency}`
    if (activeVariantKeys.has(dedupKey)) {
      errors[key] = isEn
        ? 'Duplicate variant price entry.'
        : '同一变体存在重复特价条目。'
      continue
    }
    activeVariantKeys.add(dedupKey)

    const cents = parseMajorToCents(row.amount_input, {
      allowZero: false,
      maxCents: MAX_AMOUNT_CENTS,
    })
    if (cents === null) {
      errors[key] = isEn
        ? 'Enter a valid USD price (> $0.00, max 2 decimals).'
        : '请输入合法的 USD 特价（大于 $0.00，最多两位小数）。'
      continue
    }
    const majorAmount = cents / 100

    if (row.id && originalById.has(row.id)) {
      const orig = originalById.get(row.id)!
      const origCents = Math.round(orig.amount * 100)
      if (origCents !== cents || orig.currency_code !== currency || orig.variant_id !== row.variant_id) {
        update.push({
          id: row.id,
          variant_id: row.variant_id,
          currency_code: currency,
          amount: majorAmount,
        })
      }
    } else {
      create.push({
        variant_id: row.variant_id,
        currency_code: currency,
        amount: majorAmount,
      })
    }
  }

  const valid = Object.keys(errors).length === 0
  const hasChanges = create.length > 0 || update.length > 0 || del.length > 0
  const batch: AdminBatchPriceListPricesPayload = {
    ...(create.length > 0 ? { create } : {}),
    ...(update.length > 0 ? { update } : {}),
    ...(del.length > 0 ? { delete: del } : {}),
  }

  return {
    valid,
    hasChanges,
    batch,
    errors,
    summary: {
      createCount: create.length,
      updateCount: update.length,
      deleteCount: del.length,
    },
  }
}

// ============================================================================
// Complete Paginated Loaders with Strict Integrity Verification (P1-2)
// ============================================================================

export const MAX_STRICT_PRICE_LIST_PRICES = 10_000
export const MAX_STRICT_PROMOTIONS_SCAN = 5_000

/**
 * Fetches ALL prices of a price list across pages and verifies count integrity.
 * Throws `INCOMPLETE_PRICES_LOAD` if `count` is missing, exceeds the safe cap,
 * or upstream stops returning rows before `count` is reached — guaranteeing
 * callers hard-lock writes and NEVER submit an existing price as `create`!
 */
export async function fetchAllPriceListPricesStrict(
  fetchPage: (params: { limit: number; offset: number }) => Promise<AdminPriceListPricesResponse>,
  options: { pageSize?: number; maxPrices?: number } = {}
): Promise<{ prices: AdminPriceListPriceRaw[]; count: number }> {
  const pageSize = options.pageSize ?? 100
  const maxPrices = options.maxPrices ?? MAX_STRICT_PRICE_LIST_PRICES

  const first = await fetchPage({ limit: pageSize, offset: 0 })
  if (typeof first.count !== 'number' || !Number.isFinite(first.count) || first.count < 0) {
    throw new AdminApiError(
      502,
      'Price list prices response missing valid total count.',
      'INCOMPLETE_PRICES_LOAD'
    )
  }
  const expectedTotal = Math.trunc(first.count)
  if (expectedTotal > maxPrices) {
    throw new AdminApiError(
      422,
      `Price list has ${expectedTotal} prices (exceeds safe editor limit ${maxPrices}); writes locked to prevent duplicates.`,
      'INCOMPLETE_PRICES_LOAD'
    )
  }

  const all: AdminPriceListPriceRaw[] = []
  const seenIds = new Set<string>()
  const appendUnique = (batch: AdminPriceListPriceRaw[]) => {
    let added = 0
    for (const item of batch) {
      if (item && typeof item.id === 'string' && !seenIds.has(item.id)) {
        seenIds.add(item.id)
        all.push(item)
        added++
      }
    }
    return added
  }

  const firstBatch = Array.isArray(first.prices) ? first.prices : []
  appendUnique(firstBatch)

  let nextOffset = firstBatch.length
  while (all.length < expectedTotal) {
    if (nextOffset >= maxPrices) {
      throw new AdminApiError(
        502,
        `Loaded ${all.length} of ${expectedTotal} prices before hitting pagination cap.`,
        'INCOMPLETE_PRICES_LOAD'
      )
    }
    const page = await fetchPage({ limit: pageSize, offset: nextOffset })
    const batch = Array.isArray(page.prices) ? page.prices : []
    if (batch.length === 0) {
      throw new AdminApiError(
        502,
        `Incomplete price list load: expected ${expectedTotal} prices, received ${all.length}.`,
        'INCOMPLETE_PRICES_LOAD'
      )
    }
    const added = appendUnique(batch)
    if (added === 0) {
      throw new AdminApiError(
        502,
        `Incomplete price list load: stalled pagination at ${all.length}/${expectedTotal}.`,
        'INCOMPLETE_PRICES_LOAD'
      )
    }
    nextOffset += batch.length
  }

  return { prices: all, count: expectedTotal }
}

/**
 * Fetches ALL matching promotions across pages when client-side status filtering is active
 * (Medusa 2.23.2 `GET /admin/promotions` uses `.strict()` without a `status` filter).
 * Throws `INCOMPLETE_PROMOTIONS_SCAN` if pagination stops early or exceeds the safe cap.
 */
export async function fetchAllPromotionsForStatusFilter(
  fetchPage: (params: { limit: number; offset: number }) => Promise<AdminPromotionListResponse>,
  options: { pageSize?: number; maxPromotions?: number } = {}
): Promise<{ promotions: AdminPromotion[]; count: number }> {
  const pageSize = options.pageSize ?? 100
  const maxPromotions = options.maxPromotions ?? MAX_STRICT_PROMOTIONS_SCAN

  const first = await fetchPage({ limit: pageSize, offset: 0 })
  const firstBatch = Array.isArray(first.promotions) ? first.promotions : []
  const expectedTotal =
    typeof first.count === 'number' && Number.isFinite(first.count) && first.count >= 0
      ? Math.trunc(first.count)
      : firstBatch.length

  if (expectedTotal > maxPromotions) {
    throw new AdminApiError(
      422,
      `Too many promotions (${expectedTotal}) to scan for status filter; refine search query.`,
      'INCOMPLETE_PROMOTIONS_SCAN'
    )
  }

  const all: AdminPromotion[] = []
  const seenIds = new Set<string>()
  const appendUnique = (batch: AdminPromotion[]) => {
    let added = 0
    for (const item of batch) {
      if (item && typeof item.id === 'string' && !seenIds.has(item.id)) {
        seenIds.add(item.id)
        all.push(item)
        added++
      }
    }
    return added
  }

  appendUnique(firstBatch)
  let nextOffset = firstBatch.length

  while (all.length < expectedTotal) {
    const page = await fetchPage({ limit: pageSize, offset: nextOffset })
    const batch = Array.isArray(page.promotions) ? page.promotions : []
    if (batch.length === 0) {
      throw new AdminApiError(
        502,
        `Incomplete promotions scan: expected ${expectedTotal}, received ${all.length}.`,
        'INCOMPLETE_PROMOTIONS_SCAN'
      )
    }
    const added = appendUnique(batch)
    if (added === 0) {
      throw new AdminApiError(
        502,
        `Incomplete promotions scan: stalled at ${all.length}/${expectedTotal}.`,
        'INCOMPLETE_PROMOTIONS_SCAN'
      )
    }
    nextOffset += batch.length
  }

  return { promotions: all, count: expectedTotal }
}

export function translatePriceListStatus(
  status: PriceListStatus | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (status === 'active') return isEn ? 'Active' : '生效中'
  if (status === 'draft') return isEn ? 'Draft' : '草稿'
  return status || '—'
}

export function translatePriceListType(
  type: PriceListType | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (type === 'override') return isEn ? 'Override' : '价格覆写'
  if (type === 'sale') return isEn ? 'Sale' : '限时特价'
  return type || '—'
}

export function formatMarketingError(
  err: unknown,
  locale: AdminLocale = 'zh-CN',
  context: 'read' | 'write' = 'read'
): string {
  const isEn = locale === 'en'
  if (err instanceof AdminApiError) {
    if (err.code === 'DETAIL_ID_MISMATCH') {
      return isEn
        ? 'Detail response ID mismatch; writes are locked to prevent cross-record overwrite.'
        : '详情响应 ID 与请求目标不符，已锁定写入以防串单覆盖。'
    }
    if (err.code === 'INCOMPLETE_PRICES_LOAD') {
      return isEn
        ? `Incomplete price list load (${err.message}); writes are locked to prevent duplicate pricing.`
        : `特价明细未完整加载（${err.message}），已锁定写入以防重复定价。`
    }
    if (err.code === 'INCOMPLETE_PROMOTIONS_SCAN') {
      return isEn
        ? `Incomplete promotions scan (${err.message}); please retry or refine search.`
        : `优惠码筛选未完整扫描（${err.message}），请重试或缩小搜索范围。`
    }
    if (err.status === 503) {
      if (context === 'write') {
        return isEn
          ? 'Service unavailable (503). Changes were not applied; please retry.'
          : '后端服务暂不可用（503），本次保存未生效，请稍后重试。'
      }
      return isEn
        ? 'Service unavailable (503). Writes are locked until data loads.'
        : '后端服务暂不可用（503），已锁定写操作，请重试加载。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Forbidden (403): super_admin permission required.'
        : '权限不足（403）：仅超级管理员可操作。'
    }
    if (err.message) return err.message
  }
  if (err instanceof Error && err.message) return err.message
  return isEn ? 'Request failed. Please try again.' : '请求失败，请稍后重试。'
}

// ============================================================================
// BFF API Client (basePath-aware, 401-integrated, strict ID verification)
// ============================================================================

type MarketingUnauthorizedHandler = () => void
let marketingUnauthorizedHandler: MarketingUnauthorizedHandler | null = null

export function registerMarketingUnauthorizedHandler(
  handler: MarketingUnauthorizedHandler | null
) {
  marketingUnauthorizedHandler = handler
}

function buildQuery(
  params: Record<string, string | number | boolean | string[] | undefined | null>
): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item !== undefined && item !== null && item !== '') {
          sp.append(k, String(item))
        }
      }
      continue
    }
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function marketingRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE'
    body?: unknown
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const requestUrl = withBasePath(url)
  const res = await fetch(requestUrl, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { message: text }
    }
  }
  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const msg =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : `Request failed (${res.status})`
    if (res.status === 401 && stripBasePath(url).startsWith('/api/admin/')) {
      marketingUnauthorizedHandler?.()
    }
    throw new AdminApiError(res.status, msg, code)
  }
  return parsed as T
}

export const marketingApi = {
  // ---- Promotions ----
  /**
   * Lists promotions via Medusa 2.23.2 `GET /admin/promotions`.
   * NOTE: Medusa 2.23.2 `AdminGetPromotionsParams` uses `.strict()` and does NOT accept `status`,
   * so status filtering scans all pages via `fetchAllPromotionsForStatusFilter`.
   */
  listPromotions(
    params: { q?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<AdminPromotionListResponse> {
    return marketingRequest<AdminPromotionListResponse>(
      `/api/admin/promotions${buildQuery({
        q: params.q?.trim() || undefined,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },

  async getPromotion(id: string, signal?: AbortSignal): Promise<AdminPromotion> {
    const res = await marketingRequest<{ promotion?: AdminPromotion }>(
      `/api/admin/promotions/${encodeURIComponent(id)}`,
      { signal }
    )
    if (!res?.promotion || typeof res.promotion.id !== 'string') {
      throw new AdminApiError(502, 'Promotion detail response missing promotion.', 'INVALID_RESPONSE')
    }
    // P1-1: Medusa GET /admin/promotions/:id resolves by id OR code; verify exact ID match!
    if (res.promotion.id !== id) {
      throw new AdminApiError(
        502,
        `Promotion detail ID mismatch (expected ${id}, got ${res.promotion.id}).`,
        'DETAIL_ID_MISMATCH'
      )
    }
    return res.promotion
  },

  async createPromotion(body: AdminCreatePromotionPayload): Promise<AdminPromotion> {
    const res = await marketingRequest<{ promotion?: AdminPromotion }>('/api/admin/promotions', {
      method: 'POST',
      body,
    })
    if (!res?.promotion) {
      throw new AdminApiError(502, 'Promotion create response missing promotion.', 'INVALID_RESPONSE')
    }
    return res.promotion
  },

  async updatePromotion(id: string, body: AdminUpdatePromotionPayload): Promise<AdminPromotion> {
    const res = await marketingRequest<{ promotion?: AdminPromotion }>(
      `/api/admin/promotions/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        body,
      }
    )
    if (!res?.promotion) {
      throw new AdminApiError(502, 'Promotion update response missing promotion.', 'INVALID_RESPONSE')
    }
    return res.promotion
  },

  deletePromotion(id: string): Promise<{ id: string; object: string; deleted: boolean }> {
    return marketingRequest(`/api/admin/promotions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  // ---- Price Lists ----
  listPriceLists(
    params: { q?: string; status?: PriceListStatus; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<AdminPriceListListResponse> {
    return marketingRequest<AdminPriceListListResponse>(
      `/api/admin/price-lists${buildQuery({
        q: params.q?.trim() || undefined,
        'status[]': params.status ? [params.status] : undefined,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },

  async getPriceList(id: string, signal?: AbortSignal): Promise<AdminPriceList> {
    const res = await marketingRequest<{ price_list?: AdminPriceList }>(
      `/api/admin/price-lists/${encodeURIComponent(id)}`,
      { signal }
    )
    if (!res?.price_list || typeof res.price_list.id !== 'string') {
      throw new AdminApiError(502, 'Price list response missing price_list.', 'INVALID_RESPONSE')
    }
    // P1-1: Verify response ID matches requested target ID
    if (res.price_list.id !== id) {
      throw new AdminApiError(
        502,
        `Price list detail ID mismatch (expected ${id}, got ${res.price_list.id}).`,
        'DETAIL_ID_MISMATCH'
      )
    }
    return res.price_list
  },

  listPriceListPrices(
    id: string,
    params: { limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<AdminPriceListPricesResponse> {
    return marketingRequest<AdminPriceListPricesResponse>(
      `/api/admin/price-lists/${encodeURIComponent(id)}/prices${buildQuery({
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },

  async createPriceList(body: AdminCreatePriceListPayload): Promise<AdminPriceList> {
    const res = await marketingRequest<{ price_list?: AdminPriceList }>('/api/admin/price-lists', {
      method: 'POST',
      body,
    })
    if (!res?.price_list) {
      throw new AdminApiError(502, 'Price list create response missing price_list.', 'INVALID_RESPONSE')
    }
    return res.price_list
  },

  async updatePriceList(id: string, body: AdminUpdatePriceListPayload): Promise<AdminPriceList> {
    const res = await marketingRequest<{ price_list?: AdminPriceList }>(
      `/api/admin/price-lists/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        body,
      }
    )
    if (!res?.price_list) {
      throw new AdminApiError(502, 'Price list update response missing price_list.', 'INVALID_RESPONSE')
    }
    return res.price_list
  },

  deletePriceList(id: string): Promise<{ id: string; object: string; deleted: boolean }> {
    return marketingRequest(`/api/admin/price-lists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  batchPriceListPrices(
    id: string,
    body: AdminBatchPriceListPricesPayload
  ): Promise<AdminBatchPriceListPricesResponse> {
    return marketingRequest<AdminBatchPriceListPricesResponse>(
      `/api/admin/price-lists/${encodeURIComponent(id)}/prices/batch`,
      {
        method: 'POST',
        body,
      }
    )
  },

  // ---- Products / Variants Lookup for Price List Picker ----
  searchProductsForVariants(
    q: string,
    limit = 20,
    signal?: AbortSignal
  ): Promise<{ products: AdminProductSummary[]; count: number }> {
    return marketingRequest<{ products: AdminProductSummary[]; count: number }>(
      `/api/admin/products${buildQuery({
        q: q.trim() || undefined,
        limit,
        offset: 0,
        fields: 'id,title,status,*variants,*variants.prices',
      })}`,
      { signal }
    )
  },
}
