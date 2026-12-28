// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/**
 * Shared product option value normalization, similarity detection, canonical
 * spelling selection, standard option library schemas, and governance API
 * contracts for Item 909 & Item 927.
 *
 * Synced to `apps/backend/src/shared/contracts/product-options.ts` via
 * `npm --prefix apps/backend run sync:shared` and imported directly by `apps/admin`.
 */

import { z } from 'zod'

export const PRODUCT_OPTION_LIBRARY_SCHEMA_VERSION = 1 as const
export const MAX_OPTION_GROUP_TITLE_LENGTH = 120
export const MAX_OPTION_VALUE_LENGTH = 160
export const MAX_LIBRARY_GROUPS = 100
export const MAX_LIBRARY_VALUES_PER_GROUP = 500
export const MAX_LIBRARY_ALIASES_PER_VALUE = 50
export const MAX_MERGE_SOURCE_VALUES = 50

export type ProductOptionLibraryValueStatus = 'active' | 'archived'

export type ProductOptionSystemSensitivityKind =
  | 'payment_type'
  | 'color_swatch'
  | 'material_feed'
  | 'size_numeric'

export interface ProductOptionValueSuggestion {
  canonical: string
  count: number
  normalizedKey: string
  variants: string[]
  is_standard?: boolean
  library_status?: ProductOptionLibraryValueStatus | null
}

export interface ProductOptionSuggestionsResponse {
  title: string
  suggestions: ProductOptionValueSuggestion[]
}

export interface ProductOptionValueRename {
  from: string
  to: string
}

export interface ProductOptionSyncRequest {
  title: string
  values: string[]
  renames?: ProductOptionValueRename[]
  sync_variant_titles?: boolean
}

export interface ProductOptionSyncInUseValue {
  value: string
  variant_count: number
  variants: Array<{ id: string; title: string }>
}

export interface ProductOptionSyncConflict {
  combination: string
  variants: Array<{ id: string; title: string }>
}

export interface ProductOptionSyncDuplicateConflict {
  first: string
  duplicate: string
  normalizedKey: string
}

export interface ProductOptionSyncResponse {
  product: unknown
  updated_variant_count: number
  updated_variant_title_count?: number
  applied_renames: ProductOptionValueRename[]
}

/**
 * Normalizes an option group title into a stable lookup key.
 */
