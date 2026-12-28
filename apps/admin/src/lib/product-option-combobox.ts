import {
  findNormalizedDuplicateOptionValues,
  isPluralSimilarOptionValueKey,
  normalizeOptionValueKey,
  type ProductOptionSyncRequest,
  type ProductOptionValueRename,
  type ProductOptionValueSuggestion,
} from '../../../../packages/contracts/src/product-options.ts'
import type { AdminProductOption, Phase4ProductVariant } from './phase4-catalog-api'

export {
  findNormalizedDuplicateOptionValues,
  isPluralSimilarOptionValueKey,
  normalizeOptionValueKey,
  type ProductOptionValueRename,
  type ProductOptionValueSuggestion,
}

export interface OptionPillItem {
  /** Stable client-side ID for React keys & duplicate flash highlight */
  id: string
  /** Current value displayed inside the pill */
  value: string
  /** Original server value when editing an existing option (null for newly added pills) */
  originalValue: string | null
  /** Number of variants on this product currently referencing originalValue */
  variantCount: number
}

let pillSeq = 1
function nextPillId(): string {
  return `pill_${Date.now().toString(36)}_${pillSeq++}`
}

/**
 * Counts how many variants on a product currently reference each value of `option`.
 */
export function countOptionValueUsageInVariants(
  option: Pick<AdminProductOption, 'id' | 'title'>,
  variants: readonly Pick<Phase4ProductVariant, 'options'>[] | null | undefined
): Map<string, number> {
  const counts = new Map<string, number>()
  if (!Array.isArray(variants)) return counts

  const optTitleLower = (option.title || '').trim().toLowerCase()
  for (const variant of variants) {
    const matchedValues = new Set<string>()
    for (const ov of variant.options || []) {
      const matchesById = Boolean(
        option.id && (ov.option_id === option.id || ov.option?.id === option.id)
      )
      const matchesByTitle = Boolean(
        optTitleLower && ov.option?.title?.trim().toLowerCase() === optTitleLower
      )
      if (!matchesById && !matchesByTitle) continue
      const val = (ov.value || '').trim()
      if (val) matchedValues.add(val)
    }
    for (const val of matchedValues) {
      counts.set(val, (counts.get(val) ?? 0) + 1)
    }
  }
  return counts
}

/**
 * Initializes editable pills for an existing product option, attaching per-value variant counts.
 */
export function initOptionPillsForEdit(
  option: Pick<AdminProductOption, 'id' | 'title' | 'values'>,
  variants: readonly Pick<Phase4ProductVariant, 'options'>[] | null | undefined
): OptionPillItem[] {
  const usageMap = countOptionValueUsageInVariants(option, variants)
  const seen = new Set<string>()
  const pills: OptionPillItem[] = []

  for (const [idx, valObj] of (option.values || []).entries()) {
    const trimmed = (valObj.value || '').trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    pills.push({
      id: valObj.id || `existing_${idx}_${trimmed}`,
      value: trimmed,
      originalValue: trimmed,
      variantCount: usageMap.get(trimmed) ?? 0,
    })
  }
  return pills
}

export type AddOptionPillResult =
  | { ok: true; pills: OptionPillItem[]; addedPill: OptionPillItem }
  | { ok: false; reason: 'empty' | 'invalid' }
  | { ok: false; reason: 'duplicate'; existingPill: OptionPillItem }

export function tryAddOptionPill(
  pills: readonly OptionPillItem[],
  rawValue: string
): AddOptionPillResult {
  const trimmed = rawValue.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  const normalizedKey = normalizeOptionValueKey(trimmed)
  if (!normalizedKey) return { ok: false, reason: 'invalid' }

  const existingPill = pills.find(p => normalizeOptionValueKey(p.value) === normalizedKey)
  if (existingPill) {
    return { ok: false, reason: 'duplicate', existingPill }
  }

  const addedPill: OptionPillItem = {
    id: nextPillId(),
    value: trimmed,
    originalValue: null,
    variantCount: 0,
  }
  return {
    ok: true,
    pills: [...pills, addedPill],
    addedPill,
  }
}

