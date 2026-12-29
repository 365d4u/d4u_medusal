import { AdminApiError } from './api-client'
import { withBasePath } from './base-path'
import type {
  ProductOptionGovernanceProductsResponse,
  ProductOptionGovernanceResponse,
  ProductOptionLibrarySaveRequest,
  ProductOptionLibrarySaveResponse,
  ProductOptionMergeApplyRequest,
  ProductOptionMergeApplyResponse,
  ProductOptionMergePreviewRequest,
  ProductOptionMergePreviewResponse,
  ProductOptionSuggestionsResponse,
  ProductOptionSyncRequest,
  ProductOptionSyncResponse,
} from '../../../../packages/contracts/src/product-options.ts'
import type {
  AdminProductSummary,
  AdminProductImage,
  AdminProductTag,
  AdminProductVariant,
  AdminProductVariantPrice,
} from './admin-types'
import {
  buildVariantPriceUpdatePayload,
  mergeProductMetadataSafely,
  storedMediaSize,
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
  deleted_at?: string | null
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
  metadata?: Record<string, unknown> | null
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

export interface RememberedVariantInventoryLink {
  inventory_item_id: string
  required_quantity: number
  sku: string | null
}

// P0-1: EVERY token in Medusa `fields=` MUST carry a modifier (`*` or `+`), NEVER a bare
// field/subfield. In Medusa 2.23.2 `FieldParser.shouldReplaceDefaults()`, any bare token
// replaces the entire default scalar field set (`title`, `subtitle`, `handle`, `status`,
// `description`, `thumbnail`).
export const PHASE4_PRODUCT_DETAIL_FIELDS =
  '*categories,*tags,*images,*options,*options.values,*variants,*variants.options,*variants.prices,*variants.prices.price_rules,*sales_channels,+metadata'

export const PHASE4_PRODUCT_LIST_FIELDS =
  'id,title,subtitle,handle,status,thumbnail,*categories,*tags,*sales_channels,*variants,*variants.prices,+metadata,created_at,updated_at'

// P0-1: Modifier-only fields on `/admin/products/:id/variants` preserve all Medusa default
// variant fields (`id`, `title`, `sku`, `manage_inventory`, `allow_backorder`, `prices.price_rules.*`)
// while adding inventory links and total quantity.
export const PHASE4_VARIANT_INVENTORY_FIELDS =
  '*options,*prices,*inventory_items,*inventory_items.inventory,*inventory_items.inventory.location_levels,+inventory_quantity,+manage_inventory,+allow_backorder,+metadata'

export const MAX_INVENTORY_QUANTITY = 999_999_999
export const DEFAULT_MAX_PAGINATION_PAGES = 200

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

const REQUIRED_NULLABLE_PRODUCT_SCALAR_KEYS = ['subtitle', 'description', 'thumbnail'] as const

/**
 * P0-1 safety net: verifies all 6 critical scalar base fields (`title`, `status`, `handle`,
 * `subtitle`, `description`, `thumbnail`) are present on a `GET /admin/products/:id` response.
 * Strictly distinguishes a valid `null` value (key present with value `null`) from an omitted
 * key (`!hasOwnProperty`) so saving basic info or media NEVER blanks omitted server fields!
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

  for (const key of REQUIRED_NULLABLE_PRODUCT_SCALAR_KEYS) {
    const hasKey = Object.prototype.hasOwnProperty.call(prod, key)
    const val = prod[key]
    if (!hasKey || (val !== null && typeof val !== 'string')) {
      missing.push(key)
    }
  }

  if (missing.length > 0) {
    return { ok: false, missingFields: missing }
  }
  return { ok: true, product: prod as unknown as Phase4ProductDetail }
}

// ============================================================================
// P0-2 + P1-A: Cross-Instance Inventory Write Queue & Location-Scoped Merge
// ============================================================================

export type InventoryWriteEvent =
  | { type: 'queued'; key: string; inventoryItemId: string; locationId: string }
  | {
      type: 'settled'
      key: string
      inventoryItemId: string
      locationId: string
      updatedLevel?: AdminInventoryLocationLevel
      updatedItem?: AdminInventoryItem
    }

const inFlightInventoryWriteTails = new Map<string, Promise<unknown>>()
const inFlightInventoryWriteCounts = new Map<string, number>()
const latestConfirmedInventoryItems = new Map<string, AdminInventoryItem>()
const inventoryWriteListeners = new Set<(event: InventoryWriteEvent) => void>()

export function makeInventoryWriteKey(inventoryItemId: string, locationId: string): string {
  return `${inventoryItemId}:${locationId}`
}

/**
 * P1-A: Merges ONLY the single `targetLocationId` level from `incomingItem` into `currentItem`,
 * so a delayed response for Location A NEVER wipes a level created concurrently at Location B!
 */
export function mergeInventoryLevelByLocation(
  currentItem: AdminInventoryItem | null | undefined,
  incomingItem: AdminInventoryItem | null | undefined,
  targetLocationId: string
): AdminInventoryItem | undefined {
  if (!incomingItem && !currentItem) return undefined
  if (!incomingItem) return currentItem ?? undefined

  const incomingLevels = Array.isArray(incomingItem.location_levels)
    ? incomingItem.location_levels
    : []
  const targetLevel = incomingLevels.find(lvl => lvl.location_id === targetLocationId)

  if (!currentItem) {
    return {
      ...incomingItem,
      location_levels: targetLevel ? [targetLevel] : incomingLevels,
    }
  }

  const prevLevels = Array.isArray(currentItem.location_levels)
    ? currentItem.location_levels
    : []
  if (!targetLevel) {
    return currentItem
  }

  const exists = prevLevels.some(lvl => lvl.location_id === targetLocationId)
  const nextLevels = exists
    ? prevLevels.map(lvl => (lvl.location_id === targetLocationId ? targetLevel : lvl))
    : [...prevLevels, targetLevel]

  return {
    ...currentItem,
    sku: incomingItem.sku !== undefined ? incomingItem.sku : currentItem.sku,
    title: incomingItem.title !== undefined ? incomingItem.title : currentItem.title,
    location_levels: nextLevels,
  }
}

/**
 * P1-A: Refreshes/invalidates cached `latestConfirmedInventoryItems` from an authoritative
 * `GET /admin/inventory-items` snapshot while preserving any location currently in-flight.
 */
export function syncConfirmedInventoryItemsFromAuthoritativeGet(
  items: readonly AdminInventoryItem[]
): void {
  for (const item of items) {
    if (!item?.id) continue
    const prev = latestConfirmedInventoryItems.get(item.id)
    const inFlightKeys = getInFlightInventoryWriteKeysForItemIds([item.id])
    if (inFlightKeys.length === 0 || !prev) {
      latestConfirmedInventoryItems.set(item.id, {
        ...item,
        location_levels: Array.isArray(item.location_levels) ? [...item.location_levels] : [],
      })
      continue
    }

    // Preserve any location currently in-flight; adopt authoritative server snapshot for all others
    const inFlightLocs = new Set(
      inFlightKeys.map(k => {
        const sep = k.indexOf(':')
        return sep >= 0 ? k.slice(sep + 1) : ''
      })
    )
    const authLevels = Array.isArray(item.location_levels) ? item.location_levels : []
    const prevLevels = Array.isArray(prev.location_levels) ? prev.location_levels : []
    const mergedLevels: AdminInventoryLocationLevel[] = []
    const seen = new Set<string>()
    for (const lvl of authLevels) {
      if (inFlightLocs.has(lvl.location_id)) {
        const keep = prevLevels.find(p => p.location_id === lvl.location_id)
        if (keep) {
          mergedLevels.push(keep)
          seen.add(keep.location_id)
          continue
        }
      }
      mergedLevels.push(lvl)
      seen.add(lvl.location_id)
    }
    for (const lvl of prevLevels) {
      if (inFlightLocs.has(lvl.location_id) && !seen.has(lvl.location_id)) {
        mergedLevels.push(lvl)
        seen.add(lvl.location_id)
      }
    }
    latestConfirmedInventoryItems.set(item.id, { ...item, location_levels: mergedLevels })
  }
}

export function getLatestConfirmedInventoryItem(
  inventoryItemId: string
): AdminInventoryItem | undefined {
  return latestConfirmedInventoryItems.get(inventoryItemId)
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
 * Merges ONLY the settled `locationId` level into `latestConfirmedInventoryItems` and broadcasts
 * a location-scoped `settled` event so concurrent writes at other locations are NEVER overwritten!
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

  let settledLevel: AdminInventoryLocationLevel | undefined
  let mergedItem: AdminInventoryItem | undefined
  const runPromise: Promise<T> = prevTail
    .catch(() => undefined)
    .then(() => task())
    .then(res => {
      const incoming = res?.inventory_item
      if (incoming?.id) {
        settledLevel = (incoming.location_levels || []).find(l => l.location_id === locationId)
        mergedItem = mergeInventoryLevelByLocation(
          latestConfirmedInventoryItems.get(incoming.id),
          incoming,
          locationId
        )
        if (mergedItem) {
          latestConfirmedInventoryItems.set(incoming.id, mergedItem)
        }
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
      updatedLevel: settledLevel,
      updatedItem: mergedItem,
    })
  })

  cleanupTail.catch(() => undefined)
  inFlightInventoryWriteTails.set(key, cleanupTail)

  return runPromise
}