export function normalizeOptionTitleKey(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Normalizes a product option value into a canonical comparison key:
 * - trims outer whitespace
 * - applies Unicode NFKC normalization (e.g. fullwidth digits/letters -> ASCII)
 * - strips all whitespace and non-alphanumeric Unicode punctuation/symbols
 *   (`-`, `_`, `/`, `&`, `.`, `,`, `'`, `"`, `()`, etc.) while preserving
 *   letters (including CJK/Chinese characters) and digits (e.g. `14k`, `18`, `us6`)
 * - lowercases
 */
export function normalizeOptionValueKey(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw
    .trim()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
}

/**
 * Checks whether two option values differ only by a trailing English singular/plural
 * suffix (e.g. `brassmoissanite` vs `brassmoissanites`, `box` vs `boxes`).
 * Returns false for exact normalized matches (duplicates) or empty/short keys.
 * Used ONLY for gentle reuse reminders and governance cluster discovery, never as a hard duplicate block.
 */
export function isPluralSimilarOptionValueKey(a: string, b: string): boolean {
  const ka = normalizeOptionValueKey(a)
  const kb = normalizeOptionValueKey(b)
  if (!ka || !kb || ka === kb) return false

  const [shorter, longer] = ka.length < kb.length ? [ka, kb] : [kb, ka]
  if (shorter.length < 3 || !/[a-z]$/.test(shorter)) return false

  if (longer === `${shorter}s`) {
    return true
  }
  if (longer === `${shorter}es` && /(?:s|x|z|ch|sh)$/.test(shorter)) {
    return true
  }
  return false
}

export interface OptionTitleSensitivityInfo {
  system_sensitive: boolean
  kind: ProductOptionSystemSensitivityKind | null
  note: string | null
}

const PAYMENT_TYPE_OPTION_RE = /payment[\s_-]*type/i
const COLOR_OPTION_RE = /\b(?:color|colour|finish|tone|plating|plated|shade)\b/i
const MATERIAL_OPTION_RE = /\b(?:material|metal)\b/i
const SIZE_OPTION_RE = /\b(?:size|length|width|diameter)\b/i

/**
 * Identifies option group titles tied to storefront display rules (auto-hide single
 * Payment Type, metallic swatch mapping, numeric size sort) or ad catalog mapping.
 */
export function inspectOptionTitleSensitivity(rawTitle: string): OptionTitleSensitivityInfo {
  const clean = typeof rawTitle === 'string' ? rawTitle.trim() : ''
  if (!clean) {
    return { system_sensitive: false, kind: null, note: null }
  }
  if (PAYMENT_TYPE_OPTION_RE.test(clean)) {
    return {
      system_sensitive: true,
      kind: 'payment_type',
      note: '该规格名称关联官网单值自动隐藏及广告目录过滤规则，请勿跨商品修改规格组名称。',
    }
  }
  if (COLOR_OPTION_RE.test(clean)) {
    return {
      system_sensitive: true,
      kind: 'color_swatch',
      note: '该规格名称关联官网金属色卡自动识别与广告目录颜色属性，建议保持名称稳定。',
    }
  }
  if (MATERIAL_OPTION_RE.test(clean)) {
    return {
      system_sensitive: true,
      kind: 'material_feed',
      note: '该规格名称关联官网材质展示与广告目录材质属性，建议保持名称稳定。',
    }
  }
  if (SIZE_OPTION_RE.test(clean)) {
    return {
      system_sensitive: true,
      kind: 'size_numeric',
      note: '该规格名称关联官网尺码数值排序与广告目录尺寸属性，建议保持名称稳定。',
    }
  }
  return { system_sensitive: false, kind: null, note: null }
}

/**
 * Replaces exact slash-delimited option value segments inside a variant title
 * (e.g. `brassmoissanites / 18 inch` -> `Brass Moissanite / 18 inch`).
 * Leaves custom non-matching titles completely untouched.
 */
export function replaceVariantTitleOptionSegments(
  rawTitle: string | null | undefined,
  fromValues: readonly string[],
  toValue: string
): { title: string; changed: boolean } {
  const original = typeof rawTitle === 'string' ? rawTitle : ''
  const trimmedOriginal = original.trim()
  const cleanTarget = typeof toValue === 'string' ? toValue.trim() : ''
  if (!trimmedOriginal || !cleanTarget || fromValues.length === 0) {
    return { title: original, changed: false }
  }

  const fromSetExact = new Set<string>()
  const fromSetLower = new Set<string>()
  for (const raw of fromValues) {
    const clean = typeof raw === 'string' ? raw.trim() : ''
    if (!clean) continue
    fromSetExact.add(clean)
    fromSetLower.add(clean.toLowerCase())
  }
  if (fromSetExact.size === 0) {
    return { title: original, changed: false }
  }

  const segments = trimmedOriginal.split('/')
  let changed = false
  const nextSegments = segments.map(segment => {
    const cleanSeg = segment.trim()
    if (!cleanSeg) return cleanSeg
    if (fromSetExact.has(cleanSeg) || fromSetLower.has(cleanSeg.toLowerCase())) {
      if (cleanSeg !== cleanTarget) {
        changed = true
      }
      return cleanTarget
    }
    return cleanSeg
  })

  if (!changed) {
    return { title: original, changed: false }
  }
  const nextTitle = nextSegments.join(' / ')
  return {
    title: nextTitle,
    changed: nextTitle !== original,
  }
}

export interface OptionSpellingCandidate {
  value: string
  count: number
}

function scoreCasingReadability(value: string): number {
  const alphaChars = value.match(/[a-zA-Z]/g)
  if (!alphaChars || alphaChars.length === 0) {
    // Pure CJK or numeric values (e.g. "18", "黄金") are neutrally clean
    return 2
  }
  const hasUpper = /[A-Z]/.test(value)
  const hasLower = /[a-z]/.test(value)

  // Short uppercase unit/code tokens like "14K", "18K", "US", "XL", "XXL", "S", "M", "L"
  if (hasUpper && !hasLower && alphaChars.length <= 3) {
    return 2
  }

  // Title Case / clean mixed words (e.g. "Brass Moissanite", "14K Gold", "US 6", "18K Rose Gold")
  const tokens = value.trim().split(/\s+/).filter(Boolean)
  const allTokensWellCased =
    tokens.length > 0 &&
    tokens.every(tok => {
      const letters = tok.match(/[a-zA-Z]/g)
      if (!letters || letters.length === 0) return true
      // Short unit like "14K", "18K", "US", "mm", "cm", "in", "inch"
      if (letters.length <= 3 && /^[0-9]*[A-Z]{1,3}$/.test(tok)) return true
      if (/^(?:mm|cm|in|inch|inches|ct|kt)$/i.test(tok) && /^[A-Z]?[a-z]+$/.test(tok)) return true
      // Standard capitalized word ("Brass", "Moissanite", "Gold", "Rose")
      return /^[0-9]*[A-Z][a-zA-Z0-9]*$/.test(tok) && /[a-z]/.test(tok)
    })

  if (allTokensWellCased) return 2
  if (hasUpper && hasLower) return 1
  return 0
}

/**
 * Selects the cleanest canonical display spelling among raw spellings sharing
 * the same `normalizeOptionValueKey`.
 * Priority:
 * 1. No separator noise (`-`, `_`, `/`)
 * 2. Contains readable spaces when multi-word variant exists
 * 3. Clean Title/Mixed casing over all-lowercase or shouting ALL-CAPS
 * 4. No extra punctuation/symbols outside letters, digits, spaces
 * 5. Higher usage count
 * 6. Clean single spacing -> shorter length -> deterministic alphabetical
 */
export function pickCanonicalOptionSpelling(
  entries: readonly OptionSpellingCandidate[]
): string {
  const valid = entries
    .map(e => ({ value: e.value.trim(), count: Number.isFinite(e.count) ? e.count : 0 }))
    .filter(e => e.value.length > 0)

  if (valid.length === 0) return ''
  if (valid.length === 1) return valid[0].value

  const ranked = [...valid].sort((a, b) => {
    const aNoSep = /[-_/]/.test(a.value) ? 0 : 1
    const bNoSep = /[-_/]/.test(b.value) ? 0 : 1
    if (aNoSep !== bNoSep) return bNoSep - aNoSep

    const aHasSpace = /\s/.test(a.value) ? 1 : 0
    const bHasSpace = /\s/.test(b.value) ? 1 : 0
    if (aHasSpace !== bHasSpace) return bHasSpace - aHasSpace

    const aCasing = scoreCasingReadability(a.value)
    const bCasing = scoreCasingReadability(b.value)
    if (aCasing !== bCasing) return bCasing - aCasing

    const aCleanChars = /[^\p{L}\p{N}\s]/u.test(a.value) ? 0 : 1
    const bCleanChars = /[^\p{L}\p{N}\s]/u.test(b.value) ? 0 : 1
    if (aCleanChars !== bCleanChars) return bCleanChars - aCleanChars

    if (a.count !== b.count) return b.count - a.count

    const aDoubleSpace = /\s{2,}/.test(a.value) ? 0 : 1
    const bDoubleSpace = /\s{2,}/.test(b.value) ? 0 : 1
    if (aDoubleSpace !== bDoubleSpace) return bDoubleSpace - aDoubleSpace

    if (a.value.length !== b.value.length) return a.value.length - b.value.length
    return a.value.localeCompare(b.value)
  })

  return ranked[0].value
}

/**
 * Finds normalized duplicates inside a list of option values.
 */
export function findNormalizedDuplicateOptionValues(
  values: readonly string[]
): ProductOptionSyncDuplicateConflict[] {
  const firstByKey = new Map<string, string>()
  const conflicts: ProductOptionSyncDuplicateConflict[] = []

  for (const raw of values) {
    const trimmed = raw.trim()
    const key = normalizeOptionValueKey(trimmed)
    if (!key) continue
    const existing = firstByKey.get(key)
    if (existing !== undefined) {
      conflicts.push({ first: existing, duplicate: trimmed, normalizedKey: key })
    } else {
      firstByKey.set(key, trimmed)
    }
  }

  return conflicts
}

// ============================================================================
// Item 927: Standard Option Library & Governance Zod Schemas & Contracts
// ============================================================================

export const ProductOptionLibraryValueStatusSchema = z.enum(['active', 'archived'])

export const ProductOptionLibraryValueMetaSchema = z
  .object({
    swatch_hex: z.string().trim().max(32).optional(),
    display_label: z.string().trim().max(MAX_OPTION_VALUE_LENGTH).optional(),
    feed_label: z.string().trim().max(MAX_OPTION_VALUE_LENGTH).optional(),
    note: z.string().trim().max(240).optional(),
  })
  .strict()

export type ProductOptionLibraryValueMeta = z.infer<typeof ProductOptionLibraryValueMetaSchema>

export const ProductOptionLibraryValueSchema = z
  .object({
    value: z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH),
    normalized_key: z.string().trim().max(MAX_OPTION_VALUE_LENGTH).optional(),
    sort_order: z.number().int().min(0).max(100_000).default(0),
    status: ProductOptionLibraryValueStatusSchema.default('active'),
    aliases: z.array(z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH)).max(MAX_LIBRARY_ALIASES_PER_VALUE).default([]),
    meta: ProductOptionLibraryValueMetaSchema.optional(),
  })
  .strict()

