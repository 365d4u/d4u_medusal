import { mergeCandidatesPg, type MergeProduct } from './catalog/pg-catalog-reads'
import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  DEFAULT_PRODUCT_OPTION_LIBRARY,
  findNormalizedDuplicateOptionValues,
  inspectOptionTitleSensitivity,
  isPluralSimilarOptionValueKey,
  normalizeOptionTitleKey,
  normalizeOptionValueKey,
  OptionLibraryValidationError,
  pickCanonicalOptionSpelling,
  ProductOptionLibrarySaveRequestSchema,
  ProductOptionMergeApplyRequestSchema,
  ProductOptionMergePreviewRequestSchema,
  replaceVariantTitleOptionSegments,
  validateAndNormalizeOptionLibrary,
  type ProductOptionGovernanceGroup,
  type ProductOptionGovernanceProductRef,
  type ProductOptionGovernanceProductsResponse,
  type ProductOptionGovernanceResponse,
  type ProductOptionGovernanceValue,
  type ProductOptionLibraryDocument,
  type ProductOptionLibraryGroup,
  type ProductOptionLibrarySaveResponse,
  type ProductOptionLibraryValue,
  type ProductOptionMergeApplyResponse,
  type ProductOptionMergeEligibleProduct,
  type ProductOptionMergePreviewResponse,
  type ProductOptionMergeProductOutcome,
  type ProductOptionMergeSampleChange,
  type ProductOptionMergeSkippedProduct,
  type ProductOptionSyncConflict,
} from '../shared/contracts'
import {
  ProductOptionAdminError,
  syncProductOptionAndVariants,
} from './admin-product-options'
import { catalogLocks } from './catalog/pg-product-writes'
import { internalProduct } from './admin-product-status'
import { managementAudit, managementDb, upsertContent, withContentLocks } from './store-management'

export const PRODUCT_OPTION_LIBRARY_KEY = 'settings:product-option-library'
export const PRODUCT_OPTION_MERGE_LOCK_KEY = 'lock:admin-product-option-merge'

const MAX_PREVIEW_SAMPLES = 25
const DEFAULT_PRODUCTS_BY_VALUE_LIMIT = 100
const MAX_PRODUCTS_BY_VALUE_LIMIT = 200

type Queryable = Pick<Pool | PoolClient, 'query'>

export interface StoredOptionLibraryRecord {
  revision: string
  updated_at: string | null
  library: ProductOptionLibraryDocument
}

export interface StoreOptionUsageValueRow {
  option_title: string
  option_value: string
  product_count: number
  variant_count: number
  has_shared_option_usage: boolean
}

export interface StoreOptionUsageGroupTotalRow {
  normalized_title: string
  product_count: number
  variant_count: number
}

export interface StoreOptionUsageSnapshot {
  values: StoreOptionUsageValueRow[]
  groupTotals: StoreOptionUsageGroupTotalRow[]
}

function computeLibraryRevision(params: {
  exists: boolean
  updatedAt: string | null
  library: ProductOptionLibraryDocument
}): string {
  return createHash('sha256')
    .update(JSON.stringify([params.exists, params.updatedAt, params.library]))
    .digest('hex')
}

function parseStoredLibraryOrDefault(raw: unknown): ProductOptionLibraryDocument {
  if (!raw || typeof raw !== 'object') {
    return { schema_version: 1, groups: [] }
  }
  try {
    return validateAndNormalizeOptionLibrary(raw)
  } catch {
    return { schema_version: 1, groups: [] }
  }
}

export async function readOptionLibrary(
  db: Queryable = managementDb()
): Promise<StoredOptionLibraryRecord> {
  const { rows } = await db.query<{ payload: unknown; updated_at: Date | string | null }>(
    'SELECT payload, updated_at FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL LIMIT 1',
    [PRODUCT_OPTION_LIBRARY_KEY]
  )
  const row = rows[0]
  if (!row) {
    const library = { ...DEFAULT_PRODUCT_OPTION_LIBRARY, groups: [] }
    return {
      revision: computeLibraryRevision({ exists: false, updatedAt: null, library }),
      updated_at: null,
      library,
    }
  }
  const updatedAt =
    row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : typeof row.updated_at === 'string'
        ? row.updated_at
        : null
  const library = parseStoredLibraryOrDefault(row.payload)
  return {
    revision: computeLibraryRevision({ exists: true, updatedAt, library }),
    updated_at: updatedAt,
    library,
  }
}

export async function readOptionLibraryBestEffort(
  db?: Queryable
): Promise<ProductOptionLibraryDocument | null> {
  try {
    const targetDb = db ?? (process.env.DATABASE_URL ? managementDb() : null)
    if (!targetDb) return null
    const record = await readOptionLibrary(targetDb)
    return record.library
  } catch {
    return null
  }
}

export interface OptionLibraryPersistenceDeps {
  withLock?: <T>(keys: readonly string[], work: (client: PoolClient) => Promise<T>) => Promise<T>
  upsert?: typeof upsertContent
  audit?: typeof managementAudit
}

export async function saveOptionLibrary(
  rawBody: unknown,
  actor: string,
  deps: OptionLibraryPersistenceDeps = {}
): Promise<ProductOptionLibrarySaveResponse> {
  const parsedReq = ProductOptionLibrarySaveRequestSchema.safeParse(rawBody)
  if (!parsedReq.success) {
    const issue = parsedReq.error.issues[0]
    throw new ProductOptionAdminError(
      400,
      'INVALID_OPTION_LIBRARY',
      issue?.message ? `标准规格库保存参数无效：${issue.message}` : '标准规格库保存参数无效。'
    )
  }

  let normalizedLibrary: ProductOptionLibraryDocument
  try {
    normalizedLibrary = validateAndNormalizeOptionLibrary(parsedReq.data.library)
  } catch (err) {
    if (err instanceof OptionLibraryValidationError) {
      throw new ProductOptionAdminError(400, err.code, err.message)
    }
    throw err
  }

  const runWithLock = deps.withLock ?? withContentLocks
  const doUpsert = deps.upsert ?? upsertContent
  const doAudit = deps.audit ?? managementAudit

  return runWithLock([PRODUCT_OPTION_LIBRARY_KEY], async client => {
    const current = await readOptionLibrary(client)
    if (parsedReq.data.expected_revision !== current.revision) {
      throw new ProductOptionAdminError(
        409,
        'OPTION_LIBRARY_CONFLICT',
        '标准规格库已被其他同事更新，请刷新页面后再保存。',
        { current_revision: current.revision }
      )
    }

    const saved = await doUpsert(client, PRODUCT_OPTION_LIBRARY_KEY, normalizedLibrary)
    const updatedAt =
      saved.updated_at instanceof Date
        ? saved.updated_at.toISOString()
        : typeof saved.updated_at === 'string'
          ? saved.updated_at
          : new Date().toISOString()
    const nextRevision = computeLibraryRevision({
      exists: true,
      updatedAt,
      library: normalizedLibrary,
    })

    await doAudit(
      client,
      actor,
      PRODUCT_OPTION_LIBRARY_KEY,
      {
        revision: current.revision,
        group_count: current.library.groups.length,
        value_count: current.library.groups.reduce((sum, g) => sum + g.values.length, 0),
      },
      {
        revision: nextRevision,
        group_count: normalizedLibrary.groups.length,
        value_count: normalizedLibrary.groups.reduce((sum, g) => sum + g.values.length, 0),
      }
    )

    return {
      revision: nextRevision,
      updated_at: updatedAt,
      library: normalizedLibrary,
    }
  })
}