export type RenameOptionPillResult =
  | { ok: true; pills: OptionPillItem[]; updatedPill: OptionPillItem; changed: boolean }
  | { ok: false; reason: 'not_found' | 'empty' | 'invalid' }
  | { ok: false; reason: 'duplicate'; existingPill: OptionPillItem }

/**
 * Renames a pill in place while preserving `originalValue` and `variantCount`.
 * Allows normalized-equivalent formatting fixes on the SAME pill (e.g. `brass-moissanite` -> `Brass Moissanite`),
 * while strictly blocking normalized collisions with any OTHER pill.
 */
export function tryRenameOptionPill(
  pills: readonly OptionPillItem[],
  pillId: string,
  rawNextValue: string
): RenameOptionPillResult {
  const target = pills.find(p => p.id === pillId)
  if (!target) return { ok: false, reason: 'not_found' }

  const trimmed = rawNextValue.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  const normalizedKey = normalizeOptionValueKey(trimmed)
  if (!normalizedKey) return { ok: false, reason: 'invalid' }

  if (trimmed === target.value) {
    return { ok: true, pills: [...pills], updatedPill: target, changed: false }
  }

  const existingPill = pills.find(
    p => p.id !== pillId && normalizeOptionValueKey(p.value) === normalizedKey
  )
  if (existingPill) {
    return { ok: false, reason: 'duplicate', existingPill }
  }

  const updatedPill: OptionPillItem = {
    ...target,
    value: trimmed,
  }
  return {
    ok: true,
    pills: pills.map(p => (p.id === pillId ? updatedPill : p)),
    updatedPill,
    changed: true,
  }
}

export type RemoveOptionPillResult =
  | { ok: true; pills: OptionPillItem[]; removedPill: OptionPillItem }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'in_use'; pill: OptionPillItem }

export function tryRemoveOptionPill(
  pills: readonly OptionPillItem[],
  pillId: string
): RemoveOptionPillResult {
  const target = pills.find(p => p.id === pillId)
  if (!target) return { ok: false, reason: 'not_found' }
  if (target.variantCount > 0) {
    return { ok: false, reason: 'in_use', pill: target }
  }
  return {
    ok: true,
    pills: pills.filter(p => p.id !== pillId),
    removedPill: target,
  }
}

export function tryBackspaceOptionPills(
  pills: readonly OptionPillItem[]
): RemoveOptionPillResult | { ok: false; reason: 'empty_list' } {
  if (pills.length === 0) return { ok: false, reason: 'empty_list' }
  return tryRemoveOptionPill(pills, pills[pills.length - 1].id)
}

export type OptionComboboxDropdownItem =
  | {
      kind: 'exact_store_match'
      key: string
      value: string
      count: number
      normalizedKey: string
      isStandard: boolean
      alreadySelected: false
    }
  | {
      kind: 'already_selected'
      key: string
      value: string
      existingPillId: string
      count: number | null
      normalizedKey: string
      isStandard: boolean
      alreadySelected: true
    }
  | {
      kind: 'store_suggestion'
      key: string
      value: string
      count: number
      normalizedKey: string
      isStandard: boolean
      alreadySelected: boolean
      existingPillId?: string
    }
  | {
      kind: 'create_new'
      key: string
      value: string
      normalizedKey: string
      isStandard: false
      alreadySelected: false
    }

export interface OptionComboboxDropdownModel {
  items: OptionComboboxDropdownItem[]
  matchedSelectedPill: OptionPillItem | null
  exactStoreMatch: ProductOptionValueSuggestion | null
  similarSuggestions: ProductOptionValueSuggestion[]
}

/**
 * Computes the ranked dropdown items, duplicate-pill detection, exact store match highlight,
 * and gentle plural-similarity reminders for both main combobox search and inline pill rename.
 */
