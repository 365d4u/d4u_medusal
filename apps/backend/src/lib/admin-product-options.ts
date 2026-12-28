import type { IProductModuleService, MedusaContainer, ProductDTO } from '@medusajs/framework/types'
import {
  createAndLinkProductOptionsToProductWorkflow,
  updateProductOptionsWorkflow,
  updateProductVariantsWorkflow,
} from '@medusajs/medusa/core-flows'
import {
  findNormalizedDuplicateOptionValues,
  normalizeOptionValueKey,
  pickCanonicalOptionSpelling,
  type ProductOptionSuggestionsResponse,
  type ProductOptionSyncConflict,
  type ProductOptionSyncDuplicateConflict,
  type ProductOptionSyncInUseValue,
  type ProductOptionValueRename,
  type ProductOptionValueSuggestion,
} from '../shared/contracts'
import { internalProduct } from './admin-product-status'

const PRODUCT_ID_RE = /^prod_[\w-]{1,80}$/
const OPTION_ID_RE = /^opt_[\w-]{1,80}$/
const DEFAULT_SUGGESTIONS_LIMIT = 200
const MAX_SUGGESTIONS_LIMIT = 200
const SUGGESTION_PAGE_SIZE = 500
const MAX_SUGGESTION_PAGES = 100
const MAX_TITLE_LENGTH = 120
const MAX_VALUE_LENGTH = 160
const MAX_VALUES_PER_OPTION = 500

export class ProductOptionAdminError extends Error {
  status: number
  code: string
  details?: Record<string, unknown>

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ProductOptionAdminError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export interface ProductOptionWorkflowFlows {
  createAndLinkProductOptionsToProductWorkflow: typeof createAndLinkProductOptionsToProductWorkflow
  updateProductVariantsWorkflow: typeof updateProductVariantsWorkflow
  updateProductOptionsWorkflow: typeof updateProductOptionsWorkflow
}

export const defaultProductOptionFlows: ProductOptionWorkflowFlows = {
  createAndLinkProductOptionsToProductWorkflow,
  updateProductVariantsWorkflow,
  updateProductOptionsWorkflow,
}

type ProductOptionListService = Pick<IProductModuleService, 'listAndCountProducts'>
type ProductOptionSyncService = Pick<IProductModuleService, 'retrieveProduct'>

/**
 * Aggregates store-wide option values for options whose title matches `rawTitle`
 * (trimmed, case-insensitive). Groups raw spellings by `normalizeOptionValueKey`
 * and selects the cleanest canonical spelling per group.
 */
export async function listProductOptionSuggestions(
  productsService: ProductOptionListService,
  rawTitle: string,
  options: { limit?: number } = {}
): Promise<ProductOptionSuggestionsResponse> {
  const cleanTitle = typeof rawTitle === 'string' ? rawTitle.trim() : ''
  if (!cleanTitle) {
    return { title: '', suggestions: [] }
  }

  const requestedLimit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.trunc(options.limit)
      : DEFAULT_SUGGESTIONS_LIMIT
  const limit = Math.max(1, Math.min(MAX_SUGGESTIONS_LIMIT, requestedLimit))

  const targetLower = cleanTitle.toLowerCase()
  const groups = new Map<
    string,
    {
      productIds: Set<string>
      rawProductIds: Map<string, Set<string>>
    }
  >()

  let skip = 0
  for (let page = 0; page < MAX_SUGGESTION_PAGES; page++) {
    const [batch, totalCount] = await productsService.listAndCountProducts(
      {},
      {
        select: ['id', 'handle', 'metadata'],
        relations: ['options', 'options.values'],
        skip,
        take: SUGGESTION_PAGE_SIZE,
      }
    )

    for (const product of batch) {
      if (!product?.id) continue
      if (internalProduct(product)) continue

      for (const opt of product.options ?? []) {
        if ((opt.title ?? '').trim().toLowerCase() !== targetLower) continue
        for (const val of opt.values ?? []) {
          const trimmedVal = (val.value ?? '').trim()
          if (!trimmedVal) continue
          const normalizedKey = normalizeOptionValueKey(trimmedVal)
          if (!normalizedKey) continue

          let group = groups.get(normalizedKey)
          if (!group) {
            group = { productIds: new Set<string>(), rawProductIds: new Map<string, Set<string>>() }
            groups.set(normalizedKey, group)
          }
          group.productIds.add(product.id)

          let rawSet = group.rawProductIds.get(trimmedVal)
          if (!rawSet) {
            rawSet = new Set<string>()
            group.rawProductIds.set(trimmedVal, rawSet)
          }
          rawSet.add(product.id)
        }
      }
    }

    skip += batch.length
    if (batch.length === 0 || skip >= totalCount || batch.length < SUGGESTION_PAGE_SIZE) {
      break
    }
  }

  const suggestions: ProductOptionValueSuggestion[] = []
  for (const [normalizedKey, group] of groups.entries()) {
    const rawEntries = Array.from(group.rawProductIds.entries()).map(([value, pids]) => ({
      value,
      count: pids.size,
    }))
    const canonical = pickCanonicalOptionSpelling(rawEntries)
    if (!canonical) continue

    const variants = rawEntries
      .sort((a, b) => {
        if (a.value === canonical && b.value !== canonical) return -1
        if (b.value === canonical && a.value !== canonical) return 1
        if (a.count !== b.count) return b.count - a.count
        return a.value < b.value ? -1 : a.value > b.value ? 1 : 0
      })
      .map(entry => entry.value)

    suggestions.push({
      canonical,
      count: group.productIds.size,
      normalizedKey,
      variants,
    })
  }

  suggestions.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count
    return a.canonical.localeCompare(b.canonical)
  })

  return {
    title: cleanTitle,
    suggestions: suggestions.slice(0, limit),
  }
}

