import { AdminApiError } from './api-client'
import { withBasePath } from './base-path'
import type {
  AdminProductSummary,
  AdminProductTag,
  AdminProductVariant,
  AdminProductVariantPrice,
} from './admin-types'
import {
  buildVariantPriceUpdatePayload,
  resolveEditableVariantBaseUsdPrice,
} from './phase2-domains'

// ============================================================================
// Medusa 2.23.2 Catalog Types (Sales Channels, Stores, Options, Variants, Stock)
// ============================================================================

export interface AdminSalesChannel {
  id: string
  name: string
  description?: string | null
  is_disabled?: boolean
}

export interface AdminStoreRecord {
  id: string
  name: string
  default_sales_channel_id?: string | null
  default_location_id?: string | null
  default_region_id?: string | null
}

export interface AdminStockLocation {
  id: string
  name: string
  address?: {
    city?: string | null
    country_code?: string | null
    province?: string | null
  } | null
}

export interface AdminProductOptionValue {
  id: string
  value: string
  option_id?: string
  option?: {
    id?: string
    title?: string
  } | null
}

export interface AdminProductOption {
  id: string
  title: string
  is_exclusive?: boolean
  values?: AdminProductOptionValue[]
}

export interface AdminInventoryLocationLevel {
  id: string
  inventory_item_id: string
  location_id: string
  stocked_quantity: number
  reserved_quantity: number
  incoming_quantity?: number
  available_quantity: number
}

export interface AdminInventoryItem {
  id: string
  sku?: string | null
  title?: string | null
  stocked_quantity?: number
  reserved_quantity?: number
  location_levels?: AdminInventoryLocationLevel[]
}

export interface AdminVariantInventoryLink {
  id?: string
  variant_id?: string
  inventory_item_id?: string
  required_quantity?: number
  inventory?: AdminInventoryItem | null
}

export interface Phase4ProductVariant extends AdminProductVariant {
  manage_inventory?: boolean
  allow_backorder?: boolean
  variant_rank?: number
  options?: AdminProductOptionValue[]
  inventory_items?: AdminVariantInventoryLink[]
  inventory_quantity?: number
}

export interface Phase4ProductDetail extends AdminProductSummary {
  sales_channels?: AdminSalesChannel[]
  options?: AdminProductOption[]
  variants?: Phase4ProductVariant[]
}

export interface StoreDefaultsResolution {
  storeId: string | null
  storeName: string | null
  defaultSalesChannelId: string | null
  defaultLocationId: string | null
}

// P0-1: EVERY token in Medusa `fields=` MUST carry a modifier (`*` or `+`), NEVER a bare
// field/subfield. In Medusa 2.23.2 `FieldParser.shouldReplaceDefaults()`, any bare token
// replaces the entire default scalar field set (`title`, `subtitle`, `handle`, `status`,
// `description`, `thumbnail`).
export const PHASE4_PRODUCT_DETAIL_FIELDS =
  '*categories,*tags,*images,*options,*options.values,*variants,*variants.prices,*variants.prices.price_rules,*sales_channels,+metadata'

export const PHASE4_PRODUCT_LIST_FIELDS =
  'id,title,subtitle,handle,status,thumbnail,*categories,*tags,*sales_channels,*variants,*variants.prices,+metadata,created_at,updated_at'

// P0-1: Modifier-only fields on `/admin/products/:id/variants` preserve all Medusa default
// variant fields (`id`, `title`, `sku`, `manage_inventory`, `allow_backorder`, `prices.price_rules.*`)
// while adding inventory links and total quantity.
export const PHASE4_VARIANT_INVENTORY_FIELDS =
  '*options,*prices,*inventory_items,*inventory_items.inventory,*inventory_items.inventory.location_levels,+inventory_quantity,+manage_inventory,+allow_backorder'

export const MAX_INVENTORY_QUANTITY = 999_999_999
const MAX_PAGINATION_PAGES = 50

// ============================================================================
// P0-1: Medusa FieldParser Guard & Product Detail Integrity Validator
// ============================================================================

/**
 * Mirrors Medusa `@medusajs/framework` `FieldParser.shouldReplaceDefaults`:
 * returns true if any comma-separated token lacks a `+`, `-`, ` `, `*` prefix or `.*` suffix.
 */
export function hasBareFieldToken(fields: string): boolean {
  const tokens = fields
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)
  if (tokens.length === 0) return true
  return tokens.some(
    token =>
      !(
        token.startsWith('+') ||
        token.startsWith('-') ||
        token.startsWith('*') ||
        token.endsWith('.*')
      )
  )
}

export type ProductDetailIntegrityResult =
  | { ok: true; product: Phase4ProductDetail }
  | { ok: false; missingFields: string[] }