const INTERNAL_PRODUCT_SQL_FILTER = `
  p.deleted_at IS NULL
  AND lower(trim(coalesce(p.handle, ''))) <> 'd4u-custom-jewelry-generic'
  AND NOT (
    coalesce(p.metadata->>'internal_only', '') ~* '^(?:true|1|yes|on)$'
    OR coalesce(p.metadata->>'d4u_generic_custom_product', '') ~* '^(?:true|1|yes|on)$'
    OR coalesce(p.metadata->>'is_generic_fallback', '') ~* '^(?:true|1|yes|on)$'
    OR coalesce(p.metadata->'legacy'->>'internal_only', '') ~* '^(?:true|1|yes|on)$'
    OR coalesce(p.metadata->'legacy'->>'d4u_generic_custom_product', '') ~* '^(?:true|1|yes|on)$'
    OR coalesce(p.metadata->'legacy'->>'is_generic_fallback', '') ~* '^(?:true|1|yes|on)$'
  )
  AND NOT EXISTS (
    SELECT 1 FROM product_variant pv
    WHERE pv.product_id = p.id
      AND pv.deleted_at IS NULL
      AND (
        upper(trim(coalesce(pv.sku, ''))) = $1
        OR coalesce(pv.metadata->>'internal_only', '') ~* '^(?:true|1|yes|on)$'
        OR coalesce(pv.metadata->>'d4u_generic_custom_product', '') ~* '^(?:true|1|yes|on)$'
        OR coalesce(pv.metadata->>'is_generic_fallback', '') ~* '^(?:true|1|yes|on)$'
      )
  )
`

/**
 * Single read-only SQL aggregation across all active non-internal products using
 * GROUPING SETS to fetch both exact per-(title, value) counts and exact deduplicated
 * per-group counts in one round-trip.
 */
export async function queryStoreOptionUsageSnapshot(
  db: Queryable = managementDb()
): Promise<StoreOptionUsageSnapshot> {
  const { rows } = await db.query<{
    row_kind: 'value' | 'group'
    normalized_title: string
    option_title: string | null
    option_value: string | null
    product_count: number
    variant_count: number
    has_shared_option_usage: boolean
  }>(
    `WITH active_products AS (
      SELECT p.id
      FROM product p
      WHERE ${INTERNAL_PRODUCT_SQL_FILTER}
    ),
    option_links AS (
      SELECT
        p.id AS product_id,
        o.id AS option_id,
        trim(o.title) AS option_title,
        lower(regexp_replace(trim(o.title), '\\s+', ' ', 'g')) AS normalized_title,
        coalesce(o.is_exclusive, true) AS is_exclusive,
        val.id AS option_value_id,
        trim(val.value) AS option_value
      FROM active_products p
      JOIN product_product_option po
        ON po.product_id = p.id AND po.deleted_at IS NULL
      JOIN product_option o
        ON o.id = po.product_option_id AND o.deleted_at IS NULL
      JOIN product_option_value val
        ON val.option_id = o.id AND val.deleted_at IS NULL
      WHERE trim(coalesce(o.title, '')) <> ''
        AND trim(coalesce(val.value, '')) <> ''
        AND (
          coalesce(o.is_exclusive, true) = true
          OR EXISTS (
            SELECT 1 FROM product_product_option_value ppov
            WHERE ppov.product_product_option_id = po.id
              AND ppov.product_option_value_id = val.id
              AND ppov.deleted_at IS NULL
          )
          OR EXISTS (
            SELECT 1 FROM product_variant v2
            JOIN product_variant_option vo2 ON vo2.variant_id = v2.id
            WHERE v2.product_id = p.id
              AND v2.deleted_at IS NULL
              AND vo2.option_value_id = val.id
          )
        )
    )
    SELECT
      CASE WHEN GROUPING(ol.option_value) = 0 THEN 'value' ELSE 'group' END AS row_kind,
      ol.normalized_title,
      ol.option_title,
      ol.option_value,
      COUNT(DISTINCT ol.product_id)::int AS product_count,
      COUNT(DISTINCT v.id)::int AS variant_count,
      COALESCE(BOOL_OR(NOT ol.is_exclusive), false) AS has_shared_option_usage
    FROM option_links ol
    LEFT JOIN product_variant_option vo
      ON vo.option_value_id = ol.option_value_id
    LEFT JOIN product_variant v
      ON v.id = vo.variant_id
      AND v.product_id = ol.product_id
      AND v.deleted_at IS NULL
    GROUP BY GROUPING SETS (
      (ol.normalized_title, ol.option_title, ol.option_value),
      (ol.normalized_title)
    )`,
    [DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU]
  )

  const values: StoreOptionUsageValueRow[] = []
  const groupTotals: StoreOptionUsageGroupTotalRow[] = []

  for (const row of rows) {
    if (row.row_kind === 'group') {
      groupTotals.push({
        normalized_title: row.normalized_title,
        product_count: Number(row.product_count) || 0,
        variant_count: Number(row.variant_count) || 0,
      })
    } else if (row.option_title && row.option_value) {
      values.push({
        option_title: row.option_title,
        option_value: row.option_value,
        product_count: Number(row.product_count) || 0,
        variant_count: Number(row.variant_count) || 0,
        has_shared_option_usage: Boolean(row.has_shared_option_usage),
      })
    }
  }

  return { values, groupTotals }
}

/**
 * Pure projection combining live store usage rows with the standard option library,
 * computing normalized + plural-similarity clusters, canonical spellings, and dirty flags.
 */