export interface ProductOptionLibraryValue {
  value: string
  normalized_key: string
  sort_order: number
  status: ProductOptionLibraryValueStatus
  aliases: string[]
  meta?: ProductOptionLibraryValueMeta
}

export const ProductOptionLibraryGroupSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_OPTION_GROUP_TITLE_LENGTH),
    normalized_title: z.string().trim().max(MAX_OPTION_GROUP_TITLE_LENGTH).optional(),
    sort_order: z.number().int().min(0).max(100_000).default(0),
    values: z.array(ProductOptionLibraryValueSchema).max(MAX_LIBRARY_VALUES_PER_GROUP).default([]),
  })
  .strict()

export interface ProductOptionLibraryGroup {
  title: string
  normalized_title: string
  sort_order: number
  values: ProductOptionLibraryValue[]
}

export const ProductOptionLibraryDocumentSchema = z
  .object({
    schema_version: z.literal(PRODUCT_OPTION_LIBRARY_SCHEMA_VERSION),
    groups: z.array(ProductOptionLibraryGroupSchema).max(MAX_LIBRARY_GROUPS),
  })
  .strict()

export interface ProductOptionLibraryDocument {
  schema_version: 1
  groups: ProductOptionLibraryGroup[]
}

export const ProductOptionLibrarySaveRequestSchema = z
  .object({
    expected_revision: z.string().trim().min(1).max(128),
    library: ProductOptionLibraryDocumentSchema,
  })
  .strict()