/**
 * P0-1 safety net: verifies critical scalar base fields are present on a `GET /admin/products/:id`
 * response before hydrating the editor form. Prevents blanking `subtitle`, `description`,
 * `status`, or `thumbnail` if an upstream projection ever omits defaults.
 */
export function validateProductDetailIntegrity(
  raw: unknown,
  expectedId: string
): ProductDetailIntegrityResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, missingFields: ['product'] }
  }
  const prod = raw as Record<string, unknown>
  const missing: string[] = []
  if (prod.id !== expectedId) missing.push('id')
  if (typeof prod.title !== 'string' || !prod.title.trim()) missing.push('title')
  if (typeof prod.status !== 'string' || !prod.status.trim()) missing.push('status')
  if (typeof prod.handle !== 'string') missing.push('handle')

  if (missing.length > 0) {
    return { ok: false, missingFields: missing }
  }
  return { ok: true, product: prod as unknown as Phase4ProductDetail }
}

// ============================================================================
// P0-2: Cross-Instance Module-Level Serial Queue for Inventory Level Writes
// ============================================================================

export type InventoryWriteEvent =
  | { type: 'queued'; key: string; inventoryItemId: string; locationId: string }
  | {
      type: 'settled'
      key: string
      inventoryItemId: string
      locationId: string
      updatedItem?: AdminInventoryItem
    }

const inFlightInventoryWriteTails = new Map<string, Promise<unknown>>()
const inFlightInventoryWriteCounts = new Map<string, number>()
const latestConfirmedInventoryItems = new Map<string, AdminInventoryItem>()
const inventoryWriteListeners = new Set<(event: InventoryWriteEvent) => void>()

export function makeInventoryWriteKey(inventoryItemId: string, locationId: string): string {
  return `${inventoryItemId}:${locationId}`
}

function emitInventoryWriteEvent(event: InventoryWriteEvent): void {
  for (const listener of inventoryWriteListeners) {
    try {
      listener(event)
    } catch {
      // Never let a UI listener break queue release
    }
  }
}

export function subscribeInventoryWriteEvents(
  listener: (event: InventoryWriteEvent) => void
): () => void {
  inventoryWriteListeners.add(listener)
  return () => {
    inventoryWriteListeners.delete(listener)
  }
}

export function isInventoryWriteInFlight(inventoryItemId: string, locationId: string): boolean {
  const key = makeInventoryWriteKey(inventoryItemId, locationId)
  return (inFlightInventoryWriteCounts.get(key) ?? 0) > 0
}

export function getInFlightInventoryWriteKeysForItemIds(
  itemIds: readonly string[]
): string[] {
  const idSet = new Set(itemIds.filter(Boolean))
  if (idSet.size === 0) return []
  const keys: string[] = []
  for (const [key, count] of inFlightInventoryWriteCounts.entries()) {
    if (count <= 0) continue
    const sep = key.indexOf(':')
    const itemId = sep >= 0 ? key.slice(0, sep) : key
    if (idSet.has(itemId)) keys.push(key)
  }
  return keys
}

/**
 * Awaits all currently in-flight & queued inventory level writes touching any of `itemIds`,
 * looping until the queue drains so newly chained writes also settle before reading baseline.
 */
export async function awaitInFlightInventoryWritesForItemIds(
  itemIds: readonly string[]
): Promise<void> {
  const idSet = new Set(itemIds.filter(Boolean))
  if (idSet.size === 0) return

  while (true) {
    const pending: Array<Promise<unknown>> = []
    for (const [key, tail] of inFlightInventoryWriteTails.entries()) {
      const sep = key.indexOf(':')
      const itemId = sep >= 0 ? key.slice(0, sep) : key
      if (idSet.has(itemId)) {
        pending.push(tail)
      }
    }
    if (pending.length === 0) return
    await Promise.allSettled(pending)
    // Check if another write chained while we awaited; if none remain in map, loop ends
    let stillPending = false
    for (const key of inFlightInventoryWriteTails.keys()) {
      const sep = key.indexOf(':')
      const itemId = sep >= 0 ? key.slice(0, sep) : key
      if (idSet.has(itemId)) {
        stillPending = true
        break
      }
    }
    if (!stillPending) return
  }
}

/**
 * Module-level serial write queue keyed by `${inventoryItemId}:${locationId}`.
 * Survives tab switches, drawer close/reopen, and switching between products that share
 * the same `inventory_item_id`, preventing out-of-order overwrites.
 */