export function buildOptionGovernanceOverview(
  usage: StoreOptionUsageSnapshot,
  libraryRecord: StoredOptionLibraryRecord
): ProductOptionGovernanceResponse {
  const libGroupsByTitle = new Map<string, ProductOptionLibraryGroup>()
  for (const lg of libraryRecord.library.groups) {
    libGroupsByTitle.set(normalizeOptionTitleKey(lg.title), lg)
  }

  const groupTotalByTitle = new Map<string, { product_count: number; variant_count: number }>()
  for (const gt of usage.groupTotals) {
    groupTotalByTitle.set(normalizeOptionTitleKey(gt.normalized_title), {
      product_count: gt.product_count,
      variant_count: gt.variant_count,
    })
  }

  // Group raw usage rows by normalized option title
  const rawUsageByGroup = new Map<
    string,
    {
      titleCounts: Map<string, number>
      values: Map<
        string,
        {
          value: string
          product_count: number
          variant_count: number
          has_shared_option_usage: boolean
        }
      >
    }
  >()

  for (const row of usage.values) {
    const normTitle = normalizeOptionTitleKey(row.option_title)
    const cleanValue = row.option_value.trim()
    if (!normTitle || !cleanValue) continue

    let bucket = rawUsageByGroup.get(normTitle)
    if (!bucket) {
      bucket = { titleCounts: new Map(), values: new Map() }
      rawUsageByGroup.set(normTitle, bucket)
    }
    bucket.titleCounts.set(
      row.option_title.trim(),
      (bucket.titleCounts.get(row.option_title.trim()) ?? 0) + row.product_count
    )

    const existing = bucket.values.get(cleanValue)
    if (existing) {
      existing.product_count += row.product_count
      existing.variant_count += row.variant_count
      existing.has_shared_option_usage =
        existing.has_shared_option_usage || row.has_shared_option_usage
    } else {
      bucket.values.set(cleanValue, {
        value: cleanValue,
        product_count: row.product_count,
        variant_count: row.variant_count,
        has_shared_option_usage: row.has_shared_option_usage,
      })
    }
  }

  const allGroupKeys = new Set<string>([...libGroupsByTitle.keys(), ...rawUsageByGroup.keys()])
  const groups: ProductOptionGovernanceGroup[] = []

  for (const normTitle of allGroupKeys) {
    const libGroup = libGroupsByTitle.get(normTitle)
    const usageBucket = rawUsageByGroup.get(normTitle)

    // Pick display title: standard library title takes precedence, else highest-usage raw spelling
    let displayTitle = libGroup?.title ?? ''
    if (!displayTitle && usageBucket) {
      const sortedTitles = Array.from(usageBucket.titleCounts.entries()).sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
      )
      displayTitle = sortedTitles[0]?.[0] ?? normTitle
    }

    const libValByExact = new Map<string, ProductOptionLibraryValue>()
    const libValByNormKey = new Map<string, ProductOptionLibraryValue>()
    const aliasToStandardKey = new Map<string, string>()

    for (const lv of libGroup?.values ?? []) {
      libValByExact.set(lv.value, lv)
      libValByNormKey.set(lv.normalized_key, lv)
      for (const alias of lv.aliases ?? []) {
        const aliasKey = normalizeOptionValueKey(alias)
        if (aliasKey) {
          aliasToStandardKey.set(aliasKey, lv.normalized_key)
        }
      }
    }

    const allExactValues = new Set<string>()
    for (const lv of libGroup?.values ?? []) {
      allExactValues.add(lv.value)
    }
    for (const val of usageBucket?.values.keys() ?? []) {
      allExactValues.add(val)
    }

    // Build preliminary value items
    type DraftValue = {
      value: string
      normalized_key: string
      product_count: number
      variant_count: number
      is_standard: boolean
      library_status: 'active' | 'archived' | null
      sort_order: number | null
      aliases: string[]
      has_shared_option_usage: boolean
      meta?: ProductOptionLibraryValue['meta']
    }

    const drafts: DraftValue[] = []
    for (const exactValue of allExactValues) {
      const normKey = normalizeOptionValueKey(exactValue)
      if (!normKey) continue
      const live = usageBucket?.values.get(exactValue)
      const exactLib = libValByExact.get(exactValue)
      drafts.push({
        value: exactValue,
        normalized_key: normKey,
        product_count: live?.product_count ?? 0,
        variant_count: live?.variant_count ?? 0,
        is_standard: exactLib?.status === 'active',
        library_status: exactLib?.status ?? null,
        sort_order: exactLib ? exactLib.sort_order : null,
        aliases: exactLib?.aliases ?? [],
        has_shared_option_usage: live?.has_shared_option_usage ?? false,
        ...(exactLib?.meta ? { meta: exactLib.meta } : {}),
      })
    }

    // Union-Find over normalized keys:
    // 1. Same normalized_key -> same cluster
    // 2. Alias declared on a standard value -> linked to that standard value's key
    // 3. Plural-similar keys (e.g. brassmoissanite <-> brassmoissanites) -> linked into one cluster
    const distinctKeys = Array.from(new Set(drafts.map(d => d.normalized_key))).sort()
    const parent = new Map<string, string>(distinctKeys.map(k => [k, k]))
    const find = (k: string): string => {
      let curr = k
      while (parent.get(curr) !== curr) {
        curr = parent.get(curr)!
      }
      let p = k
      while (parent.get(p) !== curr) {
        const next = parent.get(p)!
        parent.set(p, curr)
        p = next
      }
      return curr
    }
    const union = (a: string, b: string) => {
      const ra = find(a)
      const rb = find(b)
      if (ra === rb) return
      // Prefer active standard key, else shorter key, else alphabetical
      const aStd = libValByNormKey.get(ra)?.status === 'active'
      const bStd = libValByNormKey.get(rb)?.status === 'active'
      if (aStd && !bStd) {
        parent.set(rb, ra)
      } else if (bStd && !aStd) {
        parent.set(ra, rb)
      } else if (ra.length !== rb.length) {
        parent.set(ra.length < rb.length ? rb : ra, ra.length < rb.length ? ra : rb)
      } else {
        parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
      }
    }

    const pluralLinkedKeys = new Set<string>()
    for (const k of distinctKeys) {
      const aliasTarget = aliasToStandardKey.get(k)
      if (aliasTarget && parent.has(aliasTarget)) {
        union(k, aliasTarget)
      }
    }
    for (let i = 0; i < distinctKeys.length; i++) {
      for (let j = i + 1; j < distinctKeys.length; j++) {
        const ka = distinctKeys[i]
        const kb = distinctKeys[j]
        if (isPluralSimilarOptionValueKey(ka, kb)) {
          union(ka, kb)
          pluralLinkedKeys.add(ka)
          pluralLinkedKeys.add(kb)
        }
      }
    }

    const clusterMembers = new Map<string, DraftValue[]>()
    for (const d of drafts) {
      const root = find(d.normalized_key)
      const list = clusterMembers.get(root) ?? []
      list.push(d)
      clusterMembers.set(root, list)
    }

    const clusterCanonicalByRoot = new Map<string, string>()
    let dirtyClusterCount = 0
    for (const [root, members] of clusterMembers.entries()) {
      const activeStandards = members
        .filter(m => m.is_standard)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.value.localeCompare(b.value))

      const canonical =
        activeStandards[0]?.value ??
        pickCanonicalOptionSpelling(
          members.map(m => ({ value: m.value, count: m.product_count }))
        )
      clusterCanonicalByRoot.set(root, canonical)

      if (members.length > 1) {
        dirtyClusterCount += 1
      }
    }

    const projectedValues: ProductOptionGovernanceValue[] = drafts.map(d => {
      const root = find(d.normalized_key)
      const members = clusterMembers.get(root) ?? [d]
      const canonical = clusterCanonicalByRoot.get(root) ?? d.value
      const clusterSize = members.length
      const isPluralCluster = members.some(m => pluralLinkedKeys.has(m.normalized_key))
      const isDirtyCandidate =
        clusterSize > 1 && d.value !== canonical && d.library_status !== 'archived'

      return {
        value: d.value,
        normalized_key: d.normalized_key,
        product_count: d.product_count,
        variant_count: d.variant_count,
        is_standard: d.is_standard,
        library_status: d.library_status,
        sort_order: d.sort_order,
        aliases: d.aliases,
        cluster_key: root,
        cluster_size: clusterSize,
        cluster_canonical: canonical,
        is_dirty_candidate: isDirtyCandidate,
        is_plural_similar: isPluralCluster && clusterSize > 1,
        has_shared_option_usage: d.has_shared_option_usage,
        ...(d.meta ? { meta: d.meta } : {}),
      }
    })

    // Sort values: active standards (sort_order asc) -> live non-standards (product_count desc) -> archived
    projectedValues.sort((a, b) => {
      const rank = (v: ProductOptionGovernanceValue) => {
        if (v.is_standard) return 0
        if (v.library_status === 'archived') return 2
        return 1
      }
      const ra = rank(a)
      const rb = rank(b)
      if (ra !== rb) return ra - rb
      if (ra === 0 && a.sort_order !== null && b.sort_order !== null && a.sort_order !== b.sort_order) {
        return a.sort_order - b.sort_order
      }
      if (a.product_count !== b.product_count) return b.product_count - a.product_count
      return a.value.localeCompare(b.value)
    })

    const totals = groupTotalByTitle.get(normTitle)
    const fallbackProductCount = projectedValues.reduce((max, v) => Math.max(max, v.product_count), 0)
    const fallbackVariantCount = projectedValues.reduce((sum, v) => sum + v.variant_count, 0)
    const sensitivity = inspectOptionTitleSensitivity(displayTitle)

    groups.push({
      title: displayTitle,
      normalized_title: normTitle,
      sort_order: libGroup ? libGroup.sort_order : 10_000,
      in_library: Boolean(libGroup),
      system_sensitive: sensitivity.system_sensitive,
      system_sensitivity_kind: sensitivity.kind,
      system_sensitivity_note: sensitivity.note,
      product_count: totals?.product_count ?? fallbackProductCount,
      variant_count: totals?.variant_count ?? fallbackVariantCount,
      value_count: projectedValues.length,
      standard_value_count: projectedValues.filter(v => v.is_standard).length,
      dirty_cluster_count: dirtyClusterCount,
      dirty_value_count: projectedValues.filter(v => v.is_dirty_candidate).length,
      values: projectedValues,
    })
  }

  groups.sort((a, b) => {
    if (a.in_library !== b.in_library) return a.in_library ? -1 : 1
    if (a.in_library && b.in_library && a.sort_order !== b.sort_order) {
      return a.sort_order - b.sort_order
    }
    if (a.product_count !== b.product_count) return b.product_count - a.product_count
    return a.title.localeCompare(b.title)
  })

  const summary = {
    group_count: groups.length,
    value_count: groups.reduce((s, g) => s + g.value_count, 0),
    standard_value_count: groups.reduce((s, g) => s + g.standard_value_count, 0),
    dirty_cluster_count: groups.reduce((s, g) => s + g.dirty_cluster_count, 0),
    dirty_value_count: groups.reduce((s, g) => s + g.dirty_value_count, 0),
    unstandardized_value_count: groups.reduce(
      (s, g) => s + g.values.filter(v => !v.is_standard && v.product_count > 0).length,
      0
    ),
  }

  return {
    revision: libraryRecord.revision,
    updated_at: libraryRecord.updated_at,
    library: libraryRecord.library,
    summary,
    groups,
  }
}