export function buildOptionComboboxDropdown(params: {
  query: string
  pills: readonly OptionPillItem[]
  suggestions: readonly ProductOptionValueSuggestion[]
  excludePillId?: string | null
  maxSuggestions?: number
}): OptionComboboxDropdownModel {
  const maxSuggestions = params.maxSuggestions ?? 50
  const trimmedQuery = params.query.trim()
  const queryLower = trimmedQuery.toLowerCase()
  const queryKey = normalizeOptionValueKey(trimmedQuery)

  const activePills = params.excludePillId
    ? params.pills.filter(p => p.id !== params.excludePillId)
    : params.pills

  const selectedByNormalizedKey = new Map<string, OptionPillItem>()
  for (const pill of activePills) {
    const k = normalizeOptionValueKey(pill.value)
    if (k && !selectedByNormalizedKey.has(k)) {
      selectedByNormalizedKey.set(k, pill)
    }
  }

  const matchedSelectedPill = queryKey ? selectedByNormalizedKey.get(queryKey) ?? null : null

  const suggestionByKey = new Map<string, ProductOptionValueSuggestion>()
  for (const s of params.suggestions) {
    if (s.normalizedKey && !suggestionByKey.has(s.normalizedKey)) {
      suggestionByKey.set(s.normalizedKey, s)
    }
  }

  const exactStoreCandidate = queryKey ? suggestionByKey.get(queryKey) ?? null : null
  const exactStoreMatch =
    exactStoreCandidate && !matchedSelectedPill ? exactStoreCandidate : null

  // Gentle plural-similarity reminders (never hard block; skip if already selected or exact match)
  const similarSuggestions: ProductOptionValueSuggestion[] = []
  if (queryKey && !matchedSelectedPill && !exactStoreMatch) {
    for (const s of params.suggestions) {
      if (selectedByNormalizedKey.has(s.normalizedKey)) continue
      if (isPluralSimilarOptionValueKey(trimmedQuery, s.canonical)) {
        similarSuggestions.push(s)
      }
    }
    similarSuggestions.sort((a, b) => {
      const aStd = a.is_standard === true ? 1 : 0
      const bStd = b.is_standard === true ? 1 : 0
      if (aStd !== bStd) return bStd - aStd
      return b.count - a.count || a.canonical.localeCompare(b.canonical)
    })
  }

  // Filter matching store suggestions
  const matchedSuggestions: ProductOptionValueSuggestion[] = []
  for (const s of params.suggestions) {
    if (exactStoreMatch && s.normalizedKey === exactStoreMatch.normalizedKey) continue
    if (!trimmedQuery) {
      matchedSuggestions.push(s)
      continue
    }
    const canonicalLower = s.canonical.toLowerCase()
    const matches =
      (queryKey !== '' && s.normalizedKey === queryKey) ||
      canonicalLower.includes(queryLower) ||
      (queryKey !== '' && s.normalizedKey.includes(queryKey)) ||
      s.variants.some(v => v.toLowerCase().includes(queryLower))
    if (matches) {
      matchedSuggestions.push(s)
    }
  }

  matchedSuggestions.sort((a, b) => {
    if (trimmedQuery) {
      const aExact = queryKey && a.normalizedKey === queryKey ? 1 : 0
      const bExact = queryKey && b.normalizedKey === queryKey ? 1 : 0
      if (aExact !== bExact) return bExact - aExact

      const aStarts = a.canonical.toLowerCase().startsWith(queryLower) ? 1 : 0
      const bStarts = b.canonical.toLowerCase().startsWith(queryLower) ? 1 : 0
      if (aStarts !== bStarts) return bStarts - aStarts
    }
    const aStd = a.is_standard === true ? 1 : 0
    const bStd = b.is_standard === true ? 1 : 0
    if (aStd !== bStd) return bStd - aStd
    if (a.count !== b.count) return b.count - a.count
    return a.canonical.localeCompare(b.canonical)
  })

  const items: OptionComboboxDropdownItem[] = []
  const emittedKeys = new Set<string>()

  // 1. Exact store standard match sits at the very top when not already selected
  if (exactStoreMatch) {
    items.push({
      kind: 'exact_store_match',
      key: `exact:${exactStoreMatch.normalizedKey}`,
      value: exactStoreMatch.canonical,
      count: exactStoreMatch.count,
      normalizedKey: exactStoreMatch.normalizedKey,
      isStandard: exactStoreMatch.is_standard === true,
      alreadySelected: false,
    })
    emittedKeys.add(exactStoreMatch.normalizedKey)
  }

  // 2. If query matches an already-selected pill, surface it clearly as already selected (greyed out)
  if (matchedSelectedPill && queryKey) {
    items.push({
      kind: 'already_selected',
      key: `selected:${queryKey}`,
      value: matchedSelectedPill.value,
      existingPillId: matchedSelectedPill.id,
      count: exactStoreCandidate?.count ?? null,
      normalizedKey: queryKey,
      isStandard: exactStoreCandidate?.is_standard === true,
      alreadySelected: true,
    })
    emittedKeys.add(queryKey)
  }

  // 3. Other matching store suggestions
  let addedCount = 0
  for (const s of matchedSuggestions) {
    if (addedCount >= maxSuggestions) break
    if (emittedKeys.has(s.normalizedKey)) continue
    emittedKeys.add(s.normalizedKey)
    const selectedPill = selectedByNormalizedKey.get(s.normalizedKey)
    items.push({
      kind: 'store_suggestion',
      key: `sug:${s.normalizedKey}`,
      value: s.canonical,
      count: s.count,
      normalizedKey: s.normalizedKey,
      isStandard: s.is_standard === true,
      alreadySelected: Boolean(selectedPill),
      existingPillId: selectedPill?.id,
    })
    addedCount += 1
  }

  // 4. "+ Create" at bottom ONLY when query is valid and has NO normalized conflict
  if (trimmedQuery && queryKey && !matchedSelectedPill && !exactStoreMatch) {
    items.push({
      kind: 'create_new',
      key: `create:${queryKey}`,
      value: trimmedQuery,
      normalizedKey: queryKey,
      isStandard: false,
      alreadySelected: false,
    })
  }

  return {
    items,
    matchedSelectedPill,
    exactStoreMatch,
    similarSuggestions,
  }
}