// ============================================================================
// P1-A: Remembered Variant Inventory Links & Exact Restore Planner (No Guessing!)
// ============================================================================

const REMEMBERED_LINKS_STORAGE_KEY = 'd4u_phase4_variant_inv_links_v1'
const PENDING_RESTORE_STORAGE_KEY = 'd4u_phase4_variant_inv_pending_v1'

const rememberedVariantLinksByVariantId = new Map<string, RememberedVariantInventoryLink[]>()
const pendingRestoreTargetByVariantId = new Map<string, RememberedVariantInventoryLink[]>()

export function isValidRequiredQuantity(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0
}

function readPersistedLinks(
  storageKey: string,
  variantId: string
): RememberedVariantInventoryLink[] | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null
  try {
    const raw = window.sessionStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const list = parsed?.[variantId]
    if (!Array.isArray(list)) return null
    const clean: RememberedVariantInventoryLink[] = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (typeof rec.inventory_item_id === 'string' && rec.inventory_item_id && isValidRequiredQuantity(rec.required_quantity)) {
        clean.push({
          inventory_item_id: rec.inventory_item_id,
          required_quantity: rec.required_quantity,
          sku: typeof rec.sku === 'string' ? rec.sku : null,
        })
      }
    }
    return clean.length > 0 ? clean : null
  } catch {
    return null
  }
}