export type ProductOptionLibrarySaveRequest = z.infer<typeof ProductOptionLibrarySaveRequestSchema>

export interface ProductOptionLibrarySaveResponse {
  revision: string
  updated_at: string | null
  library: ProductOptionLibraryDocument
}

export const DEFAULT_PRODUCT_OPTION_LIBRARY: ProductOptionLibraryDocument = {
  schema_version: 1,
  groups: [],
}

export class OptionLibraryValidationError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'OptionLibraryValidationError'
    this.code = code
  }
}

/**
 * Validates and canonicalizes a standard option library document:
 * - enforces unique normalized group titles
 * - enforces valid, non-empty, unique normalized value keys within each group
 * - strips duplicate aliases and aliases equal to the canonical value
 */
export function validateAndNormalizeOptionLibrary(raw: unknown): ProductOptionLibraryDocument {
  const parsed = ProductOptionLibraryDocumentSchema.safeParse(raw)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    throw new OptionLibraryValidationError(
      'INVALID_OPTION_LIBRARY',
      firstIssue?.message ? `标准规格库格式无效：${firstIssue.message}` : '标准规格库格式无效。'
    )
  }

  const seenGroupTitles = new Set<string>()
  const groups: ProductOptionLibraryGroup[] = []

  for (const [groupIdx, rawGroup] of parsed.data.groups.entries()) {
    const title = rawGroup.title.trim()
    const normalizedTitle = normalizeOptionTitleKey(title)
    if (!normalizedTitle) {
      throw new OptionLibraryValidationError('INVALID_OPTION_GROUP_TITLE', '规格组名称不能为空。')
    }
    if (seenGroupTitles.has(normalizedTitle)) {
      throw new OptionLibraryValidationError(
        'DUPLICATE_OPTION_GROUP_TITLE',
        `标准规格库中存在重复的规格组「${title}」。`
      )
    }
    seenGroupTitles.add(normalizedTitle)

    const seenValueKeys = new Map<string, string>()
    const values: ProductOptionLibraryValue[] = []

    for (const [valIdx, rawVal] of rawGroup.values.entries()) {
      const value = rawVal.value.trim()
      const normalizedKey = normalizeOptionValueKey(value)
      if (!normalizedKey) {
        throw new OptionLibraryValidationError(
          'INVALID_OPTION_VALUE',
          `规格组「${title}」中的选项值「${value}」无效，请包含字母、数字或中文字符。`
        )
      }
      const prev = seenValueKeys.get(normalizedKey)
      if (prev !== undefined) {
        throw new OptionLibraryValidationError(
          'DUPLICATE_NORMALIZED_OPTION_VALUE',
          `规格组「${title}」中的标准值「${prev}」与「${value}」在忽略空格、符号和大小写后重复。`
        )
      }
      seenValueKeys.set(normalizedKey, value)

      const aliasSet = new Set<string>()
      const aliases: string[] = []
      for (const rawAlias of rawVal.aliases ?? []) {
        const cleanAlias = rawAlias.trim()
        if (!cleanAlias || cleanAlias === value) continue
        if (aliasSet.has(cleanAlias)) continue
        aliasSet.add(cleanAlias)
        aliases.push(cleanAlias)
      }

      const cleanMeta = rawVal.meta
        ? Object.fromEntries(
            Object.entries(rawVal.meta).filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
          )
        : undefined

      values.push({
        value,
        normalized_key: normalizedKey,
        sort_order: Number.isSafeInteger(rawVal.sort_order) ? rawVal.sort_order : valIdx,
        status: rawVal.status,
        aliases,
        ...(cleanMeta && Object.keys(cleanMeta).length > 0 ? { meta: cleanMeta } : {}),
      })
    }

    values.sort((a, b) => a.sort_order - b.sort_order || a.value.localeCompare(b.value))

    groups.push({
      title,
      normalized_title: normalizedTitle,
      sort_order: Number.isSafeInteger(rawGroup.sort_order) ? rawGroup.sort_order : groupIdx,
      values,
    })
  }

  groups.sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title))

  return {
    schema_version: PRODUCT_OPTION_LIBRARY_SCHEMA_VERSION,
    groups,
  }
}