export function enqueueInventoryLevelWrite<T extends { inventory_item?: AdminInventoryItem }>(
  inventoryItemId: string,
  locationId: string,
  task: () => Promise<T>
): Promise<T> {
  const key = makeInventoryWriteKey(inventoryItemId, locationId)
  const prevTail = inFlightInventoryWriteTails.get(key) ?? Promise.resolve()

  inFlightInventoryWriteCounts.set(key, (inFlightInventoryWriteCounts.get(key) ?? 0) + 1)
  emitInventoryWriteEvent({ type: 'queued', key, inventoryItemId, locationId })

  let settledItem: AdminInventoryItem | undefined
  const runPromise: Promise<T> = prevTail
    .catch(() => undefined)
    .then(() => task())
    .then(res => {
      settledItem = res?.inventory_item
      if (settledItem?.id) {
        latestConfirmedInventoryItems.set(settledItem.id, settledItem)
      }
      return res
    })

  const cleanupTail = runPromise.finally(() => {
    const nextCount = (inFlightInventoryWriteCounts.get(key) ?? 1) - 1
    if (nextCount <= 0) {
      inFlightInventoryWriteCounts.delete(key)
    } else {
      inFlightInventoryWriteCounts.set(key, nextCount)
    }
    if (inFlightInventoryWriteTails.get(key) === cleanupTail) {
      inFlightInventoryWriteTails.delete(key)
    }
    emitInventoryWriteEvent({
      type: 'settled',
      key,
      inventoryItemId,
      locationId,
      updatedItem: settledItem,
    })
  })

  // Prevent unhandled rejection warnings on the internal tail reference
  cleanupTail.catch(() => undefined)
  inFlightInventoryWriteTails.set(key, cleanupTail)

  return runPromise
}

export function resetInventoryWriteQueueForTests(): void {
  inFlightInventoryWriteTails.clear()
  inFlightInventoryWriteCounts.clear()
  latestConfirmedInventoryItems.clear()
  inventoryWriteListeners.clear()
}

// ============================================================================
// Pure Domain Helpers (Sales Channels, Multi-Variant Create, Lossless Edits, Stock)
// ============================================================================

export function resolveStoreDefaults(
  stores: readonly AdminStoreRecord[] | null | undefined
): StoreDefaultsResolution {
  const list = Array.isArray(stores) ? stores.filter(Boolean) : []
  const primary =
    list.find(s => Boolean(s.default_sales_channel_id)) ||
    list.find(s => Boolean(s.default_location_id)) ||
    list[0] ||
    null

  return {
    storeId: primary?.id ?? null,
    storeName: primary?.name ?? null,
    defaultSalesChannelId: primary?.default_sales_channel_id?.trim() || null,
    defaultLocationId: primary?.default_location_id?.trim() || null,
  }
}

/**
 * Selects the store's configured `default_sales_channel_id` (e.g., 365D4U Storefront) for
 * product creation. Never falls back to an unrelated "Default Sales Channel" when the store's
 * default sales channel is explicitly configured or absent.
 */
export function resolveDefaultCreateSalesChannelIds(
  stores: readonly AdminStoreRecord[] | null | undefined,
  salesChannels: readonly AdminSalesChannel[] | null | undefined
): string[] {
  const { defaultSalesChannelId } = resolveStoreDefaults(stores)
  if (!defaultSalesChannelId) return []
  const channels = Array.isArray(salesChannels) ? salesChannels : []
  if (channels.length === 0) return [defaultSalesChannelId]
  const matched = channels.find(sc => sc.id === defaultSalesChannelId && sc.is_disabled !== true)
  return matched ? [matched.id] : []
}

export function parseCommaSeparatedOptionValues(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[,，]/)) {
    const val = part.trim()
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
  }
  return out
}

function skuSegmentFromValue(val: string): string {
  return val
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
}

export interface CreateProductVariantDraft {
  title: string
  sku?: string
  manage_inventory: boolean
  allow_backorder: boolean
  options: Record<string, string>
  prices: Array<{ currency_code: string; amount: number }>
}

/**
 * Builds initial variants from a comma-separated option values string (e.g., "16 inch, 18 inch, 20 inch")
 * for `POST /admin/products`. Single value preserves the exact SKU; multiple values generate unique
 * suffixed SKUs when a base SKU prefix is provided.
 */