function writePersistedLinks(
  storageKey: string,
  variantId: string,
  links: RememberedVariantInventoryLink[] | null
): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return
  try {
    const raw = window.sessionStorage.getItem(storageKey)
    const parsed: Record<string, RememberedVariantInventoryLink[]> = raw
      ? (JSON.parse(raw) as Record<string, RememberedVariantInventoryLink[]>)
      : {}
    if (links && links.length > 0) {
      parsed[variantId] = links
    } else {
      delete parsed[variantId]
    }
    window.sessionStorage.setItem(storageKey, JSON.stringify(parsed))
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

function normalizeVariantInventoryLinksStrict(
  rawLinks: readonly AdminVariantInventoryLink[] | null | undefined
): { ok: boolean; links: RememberedVariantInventoryLink[] } {
  const list = Array.isArray(rawLinks) ? rawLinks : []
  const normalized: RememberedVariantInventoryLink[] = []
  const seen = new Set<string>()
  for (const link of list) {
    const iid = link?.inventory?.id || link?.inventory_item_id || ''
    if (!iid || seen.has(iid)) continue
    if (!isValidRequiredQuantity(link.required_quantity)) {
      return { ok: false, links: [] }
    }
    seen.add(iid)
    normalized.push({
      inventory_item_id: iid,
      required_quantity: link.required_quantity,
      sku: link.inventory?.sku ?? null,
    })
  }
  return { ok: true, links: normalized }
}

function linksMatchTargetSet(
  current: readonly RememberedVariantInventoryLink[],
  target: readonly RememberedVariantInventoryLink[]
): boolean {
  if (target.length === 0) return true
  const currentById = new Map(current.map(l => [l.inventory_item_id, l.required_quantity]))
  for (const t of target) {
    const curQty = currentById.get(t.inventory_item_id)
    if (curQty === undefined || Math.abs(curQty - t.required_quantity) > 1e-9) {
      return false
    }
  }
  return true
}

/**
 * Records a tracked variant's authoritative `(inventory_item_id, required_quantity)` set.
 * - Preserves positive finite non-integer quantities (e.g. `1.5`), NEVER coercing to `1`.
 * - NEVER overwrites a remembered/pending full target set when `manage_inventory === false`
 *   (protects multi-link targets during interrupted/partial restore retries!).
 */
export function rememberVariantInventoryLinks(
  variant: Pick<Phase4ProductVariant, 'id' | 'manage_inventory' | 'inventory_items'>
): void {
  if (!variant?.id) return
  if (variant.manage_inventory === false) return

  const { ok, links } = normalizeVariantInventoryLinksStrict(variant.inventory_items)
  if (!ok || links.length === 0) return

  const pendingTarget =
    pendingRestoreTargetByVariantId.get(variant.id) ??
    readPersistedLinks(PENDING_RESTORE_STORAGE_KEY, variant.id)
  if (pendingTarget && pendingTarget.length > 0) {
    if (!linksMatchTargetSet(links, pendingTarget)) {
      // Partial links still missing target items — keep full pending target intact!
      return
    }
    pendingRestoreTargetByVariantId.delete(variant.id)
    writePersistedLinks(PENDING_RESTORE_STORAGE_KEY, variant.id, null)
  }

  rememberedVariantLinksByVariantId.set(variant.id, links)
  writePersistedLinks(REMEMBERED_LINKS_STORAGE_KEY, variant.id, links)
}

/**
 * Snapshots the complete original link set right before turning `manage_inventory: true -> false`.
 */
export function markPendingVariantInventoryRestore(
  variant: Pick<Phase4ProductVariant, 'id' | 'inventory_items'>
): RememberedVariantInventoryLink[] {
  if (!variant?.id) return []
  const existingTarget = getRememberedVariantInventoryLinks(variant.id)
  const { ok, links } = normalizeVariantInventoryLinksStrict(variant.inventory_items)
  const target = ok && links.length > 0 ? links : existingTarget
  if (target.length > 0) {
    rememberedVariantLinksByVariantId.set(variant.id, target)
    pendingRestoreTargetByVariantId.set(variant.id, target)
    writePersistedLinks(REMEMBERED_LINKS_STORAGE_KEY, variant.id, target)
    writePersistedLinks(PENDING_RESTORE_STORAGE_KEY, variant.id, target)
  }
  return target
}

export function clearPendingVariantInventoryRestore(variantId: string): void {
  if (!variantId) return
  pendingRestoreTargetByVariantId.delete(variantId)
  writePersistedLinks(PENDING_RESTORE_STORAGE_KEY, variantId, null)
}

export function getRememberedVariantInventoryLinks(
  variantId: string
): RememberedVariantInventoryLink[] {
  const pendingMem = pendingRestoreTargetByVariantId.get(variantId)
  if (pendingMem && pendingMem.length > 0) return pendingMem

  const pendingStored = readPersistedLinks(PENDING_RESTORE_STORAGE_KEY, variantId)
  if (pendingStored && pendingStored.length > 0) {
    pendingRestoreTargetByVariantId.set(variantId, pendingStored)
    return pendingStored
  }

  const mem = rememberedVariantLinksByVariantId.get(variantId)
  if (mem && mem.length > 0) return mem

  const stored = readPersistedLinks(REMEMBERED_LINKS_STORAGE_KEY, variantId)
  if (stored && stored.length > 0) {
    rememberedVariantLinksByVariantId.set(variantId, stored)
    return stored
  }

  return []
}

export type VariantInventoryRestorePlan =
  | { kind: 'already_linked'; targetLinks: RememberedVariantInventoryLink[] }
  | {
      kind: 'restore_links'
      targetLinks: RememberedVariantInventoryLink[]
      linksToCreate: Array<{ inventory_item_id: string; required_quantity: number }>
      linksToUpdate: Array<{ inventory_item_id: string; required_quantity: number }>
    }
  | {
      kind: 'block'
      reason:
        | 'remembered_item_missing'
        | 'invalid_required_quantity'
        | 'unconfirmed_original_link'
    }

/**
 * P1-A: Strict inventory-tracking restore planner — NEVER guesses `required_quantity: 1`!
 * - Requires a complete confirmed target link set (from remembered/persisted history or already
 *   present on the variant).
 * - Diffs `targetLinks` against any partially existing `variant.inventory_items` so an interrupted
 *   multi-link restore retries ONLY missing/mismatched items until EVERY target ID & exact
 *   `required_quantity` (including decimals like `1.5`) is verified present!
 * - Without confirmed history (e.g., page reloaded with storage cleared while tracking was off),
 *   ALWAYS blocks auto-rebind (even if a single SKU-matching inventory item exists!) so original
 *   quantities like `2` or `1.5` can NEVER be silently downgraded to `1`.
 */
export function resolveVariantInventoryRestorePlan(params: {
  variant: Pick<Phase4ProductVariant, 'id' | 'sku' | 'inventory_items'>
  rememberedLinks: readonly RememberedVariantInventoryLink[]
  verifiedRememberedItemsById?: ReadonlyMap<string, AdminInventoryItem>
}): VariantInventoryRestorePlan {
  const currentNorm = normalizeVariantInventoryLinksStrict(params.variant.inventory_items)
  const currentLinks = currentNorm.ok ? currentNorm.links : []
  const targetLinks = params.rememberedLinks

  if (targetLinks.length === 0) {
    if (currentNorm.ok && currentLinks.length > 0) {
      return { kind: 'already_linked', targetLinks: currentLinks }
    }
    return { kind: 'block', reason: 'unconfirmed_original_link' }
  }

  for (const t of targetLinks) {
    if (!t.inventory_item_id || !isValidRequiredQuantity(t.required_quantity)) {
      return { kind: 'block', reason: 'invalid_required_quantity' }
    }
  }

  if (params.verifiedRememberedItemsById) {
    const allExist = targetLinks.every(l =>
      params.verifiedRememberedItemsById!.has(l.inventory_item_id)
    )
    if (!allExist) {
      return { kind: 'block', reason: 'remembered_item_missing' }
    }
  }

  const currentById = new Map(currentLinks.map(l => [l.inventory_item_id, l.required_quantity]))
  const linksToCreate: Array<{ inventory_item_id: string; required_quantity: number }> = []
  const linksToUpdate: Array<{ inventory_item_id: string; required_quantity: number }> = []

  for (const target of targetLinks) {
    const existingQty = currentById.get(target.inventory_item_id)
    if (existingQty === undefined) {
      linksToCreate.push({
        inventory_item_id: target.inventory_item_id,
        required_quantity: target.required_quantity,
      })
    } else if (Math.abs(existingQty - target.required_quantity) > 1e-9) {
      linksToUpdate.push({
        inventory_item_id: target.inventory_item_id,
        required_quantity: target.required_quantity,
      })
    }
  }

  if (linksToCreate.length === 0 && linksToUpdate.length === 0) {
    return { kind: 'already_linked', targetLinks: [...targetLinks] }
  }

  return {
    kind: 'restore_links',
    targetLinks: [...targetLinks],
    linksToCreate,
    linksToUpdate,
  }
}

export function resetInventoryWriteQueueForTests(): void {
  inFlightInventoryWriteTails.clear()
  inFlightInventoryWriteCounts.clear()
  latestConfirmedInventoryItems.clear()
  inventoryWriteListeners.clear()
  rememberedVariantLinksByVariantId.clear()
  pendingRestoreTargetByVariantId.clear()
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(REMEMBERED_LINKS_STORAGE_KEY)
      window.sessionStorage.removeItem(PENDING_RESTORE_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
}

// ============================================================================
// P1-D: Strict Count-Checked Pagination (Never Silently Truncate!)
// ============================================================================

export async function paginateAllByCount<T>(params: {
  fetchPage: (offset: number, limit: number) => Promise<{ items: T[]; count?: number }>
  getId: (item: T) => string | undefined
  pageSize?: number
  maxPages?: number
  resourceLabel: string
}): Promise<{ items: T[]; count: number }> {
  const pageSize = params.pageSize ?? 100
  const maxPages = params.maxPages ?? DEFAULT_MAX_PAGINATION_PAGES
  const collected: T[] = []
  const seen = new Set<string>()
  let offset = 0
  let totalCount: number | null = null

  for (let page = 0; page < maxPages; page++) {
    const res = await params.fetchPage(offset, pageSize)
    const batch = Array.isArray(res.items) ? res.items : []
    if (typeof res.count === 'number' && Number.isFinite(res.count)) {
      totalCount = res.count
    }

    let addedInPage = 0
    for (const item of batch) {
      const id = params.getId(item)
      if (id && !seen.has(id)) {
        seen.add(id)
        collected.push(item)
        addedInPage += 1
      }
    }

    if (totalCount !== null && collected.length >= totalCount) {
      return { items: collected, count: totalCount }
    }

    if (batch.length === 0) {
      if (totalCount !== null && collected.length < totalCount) {
        throw new AdminApiError(
          502,
          `${params.resourceLabel}分页提前中断（仅加载 ${collected.length} / 共 ${totalCount} 条），已锁定写入以防数据截断 / Incomplete ${params.resourceLabel} pagination (${collected.length}/${totalCount}); writes locked.`,
          'PAGINATION_INCOMPLETE'
        )
      }
      return { items: collected, count: collected.length }
    }

    if (addedInPage === 0) {
      throw new AdminApiError(
        502,
        `${params.resourceLabel}分页无进展（已加载 ${collected.length}${totalCount !== null ? ` / 共 ${totalCount}` : ''} 条），已锁定写入 / Stalled ${params.resourceLabel} pagination; writes locked.`,
        'PAGINATION_NO_PROGRESS'
      )
    }

    if (totalCount === null && batch.length < pageSize) {
      return { items: collected, count: collected.length }
    }

    offset += batch.length
  }

  if (totalCount !== null && collected.length < totalCount) {
    throw new AdminApiError(
      502,
      `${params.resourceLabel}超过分页上限（已加载 ${collected.length} / 共 ${totalCount} 条），已锁定写入以防静默截断 / ${params.resourceLabel} pagination hit safety cap (${collected.length}/${totalCount}); writes locked.`,
      'PAGINATION_CAP_EXCEEDED'
    )
  }

  return { items: collected, count: totalCount ?? collected.length }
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

export function isSalesChannelSelectable(
  channel: Pick<AdminSalesChannel, 'id' | 'is_disabled' | 'deleted_at'> | null | undefined
): boolean {
  return Boolean(channel?.id) && channel?.is_disabled !== true && !channel?.deleted_at
}

export function filterSelectableSalesChannels(
  salesChannels: readonly AdminSalesChannel[] | null | undefined
): AdminSalesChannel[] {
  if (!Array.isArray(salesChannels)) return []
  const seen = new Set<string>()
  const out: AdminSalesChannel[] = []
  for (const sc of salesChannels) {
    if (!isSalesChannelSelectable(sc)) continue
    if (seen.has(sc.id)) continue
    seen.add(sc.id)
    out.push(sc)
  }
  return out
}

export type SalesChannelMode =
  | { kind: 'empty'; selectableChannels: AdminSalesChannel[]; soleChannel: null }
  | {
      kind: 'single_locked'
      selectableChannels: [AdminSalesChannel]
      soleChannel: AdminSalesChannel
    }
  | { kind: 'multi_select'; selectableChannels: AdminSalesChannel[]; soleChannel: null }

export function resolveSalesChannelMode(
  salesChannels: readonly AdminSalesChannel[] | null | undefined
): SalesChannelMode {
  const selectable = filterSelectableSalesChannels(salesChannels)
  if (selectable.length === 0) {
    return { kind: 'empty', selectableChannels: [], soleChannel: null }
  }
  if (selectable.length === 1) {
    return {
      kind: 'single_locked',
      selectableChannels: [selectable[0]],
      soleChannel: selectable[0],
    }
  }
  return { kind: 'multi_select', selectableChannels: selectable, soleChannel: null }
}

/**
 * Selects the default sales channel(s) for product creation:
 * - Excludes disabled/soft-deleted channels first.
 * - When exactly 1 enabled channel exists, automatically selects that sole channel.
 * - When multiple enabled channels exist, selects the store's configured default channel
 *   only if enabled; never guesses an unrelated channel.
 * - When 0 enabled channels exist, returns [].
 */
export function resolveDefaultCreateSalesChannelIds(
  stores: readonly AdminStoreRecord[] | null | undefined,
  salesChannels: readonly AdminSalesChannel[] | null | undefined
): string[] {
  const channelMode = resolveSalesChannelMode(salesChannels)
  if (channelMode.kind === 'single_locked') {
    return [channelMode.soleChannel.id]
  }
  if (channelMode.kind === 'empty') {
    return []
  }
  const { defaultSalesChannelId } = resolveStoreDefaults(stores)
  if (!defaultSalesChannelId) return []
  const matched = channelMode.selectableChannels.find(sc => sc.id === defaultSalesChannelId)
  return matched ? [matched.id] : []
}

/**
 * Returns disabled or unavailable channels currently bound to an existing product
 * so the UI can display read-only migration notices without allowing new selection.
 */
export function resolveProductBoundDisabledSalesChannels(
  productSalesChannels: readonly AdminSalesChannel[] | null | undefined,
  selectableChannels: readonly AdminSalesChannel[] | null | undefined
): AdminSalesChannel[] {
  if (!Array.isArray(productSalesChannels) || productSalesChannels.length === 0) return []
  const selectableIds = new Set(filterSelectableSalesChannels(selectableChannels).map(sc => sc.id))
  const seen = new Set<string>()
  const out: AdminSalesChannel[] = []
  for (const sc of productSalesChannels) {
    if (!sc?.id || seen.has(sc.id)) continue
    if (!isSalesChannelSelectable(sc) || !selectableIds.has(sc.id)) {
      seen.add(sc.id)
      out.push(sc)
    }
  }
  return out
}

export type SalesChannelSubmitResolution =
  | { ok: true; includeInPayload: boolean; salesChannelIds: string[] }
  | { ok: false; reason: 'no_enabled_channels' | 'empty_selection' }

/**
 * Resolves the `sales_channels` write payload for product creation and basic updates:
 * - 0 enabled channels -> blocks saving (`no_enabled_channels`).
 * - 1 enabled channel -> always locks and submits `[soleChannel.id]` on create and edit.
 * - >1 enabled channels -> restores multi-select while requiring at least 1 enabled channel
 *   on create, on any channel modification, or when an existing product explicitly carries 0 enabled channels.
 */
export function resolveSalesChannelSubmitPayload(params: {
  mode: 'create' | 'edit'
  salesChannels: readonly AdminSalesChannel[] | null | undefined
  selectedSalesChannelIds: readonly string[]
  dirty: boolean
  hasExplicitProductChannels?: boolean
}): SalesChannelSubmitResolution {
  const channelMode = resolveSalesChannelMode(params.salesChannels)
  if (channelMode.kind === 'empty') {
    return { ok: false, reason: 'no_enabled_channels' }
  }
  if (channelMode.kind === 'single_locked') {
    return {
      ok: true,
      includeInPayload: true,
      salesChannelIds: [channelMode.soleChannel.id],
    }
  }

  const selectableIdSet = new Set(channelMode.selectableChannels.map(sc => sc.id))
  const uniqueSelected = Array.from(new Set(params.selectedSalesChannelIds.filter(Boolean)))
  const selectedEnabledIds = uniqueSelected.filter(id => selectableIdSet.has(id))

  if (params.mode === 'create') {
    if (selectedEnabledIds.length === 0) {
      return { ok: false, reason: 'empty_selection' }
    }
    return {
      ok: true,
      includeInPayload: true,
      salesChannelIds: selectedEnabledIds,
    }
  }

  const mustHaveEnabledChannel = params.dirty || Boolean(params.hasExplicitProductChannels)
  if (mustHaveEnabledChannel && selectedEnabledIds.length === 0) {
    return { ok: false, reason: 'empty_selection' }
  }

  if (!params.dirty) {
    return {
      ok: true,
      includeInPayload: false,
      salesChannelIds: uniqueSelected,
    }
  }

  return {
    ok: true,
    includeInPayload: true,
    salesChannelIds: uniqueSelected,
  }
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

type MediaSnapshot = Pick<AdminProductSummary, 'metadata' | 'thumbnail' | 'images'>

function galleryOf(product: MediaSnapshot) {
  const legacy = product.metadata?.legacy as Record<string, unknown> | undefined
  return Array.isArray(legacy?.gallery_images) ? legacy.gallery_images : []
}

export function productImagesWithSizes(product: MediaSnapshot) {
  const gallery = new Map(galleryOf(product).filter(item => item?.type !== 'video').map(item => [item?.url, item]))
  const main = storedMediaSize(product.metadata?.image_width, product.metadata?.image_height)
  return (product.images ?? []).filter(img => img?.url).map(img => {
    const old = gallery.get(img.url)
    const saved = storedMediaSize(old?.width, old?.height)
    const size = product.thumbnail === img.url && main.width ? main
      : saved.width ? saved : storedMediaSize(img.width, img.height)
    return { ...img, ...size }
  })
}

export function removeProductImage(images: AdminProductImage[], thumbnail: string, index: number) {
  const remaining = images.filter((_, i) => i !== index)
  return {
    images: remaining,
    thumbnail: remaining.some(image => image.url === thumbnail) ? thumbnail : remaining[0]?.url ?? '',
  }
}

// Only send image fields. The server merges legacy under its lock. Replaying an
// imported video URL here would subject it to validation for new video writes.
export function buildProductImageUpdate(product: MediaSnapshot, thumbnail: string, images: AdminProductImage[]) {
  const payload = buildNativeMediaPayload(product, thumbnail, images)
  const { image_width, image_height, legacy } = payload.metadata
  const { gallery_images } = legacy as Record<string, unknown>
  return { ...payload, metadata: { image_width, image_height, legacy: { gallery_images } } }
}

export function buildNativeMediaPayload(
  product: MediaSnapshot,
  thumbnail: string,
  images: AdminProductImage[],
  videos: { cover?: AdminProductImage; detail?: AdminProductImage } = {}
) {
  const gallery = galleryOf(product)
  const previous = new Map(gallery.filter(item => item?.type !== 'video').map(item => [item?.url, item]))
  const saved = new Map(productImagesWithSizes(product).map(img => [img.url, img]))
  const entries = images.map(img => {
    const old = saved.get(img.url)
    const size = storedMediaSize(img.width, img.height)
    return { ...previous.get(img.url), type: 'image', url: img.url,
      ...(size.width ? size : storedMediaSize(old?.width, old?.height)) }
  })
  const url = thumbnail.trim() || null
  const main = entries.find(item => item.url === url)
  const size = main ? storedMediaSize(main.width, main.height)
    : url && url === product.thumbnail ? storedMediaSize(product.metadata?.image_width, product.metadata?.image_height)
    : storedMediaSize(null, null)
  const topLevel: Record<string, unknown> = { image_width: size.width, image_height: size.height }
  const legacy: Record<string, unknown> = {
    gallery_images: [...gallery.filter(item => !item?.url || item.type === 'video'), ...entries],
  }
  if (videos.cover) {
    const { url, width, height } = videos.cover
    const pair = storedMediaSize(url.trim() ? width : null, height)
    Object.assign(topLevel, { catalog_cover_video: url.trim(),
      catalog_cover_video_width: pair.width, catalog_cover_video_height: pair.height })
  }
  if (videos.detail) {
    const { url, width, height } = videos.detail
    const pair = storedMediaSize(url.trim() ? width : null, height)
    Object.assign(legacy, { video: url.trim(), video_width: pair.width, video_height: pair.height })
    if (product.metadata?.video || product.metadata?.video_width != null || product.metadata?.video_height != null) {
      Object.assign(topLevel, { video: '', video_width: null, video_height: null })
    }
  }
  return {
    thumbnail: url,
    images: images.map(img => {
      const id = saved.get(img.url)?.id ?? img.id
      return id ? { id, url: img.url } : { url: img.url }
    }),
    metadata: editableProductMetadata(mergeProductMetadataSafely(product.metadata, { topLevel, legacy })),
  }
}

// The server restores live campaign fields under the same lock as payment settlement.
function editableProductMetadata(metadata: Record<string, unknown>) {
  if (!metadata.legacy || typeof metadata.legacy !== 'object') return metadata
  const { seckill, sale_price_list_id, ...legacy } = metadata.legacy as Record<string, unknown>
  return { ...metadata, legacy }
}

export interface OptionValuesBatchDiff {
  add: Array<{ value: string }>
  remove: string[]
  hasChanges: boolean
}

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

export function buildLosslessVariantUpdatePayload(
  variant: Pick<Phase4ProductVariant, 'prices' | 'metadata' | 'manage_inventory' | 'inventory_quantity'>,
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

  if (variant.metadata?.source_stock_status === 'outofstock' &&
      (patch.allow_backorder || ((patch.manage_inventory ?? variant.manage_inventory) &&
        (variant.inventory_quantity ?? 0) > 0))) {
    payload.metadata = { source_stock_status: '' }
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
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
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
    params: { limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ sales_channels: AdminSalesChannel[]; count?: number }> {
    return phase4Request(
      `/api/admin/sales-channels${qs({
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },

  getSalesChannel(
    id: string,
    signal?: AbortSignal
  ): Promise<{ sales_channel?: AdminSalesChannel }> {
    return phase4Request(`/api/admin/sales-channels/${encodeURIComponent(id)}`, { signal })
  },

  // P1-C: Full pagination across all sales channels + direct lookup fallback for store's
  // `default_sales_channel_id` so a default channel at position #101+ is NEVER missed!
  async listAllSalesChannelsWithDefault(
    defaultSalesChannelId: string | null,
    signal?: AbortSignal,
    pageSize = 100,
    maxPages = DEFAULT_MAX_PAGINATION_PAGES
  ): Promise<{ sales_channels: AdminSalesChannel[]; count: number }> {
    const paged = await paginateAllByCount<AdminSalesChannel>({
      fetchPage: async (offset, limit) => {
        const res = await this.listSalesChannels({ limit, offset }, signal)
        return { items: res.sales_channels || [], count: res.count }
      },
      getId: sc => sc?.id,
      pageSize,
      maxPages,
      resourceLabel: '销售渠道 / sales channels',
    })

    const channels = [...paged.items]
    if (defaultSalesChannelId && !channels.some(sc => sc.id === defaultSalesChannelId)) {
      const direct = await this.getSalesChannel(defaultSalesChannelId, signal)
      if (!direct?.sales_channel?.id) {
        throw new AdminApiError(
          502,
          '无法获取店铺默认销售渠道，请点击重试 / Unable to load the store default sales channel. Please retry.',
          'DEFAULT_SALES_CHANNEL_UNRESOLVED'
        )
      }
      channels.unshift(direct.sales_channel)
    }

    const selectableChannels = filterSelectableSalesChannels(channels)
    return { sales_channels: selectableChannels, count: selectableChannels.length }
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
    pageSize = 100,
    maxPages = DEFAULT_MAX_PAGINATION_PAGES
  ): Promise<{ stock_locations: AdminStockLocation[]; count: number }> {
    const paged = await paginateAllByCount<AdminStockLocation>({
      fetchPage: async (offset, limit) => {
        const res = await this.listStockLocations({ limit, offset }, signal)
        return { items: res.stock_locations || [], count: res.count }
      },
      getId: loc => loc?.id,
      pageSize,
      maxPages,
      resourceLabel: '仓库 / stock locations',
    })
    return { stock_locations: paged.items, count: paged.count }
  },

  // P0-1: Product Detail with modifier-only fields (* / +) + strict 6-field integrity check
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

  // P1-D: Full count-checked pagination — NEVER silently truncates at 50 pages or on empty page!
  async listAllProductVariantsWithInventory(
    productId: string,
    signal?: AbortSignal,
    pageSize = 100,
    maxPages = DEFAULT_MAX_PAGINATION_PAGES
  ): Promise<{ variants: Phase4ProductVariant[]; count: number }> {
    const paged = await paginateAllByCount<Phase4ProductVariant>({
      fetchPage: async (offset, limit) => {
        const res = await this.listProductVariantsWithInventory(
          productId,
          { limit, offset },
          signal
        )
        return { items: res.variants || [], count: res.count }
      },
      getId: v => v?.id,
      pageSize,
      maxPages,
      resourceLabel: '商品变体 / product variants',
    })
    return { variants: paged.items, count: paged.count }
  },

  // P1-1 + P1-A: Real `GET /admin/inventory-items` authoritative reader (refreshes cache!)
  async listInventoryItems(
    params: { id?: string[]; sku?: string[]; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ inventory_items: AdminInventoryItem[]; count?: number }> {
    const res = await phase4Request<{ inventory_items: AdminInventoryItem[]; count?: number }>(
      `/api/admin/inventory-items${qs({
        'id[]': params.id,
        'sku[]': params.sku,
        limit: params.limit ?? 100,
        offset: params.offset ?? 0,
        fields: '*location_levels',
      })}`,
      { signal }
    )
    if (Array.isArray(res.inventory_items)) {
      syncConfirmedInventoryItemsFromAuthoritativeGet(res.inventory_items)
    }
    return res
  },

  async listInventoryItemsByIds(
    ids: readonly string[],
    signal?: AbortSignal,
    chunkSize = 50,
    maxPagesPerChunk = DEFAULT_MAX_PAGINATION_PAGES
  ): Promise<Map<string, AdminInventoryItem>> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)))
    const map = new Map<string, AdminInventoryItem>()
    if (uniqueIds.length === 0) return map

    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize)
      const paged = await paginateAllByCount<AdminInventoryItem>({
        fetchPage: async (offset, limit) => {
          const res = await this.listInventoryItems({ id: chunk, limit, offset }, signal)
          return { items: res.inventory_items || [], count: res.count }
        },
        getId: it => it?.id,
        pageSize: chunkSize,
        maxPages: maxPagesPerChunk,
        resourceLabel: '库存项 / inventory items',
      })
      for (const item of paged.items) {
        if (item?.id) map.set(item.id, item)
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
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}/inventory-items${qs({
        fields: '*inventory_items',
      })}`,
      { method: 'POST', body: body as Record<string, unknown> }
    )
  },

  updateVariantInventoryItem(
    productId: string,
    variantId: string,
    inventoryItemId: string,
    body: { required_quantity: number }
  ): Promise<{ variant?: Phase4ProductVariant }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}/inventory-items/${encodeURIComponent(inventoryItemId)}${qs({
        fields: '*inventory_items',
      })}`,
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

  // Item 909: Store-wide option value suggestions & atomic option-variant sync
  listProductOptionSuggestions(
    title: string,
    signal?: AbortSignal
  ): Promise<ProductOptionSuggestionsResponse> {
    return phase4Request(
      `/api/admin/products/option-suggestions${qs({ title: title.trim() })}`,
      { signal }
    )
  },

  syncProductOption(
    productId: string,
    optionId: string,
    body: ProductOptionSyncRequest
  ): Promise<
    Omit<ProductOptionSyncResponse, 'product'> & { product?: Phase4ProductDetail }
  > {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/options/${encodeURIComponent(optionId)}/sync`,
      { method: 'POST', body: body as unknown as Record<string, unknown> }
    )
  },

  // Item 927: Store-wide option governance & standard library
  getOptionGovernance(signal?: AbortSignal): Promise<ProductOptionGovernanceResponse> {
    return phase4Request('/api/admin/products/option-governance', { signal })
  },

  listOptionGovernanceProducts(
    params: { title: string; value: string; limit?: number },
    signal?: AbortSignal
  ): Promise<ProductOptionGovernanceProductsResponse> {
    return phase4Request(
      `/api/admin/products/option-governance/products${qs({
        title: params.title.trim(),
        value: params.value.trim(),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
      })}`,
      { signal }
    )
  },

  saveOptionLibrary(
    body: ProductOptionLibrarySaveRequest
  ): Promise<ProductOptionLibrarySaveResponse> {
    return phase4Request('/api/admin/products/option-governance/library', {
      method: 'PUT',
      body: body as unknown as Record<string, unknown>,
    })
  },

  previewOptionMerge(
    body: ProductOptionMergePreviewRequest
  ): Promise<ProductOptionMergePreviewResponse> {
    return phase4Request('/api/admin/products/option-governance/merge/preview', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },

  applyOptionMerge(
    body: ProductOptionMergeApplyRequest
  ): Promise<ProductOptionMergeApplyResponse> {
    return phase4Request('/api/admin/products/option-governance/merge/apply', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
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
    stockedQuantity: number,
    linked?: { productId: string; variant: Phase4ProductVariant }
  ): Promise<{ inventory_item?: AdminInventoryItem; mode: 'create' | 'update'; stockFlagPending?: boolean }> {
    return enqueueInventoryLevelWrite(inventoryItem.id, locationId, async () => {
      const latestItem = latestConfirmedInventoryItems.get(inventoryItem.id)
      const effectiveItem =
        latestItem && Array.isArray(latestItem.location_levels) ? latestItem : inventoryItem
      const mutation = resolveInventoryLevelMutation(effectiveItem, locationId, stockedQuantity)
      const res = mutation.mode === 'update'
        ? await this.updateInventoryLocationLevel(mutation.inventoryItemId, mutation.locationId, mutation.body)
        : await this.createInventoryLocationLevel(mutation.inventoryItemId, mutation.body)
      const level = res.inventory_item?.location_levels?.find(l => l.location_id === locationId)
      if (stockedQuantity > 0 && (level?.available_quantity ?? stockedQuantity) > 0 &&
          linked?.variant.manage_inventory && linked.variant.metadata?.source_stock_status === 'outofstock') {
        try {
          await this.updateProductVariant(linked.productId, linked.variant.id, { metadata: { source_stock_status: '' } })
        } catch {
          // The inventory write already succeeded. Keep the confirmed level in the queue cache.
          return { ...res, mode: mutation.mode, stockFlagPending: true }
        }
      }
      return { ...res, mode: mutation.mode }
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