export async function getOptionGovernanceOverview(
  db: Queryable = managementDb()
): Promise<ProductOptionGovernanceResponse> {
  const [usage, libraryRecord] = await Promise.all([
    queryStoreOptionUsageSnapshot(db),
    readOptionLibrary(db),
  ])
  return buildOptionGovernanceOverview(usage, libraryRecord)
}

/**
 * Lists non-internal products currently using a specific (option title, option value) pair.
 */
export async function listProductsByOptionValue(
  db: Queryable,
  rawTitle: string,
  rawValue: string,
  options: { limit?: number } = {}
): Promise<ProductOptionGovernanceProductsResponse> {
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : ''
  const value = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (!title || !value) {
    throw new ProductOptionAdminError(400, 'INVALID_QUERY', '请提供有效的规格组名称与选项值。')
  }

  const normalizedTitle = normalizeOptionTitleKey(title)
  const requestedLimit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.trunc(options.limit)
      : DEFAULT_PRODUCTS_BY_VALUE_LIMIT
  const limit = Math.max(1, Math.min(MAX_PRODUCTS_BY_VALUE_LIMIT, requestedLimit))

  const { rows } = await db.query<{
    id: string
    title: string
    handle: string | null
    status: string
    option_id: string
    is_exclusive: boolean
    variant_count: number
    total_count: number
  }>(
    `WITH active_products AS (
      SELECT p.id, p.title, p.handle, p.status
      FROM product p
      WHERE ${INTERNAL_PRODUCT_SQL_FILTER}
    ),
    matched AS (
      SELECT
        p.id,
        p.title,
        p.handle,
        p.status,
        o.id AS option_id,
        coalesce(o.is_exclusive, true) AS is_exclusive,
        COUNT(DISTINCT v.id)::int AS variant_count
      FROM active_products p
      JOIN product_product_option po
        ON po.product_id = p.id AND po.deleted_at IS NULL
      JOIN product_option o
        ON o.id = po.product_option_id AND o.deleted_at IS NULL
      JOIN product_option_value val
        ON val.option_id = o.id AND val.deleted_at IS NULL
      LEFT JOIN product_variant_option vo
        ON vo.option_value_id = val.id
      LEFT JOIN product_variant v
        ON v.id = vo.variant_id
        AND v.product_id = p.id
        AND v.deleted_at IS NULL
      WHERE lower(regexp_replace(trim(o.title), '\\s+', ' ', 'g')) = $2
        AND trim(val.value) = $3
        AND (
          coalesce(o.is_exclusive, true) = true
          OR EXISTS (
            SELECT 1 FROM product_product_option_value ppov
            WHERE ppov.product_product_option_id = po.id
              AND ppov.product_option_value_id = val.id
              AND ppov.deleted_at IS NULL
          )
          OR v.id IS NOT NULL
        )
      GROUP BY p.id, p.title, p.handle, p.status, o.id, o.is_exclusive
    )
    SELECT
      id,
      title,
      handle,
      status,
      option_id,
      is_exclusive,
      variant_count,
      COUNT(*) OVER()::int AS total_count
    FROM matched
    ORDER BY variant_count DESC, title ASC, id ASC
    LIMIT $4`,
    [DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, normalizedTitle, value, limit]
  )

  const products: ProductOptionGovernanceProductRef[] = rows.map(row => ({
    id: row.id,
    title: row.title,
    handle: row.handle,
    status: row.status,
    option_id: row.option_id,
    is_exclusive: Boolean(row.is_exclusive),
    variant_count: Number(row.variant_count) || 0,
  }))

  return {
    title,
    value,
    total_count: rows[0] ? Number(rows[0].total_count) || products.length : 0,
    products,
  }
}