export function buildCreateProductInitialVariants(params: {
  optionTitle: string
  rawValues: string
  skuPrefix?: string
  initialUsdAmount: number | null
  manageInventory?: boolean
  allowBackorder?: boolean
}): { optionTitle: string; values: string[]; variants: CreateProductVariantDraft[] } {
  const optionTitle = params.optionTitle.trim()
  const values = parseCommaSeparatedOptionValues(params.rawValues)
  const cleanSkuPrefix = (params.skuPrefix || '').trim()
  const manageInventory = params.manageInventory ?? true
  const allowBackorder = params.allowBackorder ?? false
  const usedSkus = new Set<string>()

  const variants: CreateProductVariantDraft[] = values.map((val, idx) => {
    let sku: string | undefined
    if (cleanSkuPrefix) {
      if (values.length === 1) {
        sku = cleanSkuPrefix
      } else {
        const seg = skuSegmentFromValue(val) || String(idx + 1)
        let candidate = `${cleanSkuPrefix}-${seg}`
        let suffix = 2
        while (usedSkus.has(candidate.toLowerCase())) {
          candidate = `${cleanSkuPrefix}-${seg}-${suffix++}`
        }
        sku = candidate
      }
      usedSkus.add(sku.toLowerCase())
    }

    return {
      title: val,
      ...(sku ? { sku } : {}),
      manage_inventory: manageInventory,
      allow_backorder: allowBackorder,
      options: optionTitle ? { [optionTitle]: val } : {},
      prices:
        params.initialUsdAmount !== null
          ? [{ currency_code: 'usd', amount: params.initialUsdAmount }]
          : [],
    }
  })

  return { optionTitle, values, variants }
}

/**
 * P0-5 & P1-3 protection:
 * - `variants_and_options_only`: merges ONLY `variants` and `options` from stripped Medusa
 *   variant/option responses without ever wiping `categories`, `tags`, `sales_channels`,
 *   `images`, or `metadata`.
 * - `full_preserving_undefined`: merges a full update response while preserving unmodified
 *   relations that were omitted; optional `submittedOverrides` guarantees an explicitly edited
 *   relation (such as `categories` A -> B) NEVER reverts to stale pre-save state if the server
 *   omitted that relation from its response!
 */
export function mergePartialProductPreservingRelations(
  current: Phase4ProductDetail | null,
  incoming: Partial<Phase4ProductDetail> | null | undefined,
  mode: 'variants_and_options_only' | 'full_preserving_undefined' = 'variants_and_options_only',
  submittedOverrides?: {
    categories?: Phase4ProductDetail['categories']
    tags?: Phase4ProductDetail['tags']
    sales_channels?: Phase4ProductDetail['sales_channels']
  }
): Phase4ProductDetail | null {
  if (!incoming) return current
  if (!current) return incoming as Phase4ProductDetail

  if (mode === 'variants_and_options_only') {
    return {
      ...current,
      ...(Array.isArray(incoming.variants) ? { variants: incoming.variants } : {}),
      ...(Array.isArray(incoming.options) ? { options: incoming.options } : {}),
    }
  }

  return {
    ...current,
    ...incoming,
    categories:
      incoming.categories !== undefined
        ? incoming.categories
        : submittedOverrides?.categories !== undefined
          ? submittedOverrides.categories
          : current.categories,
    tags:
      incoming.tags !== undefined
        ? incoming.tags
        : submittedOverrides?.tags !== undefined
          ? submittedOverrides.tags
          : current.tags,
    sales_channels:
      incoming.sales_channels !== undefined
        ? incoming.sales_channels
        : submittedOverrides?.sales_channels !== undefined
          ? submittedOverrides.sales_channels
          : current.sales_channels,
    images: incoming.images !== undefined ? incoming.images : current.images,
    options: incoming.options !== undefined ? incoming.options : current.options,
    variants: incoming.variants !== undefined ? incoming.variants : current.variants,
    metadata: incoming.metadata !== undefined ? incoming.metadata : current.metadata,
  }
}

export interface OptionValuesBatchDiff {
  add: Array<{ value: string }>
  remove: string[]
  hasChanges: boolean
}

/**
 * Computes the diff payload for Medusa 2.23.2 `POST /admin/products/:id/options/batch`
 * `update: [{ product_option_id, add, remove }]`.
 */
export function buildOptionValuesBatchDiff(
  option: Pick<AdminProductOption, 'values'>,
  desiredValues: readonly string[]
): OptionValuesBatchDiff {
  const existing = Array.isArray(option.values) ? option.values : []
  const desiredClean = Array.from(new Set(desiredValues.map(v => v.trim()).filter(Boolean)))
  const desiredSet = new Set(desiredClean)
  const existingValueSet = new Set(existing.map(v => v.value.trim()))

  const add: Array<{ value: string }> = []
  for (const val of desiredClean) {
    if (!existingValueSet.has(val)) {
      add.push({ value: val })
    }
  }

  const remove: string[] = []
  for (const item of existing) {
    if (!desiredSet.has(item.value.trim()) && item.id) {
      remove.push(item.id)
    }
  }

  return {
    add,
    remove,
    hasChanges: add.length > 0 || remove.length > 0,
  }
}

