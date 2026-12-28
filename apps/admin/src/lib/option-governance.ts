import {
  normalizeOptionTitleKey,
  normalizeOptionValueKey,
  type ProductOptionGovernanceGroup,
  type ProductOptionGovernanceValue,
  type ProductOptionLibraryDocument,
  type ProductOptionLibraryGroup,
  type ProductOptionLibraryValue,
} from '../../../../packages/contracts/src/product-options.ts'

export {
  normalizeOptionTitleKey,
  normalizeOptionValueKey,
  type ProductOptionGovernanceGroup,
  type ProductOptionGovernanceValue,
  type ProductOptionLibraryDocument,
  type ProductOptionLibraryGroup,
  type ProductOptionLibraryValue,
}

export type LibraryMutationResult =
  | { ok: true; library: ProductOptionLibraryDocument }
  | { ok: false; reason: 'empty_title' | 'empty_value' | 'invalid_value' | 'duplicate_group' | 'duplicate_value' | 'not_found'; conflictValue?: string }

function cloneLibrary(library: ProductOptionLibraryDocument): ProductOptionLibraryDocument {
  return {
    schema_version: 1,
    groups: library.groups.map((g, gi) => ({
      title: g.title,
      normalized_title: normalizeOptionTitleKey(g.title),
      sort_order: Number.isSafeInteger(g.sort_order) ? g.sort_order : gi,
      values: g.values.map((v, vi) => ({
        value: v.value,
        normalized_key: v.normalized_key || normalizeOptionValueKey(v.value),
        sort_order: Number.isSafeInteger(v.sort_order) ? v.sort_order : vi,
        status: v.status,
        aliases: [...(v.aliases ?? [])],
        ...(v.meta ? { meta: { ...v.meta } } : {}),
      })),
    })),
  }
}

function reindexValues(values: ProductOptionLibraryValue[]): ProductOptionLibraryValue[] {
  return values.map((v, idx) => ({ ...v, sort_order: idx }))
}

export function addStandardOptionGroup(
  library: ProductOptionLibraryDocument,
  rawTitle: string,
  rawInitialValues: readonly string[] = []
): LibraryMutationResult {
  const title = rawTitle.trim()
  const normTitle = normalizeOptionTitleKey(title)
  if (!title || !normTitle) {
    return { ok: false, reason: 'empty_title' }
  }

  const next = cloneLibrary(library)
  if (next.groups.some(g => normalizeOptionTitleKey(g.title) === normTitle)) {
    return { ok: false, reason: 'duplicate_group', conflictValue: title }
  }

  const seenKeys = new Map<string, string>()
  const values: ProductOptionLibraryValue[] = []
  for (const rawVal of rawInitialValues) {
    const clean = rawVal.trim()
    if (!clean) continue
    const key = normalizeOptionValueKey(clean)
    if (!key) {
      return { ok: false, reason: 'invalid_value', conflictValue: clean }
    }
    const existing = seenKeys.get(key)
    if (existing) {
      return { ok: false, reason: 'duplicate_value', conflictValue: existing }
    }
    seenKeys.set(key, clean)
    values.push({
      value: clean,
      normalized_key: key,
      sort_order: values.length,
      status: 'active',
      aliases: [],
    })
  }

  next.groups.push({
    title,
    normalized_title: normTitle,
    sort_order: next.groups.length,
    values,
  })
  return { ok: true, library: next }
}

export function upsertStandardOptionValue(
  library: ProductOptionLibraryDocument,
  groupTitle: string,
  rawValue: string
): LibraryMutationResult {
  const cleanTitle = groupTitle.trim()
  const normTitle = normalizeOptionTitleKey(cleanTitle)
  if (!cleanTitle || !normTitle) {
    return { ok: false, reason: 'empty_title' }
  }

  const cleanValue = rawValue.trim()
  if (!cleanValue) {
    return { ok: false, reason: 'empty_value' }
  }
  const normKey = normalizeOptionValueKey(cleanValue)
  if (!normKey) {
    return { ok: false, reason: 'invalid_value', conflictValue: cleanValue }
  }

  const next = cloneLibrary(library)
  let group = next.groups.find(g => normalizeOptionTitleKey(g.title) === normTitle)
  if (!group) {
    group = {
      title: cleanTitle,
      normalized_title: normTitle,
      sort_order: next.groups.length,
      values: [],
    }
    next.groups.push(group)
  }

  const existing = group.values.find(v => v.normalized_key === normKey)
  if (existing) {
    if (existing.value === cleanValue && existing.status === 'archived') {
      existing.status = 'active'
      return { ok: true, library: next }
    }
    return { ok: false, reason: 'duplicate_value', conflictValue: existing.value }
  }

  group.values.push({
    value: cleanValue,
    normalized_key: normKey,
    sort_order: group.values.length,
    status: 'active',
    aliases: [],
  })
  group.values = reindexValues(group.values)
  return { ok: true, library: next }
}