// ============================================================================
// Cross-Product Merge Dry-Run Preview & Sequential Per-Product Execution
// ============================================================================

async function queryCandidateProductIdsForMerge(
  db: Queryable,
  normalizedTitle: string,
  fromValues: readonly string[]
): Promise<string[]> {
  const { rows } = await db.query<{ product_id: string }>(
    `WITH active_products AS (
      SELECT p.id
      FROM product p
      WHERE ${INTERNAL_PRODUCT_SQL_FILTER}
    )
    SELECT DISTINCT p.id AS product_id
    FROM active_products p
    JOIN product_product_option po
      ON po.product_id = p.id AND po.deleted_at IS NULL
    JOIN product_option o
      ON o.id = po.product_option_id AND o.deleted_at IS NULL
    JOIN product_option_value val
      ON val.option_id = o.id AND val.deleted_at IS NULL
    WHERE lower(regexp_replace(trim(o.title), '\\s+', ' ', 'g')) = $2
      AND trim(val.value) = ANY($3::text[])
    ORDER BY p.id ASC`,
    [DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, normalizedTitle, Array.from(fromValues)]
  )
  return rows.map(r => r.product_id)
}

interface MergePlanItem {
  product: MergeProduct
  optionId: string
  optionTitle: string
  matchedFromValues: string[]
  desiredValues: string[]
  renames: Array<{ from: string; to: string }>
  affectedVariantCount: number
  variantTitleChangeCount: number
  sampleChanges: ProductOptionMergeSampleChange[]
  snapshotSignature: string
}

interface ComputedMergePlan {
  title: string
  fromValues: string[]
  toValue: string
  syncVariantTitles: boolean
  addToLibrary: boolean
  eligible: MergePlanItem[]
  skipped: ProductOptionMergeSkippedProduct[]
  preview: ProductOptionMergePreviewResponse
}

export interface CrossProductMergeDeps {
  db?: Pool
  candidates?: (ids: string[]) => Promise<MergeProduct[]>
  sync?: typeof syncProductOptionAndVariants
  findCandidateProductIds?: (normalizedTitle: string, fromValues: readonly string[]) => Promise<string[]>
  readLibrary?: () => Promise<StoredOptionLibraryRecord>
  libraryPersistence?: OptionLibraryPersistenceDeps
  withMergeLock?: <T>(work: (client?: PoolClient) => Promise<T>) => Promise<T>
  auditMerge?: (actor: string, details: Record<string, unknown>) => Promise<void>
}

function normalizeAndValidateMergeInputs(params: {
  title: string
  from_values: string[]
  to_value: string
  sync_variant_titles: boolean
  add_to_library: boolean
}) {
  const title = params.title.trim()
  const normalizedTitle = normalizeOptionTitleKey(title)
  if (!normalizedTitle) {
    throw new ProductOptionAdminError(400, 'INVALID_OPTION_TITLE', '规格组名称不能为空。')
  }

  const toValue = params.to_value.trim()
  const toNormKey = normalizeOptionValueKey(toValue)
  if (!toValue || !toNormKey) {
    throw new ProductOptionAdminError(
      400,
      'INVALID_OPTION_VALUE',
      '目标标准值无效，请包含字母、数字或中文字符。'
    )
  }

  const seenFrom = new Set<string>()
  const fromValues: string[] = []
  for (const raw of params.from_values) {
    const clean = raw.trim()
    if (!clean || clean === toValue) continue
    if (seenFrom.has(clean)) continue
    seenFrom.add(clean)
    fromValues.push(clean)
  }

  if (fromValues.length === 0) {
    throw new ProductOptionAdminError(
      400,
      'EMPTY_MERGE_SOURCES',
      '请至少选择一个与目标标准值不同的待合并旧值。'
    )
  }

  return {
    title,
    normalizedTitle,
    fromValues,
    toValue,
    toNormKey,
    syncVariantTitles: params.sync_variant_titles,
    addToLibrary: params.add_to_library,
  }
}