export function getPendingOptionRenames(
  pills: readonly OptionPillItem[]
): Array<{ from: string; to: string; variantCount: number }> {
  const out: Array<{ from: string; to: string; variantCount: number }> = []
  for (const pill of pills) {
    if (pill.originalValue !== null && pill.originalValue !== pill.value) {
      out.push({
        from: pill.originalValue,
        to: pill.value,
        variantCount: pill.variantCount,
      })
    }
  }
  return out
}

export type BuildOptionSyncPayloadResult =
  | { ok: true; payload: ProductOptionSyncRequest; totalSyncedVariants: number }
  | { ok: false; reason: 'empty_title' | 'empty_values' | 'duplicate_normalized'; duplicateFirst?: string; duplicateSecond?: string }

export function buildOptionSyncPayload(params: {
  title: string
  pills: readonly OptionPillItem[]
}): BuildOptionSyncPayloadResult {
  const cleanTitle = params.title.trim()
  if (!cleanTitle) return { ok: false, reason: 'empty_title' }

  const values = params.pills.map(p => p.value.trim()).filter(Boolean)
  if (values.length === 0) return { ok: false, reason: 'empty_values' }

  const conflicts = findNormalizedDuplicateOptionValues(values)
  if (conflicts.length > 0) {
    return {
      ok: false,
      reason: 'duplicate_normalized',
      duplicateFirst: conflicts[0].first,
      duplicateSecond: conflicts[0].duplicate,
    }
  }

  const pendingRenames = getPendingOptionRenames(params.pills)
  const renames: ProductOptionValueRename[] = pendingRenames.map(({ from, to }) => ({ from, to }))
  const totalSyncedVariants = pendingRenames.reduce((sum, r) => sum + r.variantCount, 0)

  return {
    ok: true,
    payload: {
      title: cleanTitle,
      values,
      ...(renames.length > 0 ? { renames } : {}),
    },
    totalSyncedVariants,
  }
}