interface ParsedSyncPayload {
  title: string
  values: string[]
  renames: ProductOptionValueRename[]
}

function parseSyncPayload(rawBody: unknown): ParsedSyncPayload {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new ProductOptionAdminError(400, 'INVALID_BODY', '请求体格式无效，请提供 JSON 对象。')
  }

  const body = rawBody as Record<string, unknown>
  const allowedKeys = new Set(['title', 'values', 'renames'])
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new ProductOptionAdminError(
        400,
        'INVALID_BODY',
        `请求包含未支持的字段「${key}」。`
      )
    }
  }

  if (typeof body.title !== 'string') {
    throw new ProductOptionAdminError(400, 'INVALID_OPTION_TITLE', '规格选项名称不能为空。')
  }
  const title = body.title.trim()
  if (!title) {
    throw new ProductOptionAdminError(400, 'INVALID_OPTION_TITLE', '规格选项名称不能为空。')
  }
  if (title.length > MAX_TITLE_LENGTH) {
    throw new ProductOptionAdminError(
      400,
      'INVALID_OPTION_TITLE',
      `规格选项名称不能超过 ${MAX_TITLE_LENGTH} 个字符。`
    )
  }

  if (!Array.isArray(body.values) || body.values.length === 0) {
    throw new ProductOptionAdminError(400, 'EMPTY_OPTION_VALUES', '请至少保留一个规格选项值。')
  }
  if (body.values.length > MAX_VALUES_PER_OPTION) {
    throw new ProductOptionAdminError(
      400,
      'TOO_MANY_OPTION_VALUES',
      `单个规格的选项值数量不能超过 ${MAX_VALUES_PER_OPTION} 个。`
    )
  }

  const values: string[] = []
  for (const rawVal of body.values) {
    if (typeof rawVal !== 'string') {
      throw new ProductOptionAdminError(400, 'INVALID_OPTION_VALUE', '选项值必须为文本。')
    }
    const trimmed = rawVal.trim()
    if (!trimmed) {
      throw new ProductOptionAdminError(400, 'INVALID_OPTION_VALUE', '选项值不能为空白内容。')
    }
    if (trimmed.length > MAX_VALUE_LENGTH) {
      throw new ProductOptionAdminError(
        400,
        'INVALID_OPTION_VALUE',
        `选项值「${trimmed.slice(0, 30)}…」不能超过 ${MAX_VALUE_LENGTH} 个字符。`
      )
    }
    if (!normalizeOptionValueKey(trimmed)) {
      throw new ProductOptionAdminError(
        400,
        'INVALID_OPTION_VALUE',
        `选项值「${trimmed}」无效，请包含字母、数字或中文字符。`
      )
    }
    values.push(trimmed)
  }

  const duplicateConflicts: ProductOptionSyncDuplicateConflict[] =
    findNormalizedDuplicateOptionValues(values)
  if (duplicateConflicts.length > 0) {
    const firstConflict = duplicateConflicts[0]
    throw new ProductOptionAdminError(
      400,
      'DUPLICATE_NORMALIZED_OPTION_VALUE',
      `选项值「${firstConflict.first}」与「${firstConflict.duplicate}」在忽略空格、符号和大小写后重复，请合并保留一个标准写法。`,
      { conflicts: duplicateConflicts }
    )
  }

  const renames: ProductOptionValueRename[] = []
  if (body.renames !== undefined) {
    if (!Array.isArray(body.renames)) {
      throw new ProductOptionAdminError(400, 'INVALID_RENAMES', '重命名列表格式无效。')
    }
    const seenFrom = new Set<string>()
    for (const entry of body.renames) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ProductOptionAdminError(400, 'INVALID_RENAMES', '重命名项格式无效。')
      }
      const rec = entry as Record<string, unknown>
      if (typeof rec.from !== 'string' || typeof rec.to !== 'string') {
        throw new ProductOptionAdminError(400, 'INVALID_RENAMES', '重命名项缺少 from 或 to 字段。')
      }
      const from = rec.from.trim()
      const to = rec.to.trim()
      if (!from || !to) {
        throw new ProductOptionAdminError(400, 'INVALID_RENAMES', '重命名的原值与目标值均不能为空。')
      }
      if (from === to) continue
      if (seenFrom.has(from)) {
        throw new ProductOptionAdminError(
          400,
          'DUPLICATE_RENAME_SOURCE',
          `原选项值「${from}」存在重复的重命名配置。`
        )
      }
      seenFrom.add(from)
      renames.push({ from, to })
    }
  }

  return { title, values, renames }
}