export function setStandardOptionValueStatus(
  library: ProductOptionLibraryDocument,
  groupTitle: string,
  value: string,
  status: 'active' | 'archived'
): LibraryMutationResult {
  const normTitle = normalizeOptionTitleKey(groupTitle)
  const normKey = normalizeOptionValueKey(value)
  if (!normTitle || !normKey) {
    return { ok: false, reason: 'not_found' }
  }

  const next = cloneLibrary(library)
  const group = next.groups.find(g => normalizeOptionTitleKey(g.title) === normTitle)
  if (!group) {
    return { ok: false, reason: 'not_found' }
  }
  const item = group.values.find(v => v.value === value || v.normalized_key === normKey)
  if (!item) {
    return { ok: false, reason: 'not_found' }
  }
  item.status = status
  return { ok: true, library: next }
}

export function moveStandardOptionValueOrder(
  library: ProductOptionLibraryDocument,
  groupTitle: string,
  value: string,
  direction: 'up' | 'down'
): LibraryMutationResult {
  const normTitle = normalizeOptionTitleKey(groupTitle)
  const next = cloneLibrary(library)
  const group = next.groups.find(g => normalizeOptionTitleKey(g.title) === normTitle)
  if (!group) {
    return { ok: false, reason: 'not_found' }
  }

  const activeIndices = group.values
    .map((v, idx) => ({ v, idx }))
    .filter(entry => entry.v.status === 'active')
  const pos = activeIndices.findIndex(entry => entry.v.value === value)
  if (pos < 0) {
    return { ok: false, reason: 'not_found' }
  }
  const targetPos = direction === 'up' ? pos - 1 : pos + 1
  if (targetPos < 0 || targetPos >= activeIndices.length) {
    return { ok: true, library: next }
  }

  const idxA = activeIndices[pos].idx
  const idxB = activeIndices[targetPos].idx
  const temp = group.values[idxA]
  group.values[idxA] = group.values[idxB]
  group.values[idxB] = temp
  group.values = reindexValues(group.values)
  return { ok: true, library: next }
}

export function filterGovernanceValues(
  values: readonly ProductOptionGovernanceValue[],
  params: { query: string; onlyDirty: boolean }
): ProductOptionGovernanceValue[] {
  const q = params.query.trim().toLowerCase()
  const qNorm = normalizeOptionValueKey(params.query)
  return values.filter(item => {
    if (params.onlyDirty && !item.is_dirty_candidate) {
      return false
    }
    if (!q) return true
    if (item.value.toLowerCase().includes(q)) return true
    if (qNorm && item.normalized_key.includes(qNorm)) return true
    if (item.cluster_canonical.toLowerCase().includes(q)) return true
    if (item.aliases.some(a => a.toLowerCase().includes(q))) return true
    return false
  })
}

export function suggestMergeTargetForValues(
  group: ProductOptionGovernanceGroup,
  selectedValues: readonly string[]
): string {
  const selectedSet = new Set(selectedValues)
  const items = group.values.filter(v => selectedSet.has(v.value))
  const firstCandidate = items.find(v => v.cluster_canonical && !selectedSet.has(v.cluster_canonical))
  if (firstCandidate) {
    return firstCandidate.cluster_canonical
  }
  if (items[0]?.cluster_canonical) {
    return items[0].cluster_canonical
  }
  return selectedValues[0] ?? ''
}

export function parseProductsPageTabParam(
  rawTab: string | null | undefined
): 'products' | 'categories' | 'options' {
  const clean = (rawTab ?? '').trim().toLowerCase()
  if (clean === 'categories') return 'categories'
  if (clean === 'options') return 'options'
  return 'products'
}