function evaluateProductForMerge(
  product: MergeProduct,
  params: {
    normalizedTitle: string
    fromValues: readonly string[]
    toValue: string
    syncVariantTitles: boolean
  }
):
  | { kind: 'ignore' }
  | { kind: 'skipped'; skipped: ProductOptionMergeSkippedProduct }
  | { kind: 'eligible'; plan: MergePlanItem } {
  if (internalProduct(product)) {
    return {
      kind: 'skipped',
      skipped: {
        product_id: product.id,
        product_title: product.title || product.id,
        product_handle: product.handle ?? null,
        reason_code: 'INTERNAL_PRODUCT',
        message: '系统内部保留商品不允许批量修改规格。',
      },
    }
  }

  const productOptions = product.options ?? []
  const targetOption = productOptions.find(
    opt => normalizeOptionTitleKey(opt.title ?? '') === params.normalizedTitle
  )
  if (!targetOption) {
    return { kind: 'ignore' }
  }

  const existingValues = (targetOption.values ?? []).map(v => ({
    id: v.id,
    value: (v.value ?? '').trim(),
  }))
  const fromSet = new Set(params.fromValues)
  const matchedFromValues = existingValues
    .map(v => v.value)
    .filter(v => fromSet.has(v))
  const uniqueMatchedFrom = Array.from(new Set(matchedFromValues))

  if (uniqueMatchedFrom.length === 0) {
    return { kind: 'ignore' }
  }

  if (targetOption.is_exclusive === false) {
    return {
      kind: 'skipped',
      skipped: {
        product_id: product.id,
        product_title: product.title || product.id,
        product_handle: product.handle ?? null,
        reason_code: 'SHARED_OPTION_UNSUPPORTED',
        message: '该商品使用跨商品共享规格，为避免误影响其他商品，本次批量合并已自动跳过。',
      },
    }
  }

  // Construct resulting option values for this product:
  // keep untouched existing values, replace all matchedFromValues with toValue (deduped)
  const matchedSet = new Set(uniqueMatchedFrom)
  const desiredValues: string[] = []
  const desiredSeen = new Set<string>()
  for (const ev of existingValues) {
    const nextVal = matchedSet.has(ev.value) ? params.toValue : ev.value
    if (!nextVal || desiredSeen.has(nextVal)) continue
    desiredSeen.add(nextVal)
    desiredValues.push(nextVal)
  }
  if (!desiredSeen.has(params.toValue)) {
    desiredValues.push(params.toValue)
  }

  // Check normalized duplicate conflict against untouched values on this same product
  const dupConflicts = findNormalizedDuplicateOptionValues(desiredValues)
  if (dupConflicts.length > 0) {
    const first = dupConflicts[0]
    return {
      kind: 'skipped',
      skipped: {
        product_id: product.id,
        product_title: product.title || product.id,
        product_handle: product.handle ?? null,
        reason_code: 'DUPLICATE_NORMALIZED_CONFLICT',
        message: `该商品同时存在近似拼写「${first.first}」与「${first.duplicate}」，请一并勾选它们进行合并。`,
      },
    }
  }

  // Map options by ID and title to simulate variant combinations
  const optionsById = new Map<string, { id: string; title: string }>()
  const optionsByTitleLower = new Map<string, { id: string; title: string }>()
  for (const opt of productOptions) {
    const item = { id: opt.id, title: opt.title }
    optionsById.set(opt.id, item)
    optionsByTitleLower.set(normalizeOptionTitleKey(opt.title), item)
  }

  const resultingCombinations = new Map<
    string,
    { display: string; variants: Array<{ id: string; title: string }> }
  >()
  const sampleChanges: ProductOptionMergeSampleChange[] = []
  let affectedVariantCount = 0
  let variantTitleChangeCount = 0
  const variantSignatures: string[] = []

  for (const variant of product.variants ?? []) {
    const rawVariantTitle = typeof variant.title === 'string' ? variant.title : ''
    const displayVariantTitle = (rawVariantTitle || variant.sku || variant.id).trim()

    const pairs: Array<{ optionId: string; optionTitle: string; value: string }> = []
    for (const ov of variant.options ?? []) {
      const resolved =
        (ov.option_id ? optionsById.get(ov.option_id) : undefined) ??
        (ov.option?.id ? optionsById.get(ov.option.id) : undefined) ??
        (ov.option?.title
          ? optionsByTitleLower.get(normalizeOptionTitleKey(ov.option.title))
          : undefined)
      if (!resolved) continue
      pairs.push({ optionId: resolved.id, optionTitle: resolved.title, value: ov.value })
    }

    let matchedFrom: string | null = null
    const nextPairs = pairs.map(pair => {
      if (pair.optionId === targetOption.id && matchedSet.has(pair.value)) {
        matchedFrom = pair.value
        return { ...pair, value: params.toValue }
      }
      return pair
    })

    if (matchedFrom !== null) {
      affectedVariantCount += 1
      const replaced = params.syncVariantTitles
        ? replaceVariantTitleOptionSegments(rawVariantTitle, [matchedFrom], params.toValue)
        : { title: rawVariantTitle, changed: false }
      if (replaced.changed) {
        variantTitleChangeCount += 1
      }
      sampleChanges.push({
        product_id: product.id,
        product_title: product.title || product.id,
        product_handle: product.handle ?? null,
        variant_id: variant.id,
        before_value: matchedFrom,
        after_value: params.toValue,
        before_variant_title: rawVariantTitle || displayVariantTitle,
        after_variant_title: replaced.changed
          ? replaced.title
          : rawVariantTitle || displayVariantTitle,
        variant_title_changed: replaced.changed,
      })
    }

    if (nextPairs.length > 0) {
      const sorted = [...nextPairs].sort((a, b) => a.optionId.localeCompare(b.optionId))
      const signature = sorted.map(p => `${p.optionId}=${JSON.stringify(p.value)}`).join('|')
      const display = sorted.map(p => `${p.optionTitle}: ${p.value}`).join(' / ')
      const bucket = resultingCombinations.get(signature) ?? { display, variants: [] }
      bucket.variants.push({ id: variant.id, title: displayVariantTitle })
      resultingCombinations.set(signature, bucket)
    }

    const origSig = pairs.map(p => JSON.stringify([p.optionId,p.value])).sort()
    variantSignatures.push(JSON.stringify([variant.id,rawVariantTitle,origSig]))
  }

  // Detect variant combination collision (never delete variants automatically)
  const comboConflicts: ProductOptionSyncConflict[] = []
  for (const bucket of resultingCombinations.values()) {
    if (bucket.variants.length > 1) {
      comboConflicts.push({
        combination: bucket.display,
        variants: bucket.variants,
      })
    }
  }
  if (comboConflicts.length > 0) {
    const first = comboConflicts[0]
    const names = first.variants.map(v => `「${v.title}」`).join('与')
    return {
      kind: 'skipped',
      skipped: {
        product_id: product.id,
        product_title: product.title || product.id,
        product_handle: product.handle ?? null,
        reason_code: 'VARIANT_OPTION_COMBINATION_CONFLICT',
        message: `合并后将导致变体${names}的完整规格组合重复（${first.combination}），已自动跳过以保护现有变体与价格库存。`,
        conflicts: comboConflicts,
      },
    }
  }

  const optionValSig = existingValues.map(v => JSON.stringify([v.id,v.value])).sort()
  variantSignatures.sort()
  const snapshotSignature = createHash('sha256')
    .update(JSON.stringify([product.id, targetOption.id, targetOption.title, optionValSig, variantSignatures]))
    .digest('hex')

  return {
    kind: 'eligible',
    plan: {
      product,
      optionId: targetOption.id,
      optionTitle: targetOption.title,
      matchedFromValues: uniqueMatchedFrom,
      desiredValues,
      renames: uniqueMatchedFrom.map(from => ({ from, to: params.toValue })),
      affectedVariantCount,
      variantTitleChangeCount,
      sampleChanges,
      snapshotSignature,
    },
  }
}

type PreviewDeps = CrossProductMergeDeps