function extractVariantOptionPairs(
  variant: NonNullable<ProductDTO['variants']>[number],
  optionsById: ReadonlyMap<string, { id: string; title: string }>,
  optionsByTitleLower: ReadonlyMap<string, { id: string; title: string }>
): Array<{ optionId: string; optionTitle: string; value: string }> {
  const out: Array<{ optionId: string; optionTitle: string; value: string }> = []
  for (const ov of variant.options ?? []) {
    const resolved =
      (ov.option_id ? optionsById.get(ov.option_id) : undefined) ??
      (ov.option?.id ? optionsById.get(ov.option.id) : undefined) ??
      (ov.option?.title ? optionsByTitleLower.get(ov.option.title.trim().toLowerCase()) : undefined)
    if (!resolved) continue
    out.push({
      optionId: resolved.id,
      optionTitle: resolved.title,
      value: ov.value,
    })
  }
  return out
}

export async function syncProductOptionAndVariants(
  deps: {
    products: ProductOptionSyncService
    scope: MedusaContainer
    flows?: Partial<ProductOptionWorkflowFlows>
  },
  params: {
    productId: string
    optionId: string
    body: unknown
  }
): Promise<{
  product: ProductDTO
  updated_variant_count: number
  applied_renames: ProductOptionValueRename[]
}> {
  const { productId, optionId, body } = params
  if (!PRODUCT_ID_RE.test(productId) || !OPTION_ID_RE.test(optionId)) {
    throw new ProductOptionAdminError(400, 'INVALID_RESOURCE_ID', '商品或规格选项 ID 格式无效。')
  }

  const parsed = parseSyncPayload(body)
  const flows: ProductOptionWorkflowFlows = {
    ...defaultProductOptionFlows,
    ...deps.flows,
  }

  let product: ProductDTO | null = null
  try {
    product = await deps.products.retrieveProduct(productId, {
      relations: ['options', 'options.values', 'variants', 'variants.options', 'variants.options.option'],
    })
  } catch {
    product = null
  }
  if (!product) {
    throw new ProductOptionAdminError(404, 'PRODUCT_NOT_FOUND', '商品不存在。')
  }
  if (internalProduct(product)) {
    throw new ProductOptionAdminError(403, 'INTERNAL_PRODUCT', '内部系统商品不允许编辑规格选项。')
  }

  const productOptions = product.options ?? []
  const targetOption = productOptions.find(opt => opt.id === optionId)
  if (!targetOption) {
    throw new ProductOptionAdminError(404, 'OPTION_NOT_FOUND', '该商品下未找到指定的规格选项。')
  }

  const titleChanged = parsed.title !== targetOption.title
  if (titleChanged) {
    if (targetOption.is_exclusive === false) {
      throw new ProductOptionAdminError(
        400,
        'SHARED_OPTION_RENAME_FORBIDDEN',
        '共享规格不支持跨商品改名，仅可维护本商品的选项值。'
      )
    }
    const duplicateTitleOption = productOptions.find(
      opt => opt.id !== optionId && opt.title.trim().toLowerCase() === parsed.title.toLowerCase()
    )
    if (duplicateTitleOption) {
      throw new ProductOptionAdminError(
        400,
        'DUPLICATE_OPTION_TITLE',
        `该商品已存在同名规格「${parsed.title}」，请使用其他名称。`
      )
    }
  }

  const existingValues = targetOption.values ?? []
  const existingValueMap = new Map<string, { id: string; value: string }>()
  for (const ev of existingValues) {
    existingValueMap.set(ev.value, { id: ev.id, value: ev.value })
  }
  const desiredValueSet = new Set(parsed.values)

  // Validate rename sources & targets
  const renameMap = new Map<string, string>()
  for (const r of parsed.renames) {
    if (!existingValueMap.has(r.from)) {
      throw new ProductOptionAdminError(
        400,
        'RENAME_SOURCE_NOT_FOUND',
        `待重命名的旧选项值「${r.from}」不存在于当前规格中。`
      )
    }
    if (!desiredValueSet.has(r.to)) {
      throw new ProductOptionAdminError(
        400,
        'RENAME_TARGET_MISSING',
        `重命名目标值「${r.to}」必须包含在最终选项值列表中。`
      )
    }
    renameMap.set(r.from, r.to)
  }

  const optionsById = new Map<string, { id: string; title: string }>()
  const optionsByTitleLower = new Map<string, { id: string; title: string }>()
  for (const opt of productOptions) {
    const item = { id: opt.id, title: opt.title }
    optionsById.set(opt.id, item)
    optionsByTitleLower.set(opt.title.trim().toLowerCase(), item)
  }

  // Purely deleted values (neither kept in desiredValueSet nor renamed away)
  const purelyDeletedValues = new Set<string>()
  for (const ev of existingValues) {
    if (!desiredValueSet.has(ev.value) && !renameMap.has(ev.value)) {
      purelyDeletedValues.add(ev.value)
    }
  }

  const variants = product.variants ?? []
  const inUseDeletionMap = new Map<string, Array<{ id: string; title: string }>>()
  const variantsToUpdate: Array<{
    variantId: string
    variantTitle: string
    nextOptionsByTitle: Record<string, string>
  }> = []
  const resultingCombinations = new Map<
    string,
    { display: string; variants: Array<{ id: string; title: string }> }
  >()

  for (const variant of variants) {
    const variantTitle = (variant.title || variant.sku || variant.id).trim()
    const pairs = extractVariantOptionPairs(variant, optionsById, optionsByTitleLower)
    const targetPair = pairs.find(p => p.optionId === optionId)

    let changed = false
    const nextPairs = pairs.map(pair => {
      if (pair.optionId !== optionId) return pair
      if (purelyDeletedValues.has(pair.value)) {
        const list = inUseDeletionMap.get(pair.value) ?? []
        list.push({ id: variant.id, title: variantTitle })
        inUseDeletionMap.set(pair.value, list)
        return pair
      }
      const renamedTo = renameMap.get(pair.value)
      if (renamedTo !== undefined && renamedTo !== pair.value) {
        changed = true
        return { ...pair, value: renamedTo }
      }
      return pair
    })

    if (changed && targetPair) {
      const nextOptionsByTitle: Record<string, string> = {}
      for (const pair of nextPairs) {
        nextOptionsByTitle[pair.optionTitle] = pair.value
      }
      variantsToUpdate.push({
        variantId: variant.id,
        variantTitle,
        nextOptionsByTitle,
      })
    }

    if (nextPairs.length > 0) {
      const sorted = [...nextPairs].sort((a, b) => a.optionId.localeCompare(b.optionId))
      const signature = sorted.map(p => `${p.optionId}=${JSON.stringify(p.value)}`).join('|')
      const display = sorted
        .map(p => `${p.optionId === optionId ? parsed.title : p.optionTitle}: ${p.value}`)
        .join(' / ')
      const bucket = resultingCombinations.get(signature) ?? { display, variants: [] }
      bucket.variants.push({ id: variant.id, title: variantTitle })
      resultingCombinations.set(signature, bucket)
    }
  }

  // 1. Block deletion of any option value still referenced by variants (clear Chinese 400)
  if (inUseDeletionMap.size > 0) {
    const inUseValues: ProductOptionSyncInUseValue[] = Array.from(inUseDeletionMap.entries()).map(
      ([value, usedVariants]) => ({
        value,
        variant_count: usedVariants.length,
        variants: usedVariants,
      })
    )
    const primary = inUseValues[0]
    const previewNames = primary.variants
      .slice(0, 5)
      .map(v => v.title)
      .join('、')
    const moreSuffix = primary.variants.length > 5 ? ` 等 ${primary.variants.length} 个变体` : ''
    throw new ProductOptionAdminError(
      400,
      'OPTION_VALUE_IN_USE',
      `无法删除仍在使用的选项值「${primary.value}」，当前有 ${primary.variant_count} 个变体正在使用（${previewNames}${moreSuffix}）。请先修改或删除对应变体，或直接点击胶囊重命名。`,
      { in_use_values: inUseValues }
    )
  }

  // 2. Block any rename that would cause two variants to share the exact same option tuple
  if (variantsToUpdate.length > 0) {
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
      throw new ProductOptionAdminError(
        400,
        'VARIANT_OPTION_COMBINATION_CONFLICT',
        `重命名后将导致变体${names}的完整规格组合冲突（${first.combination}），请先调整或合并冲突变体后再重命名。`,
        { conflicts: comboConflicts }
      )
    }
  }

  // 3. Execute atomic sequence through Medusa Product Module / Core Flows:
  //    (a) Add new option values (including rename targets) so they are valid on this product
  const valuesToAdd = parsed.values.filter(v => !existingValueMap.has(v))
  const valueIdsToRemove = existingValues
    .filter(ev => !desiredValueSet.has(ev.value) && Boolean(ev.id))
    .map(ev => ev.id)

  const preExistingValueIds = new Set(existingValues.map(ev => ev.id).filter(Boolean))
  let addedValuesCommitted = false

  if (valuesToAdd.length > 0) {
    await flows.createAndLinkProductOptionsToProductWorkflow(deps.scope).run({
      input: {
        product_id: productId,
        update: [
          {
            product_option_id: optionId,
            add: valuesToAdd.map(value => ({ value })),
          },
        ],
      },
    })
    addedValuesCommitted = true
  }

  //    (b) Batch update affected variants to reference the renamed values (before removing old values or renaming option title)
  if (variantsToUpdate.length > 0) {
    try {
      await flows.updateProductVariantsWorkflow(deps.scope).run({
        input: {
          product_variants: variantsToUpdate.map(v => ({
            id: v.variantId,
            options: v.nextOptionsByTitle,
          })),
        },
      })
    } catch (err) {
      // Best-effort cleanup of newly added unused values if variant sync failed
      if (addedValuesCommitted) {
        try {
          const rollbackProduct = await deps.products.retrieveProduct(productId, {
            relations: ['options', 'options.values'],
          })
          const rollbackOpt = (rollbackProduct.options ?? []).find(o => o.id === optionId)
          const addedIds = (rollbackOpt?.values ?? [])
            .filter(v => Boolean(v.id) && !preExistingValueIds.has(v.id))
            .map(v => v.id)
          if (addedIds.length > 0) {
            await flows.createAndLinkProductOptionsToProductWorkflow(deps.scope).run({
              input: {
                product_id: productId,
                update: [{ product_option_id: optionId, remove: addedIds }],
              },
            })
          }
        } catch {
          // Preserve original error
        }
      }
      throw err
    }
  }

  //    (c) Safely remove old/unused option values no longer referenced by any variant
  if (valueIdsToRemove.length > 0) {
    await flows.createAndLinkProductOptionsToProductWorkflow(deps.scope).run({
      input: {
        product_id: productId,
        update: [
          {
            product_option_id: optionId,
            remove: valueIdsToRemove,
          },
        ],
      },
    })
  }

  //    (d) Rename option title last (only for exclusive options when title changed)
  if (titleChanged) {
    await flows.updateProductOptionsWorkflow(deps.scope).run({
      input: {
        selector: { id: optionId },
        update: { title: parsed.title },
      },
    })
  }

  const updatedProduct = await deps.products.retrieveProduct(productId, {
    relations: ['options', 'options.values', 'variants', 'variants.options', 'variants.options.option'],
  })

  return {
    product: updatedProduct,
    updated_variant_count: variantsToUpdate.length,
    applied_renames: parsed.renames,
  }
}