export interface ProductOptionGovernanceValue {
  value: string
  normalized_key: string
  product_count: number
  variant_count: number
  is_standard: boolean
  library_status: ProductOptionLibraryValueStatus | null
  sort_order: number | null
  aliases: string[]
  cluster_key: string
  cluster_size: number
  cluster_canonical: string
  is_dirty_candidate: boolean
  is_plural_similar: boolean
  has_shared_option_usage: boolean
  meta?: ProductOptionLibraryValueMeta
}

export interface ProductOptionGovernanceGroup {
  title: string
  normalized_title: string
  sort_order: number
  in_library: boolean
  system_sensitive: boolean
  system_sensitivity_kind: ProductOptionSystemSensitivityKind | null
  system_sensitivity_note: string | null
  product_count: number
  variant_count: number
  value_count: number
  standard_value_count: number
  dirty_cluster_count: number
  dirty_value_count: number
  values: ProductOptionGovernanceValue[]
}

export interface ProductOptionGovernanceSummary {
  group_count: number
  value_count: number
  standard_value_count: number
  dirty_cluster_count: number
  dirty_value_count: number
  unstandardized_value_count: number
}

export interface ProductOptionGovernanceResponse {
  revision: string
  updated_at: string | null
  library: ProductOptionLibraryDocument
  summary: ProductOptionGovernanceSummary
  groups: ProductOptionGovernanceGroup[]
}