async function computeCrossProductMergePlan(
  deps: PreviewDeps,
  rawInput: {
    title: string
    from_values: string[]
    to_value: string
    sync_variant_titles: boolean
    add_to_library: boolean
  },
  db: Queryable = deps.db ?? managementDb()
): Promise<ComputedMergePlan> {
  const normalized = normalizeAndValidateMergeInputs(rawInput)
  const candidateIds = deps.findCandidateProductIds
    ? await deps.findCandidateProductIds(normalized.normalizedTitle, normalized.fromValues)
    : await queryCandidateProductIdsForMerge(db, normalized.normalizedTitle, normalized.fromValues)

  const eligible: MergePlanItem[] = []
  const skipped: ProductOptionMergeSkippedProduct[] = []

  const batch = deps.candidates ? await deps.candidates(candidateIds) : await mergeCandidatesPg(db, candidateIds)
  const byId = new Map(batch.map(p => [p.id, p]))
  for (const productId of candidateIds) {
    const product = byId.get(productId)
    if (!product) continue

    const evaluated = evaluateProductForMerge(product, {
      normalizedTitle: normalized.normalizedTitle,
      fromValues: normalized.fromValues,
      toValue: normalized.toValue,
      syncVariantTitles: normalized.syncVariantTitles,
    })
    if (evaluated.kind === 'skipped') {
      skipped.push(evaluated.skipped)
    } else if (evaluated.kind === 'eligible') {
      eligible.push(evaluated.plan)
    }
  }

  let willAddToLibrary = false
  if (normalized.addToLibrary) {
    const libRec = deps.readLibrary ? await deps.readLibrary() : await readOptionLibrary(db)
    const group = libRec.library.groups.find(
      g => normalizeOptionTitleKey(g.title) === normalized.normalizedTitle
    )
    const existingStd = group?.values.find(
      v => v.normalized_key === normalized.toNormKey && v.status === 'active'
    )
    willAddToLibrary = !existingStd || existingStd.value !== normalized.toValue
  }

  const sampleChanges: ProductOptionMergeSampleChange[] = []
  for (const item of eligible) {
    for (const sample of item.sampleChanges) {
      if (sampleChanges.length >= MAX_PREVIEW_SAMPLES) break
      sampleChanges.push(sample)
    }
    if (sampleChanges.length >= MAX_PREVIEW_SAMPLES) break
  }

  const eligibleProducts: ProductOptionMergeEligibleProduct[] = eligible.map(item => ({
    product_id: item.product.id,
    product_title: item.product.title || item.product.id,
    product_handle: item.product.handle ?? null,
    option_id: item.optionId,
    matched_from_values: item.matchedFromValues,
    variant_count: item.affectedVariantCount,
    variant_title_change_count: item.variantTitleChangeCount,
  }))

  const previewToken = createHash('sha256')
    .update(
      JSON.stringify({
        normalized_title: normalized.normalizedTitle,
        from_values: [...normalized.fromValues].sort(),
        to_value: normalized.toValue,
        sync_variant_titles: normalized.syncVariantTitles,
        add_to_library: normalized.addToLibrary,
        eligible_signatures: eligible.map(e => e.snapshotSignature),
        skipped_ids: skipped.map(s => `${s.product_id}:${s.reason_code}`).sort(),
      })
    )
    .digest('hex')

  const preview: ProductOptionMergePreviewResponse = {
    title: normalized.title,
    from_values: normalized.fromValues,
    to_value: normalized.toValue,
    sync_variant_titles: normalized.syncVariantTitles,
    add_to_library: normalized.addToLibrary,
    preview_token: previewToken,
    affected_product_count: eligible.length,
    affected_variant_count: eligible.reduce((sum, e) => sum + e.affectedVariantCount, 0),
    variant_title_change_count: eligible.reduce((sum, e) => sum + e.variantTitleChangeCount, 0),
    skipped_product_count: skipped.length,
    will_add_to_library: willAddToLibrary,
    sample_changes: sampleChanges,
    skipped_products: skipped,
    eligible_products: eligibleProducts,
  }

  return {
    title: normalized.title,
    fromValues: normalized.fromValues,
    toValue: normalized.toValue,
    syncVariantTitles: normalized.syncVariantTitles,
    addToLibrary: normalized.addToLibrary,
    eligible,
    skipped,
    preview,
  }
}

export async function previewCrossProductOptionMerge(
  deps: PreviewDeps,
  rawBody: unknown
): Promise<ProductOptionMergePreviewResponse> {
  const parsed = ProductOptionMergePreviewRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ProductOptionAdminError(
      400,
      'INVALID_MERGE_PREVIEW_REQUEST',
      issue?.message ? `合并预览参数无效：${issue.message}` : '合并预览参数无效。'
    )
  }
  const plan = await computeCrossProductMergePlan(deps, parsed.data)
  return plan.preview
}

// Hold the session lock across independent commits. Reusing its connection
// also prevents a merge from waiting on itself when PG_RAW_POOL_MAX=1.
async function mergeTransaction<T>(client: PoolClient, work: (client: PoolClient) => Promise<T>) {
  await client.query('BEGIN')
  try {
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function withGlobalOptionMergeLock<T>(db: Pool, work: (client?: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  let locked = false
  try {
    const { rows } = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
      [PRODUCT_OPTION_MERGE_LOCK_KEY]
    )
    locked = Boolean(rows[0]?.acquired)
    if (!locked) {
      throw new ProductOptionAdminError(
        409,
        'MERGE_IN_PROGRESS',
        '当前有另一项全店规格批量合并正在执行，请稍后再试。'
      )
    }
    return await work(client)
  } finally {
    let discard = false
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [
          PRODUCT_OPTION_MERGE_LOCK_KEY,
        ])
      } catch {
        discard = true
      }
    }
    client.release(discard)
  }
}

async function upsertMergedTargetIntoLibrary(
  params: {
    title: string
    toValue: string
    fromValues: readonly string[]
  },
  actor: string,
  deps: OptionLibraryPersistenceDeps = {}
): Promise<ProductOptionLibrarySaveResponse> {
  const runWithLock = deps.withLock ?? withContentLocks
  const doUpsert = deps.upsert ?? upsertContent
  const doAudit = deps.audit ?? managementAudit

  return runWithLock([PRODUCT_OPTION_LIBRARY_KEY], async client => {
    const current = await readOptionLibrary(client)
    const nextGroups: ProductOptionLibraryGroup[] = current.library.groups.map(g => ({
      ...g,
      values: g.values.map(v => ({ ...v, aliases: [...v.aliases] })),
    }))

    const normalizedTitle = normalizeOptionTitleKey(params.title)
    const targetNormKey = normalizeOptionValueKey(params.toValue)
    let group = nextGroups.find(g => normalizeOptionTitleKey(g.title) === normalizedTitle)
    if (!group) {
      group = {
        title: params.title.trim(),
        normalized_title: normalizedTitle,
        sort_order: nextGroups.length,
        values: [],
      }
      nextGroups.push(group)
    }

    const existingIdx = group.values.findIndex(v => v.normalized_key === targetNormKey)
    if (existingIdx >= 0) {
      const existing = group.values[existingIdx]
      const aliasSet = new Set<string>([
        ...existing.aliases,
        ...(existing.value !== params.toValue ? [existing.value] : []),
        ...params.fromValues,
      ])
      aliasSet.delete(params.toValue)
      group.values[existingIdx] = {
        ...existing,
        value: params.toValue,
        normalized_key: targetNormKey,
        status: 'active',
        aliases: Array.from(aliasSet),
      }
    } else {
      const aliasSet = new Set<string>(params.fromValues)
      aliasSet.delete(params.toValue)
      group.values.push({
        value: params.toValue,
        normalized_key: targetNormKey,
        sort_order: group.values.length,
        status: 'active',
        aliases: Array.from(aliasSet),
      })
    }

    // Archive or remove exact old source entries that were previously stored as separate library values
    const fromSet = new Set(params.fromValues)
    group.values = group.values.filter(
      v => v.normalized_key === targetNormKey || !fromSet.has(v.value)
    )

    const normalizedDoc = validateAndNormalizeOptionLibrary({
      schema_version: 1,
      groups: nextGroups,
    })

    const saved = await doUpsert(client, PRODUCT_OPTION_LIBRARY_KEY, normalizedDoc)
    const updatedAt =
      saved.updated_at instanceof Date
        ? saved.updated_at.toISOString()
        : typeof saved.updated_at === 'string'
          ? saved.updated_at
          : new Date().toISOString()
    const nextRevision = computeLibraryRevision({
      exists: true,
      updatedAt,
      library: normalizedDoc,
    })

    await doAudit(
      client,
      actor,
      PRODUCT_OPTION_LIBRARY_KEY,
      { revision: current.revision, reason: 'option_merge_auto_add' },
      {
        revision: nextRevision,
        title: params.title,
        to_value: params.toValue,
        from_values: params.fromValues,
      }
    )

    return {
      revision: nextRevision,
      updated_at: updatedAt,
      library: normalizedDoc,
    }
  })
}

