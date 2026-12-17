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

export const PHASE4_PRODUCT_DETAIL_FIELDS =
  '*categories,*tags,*images,*sales_channels,*options,*options.values,*variants,*variants.prices,variants.prices.price_rules.value,variants.prices.price_rules.attribute,*variants.options,+metadata'

export const PHASE4_PRODUCT_LIST_FIELDS =
  'id,title,subtitle,handle,status,thumbnail,*categories,*tags,*sales_channels,*variants,*variants.prices,+metadata,created_at,updated_at'

export const PHASE4_VARIANT_INVENTORY_FIELDS =
  'id,title,sku,manage_inventory,allow_backorder,variant_rank,*options,*prices,prices.price_rules.value,prices.price_rules.attribute,inventory_items.*,inventory_items.inventory.id,inventory_items.inventory.sku,inventory_items.inventory.title,*inventory_items.inventory.location_levels,+inventory_quantity'

export const MAX_INVENTORY_QUANTITY = 999_999_999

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
 * P0-5 protection: Medusa 2.23.2 variant & option write endpoints return stripped product
 * projections that omit `categories`, `tags`, `sales_channels`, `images`, or `metadata`.
 * Merging through this helper ensures relations already loaded on `current` are NEVER wiped.
 */
export function mergePartialProductPreservingRelations(
  current: Phase4ProductDetail | null,
  incoming: Partial<Phase4ProductDetail> | null | undefined,
  mode: 'variants_and_options_only' | 'full_preserving_undefined' = 'variants_and_options_only'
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
    categories: incoming.categories !== undefined ? incoming.categories : current.categories,
    tags: incoming.tags !== undefined ? incoming.tags : current.tags,
    sales_channels:
      incoming.sales_channels !== undefined ? incoming.sales_channels : current.sales_channels,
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
  const desiredClean = Array.from(
    new Set(desiredValues.map(v => v.trim()).filter(Boolean))
  )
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
 * Builds a strict Medusa 2.23.2 `UpdateProductVariant` payload while enforcing P0-1:
 * - Omitting `newBaseUsdAmount` omits `prices` completely so all existing prices stay untouched.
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
    manage_inventory: boolean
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
    manage_inventory: Boolean(patch.manage_inventory),
    allow_backorder: Boolean(patch.allow_backorder),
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
  params: Record<string, string | number | boolean | undefined | null>
): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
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
    signal?: AbortSignal
  ): Promise<{ stock_locations: AdminStockLocation[]; count?: number }> {
    return phase4Request(`/api/admin/stock-locations${qs({ limit: 100 })}`, { signal })
  },

  // Product Detail with *sales_channels, *options, *options.values, *variants.options
  async getProductDetail(id: string, signal?: AbortSignal): Promise<Phase4ProductDetail> {
    const res = await phase4Request<{ product?: Phase4ProductDetail }>(
      `/api/admin/products/${encodeURIComponent(id)}${qs({
        fields: PHASE4_PRODUCT_DETAIL_FIELDS,
      })}`,
      { signal }
    )
    if (!res?.product || res.product.id !== id) {
      throw new AdminApiError(502, 'Product detail response mismatch', 'INVALID_PRODUCT_RESPONSE')
    }
    return res.product
  },

  // Product Variants with linked Inventory Items & Location Levels
  listProductVariantsWithInventory(
    productId: string,
    signal?: AbortSignal
  ): Promise<{ variants: Phase4ProductVariant[]; count?: number }> {
    return phase4Request(
      `/api/admin/products/${encodeURIComponent(productId)}/variants${qs({
        limit: 100,
        fields: PHASE4_VARIANT_INVENTORY_FIELDS,
      })}`,
      { signal }
    )
  },

  // Product Options (Medusa 2.23.2 real routes: POST /products/:id/options/batch & POST /product-options/:id)
  batchProductOptions(
    productId: string,
    body: {
      add?: Array<string | { title: string; values: string[] } | { id: string; value_ids: string[] }>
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
    const mutation = resolveInventoryLevelMutation(inventoryItem, locationId, stockedQuantity)
    if (mutation.mode === 'update') {
      const res = await this.updateInventoryLocationLevel(
        mutation.inventoryItemId,
        mutation.locationId,
        mutation.body
      )
      return { ...res, mode: 'update' }
    }
    const res = await this.createInventoryLocationLevel(mutation.inventoryItemId, mutation.body)
    return { ...res, mode: 'create' }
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