/**
 * Converts Medusa's `variant.options` array into the `{ [optionTitle]: value }` record
 * required by `POST /admin/products/:id/variants` and `POST /admin/products/:id/variants/:vid`.
 */
export function extractVariantOptionMap(
  variant: Pick<Phase4ProductVariant, 'options'>,
  productOptions?: readonly AdminProductOption[] | null
): Record<string, string> {
  const titleByOptionId = new Map<string, string>()
  for (const opt of productOptions || []) {
    if (opt?.id && opt?.title) {
      titleByOptionId.set(opt.id, opt.title)
    }
  }

  const map: Record<string, string> = {}
  for (const ov of variant.options || []) {
    const title =
      ov.option?.title?.trim() ||
      (ov.option_id ? titleByOptionId.get(ov.option_id) : undefined) ||
      ''
    if (title && typeof ov.value === 'string') {
      map[title] = ov.value
    }
  }
  return map
}

export type LosslessVariantUpdateBuildResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; reason: 'empty_title' | 'ambiguous_usd' | 'protected_non_usd_prices' }

/**
 * Builds a strict Medusa 2.23.2 `UpdateProductVariant` payload while enforcing P0-1 & P1-1:
 * - Omitting `newBaseUsdAmount` omits `prices` completely so all existing prices stay untouched.
 * - Omitting `manage_inventory` omits `manage_inventory` completely so Medusa never runs
 *   `dismissProductVariantsInventoryStep` or `createProductVariantsDefaultInventoryStep` unless
 *   explicitly toggled by the operator.
 * - Updating `newBaseUsdAmount` delegates to `buildVariantPriceUpdatePayload` to preserve all
 *   EUR/JPY/regional/tiered/rule prices and base USD `id`.
 * - For variants with zero existing prices (`[]`), safely adds the initial USD base price.
 * - For variants with ambiguous or non-USD/rule-only prices, blocks price overwrite.
 */
export function buildLosslessVariantUpdatePayload(
  variant: Pick<Phase4ProductVariant, 'prices'>,
  patch: {
    title: string
    sku: string | null
    manage_inventory?: boolean
    allow_backorder: boolean
    options?: Record<string, string>
    newBaseUsdAmount?: number | null
  }
): LosslessVariantUpdateBuildResult {
  const cleanTitle = patch.title.trim()
  if (!cleanTitle) {
    return { ok: false, reason: 'empty_title' }
  }

  const payload: Record<string, unknown> = {
    title: cleanTitle,
    sku: patch.sku && patch.sku.trim() ? patch.sku.trim() : null,
    allow_backorder: Boolean(patch.allow_backorder),
  }

  if (patch.manage_inventory !== undefined) {
    payload.manage_inventory = Boolean(patch.manage_inventory)
  }

  if (patch.options && Object.keys(patch.options).length > 0) {
    payload.options = patch.options
  }

  if (patch.newBaseUsdAmount !== undefined && patch.newBaseUsdAmount !== null) {
    const resolution = resolveEditableVariantBaseUsdPrice(variant)
    if (resolution.kind === 'found') {
      const built = buildVariantPriceUpdatePayload(variant, patch.newBaseUsdAmount)
      if (!built.ok) {
        return { ok: false, reason: 'ambiguous_usd' }
      }
      payload.prices = built.prices
    } else if (resolution.kind === 'ambiguous') {
      return { ok: false, reason: 'ambiguous_usd' }
    } else {
      const existingPrices: AdminProductVariantPrice[] = resolution.existingPrices
      if (existingPrices.length === 0) {
        payload.prices = [{ currency_code: 'usd', amount: patch.newBaseUsdAmount }]
      } else {
        return { ok: false, reason: 'protected_non_usd_prices' }
      }
    }
  }

  return { ok: true, payload }
}

export type InventoryQuantityParseResult =
  | { ok: true; value: number }
  | { ok: false; reason: 'empty' | 'negative' | 'not_integer' | 'too_large' }

export function parseNonNegativeInventoryQuantity(raw: string): InventoryQuantityParseResult {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  if (trimmed.startsWith('-')) return { ok: false, reason: 'negative' }
  if (!/^\d+$/.test(trimmed)) return { ok: false, reason: 'not_integer' }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, reason: 'not_integer' }
  }
  if (parsed > MAX_INVENTORY_QUANTITY) {
    return { ok: false, reason: 'too_large' }
  }
  return { ok: true, value: parsed }
}