export async function applyCrossProductOptionMerge(
  deps: CrossProductMergeDeps,
  rawBody: unknown,
  actor: string
): Promise<ProductOptionMergeApplyResponse> {
  const parsed = ProductOptionMergeApplyRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ProductOptionAdminError(
      400,
      'INVALID_MERGE_APPLY_REQUEST',
      issue?.message ? `批量合并参数无效：${issue.message}` : '批量合并参数无效。'
    )
  }

  const db = deps.db ?? managementDb()
  const runUnderLock = deps.withMergeLock
    ? deps.withMergeLock
    : <T>(work: (client?: PoolClient) => Promise<T>) => withGlobalOptionMergeLock(db, work)

  return runUnderLock(async client => {
    const plan = await computeCrossProductMergePlan(deps, parsed.data, client ?? db)
    const sync: typeof syncProductOptionAndVariants = deps.sync ?? (params => client
      ? mergeTransaction(client, tx => syncProductOptionAndVariants(params, tx))
      : syncProductOptionAndVariants(params))
    if (plan.preview.preview_token !== parsed.data.preview_token) {
      throw new ProductOptionAdminError(
        409,
        'MERGE_PREVIEW_STALE',
        '预览后商品规格已发生变化，请重新点击「预览影响」确认后再执行合并。'
      )
    }

    const results: ProductOptionMergeProductOutcome[] = []
    let updatedProductCount = 0
    let updatedVariantCount = 0
    let updatedVariantTitleCount = 0
    let failedProductCount = 0

    // Include skipped products from preview
    for (const skipped of plan.skipped) {
      results.push({
        product_id: skipped.product_id,
        product_title: skipped.product_title,
        product_handle: skipped.product_handle,
        status: 'skipped',
        updated_variant_count: 0,
        updated_variant_title_count: 0,
        reason_code: skipped.reason_code,
        message: skipped.message,
      })
    }

    // Sequentially execute per-product atomic sync (never one giant cross-product transaction)
    for (const item of plan.eligible) {
      try {
        const synced = await sync({
          productId: item.product.id,
          optionId: item.optionId,
          body: {
            title: item.optionTitle,
            values: item.desiredValues,
            renames: item.renames,
            sync_variant_titles: plan.syncVariantTitles,
          },
          verify(product) {
            const fresh = evaluateProductForMerge(product, {
              normalizedTitle: normalizeOptionTitleKey(plan.title), fromValues: plan.fromValues,
              toValue: plan.toValue, syncVariantTitles: plan.syncVariantTitles,
            })
            if (fresh.kind !== 'eligible' || fresh.plan.snapshotSignature !== item.snapshotSignature)
              throw new ProductOptionAdminError(409,'MERGE_PREVIEW_STALE','预览后商品规格已发生变化，请重新预览。')
          },
        })
        updatedProductCount += 1
        updatedVariantCount += synced.updated_variant_count
        updatedVariantTitleCount += synced.updated_variant_title_count
        results.push({
          product_id: item.product.id,
          product_title: item.product.title || item.product.id,
          product_handle: item.product.handle ?? null,
          status: 'updated',
          updated_variant_count: synced.updated_variant_count,
          updated_variant_title_count: synced.updated_variant_title_count,
        })
      } catch (err) {
        failedProductCount += 1
        const code = err instanceof ProductOptionAdminError ? err.code : 'SYNC_FAILED'
        const message =
          err instanceof ProductOptionAdminError ? err.message : '同步该商品规格时发生异常，已保留原状。'
        results.push({
          product_id: item.product.id,
          product_title: item.product.title || item.product.id,
          product_handle: item.product.handle ?? null,
          status: 'failed',
          updated_variant_count: 0,
          updated_variant_title_count: 0,
          reason_code: code,
          message,
        })
      }
    }

    let libraryUpdated = false
    let libraryRevision: string | null = null
    if (plan.addToLibrary && (updatedProductCount > 0 || plan.eligible.length === 0)) {
      const savedLib = await upsertMergedTargetIntoLibrary(
        {
          title: plan.title,
          toValue: plan.toValue,
          fromValues: plan.fromValues,
        },
        actor,
        deps.libraryPersistence ?? (client ? {
          withLock: (keys,work) => mergeTransaction(client, async tx => {
            await catalogLocks(tx,[...keys])
            return work(tx)
          }),
        } : undefined)
      )
      libraryUpdated = true
      libraryRevision = savedLib.revision
    }

    const auditSummary = {
      title: plan.title,
      from_values: plan.fromValues,
      to_value: plan.toValue,
      sync_variant_titles: plan.syncVariantTitles,
      updated_product_count: updatedProductCount,
      updated_variant_count: updatedVariantCount,
      updated_variant_title_count: updatedVariantTitleCount,
      skipped_product_count: plan.skipped.length,
      failed_product_count: failedProductCount,
      library_updated: libraryUpdated,
    }

    if (deps.auditMerge) {
      await deps.auditMerge(actor, auditSummary)
    } else {
      try {
        await managementAudit(client ?? db, actor, 'product-option-merge', { from_values: plan.fromValues }, auditSummary)
      } catch {
        // Best-effort audit record; staffAudit middleware also logs the request
      }
    }

    return {
      title: plan.title,
      from_values: plan.fromValues,
      to_value: plan.toValue,
      updated_product_count: updatedProductCount,
      updated_variant_count: updatedVariantCount,
      updated_variant_title_count: updatedVariantTitleCount,
      skipped_product_count: plan.skipped.length,
      failed_product_count: failedProductCount,
      library_updated: libraryUpdated,
      library_revision: libraryRevision,
      results,
    }
  })
}