export interface ProductOptionGovernanceProductRef {
  id: string
  title: string
  handle: string | null
  status: string
  variant_count: number
  option_id: string
  is_exclusive: boolean
}

export interface ProductOptionGovernanceProductsResponse {
  title: string
  value: string
  total_count: number
  products: ProductOptionGovernanceProductRef[]
}

export const ProductOptionMergePreviewRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_OPTION_GROUP_TITLE_LENGTH),
    from_values: z
      .array(z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH))
      .min(1)
      .max(MAX_MERGE_SOURCE_VALUES),
    to_value: z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH),
    sync_variant_titles: z.boolean().default(true),
    add_to_library: z.boolean().default(true),
  })
  .strict()

export type ProductOptionMergePreviewRequest = z.infer<typeof ProductOptionMergePreviewRequestSchema>

export const ProductOptionMergeApplyRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_OPTION_GROUP_TITLE_LENGTH),
    from_values: z
      .array(z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH))
      .min(1)
      .max(MAX_MERGE_SOURCE_VALUES),
    to_value: z.string().trim().min(1).max(MAX_OPTION_VALUE_LENGTH),
    sync_variant_titles: z.boolean().default(true),
    add_to_library: z.boolean().default(true),
    preview_token: z.string().trim().min(16).max(128),
  })
  .strict()

export type ProductOptionMergeApplyRequest = z.infer<typeof ProductOptionMergeApplyRequestSchema>

export type ProductOptionMergeSkipReasonCode =
  | 'VARIANT_OPTION_COMBINATION_CONFLICT'
  | 'SHARED_OPTION_UNSUPPORTED'
  | 'DUPLICATE_NORMALIZED_CONFLICT'
  | 'INTERNAL_PRODUCT'

export interface ProductOptionMergeSampleChange {
  product_id: string
  product_title: string
  product_handle: string | null
  variant_id: string
  before_value: string
  after_value: string
  before_variant_title: string
  after_variant_title: string
  variant_title_changed: boolean
}

export interface ProductOptionMergeSkippedProduct {
  product_id: string
  product_title: string
  product_handle: string | null
  reason_code: ProductOptionMergeSkipReasonCode
  message: string
  conflicts?: ProductOptionSyncConflict[]
}

export interface ProductOptionMergeEligibleProduct {
  product_id: string
  product_title: string
  product_handle: string | null
  option_id: string
  matched_from_values: string[]
  variant_count: number
  variant_title_change_count: number
}

export interface ProductOptionMergePreviewResponse {
  title: string
  from_values: string[]
  to_value: string
  sync_variant_titles: boolean
  add_to_library: boolean
  preview_token: string
  affected_product_count: number
  affected_variant_count: number
  variant_title_change_count: number
  skipped_product_count: number
  will_add_to_library: boolean
  sample_changes: ProductOptionMergeSampleChange[]
  skipped_products: ProductOptionMergeSkippedProduct[]
  eligible_products: ProductOptionMergeEligibleProduct[]
}

export interface ProductOptionMergeProductOutcome {
  product_id: string
  product_title: string
  product_handle: string | null
  status: 'updated' | 'skipped' | 'failed'
  updated_variant_count: number
  updated_variant_title_count: number
  reason_code?: string
  message?: string
}

export interface ProductOptionMergeApplyResponse {
  title: string
  from_values: string[]
  to_value: string
  updated_product_count: number
  updated_variant_count: number
  updated_variant_title_count: number
  skipped_product_count: number
  failed_product_count: number
  library_updated: boolean
  library_revision: string | null
  results: ProductOptionMergeProductOutcome[]
}