export function extractVariantPrimaryInventoryItem(
  variant: Pick<Phase4ProductVariant, 'inventory_items'>
): AdminInventoryItem | null {
  const links = Array.isArray(variant.inventory_items) ? variant.inventory_items : []
  for (const link of links) {
    if (link?.inventory?.id) {
      return {
        ...link.inventory,
        location_levels: Array.isArray(link.inventory.location_levels)
          ? link.inventory.location_levels
          : [],
      }
    }
    if (link?.inventory_item_id) {
      return {
        id: link.inventory_item_id,
        location_levels: [],
      }
    }
  }
  return null
}

/**
 * Overlays authoritative `AdminInventoryItem` records fetched from `GET /admin/inventory-items`
 * onto each variant's `inventory_items` links.
 */
export function mergeAuthoritativeInventoryItemsIntoVariants(
  variants: readonly Phase4ProductVariant[],
  itemsById: ReadonlyMap<string, AdminInventoryItem>
): Phase4ProductVariant[] {
  if (itemsById.size === 0) return [...variants]
  return variants.map(v => {
    const links = Array.isArray(v.inventory_items) ? v.inventory_items : []
    if (links.length === 0) return v
    return {
      ...v,
      inventory_items: links.map(link => {
        const iid = link.inventory?.id || link.inventory_item_id || ''
        const authItem = iid ? itemsById.get(iid) : undefined
        return authItem ? { ...link, inventory_item_id: authItem.id, inventory: authItem } : link
      }),
    }
  })
}

export function orderLocationsWithDefaultFirst(
  locations: readonly AdminStockLocation[],
  defaultLocationId: string | null
): AdminStockLocation[] {
  return [...locations].sort((a, b) => {
    if (defaultLocationId && a.id === defaultLocationId && b.id !== defaultLocationId) return -1
    if (defaultLocationId && b.id === defaultLocationId && a.id !== defaultLocationId) return 1
    return (a.name || a.id).localeCompare(b.name || b.id)
  })
}

export function resolveInventoryLevelMutation(
  inventoryItem: Pick<AdminInventoryItem, 'id' | 'location_levels'>,
  locationId: string,
  stockedQuantity: number
):
  | {
      mode: 'update'
      inventoryItemId: string
      locationId: string
      body: { stocked_quantity: number }
    }
  | {
      mode: 'create'
      inventoryItemId: string
      locationId: string
      body: { location_id: string; stocked_quantity: number }
    } {
  const existing = (inventoryItem.location_levels || []).find(
    lvl => lvl.location_id === locationId
  )
  if (existing) {
    return {
      mode: 'update',
      inventoryItemId: inventoryItem.id,
      locationId,
      body: { stocked_quantity: stockedQuantity },
    }
  }
  return {
    mode: 'create',
    inventoryItemId: inventoryItem.id,
    locationId,
    body: { location_id: locationId, stocked_quantity: stockedQuantity },
  }
}

// ============================================================================
// HTTP Client (BasePath-safe via withBasePath, zero raw fetch leaks)
// ============================================================================

function qs(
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

async function phase4Request<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE'
    body?: Record<string, unknown>
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const res = await fetch(withBasePath(url), {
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
        : code || `Request failed (${res.status})`
    throw new AdminApiError(res.status, msg, code)
  }
  return parsed as T
}

export const phase4CatalogApi = {
  // Stores & Sales Channels & Stock Locations
  listStores(signal?: AbortSignal): Promise<{ stores: AdminStoreRecord[]; count?: number }> {
    return phase4Request(`/api/admin/stores${qs({ limit: 20 })}`, { signal })
  },

  listSalesChannels(
    signal?: AbortSignal
  ): Promise<{ sales_channels: AdminSalesChannel[]; count?: number }> {
    return phase4Request(`/api/admin/sales-channels${qs({ limit: 100 })}`, { signal })
  },

  listStockLocations(
    params: { limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ stock_locations: AdminStockLocation[]; count?: number }> {
    return phase4Request(
      `/api/admin/stock-locations${qs({ limit: params.limit ?? 100, offset: params.offset ?? 0 })}`,
      { signal }
    )
  },

  async listAllStockLocations(
    signal?: AbortSignal,
    pageSize = 100
  ): Promise<{ stock_locations: AdminStockLocation[]; count: number }> {
    const collected: AdminStockLocation[] = []
    const seen = new Set<string>()
    let offset = 0
    let totalCount: number | null = null

    for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
      const res = await this.listStockLocations({ limit: pageSize, offset }, signal)
      const batch = res.stock_locations || []
      if (typeof res.count === 'number') totalCount = res.count
      for (const loc of batch) {
        if (loc?.id && !seen.has(loc.id)) {
          seen.add(loc.id)
          collected.push(loc)
        }
      }
      if (batch.length === 0) break
      if (totalCount !== null ? collected.length >= totalCount : batch.length < pageSize) break
      offset += batch.length
    }

    return { stock_locations: collected, count: totalCount ?? collected.length }
  },

  // P0-1: Product Detail with modifier-only fields (* / +) + strict integrity check
  async getProductDetail(id: string, signal?: AbortSignal): Promise<Phase4ProductDetail> {
    const res = await phase4Request<{ product?: unknown }>(
      `/api/admin/products/${encodeURIComponent(id)}${qs({
        fields: PHASE4_PRODUCT_DETAIL_FIELDS,
      })}`,
      { signal }
    )
    const check = validateProductDetailIntegrity(res?.product, id)
    if (!check.ok) {
      throw new AdminApiError(
        502,
        `商品详情返回不完整（缺少 ${check.missingFields.join(', ')}），已锁定写入以防覆盖服务端数据 / Incomplete product payload (missing ${check.missingFields.join(', ')}); writes locked.`,
        'INCOMPLETE_PRODUCT_DETAIL'
      )
    }
    return check.product
  },

  // P1-3: Product update with modifier-only `?fields=*categories,...` so Medusa returns updated categories!
  async updateProduct(
    id: string,
    body: Record<string, unknown>
  ): Promise<Phase4ProductDetail> {
    const res = await phase4Request<{ product?: Phase4ProductDetail }>(
      `/api/admin/products/${encodeURIComponent(id)}${qs({
        fields: PHASE4_PRODUCT_DETAIL_FIELDS,
      })}`,
      { method: 'POST', body }
    )
    if (!res?.product || res.product.id !== id) {
      throw new AdminApiError(502, 'Product update response mismatch', 'INVALID_PRODUCT_RESPONSE')
    }
    return res.product
  },

  // Product Variants page with linked Inventory Items & Location Levels
  listProductVariantsWithInventory(
    productId: string,
    params: { limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ variants: Phase4ProductVariant[]; count?: number }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants${qs({
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
        fields: PHASE4_VARIANT_INVENTORY_FIELDS,
      })}`,
      { signal }
    )
  },

  // P1-5: Full pagination loop across all pages until server `count` is satisfied (never truncate at 100!)
  async listAllProductVariantsWithInventory(
    productId: string,
    signal?: AbortSignal,
    pageSize = 100
  ): Promise<{ variants: Phase4ProductVariant[]; count: number }> {
    const collected: Phase4ProductVariant[] = []
    const seen = new Set<string>()
    let offset = 0
    let totalCount: number | null = null

    for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
      const res = await this.listProductVariantsWithInventory(
        productId,
        { limit: pageSize, offset },
        signal
      )
      const batch = res.variants || []
      if (typeof res.count === 'number') totalCount = res.count
      for (const variant of batch) {
        if (variant?.id && !seen.has(variant.id)) {
          seen.add(variant.id)
          collected.push(variant)
        }
      }
      if (batch.length === 0) break
      if (totalCount !== null ? collected.length >= totalCount : batch.length < pageSize) break
      offset += batch.length
    }

    return { variants: collected, count: totalCount ?? collected.length }
  },

  // P1-1: Real `GET /admin/inventory-items` authoritative reader (supports id[], sku[], pagination)
  listInventoryItems(
    params: { id?: string[]; sku?: string[]; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ inventory_items: AdminInventoryItem[]; count?: number }> {
    return phase4Request(
      `/api/admin/inventory-items${qs({
        'id[]': params.id,
        'sku[]': params.sku,
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
        fields: '*location_levels',
      })}`,
      { signal }
    )
  },

  async listInventoryItemsByIds(
    ids: readonly string[],
    signal?: AbortSignal,
    chunkSize = 50
  ): Promise<Map<string, AdminInventoryItem>> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)))
    const map = new Map<string, AdminInventoryItem>()
    if (uniqueIds.length === 0) return map

    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize)
      let offset = 0
      let totalCount: number | null = null
      for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
        const res = await this.listInventoryItems(
          { id: chunk, limit: chunkSize, offset },
          signal
        )
        const batch = res.inventory_items || []
        if (typeof res.count === 'number') totalCount = res.count
        for (const item of batch) {
          if (item?.id) map.set(item.id, item)
        }
        if (batch.length === 0) break
        if (totalCount !== null ? offset + batch.length >= totalCount : batch.length < chunkSize) {
          break
        }
        offset += batch.length
      }
    }

    return map
  },

  linkVariantInventoryItem(
    productId: string,
    variantId: string,
    body: { inventory_item_id: string; required_quantity: number }
  ): Promise<{ variant?: Phase4ProductVariant }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}/inventory-items`,
      { method: 'POST', body: body as Record<string, unknown> }
    )
  },

  // Product Options (Medusa 2.23.2 real routes: POST /products/:id/options/batch & POST /product-options/:id)
  batchProductOptions(
    productId: string,
    body: {
      add?: Array<
        | string
        | { title: string; values: string[]; is_exclusive?: boolean }
        | { id: string; value_ids: string[] }
      >
      remove?: string[]
      update?: Array<{
        product_option_id: string
        add?: Array<string | { value: string }>
        remove?: string[]
      }>
    }
  ): Promise<{ product?: Phase4ProductDetail }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/options/batch`,
      { method: 'POST', body: body as Record<string, unknown> }
    )
  },

  renameProductOption(
    optionId: string,
    title: string
  ): Promise<{ product_option?: AdminProductOption }> {
    return phase4Request(`/api/admin/product-options/${encodeURIComponent(optionId)}`, {
      method: 'POST',
      body: { title },
    })
  },

  // Product Variants CRUD
  createProductVariant(
    productId: string,
    body: {
      title: string
      sku?: string | null
      manage_inventory?: boolean
      allow_backorder?: boolean
      options?: Record<string, string>
      prices: Array<{ currency_code: string; amount: number }>
    }
  ): Promise<{ product?: Phase4ProductDetail }> {
    return phase4Request(`/api/admin/products/${encodeURIComponent(productId)}/variants`, {
      method: 'POST',
      body: body as Record<string, unknown>,
    })
  },

  updateProductVariant(
    productId: string,
    variantId: string,
    body: Record<string, unknown>
  ): Promise<{ product?: Phase4ProductDetail }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}`,
      { method: 'POST', body }
    )
  },

  deleteProductVariant(
    productId: string,
    variantId: string
  ): Promise<{ id: string; object: string; deleted: boolean; parent?: Phase4ProductDetail }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}`,
      { method: 'DELETE' }
    )
  },

  // Inventory Item Location Levels (Medusa 2.23.2 strict schemas)
  createInventoryLocationLevel(
    inventoryItemId: string,
    body: { location_id: string; stocked_quantity: number }
  ): Promise<{ inventory_item?: AdminInventoryItem }> {
    return phase4Request(
      `/api/admin/inventory-items/${encodeURIComponent(inventoryItemId)}/location-levels`,
      { method: 'POST', body: body as Record<string, unknown> }
    )
  },

  updateInventoryLocationLevel(
    inventoryItemId: string,
    locationId: string,
    body: { stocked_quantity: number }
  ): Promise<{ inventory_item?: AdminInventoryItem }> {
    return phase4Request(
      `/api/admin/inventory-items/${encodeURIComponent(inventoryItemId)}/location-levels/${encodeURIComponent(locationId)}`,
      { method: 'POST', body: body as Record<string, unknown> }
    )
  },

  async saveInventoryLocationStock(
    inventoryItem: Pick<AdminInventoryItem, 'id' | 'location_levels'>,
    locationId: string,
    stockedQuantity: number
  ): Promise<{ inventory_item?: AdminInventoryItem; mode: 'create' | 'update' }> {
    return enqueueInventoryLevelWrite(inventoryItem.id, locationId, async () => {
      const latestItem = latestConfirmedInventoryItems.get(inventoryItem.id)
      const effectiveItem =
        latestItem && Array.isArray(latestItem.location_levels) ? latestItem : inventoryItem
      const mutation = resolveInventoryLevelMutation(effectiveItem, locationId, stockedQuantity)
      if (mutation.mode === 'update') {
        const res = await this.updateInventoryLocationLevel(
          mutation.inventoryItemId,
          mutation.locationId,
          mutation.body
        )
        return { ...res, mode: 'update' as const }
      }
      const res = await this.createInventoryLocationLevel(mutation.inventoryItemId, mutation.body)
      return { ...res, mode: 'create' as const }
    })
  },

  // Product Tags Create & Delete
  async createProductTag(value: string): Promise<AdminProductTag> {
    const res = await phase4Request<{ product_tag?: AdminProductTag }>('/api/admin/product-tags', {
      method: 'POST',
      body: { value },
    })
    if (!res?.product_tag?.id) {
      throw new AdminApiError(502, 'Product tag create response mismatch', 'INVALID_TAG_RESPONSE')
    }
    return res.product_tag
  },

  deleteProductTag(
    tagId: string
  ): Promise<{ id: string; object: string; deleted: boolean }> {
    return phase4Request(`/api/admin/product-tags/${encodeURIComponent(tagId)}`, {
      method: 'DELETE',
    })
  },
}
