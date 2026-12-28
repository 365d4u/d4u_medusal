import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

const ADMIN_ROOT = path.resolve(import.meta.dirname, '../..')

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.status < 500) return
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * Mirrors real Medusa `@medusajs/framework` `FieldParser.shouldReplaceDefaults`:
 * If `fields=` contains ANY bare token without a `+`, `-`, ` `, `*` prefix or `.*` suffix,
 * Medusa replaces ALL default scalar fields (`title`, `subtitle`, `handle`, `status`,
 * `description`, `thumbnail`) and returns ONLY `id` + the requested tokens!
 * Also omits `categories` unless `*categories` is explicitly requested (matching Medusa 2.23.2).
 */
function applyMedusaProductFieldParser(
  prod: Record<string, unknown>,
  fieldsParam: string | null
): Record<string, unknown> {
  if (!fieldsParam || !fieldsParam.trim()) {
    const def = { ...prod }
    delete def.categories
    return def
  }
  const tokens = fieldsParam
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)

  const shouldReplaceDefaults =
    tokens.length === 0 ||
    tokens.some(
      t => !(t.startsWith('+') || t.startsWith('-') || t.startsWith('*') || t.endsWith('.*'))
    )

  const requestedRoots = new Set(
    tokens.map(t => t.replace(/^[+*-]+/, '').replace(/\.\*$/, '').split('.')[0])
  )

  if (shouldReplaceDefaults) {
    // Reproduces the exact P0-1 Medusa 2.23.2 FieldParser bug when bare fields are sent!
    const stripped: Record<string, unknown> = { id: prod.id }
    for (const root of requestedRoots) {
      if (root in prod) stripped[root] = prod[root]
    }
    return stripped
  }

  const out: Record<string, unknown> = { ...prod }
  if (!requestedRoots.has('categories')) {
    delete out.categories
  }
  return out
}

function createPhase4MockMedusa() {
  const state = {
    savedAttributes: new Map<string, Record<string, unknown>>(),
    failNextVariantsInventory503: false,
    failNextInventoryItemsGet503: false,
    failNextVariantInventoryLinkForItemId: null as string | null,
    corruptNextProductDetailForId: null as string | null,
    omitNextProductDetailKey: null as { id: string; key: 'subtitle' | 'description' | 'thumbnail' } | null,
    stallVariantsPaginationForId: null as string | null,
    delayNextStoresGet: false,
    releaseDelayedStoresGet: null as (() => void) | null,
    failNextStoresGet503: false,
    storesOverride: null as Array<{
      id: string
      name: string
      default_sales_channel_id?: string | null
      default_location_id?: string | null
    }> | null,
    salesChannelsOverride: null as Array<{
      id: string
      name: string
      is_disabled?: boolean
      deleted_at?: string | null
    }> | null,
    delayNextInventoryPostKey: null as string | null,
    returnStaleSnapshotForDelayedInventoryPost: false,
    releaseDelayedInventoryPost: null as (() => void) | null,
    capturedProductGetFields: [] as Array<{ id: string; fields: string | null }>,
    capturedProductCreates: [] as Array<Record<string, unknown>>,
    capturedProductUpdates: [] as Array<{
      id: string
      fields: string | null
      body: Record<string, unknown>
    }>,
    capturedOptionBatches: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedOptionRenames: [] as Array<{ optionId: string; body: Record<string, unknown> }>,
    capturedVariantCreates: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedVariantUpdates: [] as Array<{
      productId: string
      variantId: string
      body: Record<string, unknown>
    }>,
    capturedVariantDeletes: [] as Array<{ productId: string; variantId: string }>,
    capturedVariantInventoryLinks: [] as Array<{
      productId: string
      variantId: string
      fields: string | null
      body: Record<string, unknown>
    }>,
    capturedVariantInventoryLinkUpdates: [] as Array<{
      productId: string
      variantId: string
      inventoryItemId: string
      fields: string | null
      body: Record<string, unknown>
    }>,
    capturedInventoryItemsGets: [] as Array<{ ids: string[]; skus: string[] }>,
    capturedInventoryLevelCreates: [] as Array<{
      inventoryItemId: string
      body: Record<string, unknown>
    }>,
    capturedInventoryLevelUpdates: [] as Array<{
      inventoryItemId: string
      locationId: string
      body: Record<string, unknown>
    }>,
    capturedTagCreates: [] as Array<Record<string, unknown>>,
    capturedTagDeletes: [] as string[],
    forbiddenHits: [] as Array<{ method: string; path: string }>,
  }

  let seq = 100

  const stores = [
    {
      id: 'store_365d',
      name: '365D4U Jewelry',
      default_sales_channel_id: 'sc_365d_storefront',
      default_location_id: 'sloc_365d_wh',
    },
  ]

  // P1-C: 101 sales channels so default channel `sc_365d_storefront` lives on page 2 (index 100 / #101)!
  const salesChannels = [
    { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: false },
    ...Array.from({ length: 99 }, (_, i) => ({
      id: `sc_filler_${String(i + 1).padStart(3, '0')}`,
      name: `Regional Channel ${i + 1}`,
      is_disabled: false,
    })),
    { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
  ]

  const stockLocations = [
    { id: 'sloc_secondary', name: 'Secondary Depot' },
    { id: 'sloc_365d_wh', name: '365D4U Warehouse' },
  ]

  const categories = [
    {
      id: 'pcat_chains',
      name: 'Chains',
      handle: 'chains',
      is_active: true,
      is_internal: false,
      rank: 0,
      parent_category_id: null,
      products: [{ id: 'prod_tennis' }],
    },
    {
      id: 'pcat_bracelets',
      name: 'Bracelets',
      handle: 'bracelets',
      is_active: true,
      is_internal: false,
      rank: 1,
      parent_category_id: null,
      products: [],
    },
    {
      id: 'pcat_rings',
      name: 'Rings',
      handle: 'rings',
      is_active: true,
      is_internal: false,
      rank: 2,
      parent_category_id: null,
      products: [],
    },
  ]

  const tags: Array<{ id: string; value: string }> = [
    { id: 'ptag_best', value: 'best-seller' },
  ]

  const inventoryItems: Record<
    string,
    {
      id: string
      sku: string
      title: string
      location_levels: Array<{
        id: string
        inventory_item_id: string
        location_id: string
        stocked_quantity: number
        reserved_quantity: number
        available_quantity: number
      }>
    }
  > = {
    iitem_tennis_18: {
      id: 'iitem_tennis_18',
      sku: 'TENNIS-18',
      title: '18 inch',
      location_levels: [
        {
          id: 'ilev_wh_1',
          inventory_item_id: 'iitem_tennis_18',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 12,
          reserved_quantity: 2,
          available_quantity: 10,
        },
      ],
    },
    iitem_r2_loc: {
      id: 'iitem_r2_loc',
      sku: 'R2-LOC-SKU',
      title: 'Cross Location Test',
      location_levels: [
        {
          id: 'ilev_r2_a',
          inventory_item_id: 'iitem_r2_loc',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 12,
          reserved_quantity: 0,
          available_quantity: 12,
        },
      ],
    },
    iitem_r2_nosku: {
      id: 'iitem_r2_nosku',
      sku: '',
      title: 'No SKU 33',
      location_levels: [
        {
          id: 'ilev_r2_nosku',
          inventory_item_id: 'iitem_r2_nosku',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 33,
          reserved_quantity: 0,
          available_quantity: 33,
        },
      ],
    },
    iitem_r2_shared_other: {
      id: 'iitem_r2_shared_other',
      sku: 'OTHER-COMPONENT-SKU',
      title: 'Shared Component 25',
      location_levels: [
        {
          id: 'ilev_r2_shared',
          inventory_item_id: 'iitem_r2_shared_other',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 25,
          reserved_quantity: 0,
          available_quantity: 25,
        },
      ],
    },
    iitem_r2_decimal: {
      id: 'iitem_r2_decimal',
      sku: 'DEC-15',
      title: 'Decimal 1.5 Qty Item',
      location_levels: [
        {
          id: 'ilev_r2_dec',
          inventory_item_id: 'iitem_r2_decimal',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 20,
          reserved_quantity: 0,
          available_quantity: 20,
        },
      ],
    },
    iitem_r2_multi_a: {
      id: 'iitem_r2_multi_a',
      sku: 'KIT-PART-A',
      title: 'Kit Part A',
      location_levels: [
        {
          id: 'ilev_r2_ma',
          inventory_item_id: 'iitem_r2_multi_a',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 40,
          reserved_quantity: 0,
          available_quantity: 40,
        },
      ],
    },
    iitem_r2_multi_b: {
      id: 'iitem_r2_multi_b',
      sku: 'KIT-PART-B',
      title: 'Kit Part B',
      location_levels: [
        {
          id: 'ilev_r2_mb',
          inventory_item_id: 'iitem_r2_multi_b',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 60,
          reserved_quantity: 0,
          available_quantity: 60,
        },
      ],
    },
  }

  // Build 101 variants for P1-5 full pagination test
  const bulk101Variants: Array<Record<string, unknown>> = []
  for (let i = 1; i <= 101; i++) {
    const vid = `var_bulk_${String(i).padStart(3, '0')}`
    const iid = `iitem_bulk_${String(i).padStart(3, '0')}`
    inventoryItems[iid] = {
      id: iid,
      sku: `BULK-${i}`,
      title: `Size ${i}`,
      location_levels: [
        {
          id: `ilev_bulk_${i}`,
          inventory_item_id: iid,
          location_id: 'sloc_365d_wh',
          stocked_quantity: i,
          reserved_quantity: 0,
          available_quantity: i,
        },
      ],
    }
    bulk101Variants.push({
      id: vid,
      title: `Size ${i}`,
      sku: `BULK-${i}`,
      manage_inventory: true,
      allow_backorder: false,
      options: [
        {
          id: `optval_bulk_${i}`,
          value: `Size ${i}`,
          option_id: 'opt_bulk_size',
          option: { id: 'opt_bulk_size', title: 'Size' },
        },
      ],
      prices: [{ id: `pr_bulk_${i}`, currency_code: 'usd', amount: 100 + i }],
      inventory_items: [{ variant_id: vid, inventory_item_id: iid, required_quantity: 1 }],
    })
  }

  const products: Array<Record<string, unknown>> = [
    {
      id: 'prod_tennis',
      title: 'Moissanite Tennis Chain',
      subtitle: 'S925 D-Color VVS1',
      handle: 'moissanite-tennis-chain',
      status: 'published',
      description: 'Ready-to-ship moissanite tennis chain.',
      thumbnail: 'https://img.3654u.top/tennis-cover.png',
      images: [{ id: 'img_tennis_1', url: 'https://img.3654u.top/tennis-cover.png' }],
      categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
      tags: [{ id: 'ptag_best', value: 'best-seller' }],
      sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront' }],
      options: [
        {
          id: 'opt_len',
          title: 'Length',
          is_exclusive: true,
          values: [
            { id: 'optval_18', value: '18 inch' },
            { id: 'optval_20', value: '20 inch' },
          ],
        },
        {
          id: 'opt_shared_color',
          title: 'Global Tone',
          is_exclusive: false,
          values: [{ id: 'optval_gold', value: 'Gold' }],
        },
      ],
      variants: [
        {
          id: 'var_tennis_18',
          title: '18 inch',
          sku: 'TENNIS-18',
          manage_inventory: true,
          allow_backorder: false,
          options: [
            {
              id: 'optval_18',
              value: '18 inch',
              option_id: 'opt_len',
              option: { id: 'opt_len', title: 'Length' },
            },
            {
              id: 'optval_gold',
              value: 'Gold',
              option_id: 'opt_shared_color',
              option: { id: 'opt_shared_color', title: 'Global Tone' },
            },
          ],
          prices: [
            { id: 'pr_usd_base', currency_code: 'usd', amount: 280 },
            { id: 'pr_eur_base', currency_code: 'eur', amount: 260 },
            {
              id: 'pr_usd_reg',
              currency_code: 'usd',
              amount: 270,
              rules: { region_id: 'reg_us' },
            },
          ],
          inventory_items: [
            {
              id: 'pv_inv_1',
              variant_id: 'var_tennis_18',
              inventory_item_id: 'iitem_tennis_18',
              required_quantity: 1,
            },
          ],
        },
      ],
      metadata: { is_ready_to_ship: true },
    },
    {
      // P0-2: Second product sharing `iitem_tennis_18`!
      id: 'prod_tennis_twin',
      title: 'Tennis Chain Gift Bundle',
      subtitle: 'Shares TENNIS-18 stock',
      handle: 'tennis-chain-gift-bundle',
      status: 'published',
      description: 'Gift bundle sharing inventory item iitem_tennis_18.',
      thumbnail: null,
      images: [],
      categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
      tags: [],
      sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront' }],
      options: [
        {
          id: 'opt_twin_style',
          title: 'Bundle',
          is_exclusive: true,
          values: [{ id: 'optval_twin_std', value: 'Standard' }],
        },
      ],
      variants: [
        {
          id: 'var_twin_18',
          title: 'Bundle 18 inch',
          sku: 'TENNIS-18-BUNDLE',
          manage_inventory: true,
          allow_backorder: false,
          options: [
            {
              id: 'optval_twin_std',
              value: 'Standard',
              option_id: 'opt_twin_style',
              option: { id: 'opt_twin_style', title: 'Bundle' },
            },
          ],
          prices: [{ id: 'pr_twin_usd', currency_code: 'usd', amount: 320 }],
          inventory_items: [
            {
              id: 'pv_inv_twin',
              variant_id: 'var_twin_18',
              inventory_item_id: 'iitem_tennis_18',
              required_quantity: 1,
            },
          ],
        },
      ],
      metadata: {},
    },
    {
      // P1-5: 101-variant product to verify full pagination
      id: 'prod_many_variants',
      title: '101-Variant Ring Collection',
      subtitle: 'Pagination test product',
      handle: '101-variant-ring-collection',
      status: 'published',
      description: 'Product with 101 variants.',
      thumbnail: null,
      images: [],
      categories: [],
      tags: [],
      sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront' }],
      options: [
        {
          id: 'opt_bulk_size',
          title: 'Size',
          is_exclusive: true,
          values: bulk101Variants.map((_, idx) => ({
            id: `optval_bulk_${idx + 1}`,
            value: `Size ${idx + 1}`,
          })),
        },
      ],
      variants: bulk101Variants,
      metadata: {},
    },
    {
      // P1-A + P1-B: Cross-location race, no-SKU 33 units, cross-SKU qty=2 25 units, unrecoverable no-SKU
      id: 'prod_r2_edge',
      title: 'R2 Edge Case Product',
      subtitle: null,
      handle: 'r2-edge-case-product',
      status: 'published',
      description: null,
      thumbnail: null,
      images: [],
      categories: [],
      tags: [],
      sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront' }],
      options: [
        {
          id: 'opt_r2_kind',
          title: 'Kind',
          is_exclusive: true,
          values: [
            { id: 'ov_r2_1', value: 'LocRace' },
            { id: 'ov_r2_2', value: 'NoSku' },
            { id: 'ov_r2_3', value: 'CrossSku' },
            { id: 'ov_r2_4', value: 'UnrecNoSku' },
            { id: 'ov_r2_5', value: 'DecimalQty' },
            { id: 'ov_r2_6', value: 'MultiLink' },
            { id: 'ov_r2_7', value: 'UnrecSameSku' },
          ],
        },
      ],
      variants: [
        {
          id: 'var_r2_cross_loc',
          title: 'LocRace Variant',
          sku: 'R2-LOC-SKU',
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'ov_r2_1', value: 'LocRace', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_1', currency_code: 'usd', amount: 120 }],
          inventory_items: [{ variant_id: 'var_r2_cross_loc', inventory_item_id: 'iitem_r2_loc', required_quantity: 1 }],
        },
        {
          id: 'var_r2_nosku',
          title: 'No SKU Variant',
          sku: null,
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'ov_r2_2', value: 'NoSku', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_2', currency_code: 'usd', amount: 150 }],
          inventory_items: [{ variant_id: 'var_r2_nosku', inventory_item_id: 'iitem_r2_nosku', required_quantity: 1 }],
        },
        {
          id: 'var_r2_cross_sku',
          title: 'Cross SKU Bundle',
          sku: 'BUNDLE-CROSS',
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'ov_r2_3', value: 'CrossSku', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_3', currency_code: 'usd', amount: 220 }],
          inventory_items: [{ variant_id: 'var_r2_cross_sku', inventory_item_id: 'iitem_r2_shared_other', required_quantity: 2 }],
        },
        {
          id: 'var_r2_unrec_nosku',
          title: 'Pre-Disabled No SKU',
          sku: null,
          manage_inventory: false,
          allow_backorder: false,
          options: [{ id: 'ov_r2_4', value: 'UnrecNoSku', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_4', currency_code: 'usd', amount: 90 }],
          inventory_items: [],
        },
        {
          id: 'var_r2_decimal',
          title: 'Decimal 1.5 Variant',
          sku: 'DEC-15',
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'ov_r2_5', value: 'DecimalQty', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_5', currency_code: 'usd', amount: 180 }],
          inventory_items: [{ variant_id: 'var_r2_decimal', inventory_item_id: 'iitem_r2_decimal', required_quantity: 1.5 }],
        },
        {
          id: 'var_r2_multi_link',
          title: 'Multi-Link Kit Variant',
          sku: 'KIT-MULTI',
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'ov_r2_6', value: 'MultiLink', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_6', currency_code: 'usd', amount: 260 }],
          inventory_items: [
            { variant_id: 'var_r2_multi_link', inventory_item_id: 'iitem_r2_multi_a', required_quantity: 2 },
            { variant_id: 'var_r2_multi_link', inventory_item_id: 'iitem_r2_multi_b', required_quantity: 3 },
          ],
        },
        {
          id: 'var_r2_unrec_same_sku',
          title: 'Pre-Disabled Same SKU',
          sku: 'TENNIS-18',
          manage_inventory: false,
          allow_backorder: false,
          options: [{ id: 'ov_r2_7', value: 'UnrecSameSku', option_id: 'opt_r2_kind', option: { id: 'opt_r2_kind', title: 'Kind' } }],
          prices: [{ id: 'pr_r2_7', currency_code: 'usd', amount: 110 }],
          inventory_items: [],
        },
      ],
      metadata: {},
    },
  ]

  function parseActor(req: http.IncomingMessage): { role: 'superadmin' | 'staff' | null; email: string } {
    const auth = req.headers.authorization || ''
    if (auth.includes('token-superadmin')) return { role: 'superadmin', email: 'wilson@365d4u.com' }
    if (auth.includes('token-staff')) return { role: 'staff', email: 'ada@365d4u.com' }
    return { role: null, email: '' }
  }

  function strippedProductResponse(prod: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...prod }
    delete copy.categories
    delete copy.tags
    delete copy.sales_channels
    return copy
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }

    // Auth endpoints
    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: true,
        console_iam_enabled: true,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      const email = String(body.email || '').toLowerCase()
      if (email === 'wilson@365d4u.com') return sendJson(200, { token: 'token-superadmin' })
      if (email === 'ada@365d4u.com') return sendJson(200, { token: 'token-staff' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const actor = parseActor(req)
    if (!actor.role) return sendJson(401, { code: 'UNAUTHORIZED', message: 'Auth required' })

    const isSuper = actor.role === 'superadmin'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        authenticated: true,
        grant: {
          enabled: true,
          super_admin: isSuper,
          pages: isSuper
            ? ['products', 'inventory', 'orders', 'custom-orders']
            : ['products'],
          create_invoices: false,
          manage_payment_limit: false,
          custom_order_role: isSuper ? 'admin' : 'staff',
        },
        auth_provider: 'password_emergency',
        iam_profile: {
          subject: actor.email,
          display_name: isSuper ? 'Wilson' : 'Ada',
          email: actor.email,
          avatar_url: null,
        },
        user: { id: isSuper ? 'usr_super' : 'usr_staff', email: actor.email },
        pages: [{ id: 'products', label: 'Products' }],
      })
    }

    // Stores & Sales Channels
    const activeStores = state.storesOverride ?? stores
    const activeSalesChannels = state.salesChannelsOverride ?? salesChannels
    if (pathname === '/admin/stores' && method === 'GET') {
      if (state.delayNextStoresGet) {
        state.delayNextStoresGet = false
        await new Promise<void>(resolve => {
          state.releaseDelayedStoresGet = resolve
        })
      }
      if (state.failNextStoresGet503) {
        state.failNextStoresGet503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Stores 503' })
      }
      return sendJson(200, { stores: activeStores, count: activeStores.length })
    }
    if (pathname === '/admin/sales-channels' && method === 'GET') {
      const limit = Math.min(100, Number(url.searchParams.get('limit') || '100'))
      const offset = Number(url.searchParams.get('offset') || '0')
      return sendJson(200, {
        sales_channels: activeSalesChannels.slice(offset, offset + limit),
        count: activeSalesChannels.length,
        limit,
        offset,
      })
    }
    const scOneMatch = /^\/admin\/sales-channels\/([^/]+)$/.exec(pathname)
    if (scOneMatch && method === 'GET') {
      const found = activeSalesChannels.find(sc => sc.id === scOneMatch[1])
      if (!found) return sendJson(404, { message: 'Sales channel not found' })
      return sendJson(200, { sales_channel: found })
    }

    // Stock Locations (requires super_admin or inventory page grant!)
    if (pathname === '/admin/stock-locations' && method === 'GET') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN', message: 'Inventory page access required' })
      }
      const limit = Math.min(100, Number(url.searchParams.get('limit') || '100'))
      const offset = Number(url.searchParams.get('offset') || '0')
      return sendJson(200, {
        stock_locations: stockLocations.slice(offset, offset + limit),
        count: stockLocations.length,
      })
    }

    // P1-1: Real `GET /admin/inventory-items` endpoint (requires super_admin or inventory page)
    if (pathname === '/admin/inventory-items' && method === 'GET') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN', message: 'Inventory page access required' })
      }
      if (state.failNextInventoryItemsGet503) {
        state.failNextInventoryItemsGet503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Inventory items 503' })
      }
      const idFilter = url.searchParams.getAll('id[]')
      const skuFilter = url.searchParams.getAll('sku[]')
      state.capturedInventoryItemsGets.push({ ids: idFilter, skus: skuFilter })
      let matched = Object.values(inventoryItems)
      if (idFilter.length > 0) {
        const set = new Set(idFilter)
        matched = matched.filter(item => set.has(item.id))
      }
      if (skuFilter.length > 0) {
        const set = new Set(skuFilter)
        matched = matched.filter(item => set.has(item.sku))
      }
      const limit = Math.min(100, Number(url.searchParams.get('limit') || '100'))
      const offset = Number(url.searchParams.get('offset') || '0')
      return sendJson(200, {
        inventory_items: matched.slice(offset, offset + limit),
        count: matched.length,
      })
    }

    // Categories
    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, { product_categories: categories, count: categories.length })
    }

    // Product Tags CRUD
    if (pathname === '/admin/product-tags' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = q ? tags.filter(tg => tg.value.toLowerCase().includes(q)) : tags
      return sendJson(200, { product_tags: filtered, count: filtered.length })
    }
    if (pathname === '/admin/product-tags' && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      if (typeof body.value !== 'string' || !body.value.trim()) {
        return sendJson(400, { message: 'value is required' })
      }
      state.capturedTagCreates.push(body)
      const created = { id: `ptag_${seq++}`, value: body.value.trim() }
      tags.unshift(created)
      return sendJson(200, { product_tag: created })
    }
    const tagDelMatch = /^\/admin\/product-tags\/([^/]+)$/.exec(pathname)
    if (tagDelMatch && method === 'DELETE') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const id = tagDelMatch[1]
      state.capturedTagDeletes.push(id)
      const idx = tags.findIndex(tg => tg.id === id)
      if (idx >= 0) tags.splice(idx, 1)
      return sendJson(200, { id, object: 'product_tag', deleted: true })
    }

    // Products list & create
    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products, count: products.length, limit: 20, offset: 0 })
    }
    if (pathname === '/admin/products' && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      if (!Array.isArray(body.options) || body.options.length === 0) {
        return sendJson(400, { message: 'Product options are required' })
      }
      state.capturedProductCreates.push(body)
      const scIds = Array.isArray(body.sales_channels)
        ? (body.sales_channels as Array<{ id: string }>).map(s => s.id)
        : []
      const createdOptions = (body.options as Array<{ title: string; values: string[] }>).map(o => {
        const oid = `opt_${seq++}`
        return {
          id: oid,
          title: o.title,
          is_exclusive: true,
          values: o.values.map(val => ({ id: `optval_${seq++}`, value: val, option_id: oid })),
        }
      })
      const createdVariants = (Array.isArray(body.variants) ? body.variants : []).map(
        (v: Record<string, unknown>) => {
          const vid = `var_${seq++}`
          const iid = `iitem_${seq++}`
          inventoryItems[iid] = {
            id: iid,
            sku: String(v.sku || ''),
            title: String(v.title || ''),
            location_levels: [],
          }
          return {
            id: vid,
            title: String(v.title || ''),
            sku: v.sku ?? null,
            manage_inventory: v.manage_inventory !== false,
            allow_backorder: Boolean(v.allow_backorder),
            prices: Array.isArray(v.prices) ? v.prices : [],
            options: Object.entries((v.options as Record<string, string>) || {}).map(
              ([optTitle, val]) => {
                const matchedOpt = createdOptions.find(co => co.title === optTitle)
                return {
                  id: `optval_${seq++}`,
                  value: val,
                  option_id: matchedOpt?.id,
                  option: matchedOpt ? { id: matchedOpt.id, title: matchedOpt.title } : undefined,
                }
              }
            ),
            inventory_items: [{ variant_id: vid, inventory_item_id: iid, required_quantity: 1 }],
          }
        }
      )

      const created = {
        id: `prod_${seq++}`,
        title: String(body.title || ''),
        subtitle: body.subtitle ?? null,
        handle: String(body.handle || 'new-product'),
        status: String(body.status || 'draft'),
        description: body.description ?? null,
        thumbnail: null,
        images: [],
        categories: [],
        tags: [],
        sales_channels: activeSalesChannels.filter(sc => scIds.includes(sc.id)),
        options: createdOptions,
        variants: createdVariants,
        metadata: {},
      }
      products.unshift(created)
      return sendJson(200, { product: created })
    }

    // Item 909: Store-wide option value suggestions (MUST precede /admin/products/:id!)
    if (pathname === '/admin/products/option-suggestions' && method === 'GET') {
      const titleParam = (url.searchParams.get('title') || '').trim()
      const lower = titleParam.toLowerCase()
      const counts = new Map<string, number>()
      for (const p of products) {
        for (const opt of (p.options as Array<{ title: string; values: Array<{ value: string }> }>) || []) {
          if (opt.title.trim().toLowerCase() !== lower) continue
          for (const v of opt.values || []) {
            counts.set(v.value, (counts.get(v.value) || 0) + 1)
          }
        }
      }
      const suggestions = Array.from(counts.entries()).map(([canonical, count]) => ({
        canonical,
        count,
        normalizedKey: canonical.toLowerCase().replace(/[^a-z0-9]+/g, ''),
        variants: [canonical],
      }))
      return sendJson(200, { title: titleParam, suggestions })
    }

    // Product detail & update (WITH REAL MEDUSA FIELDPARSER SIMULATION!)
    const prodMatch = /^\/admin\/products\/([^/]+)$/.exec(pathname)
    if (prodMatch && method === 'GET') {
      const fieldsParam = url.searchParams.get('fields')
      state.capturedProductGetFields.push({ id: prodMatch[1], fields: fieldsParam })
      const found = products.find(p => p.id === prodMatch[1])
      if (!found) return sendJson(404, { message: 'Product not found' })
      if (state.corruptNextProductDetailForId === prodMatch[1]) {
        state.corruptNextProductDetailForId = null
        return sendJson(200, {
          product: { id: found.id, categories: found.categories, tags: found.tags, metadata: {} },
        })
      }
      if (state.omitNextProductDetailKey && state.omitNextProductDetailKey.id === prodMatch[1]) {
        const keyToOmit = state.omitNextProductDetailKey.key
        state.omitNextProductDetailKey = null
        const projected = applyMedusaProductFieldParser(found, fieldsParam)
        delete projected[keyToOmit]
        return sendJson(200, { product: projected })
      }
      return sendJson(200, { product: applyMedusaProductFieldParser(found, fieldsParam) })
    }
    if (prodMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const fieldsParam = url.searchParams.get('fields')
      state.capturedProductUpdates.push({ id: prodMatch[1], fields: fieldsParam, body })
      const idx = products.findIndex(p => p.id === prodMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Not found' })
      const next = { ...products[idx], ...body }
      if (Array.isArray(body.sales_channels)) {
        const scIds = (body.sales_channels as Array<{ id: string }>).map(s => s.id)
        next.sales_channels = activeSalesChannels.filter(sc => scIds.includes(sc.id))
      }
      if (Array.isArray(body.categories)) {
        const catIds = (body.categories as Array<{ id: string }>).map(c => c.id)
        next.categories = categories
          .filter(c => catIds.includes(c.id))
          .map(c => ({ id: c.id, name: c.name, handle: c.handle }))
      }
      products[idx] = next
      return sendJson(200, { product: applyMedusaProductFieldParser(next, fieldsParam) })
    }

    // Product options batch (Medusa 2.23.2 real endpoint!)
    const optBatchMatch = /^\/admin\/products\/([^/]+)\/options\/batch$/.exec(pathname)
    if (optBatchMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedOptionBatches.push({ productId: optBatchMatch[1], body })
      const idx = products.findIndex(p => p.id === optBatchMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      let opts = [
        ...((prod.options as Array<{
          id: string
          title: string
          is_exclusive?: boolean
          values: Array<{ id: string; value: string }>
        }>) || []),
      ]

      if (Array.isArray(body.add)) {
        for (const item of body.add as Array<{
          title: string
          values: string[]
          is_exclusive?: boolean
        }>) {
          const oid = `opt_${seq++}`
          opts.push({
            id: oid,
            title: item.title,
            is_exclusive: item.is_exclusive ?? false,
            values: (item.values || []).map(v => ({ id: `optval_${seq++}`, value: v })),
          })
        }
      }
      if (Array.isArray(body.update)) {
        for (const upd of body.update as Array<{
          product_option_id: string
          add?: Array<{ value: string }>
          remove?: string[]
        }>) {
          opts = opts.map(o => {
            if (o.id !== upd.product_option_id) return o
            const removeSet = new Set(upd.remove || [])
            const remaining = o.values.filter(v => !removeSet.has(v.id))
            const added = (upd.add || []).map(a => ({ id: `optval_${seq++}`, value: a.value }))
            return { ...o, values: [...remaining, ...added] }
          })
        }
      }
      if (Array.isArray(body.remove)) {
        const rmSet = new Set(body.remove as string[])
        opts = opts.filter(o => !rmSet.has(o.id))
      }

      products[idx] = { ...prod, options: opts }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    // Item 909: Atomic option + variant sync
    const optSyncMatch = /^\/admin\/products\/([^/]+)\/options\/([^/]+)\/sync$/.exec(pathname)
    if (optSyncMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const [, prodId, optId] = optSyncMatch
      const body = await readJsonBody(req)
      const idx = products.findIndex(p => p.id === prodId)
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const nextTitle = String(body.title || '').trim()
      const nextValues = Array.isArray(body.values) ? (body.values as string[]) : []
      const renames = Array.isArray(body.renames)
        ? (body.renames as Array<{ from: string; to: string }>)
        : []
      const renameMap = new Map(renames.map(r => [r.from, r.to]))

      const opts = ((prod.options as Array<{
        id: string
        title: string
        is_exclusive?: boolean
        values: Array<{ id: string; value: string }>
      }>) || []).map(o => {
        if (o.id !== optId) return o
        const existingByVal = new Map((o.values || []).map(v => [v.value, v]))
        return {
          ...o,
          title: o.is_exclusive === false ? o.title : nextTitle || o.title,
          values: nextValues.map(v => existingByVal.get(v) || { id: `optval_${seq++}`, value: v }),
        }
      })

      let updatedVariantsCount = 0
      const updatedVariants = ((prod.variants as Array<Record<string, unknown>>) || []).map(v => {
        const vOpts = (v.options as Array<{ id: string; value: string; option_id?: string; option?: { id?: string; title?: string } }>) || []
        let changed = false
        const nextVOpts = vOpts.map(ov => {
          if (ov.option_id !== optId && ov.option?.id !== optId) return ov
          const renamedTo = renameMap.get(ov.value)
          if (renamedTo && renamedTo !== ov.value) {
            changed = true
            return { ...ov, value: renamedTo }
          }
          return ov
        })
        if (changed) updatedVariantsCount += 1
        return { ...v, options: nextVOpts }
      })

      products[idx] = { ...prod, options: opts, variants: updatedVariants }
      return sendJson(200, {
        product: strippedProductResponse(products[idx]),
        updated_variant_count: updatedVariantsCount,
        applied_renames: renames,
      })
    }

    // Rename product option (Medusa 2.23.2 /admin/product-options/:id)
    const optRenameMatch = /^\/admin\/product-options\/([^/]+)$/.exec(pathname)
    if (optRenameMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedOptionRenames.push({ optionId: optRenameMatch[1], body })
      let updatedOpt: Record<string, unknown> | null = null
      for (const prod of products) {
        const opts = (prod.options as Array<Record<string, unknown>>) || []
        for (const o of opts) {
          if (o.id === optRenameMatch[1]) {
            o.title = String(body.title || o.title)
            updatedOpt = o
          }
        }
      }
      return sendJson(200, {
        product_option: updatedOpt || { id: optRenameMatch[1], title: body.title },
      })
    }

    // Variants list with real limit/offset pagination (max 100 per page!)
    const variantsListMatch = /^\/admin\/products\/([^/]+)\/variants$/.exec(pathname)
    if (variantsListMatch && method === 'GET') {
      if (state.failNextVariantsInventory503) {
        state.failNextVariantsInventory503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Inventory service 503' })
      }
      const found = products.find(p => p.id === variantsListMatch[1])
      if (!found) return sendJson(404, { message: 'Product not found' })
      const allVars = ((found.variants as Array<Record<string, unknown>>) || []).map(v => {
        const links = ((v.inventory_items as Array<Record<string, unknown>>) || []).map(link => {
          const iid = String(link.inventory_item_id || '')
          return {
            ...link,
            inventory: inventoryItems[iid] ? { ...inventoryItems[iid] } : null,
          }
        })
        return { ...v, inventory_items: links }
      })
      const limit = Math.min(100, Number(url.searchParams.get('limit') || '100'))
      const offset = Number(url.searchParams.get('offset') || '0')
      if (state.stallVariantsPaginationForId === variantsListMatch[1]) {
        return sendJson(200, {
          variants: offset === 0 ? allVars.slice(0, limit) : [],
          count: 150,
          limit,
          offset,
        })
      }
      return sendJson(200, {
        variants: allVars.slice(offset, offset + limit),
        count: allVars.length,
        limit,
        offset,
      })
    }

    // Create variant
    if (variantsListMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedVariantCreates.push({ productId: variantsListMatch[1], body })
      const idx = products.findIndex(p => p.id === variantsListMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const vid = `var_${seq++}`
      const iid = `iitem_${seq++}`
      inventoryItems[iid] = {
        id: iid,
        sku: String(body.sku || ''),
        title: String(body.title || ''),
        location_levels: [],
      }
      const prodOpts = (prod.options as Array<{ id: string; title: string }>) || []
      const newVar = {
        id: vid,
        title: String(body.title || ''),
        sku: body.sku ?? null,
        manage_inventory: body.manage_inventory !== false,
        allow_backorder: Boolean(body.allow_backorder),
        prices: Array.isArray(body.prices)
          ? (body.prices as Array<Record<string, unknown>>).map(p => ({ id: `pr_${seq++}`, ...p }))
          : [],
        options: Object.entries((body.options as Record<string, string>) || {}).map(
          ([optTitle, val]) => {
            const matched = prodOpts.find(o => o.title === optTitle)
            return {
              id: `optval_${seq++}`,
              value: val,
              option_id: matched?.id,
              option: matched ? { id: matched.id, title: matched.title } : undefined,
            }
          }
        ),
        inventory_items: [{ variant_id: vid, inventory_item_id: iid, required_quantity: 1 }],
      }
      products[idx] = {
        ...prod,
        variants: [...((prod.variants as Array<Record<string, unknown>>) || []), newVar],
      }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    // Link existing inventory item to variant (`POST /admin/products/:id/variants/:vid/inventory-items`)
    const linkInvMatch =
      /^\/admin\/products\/([^/]+)\/variants\/([^/]+)\/inventory-items$/.exec(pathname)
    if (linkInvMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const [, productId, variantId] = linkInvMatch
      const fieldsParam = url.searchParams.get('fields')
      if (
        state.failNextVariantInventoryLinkForItemId &&
        body.inventory_item_id === state.failNextVariantInventoryLinkForItemId
      ) {
        state.failNextVariantInventoryLinkForItemId = null
        return sendJson(503, {
          code: 'UPSTREAM_UNAVAILABLE',
          message: `Injected 503 linking ${String(body.inventory_item_id)}`,
        })
      }
      state.capturedVariantInventoryLinks.push({ productId, variantId, fields: fieldsParam, body })
      const idx = products.findIndex(p => p.id === productId)
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      let targetVar: Record<string, unknown> | null = null
      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).map(v => {
        if (v.id !== variantId) return v
        const links = Array.isArray(v.inventory_items)
          ? [...(v.inventory_items as Array<Record<string, unknown>>)]
          : []
        if (!links.some(l => l.inventory_item_id === body.inventory_item_id)) {
          links.push({
            variant_id: variantId,
            inventory_item_id: body.inventory_item_id,
            required_quantity: Number(body.required_quantity),
          })
        }
        targetVar = { ...v, inventory_items: links }
        return targetVar
      })
      products[idx] = { ...prod, variants: nextVariants }
      const responseVariant = targetVar
        ? fieldsParam?.includes('*inventory_items')
          ? targetVar
          : (() => {
              const slim = { ...(targetVar as Record<string, unknown>) }
              delete slim.inventory_items
              return slim
            })()
        : null
      return sendJson(200, { variant: responseVariant })
    }

    // Update variant inventory link required_quantity (`POST /admin/products/:id/variants/:vid/inventory-items/:iid`)
    const updateLinkInvMatch =
      /^\/admin\/products\/([^/]+)\/variants\/([^/]+)\/inventory-items\/([^/]+)$/.exec(pathname)
    if (updateLinkInvMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const [, productId, variantId, inventoryItemId] = updateLinkInvMatch
      const fieldsParam = url.searchParams.get('fields')
      state.capturedVariantInventoryLinkUpdates.push({
        productId,
        variantId,
        inventoryItemId,
        fields: fieldsParam,
        body,
      })
      const idx = products.findIndex(p => p.id === productId)
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      let targetVar: Record<string, unknown> | null = null
      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).map(v => {
        if (v.id !== variantId) return v
        const links = ((v.inventory_items as Array<Record<string, unknown>>) || []).map(l =>
          l.inventory_item_id === inventoryItemId
            ? { ...l, required_quantity: Number(body.required_quantity) }
            : l
        )
        targetVar = { ...v, inventory_items: links }
        return targetVar
      })
      products[idx] = { ...prod, variants: nextVariants }
      const responseVariant = targetVar
        ? fieldsParam?.includes('*inventory_items')
          ? targetVar
          : (() => {
              const slim = { ...(targetVar as Record<string, unknown>) }
              delete slim.inventory_items
              return slim
            })()
        : null
      return sendJson(200, { variant: responseVariant })
    }

    // Update & Delete variant (simulates real Medusa manage_inventory dismiss + IDX_inventory_item_sku!)
    const variantItemMatch = /^\/admin\/products\/([^/]+)\/variants\/([^/]+)$/.exec(pathname)
    if (variantItemMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedVariantUpdates.push({
        productId: variantItemMatch[1],
        variantId: variantItemMatch[2],
        body,
      })
      const idx = products.findIndex(p => p.id === variantItemMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]

      // Real Medusa 2.23.2 conflict simulation: if manage_inventory=true and variant has NO link
      // yet, Medusa attempts createInventoryItems with the variant SKU -> IDX_inventory_item_sku!
      const targetVar = ((prod.variants as Array<Record<string, unknown>>) || []).find(
        v => v.id === variantItemMatch[2]
      )
      if (targetVar && body.manage_inventory === true) {
        const existingLinks = (targetVar.inventory_items as Array<Record<string, unknown>>) || []
        const effectiveSku = String(body.sku ?? targetVar.sku ?? '').trim()
        if (existingLinks.length === 0 && effectiveSku) {
          const conflicting = Object.values(inventoryItems).find(it => it.sku === effectiveSku)
          if (conflicting) {
            return sendJson(409, {
              code: 'IDX_inventory_item_sku',
              message: `Inventory item with sku ${effectiveSku} already exists (IDX_inventory_item_sku)`,
            })
          }
        }
      }

      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).map(v => {
        if (v.id !== variantItemMatch[2]) return v
        let nextPrices = v.prices
        if (Array.isArray(body.prices)) {
          const prevPrices = (v.prices as Array<Record<string, unknown>>) || []
          const prevById = new Map(prevPrices.filter(p => p.id).map(p => [String(p.id), p]))
          nextPrices = (body.prices as Array<Record<string, unknown>>).map(p => {
            const existing = p.id ? prevById.get(String(p.id)) : undefined
            if (existing && !('rules' in p) && existing.rules !== undefined) {
              return { ...p, rules: existing.rules }
            }
            return p
          })
        }
        let nextInvLinks = v.inventory_items
        if (body.manage_inventory === false) {
          // Real Medusa dismissProductVariantsInventoryStep unlinks while keeping inventory_item row!
          nextInvLinks = []
        }
        return {
          ...v,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.sku !== undefined ? { sku: body.sku } : {}),
          ...(body.manage_inventory !== undefined ? { manage_inventory: body.manage_inventory } : {}),
          ...(body.allow_backorder !== undefined ? { allow_backorder: body.allow_backorder } : {}),
          prices: nextPrices,
          inventory_items: nextInvLinks,
        }
      })
      products[idx] = { ...prod, variants: nextVariants }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    if (variantItemMatch && method === 'DELETE') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      state.capturedVariantDeletes.push({
        productId: variantItemMatch[1],
        variantId: variantItemMatch[2],
      })
      const idx = products.findIndex(p => p.id === variantItemMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).filter(
        v => v.id !== variantItemMatch[2]
      )
      products[idx] = { ...prod, variants: nextVariants }
      return sendJson(200, {
        id: variantItemMatch[2],
        object: 'variant',
        deleted: true,
        parent: strippedProductResponse(products[idx]),
      })
    }

    // Inventory Item Location Levels (Create & Update with delay hook for P0-2)
    const invCreateMatch = /^\/admin\/inventory-items\/([^/]+)\/location-levels$/.exec(pathname)
    if (invCreateMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const itemId = invCreateMatch[1]
      const item = inventoryItems[itemId]
      if (!item) return sendJson(404, { message: 'Inventory item not found' })
      if (
        typeof body.location_id !== 'string' ||
        typeof body.stocked_quantity !== 'number' ||
        body.stocked_quantity < 0
      ) {
        return sendJson(400, { message: 'Invalid location level payload' })
      }
      state.capturedInventoryLevelCreates.push({ inventoryItemId: itemId, body })
      if (item.location_levels.some(l => l.location_id === body.location_id)) {
        return sendJson(400, {
          code: 'DUPLICATE_LOCATION_LEVEL',
          message: `Inventory level already exists for location ${body.location_id}`,
        })
      }
      item.location_levels.push({
        id: `ilev_${seq++}`,
        inventory_item_id: itemId,
        location_id: body.location_id,
        stocked_quantity: body.stocked_quantity,
        reserved_quantity: 0,
        available_quantity: body.stocked_quantity,
      })
      return sendJson(200, { inventory_item: item })
    }

    const invUpdateMatch =
      /^\/admin\/inventory-items\/([^/]+)\/location-levels\/([^/]+)$/.exec(pathname)
    if (invUpdateMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const [, itemId, locationId] = invUpdateMatch
      const item = inventoryItems[itemId]
      if (!item) return sendJson(404, { message: 'Inventory item not found' })
      if (typeof body.stocked_quantity !== 'number' || body.stocked_quantity < 0) {
        return sendJson(400, { message: 'Invalid stocked_quantity' })
      }
      // Capture pre-delay snapshot if testing P1-A stale whole-item snapshot race across locations!
      const staleSnapshotLevels = item.location_levels.map(l => ({ ...l }))
      const delayKey = `${itemId}:${locationId}`
      let returnStale = false
      if (state.delayNextInventoryPostKey === delayKey) {
        state.delayNextInventoryPostKey = null
        returnStale = state.returnStaleSnapshotForDelayedInventoryPost
        state.returnStaleSnapshotForDelayedInventoryPost = false
        await new Promise<void>(resolve => {
          state.releaseDelayedInventoryPost = resolve
        })
      }
      state.capturedInventoryLevelUpdates.push({ inventoryItemId: itemId, locationId, body })
      const lvl = item.location_levels.find(l => l.location_id === locationId)
      if (!lvl) return sendJson(404, { message: 'Location level not found' })
      lvl.stocked_quantity = body.stocked_quantity
      lvl.available_quantity = Math.max(0, body.stocked_quantity - lvl.reserved_quantity)
      if (returnStale) {
        // Stale snapshot has updated `locationId`, but omits levels concurrently created at OTHER locations!
        const staleLevels = staleSnapshotLevels.map(l =>
          l.location_id === locationId ? { ...lvl } : l
        )
        return sendJson(200, { inventory_item: { ...item, location_levels: staleLevels } })
      }
      return sendJson(200, { inventory_item: item })
    }

    // Pricing specs & attributes (minimal stubs required by ProductEditorSheet)
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      return sendJson(200, { specs: {} })
    }
    const specMatch = /^\/admin\/custom-orders\/product-specs\/([^/]+)$/.exec(pathname)
    if (specMatch && method === 'GET') {
      return sendJson(200, {
        product_id: specMatch[1],
        spec: null,
        resolved_pricing: {
          pricing_mode: 'standard',
          currency_code: 'usd',
          deposit_cents: null,
          estimated_total_min_cents: null,
          estimated_total_max_cents: null,
          estimated_price_note: null,
          self_serve_deposit_enabled: false,
        },
        source: 'default_standard',
      })
    }
    if (pathname === '/admin/store-management/product-attributes' && method === 'POST') {
      const body = await readJsonBody(req)
      state.savedAttributes.set(String(body.id), body.attributes as Record<string, unknown>)
      return sendJson(200, { product: { id: body.id } })
    }
    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      return sendJson(200, {
        attributes: {
          specifications: '',
          short_description: '',
          personal_summary: '',
          checkout_summary: '',
          cd_no: '',
          is_semi: false,
          is_ready_to_ship: true,
          semi_deposit: false,
          full_payment_only: false,
          semi_full_payment_only: false,
          show_on_checkout: false,
          sort: 0,
          video: '',
          ...state.savedAttributes.get(url.searchParams.get('id') || ''),
        },
      })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` })
  })

  return { server, state, products, tags, inventoryItems }
}

test('Admin Console Phase 4B E2E: Strict FieldParser, Cross-Instance Stock Queue, Inventory API, Exclusive Options, Pagination & RBAC', async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, products, inventoryItems } = createPhase4MockMedusa()

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
        STAFF_CONSOLE_BFF_SECRET: 'test-bff-secret-phase4b',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text()
        if (/status of 503/.test(txt)) return
        consoleErrors.push(txt)
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const loginWithPassword = async (p: typeof page, email: string) => {
      await p.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await p.waitForSelector(
        '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
      )
      const toggle = p.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await p.locator('#login-email').count()) === 0) {
        await toggle.click()
      }
      await p.waitForSelector('#login-email')
      await p.fill('#login-email', email)
      await p.fill('#login-password', 'secret123')
      await p.click('[data-testid="login-submit"]')
      await p.waitForURL(u => !u.pathname.includes('/login'))
    }

    await loginWithPassword(page, 'wilson@365d4u.com')

    await t.test('Product thumbnails preview the full image on hover without opening the editor', async () => {
      const cover = 'https://img.3654u.top/tennis-cover.png'
      await page.route(cover, route => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="navy"/></svg>',
      }))
      await page.goto(`${baseUrl}/products`, { waitUntil: 'domcontentloaded' })
      const thumbnail = page.getByTestId('product-row-prod_tennis').locator('img')
      const preview = page.getByRole('tooltip').locator('img')
      // Put the thumbnail near the bottom edge to exercise collision handling.
      const viewport = page.viewportSize()!
      const edge = await thumbnail.evaluate(img => Math.ceil(img.getBoundingClientRect().bottom))
      await page.setViewportSize({ width: viewport.width, height: edge + 8 })
      await thumbnail.hover()
      await preview.waitFor({ state: 'visible' })
      assert.equal(await preview.getAttribute('src'), cover)
      assert.equal(await preview.evaluate(img => getComputedStyle(img).objectFit), 'contain')
      const bounds = (await preview.boundingBox())!
      assert.ok(bounds.width > 240 && bounds.y >= 0 && bounds.y + bounds.height <= edge + 8)
      assert.equal(await page.getByTestId('product-editor-sheet').count(), 0)
      await page.setViewportSize(viewport)
      await page.getByTestId('product-row-prod_tennis_twin').hover()
      await preview.waitFor({ state: 'detached' })
      await thumbnail.click()
      await page.getByTestId('product-editor-sheet').waitFor()
      await page.keyboard.press('Escape')
      await page.getByTestId('product-editor-sheet').waitFor({ state: 'detached' })
    })

    await t.test('Fresh Drops weight saves and reopens independently of the regular sort order', async () => {
      const openAttributes = async () => {
        await page.getByTestId('edit-product-btn-prod_tennis').click()
        await page.getByTestId('product-sheet-tab-media').click()
      }
      await openAttributes()
      const weight = page.locator('#attr-fresh-drops-weight')
      assert.equal(await weight.inputValue(), '0')
      await weight.fill('85')
      await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/product-attributes') && r.request().method() === 'POST'),
        page.getByTestId('save-product-attrs-btn').click(),
      ])
      assert.equal(state.savedAttributes.get('prod_tennis')?.fresh_drops_weight, 85)
      assert.equal(state.savedAttributes.get('prod_tennis')?.sort, 0)
      await page.keyboard.press('Escape')
      await page.getByTestId('product-editor-sheet').waitFor({ state: 'detached' })
      await openAttributes()
      assert.equal(await weight.inputValue(), '85')
      await page.keyboard.press('Escape')
      await page.getByTestId('product-editor-sheet').waitFor({ state: 'detached' })
    })

    // 1. P1-4: Delayed stores GET blocks premature product creation until default channel resolves; 503 blocks until retry or explicit confirm
    await t.test('1. P1-4 Create product waits for default store sales channel resolution & handles 503 honestly', async () => {
      state.delayNextStoresGet = true
      await page.goto(`${baseUrl}/products`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-testid="new-product-btn"]')
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="sales-channels-loading-hint"]')

      // While /admin/stores is in-flight, submit button MUST be disabled so sales_channels: [] can NEVER be sent!
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        true,
        'Create button MUST stay disabled while store default sales channel is loading'
      )

      // Release delayed stores GET -> 365D4U Storefront auto-checks and submit unlocks!
      state.releaseDelayedStoresGet?.()
      state.releaseDelayedStoresGet = null
      await page.waitForSelector('[data-testid="sales-channel-default-badge-sc_365d_storefront"]')
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_365d_storefront"]').getAttribute('data-state'),
        'checked'
      )
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_default_empty"]').getAttribute('data-state'),
        'unchecked'
      )
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        false
      )

      await page.fill('[data-testid="product-title-input"]', 'Cuban Curb Chain')
      await page.fill('[data-testid="create-option-title-input"]', 'Length')
      await page.fill('[data-testid="create-option-values-input"]', '16 inch, 18 inch, 20 inch')
      await page.fill('[data-testid="create-variant-sku-input"]', 'CUBAN-14K')
      await page.fill('[data-testid="create-variant-price-input"]', '349')

      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)

      assert.equal(state.capturedProductCreates.length, 1)
      const createdBody = state.capturedProductCreates[0]
      assert.deepEqual(createdBody.sales_channels, [{ id: 'sc_365d_storefront' }])
      assert.equal((createdBody.variants as unknown[]).length, 3)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // P1-4 + P1-C error case: 503 on /admin/stores strictly locks Create with ZERO manual bypass checkbox until Retry recovers!
      state.failNextStoresGet503 = true
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="editor-sales-channels-error"]')
      assert.equal(
        await page.locator('[data-testid="confirm-create-without-channels-checkbox"]').count(),
        0,
        'Manual bypass checkbox MUST NOT exist when default sales channel resolution fails'
      )
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        true,
        'Create button MUST stay strictly locked when sales channels failed 503'
      )
      await page.click('[data-testid="editor-sales-channels-retry-btn"]')
      await page.waitForSelector('[data-testid="sales-channel-default-badge-sc_365d_storefront"]')
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        false
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 2. P0-1: Strict FieldParser verification + missing subtitle/description/thumbnail hard-lock
    await t.test('2. P0-1 Detail GET uses modifier-only fields & missing subtitle/description/thumbnail each hard-lock saves', async () => {
      // Incomplete product payload missing title/status MUST hard-lock basic & media saves!
      state.corruptNextProductDetailForId = 'prod_tennis'
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-editor-error"]')
      assert.equal(await page.locator('[data-testid="save-product-basic-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="save-product-media-btn"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Omitting ONLY subtitle, ONLY description, or ONLY thumbnail MUST EACH hard-lock basic & media saves!
      for (const omittedKey of ['subtitle', 'description', 'thumbnail'] as const) {
        state.omitNextProductDetailKey = { id: 'prod_tennis', key: omittedKey }
        await page.click('[data-testid="edit-product-btn-prod_tennis"]')
        await page.waitForSelector('[data-testid="product-editor-error"]')
        assert.equal(
          await page.locator('[data-testid="save-product-basic-btn"]').count(),
          0,
          `Missing ${omittedKey} must hard-lock basic save`
        )
        assert.equal(
          await page.locator('[data-testid="save-product-media-btn"]').count(),
          0,
          `Missing ${omittedKey} must hard-lock media save`
        )
        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      }

      // Normal GET under strict Medusa FieldParser preserves ALL default base fields!
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-title-input"]')
      assert.equal(await page.locator('[data-testid="product-title-input"]').inputValue(), 'Moissanite Tennis Chain')
      assert.equal(await page.locator('[data-testid="product-subtitle-input"]').inputValue(), 'S925 D-Color VVS1')
      assert.equal(
        await page.locator('[data-testid="product-description-input"]').inputValue(),
        'Ready-to-ship moissanite tennis chain.'
      )

      // Confirm fields query had zero bare tokens
      const lastGet = state.capturedProductGetFields[state.capturedProductGetFields.length - 1]
      assert.ok(lastGet.fields && lastGet.fields.includes('*categories'))
      for (const tok of lastGet.fields.split(',')) {
        assert.ok(
          tok.startsWith('*') || tok.startsWith('+'),
          `Every token in GET /products/:id fields must start with * or +, found bare token: ${tok}`
        )
      }
    })

    // 3. P1-3 + P1-2: Category A->B->B+C fidelity, unsaved basic draft preservation across option edit, exclusive options & shared option rename lock
    await t.test('3. P1-3 & P1-2 Basic update keeps updated categories, option edit keeps unsaved basic draft, new options are exclusive & shared option rename is locked', async () => {
      // P1-3 Part A: Switch category Chains (A) -> Bracelets (B), save -> MUST reflect B (never revert to A!), then add Rings (C) -> sends B + C!
      await page.locator('label', { hasText: 'Chains' }).locator('button[role="checkbox"]').click()
      await page.locator('label', { hasText: 'Bracelets' }).locator('button[role="checkbox"]').click()
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)

      const firstCatUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.ok(firstCatUpd.fields?.includes('*categories'), 'POST /products/:id must request *categories')
      assert.deepEqual(firstCatUpd.body.categories, [{ id: 'pcat_bracelets' }])
      assert.equal(
        await page.locator('label', { hasText: 'Chains' }).locator('button[role="checkbox"]').getAttribute('data-state'),
        'unchecked',
        'Category A MUST stay unchecked after saving B'
      )
      assert.equal(
        await page.locator('label', { hasText: 'Bracelets' }).locator('button[role="checkbox"]').getAttribute('data-state'),
        'checked'
      )

      // Now add Rings (C) and save -> MUST send Bracelets + Rings (B + C), NEVER Chains + Rings!
      await page.locator('label', { hasText: 'Rings' }).locator('button[role="checkbox"]').click()
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)
      const secondCatUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.deepEqual(secondCatUpd.body.categories, [
        { id: 'pcat_bracelets' },
        { id: 'pcat_rings' },
      ])

      // P1-3 Part B: Make UNSAVED edits to title & sales channel on Basic tab, switch to Variants tab, edit option value, return to Basic -> unsaved draft MUST stay intact!
      await page.fill('[data-testid="product-title-input"]', 'Unsaved Draft Title XYZ')
      await page.click('[data-testid="sales-channel-checkbox-sc_default_empty"]')

      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="variant-inventory-card-var_tennis_18"]')

      // P1-2: Shared option (`opt_shared_color`, is_exclusive=false) shows shared badge & disables global rename!
      await page.waitForSelector('[data-testid="option-shared-badge-opt_shared_color"]')
      await page.click('[data-testid="edit-option-btn-opt_shared_color"]')
      await page.waitForSelector('[data-testid="option-shared-rename-locked"]')
      assert.equal(
        await page.locator('[data-testid="option-form-title-input"]').isDisabled(),
        true,
        'Shared option title input MUST be disabled'
      )
      await page.fill('[data-testid="option-combobox-input"]', 'Silver')
      await page.keyboard.press('Enter')
      await page.click('[data-testid="option-form-submit-btn"]')
      await page.waitForTimeout(300)
      assert.equal(
        state.capturedOptionRenames.length,
        0,
        'Editing shared option values MUST NOT call POST /admin/product-options/:id'
      )

      // P1-2: Newly added option MUST send `is_exclusive: true`!
      await page.click('[data-testid="add-option-btn"]')
      await page.fill('[data-testid="option-form-title-input"]', 'Clasp')
      await page.fill('[data-testid="option-combobox-input"]', 'Box')
      await page.keyboard.press('Enter')
      await page.fill('[data-testid="option-combobox-input"]', 'Lobster')
      await page.keyboard.press('Enter')
      await page.click('[data-testid="option-form-submit-btn"]')
      await page.waitForTimeout(250)
      const addBatch = state.capturedOptionBatches.find(b => Array.isArray(b.body.add))
      assert.ok(addBatch)
      assert.deepEqual(addBatch.body.add, [
        { title: 'Clasp', values: ['Box', 'Lobster'], is_exclusive: true },
      ])

      // Remove exclusive option `Clasp` with two-step confirmation so variant option set stays clean
      const addedOptRow = page.locator('[data-testid^="product-option-row-opt_"]').last()
      const addedOptId = (await addedOptRow.getAttribute('data-testid'))!.replace('product-option-row-', '')
      await page.click(`[data-testid="delete-option-btn-${addedOptId}"]`)
      await page.click(`[data-testid="confirm-delete-option-btn-${addedOptId}"]`)
      await page.waitForSelector(`[data-testid="product-option-row-${addedOptId}"]`, { state: 'detached' })

      // Switch back to Basic tab -> unsaved title AND sales channel toggle MUST STILL BE PRESENT!
      await page.click('[data-testid="product-sheet-tab-basic"]')
      assert.equal(
        await page.locator('[data-testid="product-title-input"]').inputValue(),
        'Unsaved Draft Title XYZ',
        'Option refresh MUST NOT wipe unsaved basic-tab title draft!'
      )
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_default_empty"]').getAttribute('data-state'),
        'checked',
        'Option refresh MUST NOT wipe unsaved sales channel toggle!'
      )

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 4. P0-2: Cross-instance / cross-product module-level inventory write lock (shared iitem_tennis_18)
    await t.test('4. P0-2 Cross-instance inventory write lock prevents stale 12 overwrite across shared-SKU products', async () => {
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')

      // Verify real GET /admin/inventory-items was called (P1-1)
      assert.ok(
        state.capturedInventoryItemsGets.some(g => g.ids.includes('iitem_tennis_18')),
        'Must call real GET /admin/inventory-items for authoritative stock levels'
      )

      // Delay first write (12 -> 25) on Product A (`prod_tennis`)
      state.delayNextInventoryPostKey = 'iitem_tennis_18:sloc_365d_wh'
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]', '25')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_365d_wh"]')
      await page.waitForSelector('[data-testid="stock-inflight-var_tennis_18-sloc_365d_wh"]')

      // Close Product A while write 25 is STILL in-flight, and open Product B (`prod_tennis_twin`) sharing `iitem_tennis_18`!
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      await page.click('[data-testid="edit-product-btn-prod_tennis_twin"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForTimeout(150)

      // Product B MUST be waiting for the in-flight write (MUST NOT expose editable stale 12!)
      assert.equal(
        await page.locator('[data-testid="stock-qty-input-var_twin_18-sloc_365d_wh"]').count(),
        0,
        'Product B MUST await in-flight write on shared iitem_tennis_18 before allowing edits!'
      )

      // Release delayed write (25) -> Product B immediately loads fresh authoritative 25!
      state.releaseDelayedInventoryPost?.()
      state.releaseDelayedInventoryPost = null
      await page.waitForSelector('[data-testid="stock-level-stats-var_twin_18-sloc_365d_wh"]')
      const twinStats = await page
        .locator('[data-testid="stock-level-stats-var_twin_18-sloc_365d_wh"]')
        .innerText()
      assert.ok(twinStats.includes('25') && twinStats.includes('23'), `Expected 25/23, got: ${twinStats}`)

      // Now update 25 -> 34 on Product B -> server settles cleanly at 34!
      await page.fill('[data-testid="stock-qty-input-var_twin_18-sloc_365d_wh"]', '34')
      await page.click('[data-testid="stock-qty-save-var_twin_18-sloc_365d_wh"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="stock-level-stats-var_twin_18-sloc_365d_wh"]')
        return Boolean(el && el.textContent?.includes('34') && el.textContent?.includes('32'))
      })
      assert.equal(inventoryItems.iitem_tennis_18.location_levels[0].stocked_quantity, 34)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 5. P1-1: Inventory 503 locks manage_inventory toggle + untouched manage_inventory omitted + re-enable reuses SKU item (zero IDX_inventory_item_sku!)
    await t.test('5. P1-1 Inventory 503 locks manage_inventory toggle, untouched toggle omitted, and re-enabling relinks existing SKU item', async () => {
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')

      // Inject 503 on GET /admin/inventory-items -> stock edits AND manage_inventory toggle locked!
      state.failNextInventoryItemsGet503 = true
      await page.click('[data-testid="variant-inventory-refresh-btn"]')
      await page.waitForSelector('[data-testid="variant-inventory-load-error"]')

      await page.click('[data-testid="edit-variant-btn-var_tennis_18"]')
      await page.waitForSelector('[data-testid="variant-form-manage-inventory-locked"]')
      assert.equal(
        await page.locator('[data-testid="variant-form-manage-inventory-switch"]').isDisabled(),
        true,
        'manage_inventory switch MUST be disabled when inventory GET returned 503'
      )

      // Saving title while 503 active MUST omit `manage_inventory` from payload!
      await page.fill('[data-testid="variant-form-title-input"]', '18 inch Safe Edit')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)
      const safeVarUpd = state.capturedVariantUpdates[state.capturedVariantUpdates.length - 1]
      assert.equal(
        'manage_inventory' in safeVarUpd.body,
        false,
        'Untouched manage_inventory MUST be omitted from variant update payload'
      )

      // Recover inventory, toggle manage_inventory OFF then back ON -> relinks existing iitem_tennis_18 by SKU with zero 409 IDX_inventory_item_sku!
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
      await page.click('[data-testid="edit-variant-btn-var_tennis_18"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)

      await page.click('[data-testid="edit-variant-btn-var_tennis_18"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')

      assert.equal(state.capturedVariantInventoryLinks.length, 1)
      assert.deepEqual(state.capturedVariantInventoryLinks[0].body, {
        inventory_item_id: 'iitem_tennis_18',
        required_quantity: 1,
      })
      const restoredStats = await page
        .locator('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
        .innerText()
      assert.ok(restoredStats.includes('34'), `Expected restored 34 units, got: ${restoredStats}`)

      // Also verify non-negative integer validation & creating missing location level at Secondary Depot
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]', '-2')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_365d_wh"]')
      await page.waitForSelector('[data-testid="stock-qty-error-var_tennis_18-sloc_365d_wh"]')

      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_secondary"]', '8')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_secondary"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_secondary"]')
      assert.equal(state.capturedInventoryLevelCreates.length, 1)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 6. P1-5: Full pagination for >100 variants (101 variants all rendered, never silently truncated at 100!)
    await t.test('6. P1-5 Variants & inventory panel paginates all 101 variants without truncating at 100', async () => {
      await page.click('[data-testid="edit-product-btn-prod_many_variants"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="variant-inventory-card-var_bulk_101"]')

      const countText = await page.locator('[data-testid="variant-inventory-count"]').innerText()
      assert.equal(countText.trim(), '101', `Expected 101 variants, got: ${countText}`)
      assert.equal(await page.locator('[data-testid="variant-inventory-card-var_bulk_001"]').count(), 1)
      assert.equal(await page.locator('[data-testid="variant-inventory-card-var_bulk_101"]').count(), 1)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 7. TagManagerDialog CRUD + Non-superadmin RBAC + zero backdrop-blur
    await t.test('7. TagManagerDialog CRUD, non-superadmin RBAC (zero 403), and zero backdrop-blur', async () => {
      await page.click('[data-testid="manage-tags-btn"]')
      await page.waitForSelector('[data-testid="tag-manager-dialog"]')
      await page.fill('[data-testid="tag-manager-create-input"]', 'ready-to-ship')
      await page.click('[data-testid="tag-manager-create-btn"]')
      await page.waitForFunction(() =>
        Boolean(document.querySelector('[data-testid="tag-manager-dialog"]')?.textContent?.includes('ready-to-ship'))
      )
      const createdRow = page.locator('[data-testid^="tag-manager-row-ptag_"]').first()
      const createdTagId = (await createdRow.getAttribute('data-testid'))!.replace('tag-manager-row-', '')
      await page.click(`[data-testid="tag-manager-delete-${createdTagId}"]`)
      await page.click(`[data-testid="tag-manager-confirm-delete-${createdTagId}"]`)
      await page.waitForSelector(`[data-testid="tag-manager-row-${createdTagId}"]`, { state: 'detached' })
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="tag-manager-dialog"]', { state: 'detached' })

      const check = await page.evaluate(() => {
        let blurCount = 0
        for (const el of document.querySelectorAll('*')) {
          const st = getComputedStyle(el)
          const bf = st.backdropFilter || (st as unknown as Record<string, string>).webkitBackdropFilter
          if (bf && bf !== 'none') blurCount++
        }
        return {
          blurCount,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        }
      })
      assert.equal(check.blurCount, 0)
      assert.equal(check.overflow, false)

      // Non-superadmin staff read-only enforcement (zero doomed 403 requests to /admin/inventory-items or /admin/stock-locations!)
      const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const staffPage = await staffCtx.newPage()
      staffPage.setDefaultTimeout(12_000)

      await loginWithPassword(staffPage, 'ada@365d4u.com')
      await staffPage.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await staffPage.waitForSelector('[data-testid="products-readonly-badge"]')

      await staffPage.click('[data-testid="edit-product-btn-prod_tennis"]')
      await staffPage.waitForSelector('[data-testid="product-editor-sheet"]')
      await staffPage.click('[data-testid="product-sheet-tab-variants"]')
      await staffPage.waitForSelector('[data-testid="variants-readonly-alert"]')
      await staffPage.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
      assert.equal(await staffPage.locator('[data-testid="add-option-btn"]').count(), 0)
      assert.equal(await staffPage.locator('[data-testid="add-variant-btn"]').count(), 0)
      assert.equal(await staffPage.locator('[data-testid^="stock-qty-input-"]').count(), 0)
      assert.deepEqual(state.forbiddenHits, [], 'Non-superadmin must not fire doomed 403 requests')

      await staffCtx.close()
    })

    // 8. R2 Edge Cases: P1-A cross-location stale snapshot, P1-B no-SKU & cross-SKU qty=2 restore + block, P1-D incomplete pagination hard-lock
    await t.test('8. R2 Edge Cases: P1-A cross-location level merge, P1-B exact (item, qty) restore & block, P1-D incomplete pagination hard-lock', async () => {
      await page.click('[data-testid="edit-product-btn-prod_r2_edge"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      // Verify explicit null subtitle/description/thumbnail loaded cleanly (not blocked as missing keys!)
      assert.equal(await page.locator('[data-testid="product-title-input"]').inputValue(), 'R2 Edge Case Product')

      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_365d_wh"]')

      // P1-A: Delay Location A (12 -> 25) returning STALE snapshot omitting Location B, while creating Location B (14)!
      state.delayNextInventoryPostKey = 'iitem_r2_loc:sloc_365d_wh'
      state.returnStaleSnapshotForDelayedInventoryPost = true
      await page.fill('[data-testid="stock-qty-input-var_r2_cross_loc-sloc_365d_wh"]', '25')
      await page.click('[data-testid="stock-qty-save-var_r2_cross_loc-sloc_365d_wh"]')
      await page.waitForSelector('[data-testid="stock-inflight-var_r2_cross_loc-sloc_365d_wh"]')

      // Create Location B (14) while Location A is in-flight
      await page.fill('[data-testid="stock-qty-input-var_r2_cross_loc-sloc_secondary"]', '14')
      await page.click('[data-testid="stock-qty-save-var_r2_cross_loc-sloc_secondary"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_secondary"]')

      // Release delayed Location A (returning stale snapshot WITHOUT Location B!) -> Location B MUST stay 14!
      state.releaseDelayedInventoryPost?.()
      state.releaseDelayedInventoryPost = null
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_365d_wh"]')
        return Boolean(el && el.textContent?.includes('25'))
      })
      const locBStatsAfterStaleA = await page
        .locator('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_secondary"]')
        .innerText()
      assert.ok(
        locBStatsAfterStaleA.includes('14'),
        `Location B MUST stay 14 after stale Location A snapshot, got: ${locBStatsAfterStaleA}`
      )

      // Manual Refresh + update Location B 14 -> 33 MUST use UPDATE (zero duplicate CREATE 400!)
      const createsBeforeLocBUpdate = state.capturedInventoryLevelCreates.length
      await page.click('[data-testid="variant-inventory-refresh-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_secondary"]')
      await page.fill('[data-testid="stock-qty-input-var_r2_cross_loc-sloc_secondary"]', '33')
      await page.click('[data-testid="stock-qty-save-var_r2_cross_loc-sloc_secondary"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_secondary"]')
        return Boolean(el && el.textContent?.includes('33'))
      })
      assert.equal(
        state.capturedInventoryLevelCreates.length,
        createsBeforeLocBUpdate,
        'Updating Location B 14->33 must call UPDATE, never duplicate CREATE!'
      )

      // P1-B Case 1: No-SKU variant (33 units) OFF -> ON restores exact iitem_r2_nosku with 33 units!
      await page.click('[data-testid="edit-variant-btn-var_r2_nosku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)

      await page.click('[data-testid="edit-variant-btn-var_r2_nosku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_nosku-sloc_365d_wh"]')
      const noSkuRestored = await page
        .locator('[data-testid="stock-level-stats-var_r2_nosku-sloc_365d_wh"]')
        .innerText()
      assert.ok(noSkuRestored.includes('33'), `No-SKU variant must retain 33 units, got: ${noSkuRestored}`)

      // P1-B Case 2: Cross-SKU shared variant (required_quantity=2, 25 units) OFF -> ON restores exact item & required_quantity=2!
      await page.click('[data-testid="edit-variant-btn-var_r2_cross_sku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)

      await page.click('[data-testid="edit-variant-btn-var_r2_cross_sku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_cross_sku-sloc_365d_wh"]')
      const lastLink = state.capturedVariantInventoryLinks[state.capturedVariantInventoryLinks.length - 1]
      assert.deepEqual(lastLink.body, {
        inventory_item_id: 'iitem_r2_shared_other',
        required_quantity: 2,
      })

      // P1-B Case 3: Pre-disabled no-SKU variant without prior link history -> BLOCKED from auto-creating empty item!
      const updatesBeforeBlock = state.capturedVariantUpdates.length
      await page.click('[data-testid="edit-variant-btn-var_r2_unrec_nosku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="variant-form-restore-blocked-error"]')
      assert.equal(
        state.capturedVariantUpdates.length,
        updatesBeforeBlock,
        'Unrecoverable no-SKU variant must NOT send manage_inventory: true'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="variant-form-dialog"]', { state: 'detached' })

      // P1-A Case 4: Decimal required_quantity (1.5) OFF -> ON preserves exact 1.5 (never rounded/reset to 1!)
      await page.click('[data-testid="edit-variant-btn-var_r2_decimal"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)

      await page.click('[data-testid="edit-variant-btn-var_r2_decimal"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_decimal-sloc_365d_wh"]')
      const decLink = state.capturedVariantInventoryLinks[state.capturedVariantInventoryLinks.length - 1]
      assert.deepEqual(decLink.body, {
        inventory_item_id: 'iitem_r2_decimal',
        required_quantity: 1.5,
      })
      assert.ok(decLink.fields?.includes('*inventory_items'))

      // P1-A Case 5: Multi-link (A:2, B:3) partial failure on B -> refresh must NOT overwrite pending target -> retry only posts missing B:3 then enables tracking!
      await page.click('[data-testid="edit-variant-btn-var_r2_multi_link"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(250)

      state.failNextVariantInventoryLinkForItemId = 'iitem_r2_multi_b'
      const linksBeforeMultiRetry = state.capturedVariantInventoryLinks.length
      await page.click('[data-testid="edit-variant-btn-var_r2_multi_link"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(300)

      // Link A succeeded, Link B hit injected 503 -> tracking MUST still be OFF on server!
      assert.equal(state.capturedVariantInventoryLinks.length, linksBeforeMultiRetry + 1)
      assert.deepEqual(state.capturedVariantInventoryLinks[linksBeforeMultiRetry].body, {
        inventory_item_id: 'iitem_r2_multi_a',
        required_quantity: 2,
      })
      const r2ProdDuringPartial = products.find(p => p.id === 'prod_r2_edge')!
      const multiVarDuringPartial = (r2ProdDuringPartial.variants as Array<Record<string, unknown>>).find(
        v => v.id === 'var_r2_multi_link'
      )!
      assert.equal(multiVarDuringPartial.manage_inventory, false)

      // Close dialog and Refresh so panel reloads partial `[iitem_r2_multi_a:2]` with `manage_inventory: false`!
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="variant-form-dialog"]', { state: 'detached' })
      await page.click('[data-testid="variant-inventory-refresh-btn"]')
      await page.waitForSelector('[data-testid="variant-inventory-card-var_r2_multi_link"]')

      // Reopen Edit & retry ON -> MUST remember full target [A:2, B:3], post ONLY missing B:3, then set manage_inventory=true!
      const linksBeforeSecondAttempt = state.capturedVariantInventoryLinks.length
      await page.click('[data-testid="edit-variant-btn-var_r2_multi_link"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_multi_link-sloc_365d_wh"]')
      assert.equal(state.capturedVariantInventoryLinks.length, linksBeforeSecondAttempt + 1)
      assert.deepEqual(state.capturedVariantInventoryLinks[linksBeforeSecondAttempt].body, {
        inventory_item_id: 'iitem_r2_multi_b',
        required_quantity: 3,
      })
      const r2ProdAfterRetry = products.find(p => p.id === 'prod_r2_edge')!
      const multiVarAfterRetry = (r2ProdAfterRetry.variants as Array<Record<string, unknown>>).find(
        v => v.id === 'var_r2_multi_link'
      )!
      assert.equal(multiVarAfterRetry.manage_inventory, true)
      assert.deepEqual(
        (multiVarAfterRetry.inventory_items as Array<Record<string, unknown>>).map(l => ({
          id: l.inventory_item_id,
          qty: l.required_quantity,
        })),
        [
          { id: 'iitem_r2_multi_a', qty: 2 },
          { id: 'iitem_r2_multi_b', qty: 3 },
        ]
      )

      // P1-A Case 6: Pre-disabled SAME-SKU variant (`TENNIS-18` exists on server!) with NO history -> MUST block, NEVER guess required_quantity: 1!
      const linksBeforeSameSkuBlock = state.capturedVariantInventoryLinks.length
      const updatesBeforeSameSkuBlock = state.capturedVariantUpdates.length
      await page.click('[data-testid="edit-variant-btn-var_r2_unrec_same_sku"]')
      await page.click('[data-testid="variant-form-manage-inventory-switch"]')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForSelector('[data-testid="variant-form-restore-blocked-error"]')
      assert.equal(
        state.capturedVariantInventoryLinks.length,
        linksBeforeSameSkuBlock,
        'Same-SKU variant without history MUST NOT auto-link with guessed quantity 1'
      )
      assert.equal(
        state.capturedVariantUpdates.length,
        updatesBeforeSameSkuBlock,
        'Same-SKU variant without history MUST NOT enable manage_inventory'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="variant-form-dialog"]', { state: 'detached' })

      // P1-D + P1-B: Incomplete/stalled variant pagination (`count: 150`, page 2 empty) MUST throw & hard-lock ALL stock AND variant Add/Edit/Delete writes until Retry succeeds!
      state.stallVariantsPaginationForId = 'prod_r2_edge'
      await page.click('[data-testid="variant-inventory-refresh-btn"]')
      await page.waitForSelector('[data-testid="variant-inventory-load-error"]')
      assert.equal(
        await page.locator('[data-testid="variant-inventory-load-error"]').getAttribute('data-error-code'),
        'PAGINATION_INCOMPLETE'
      )
      assert.equal(await page.locator('[data-testid="stock-qty-input-var_r2_cross_loc-sloc_365d_wh"]').count(), 0)
      assert.equal(
        await page.locator('[data-testid="add-variant-btn"]').isDisabled(),
        true,
        'Add variant button MUST be disabled on PAGINATION_INCOMPLETE'
      )
      assert.equal(
        await page.locator('[data-testid="edit-variant-btn-var_r2_cross_loc"]').isDisabled(),
        true,
        'Edit variant button MUST be disabled on PAGINATION_INCOMPLETE'
      )
      assert.equal(
        await page.locator('[data-testid="delete-variant-btn-var_r2_cross_loc"]').isDisabled(),
        true,
        'Delete variant button MUST be disabled on PAGINATION_INCOMPLETE'
      )

      // Clear pagination stall & Retry -> ALL variant write buttons unlock cleanly!
      state.stallVariantsPaginationForId = null
      await page.click('[data-testid="variant-inventory-retry-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_r2_cross_loc-sloc_365d_wh"]')
      assert.equal(await page.locator('[data-testid="add-variant-btn"]').isDisabled(), false)
      assert.equal(await page.locator('[data-testid="edit-variant-btn-var_r2_cross_loc"]').isDisabled(), false)
      assert.equal(await page.locator('[data-testid="delete-variant-btn-var_r2_cross_loc"]').isDisabled(), false)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 9. Item 318: Single enabled sales channel read-only lock, disabled filtering, multi-channel recovery & 0-channel save guard
    await t.test('9. Single sales channel read-only lock, disabled filtering, multi-channel restore, and 0-channel save block', async () => {
      products.unshift(
        {
          id: 'prod_legacy_unassigned',
          title: 'Legacy Unassigned Pendant',
          subtitle: 'No channel yet',
          handle: 'legacy-unassigned-pendant',
          status: 'published',
          description: 'Historical product with zero sales channels.',
          thumbnail: null,
          images: [],
          categories: [],
          tags: [],
          sales_channels: [],
          options: [{ id: 'opt_lu', title: 'Style', is_exclusive: true, values: [{ id: 'ov_lu', value: 'Default' }] }],
          variants: [{ id: 'var_lu', title: 'Default', sku: 'LEG-UN-1', manage_inventory: false, prices: [{ id: 'pr_lu', currency_code: 'usd', amount: 180 }], options: [], inventory_items: [] }],
          metadata: {},
        },
        {
          id: 'prod_legacy_disabled_sc',
          title: 'Legacy Disabled Channel Ring',
          subtitle: 'Bound to disabled channel',
          handle: 'legacy-disabled-channel-ring',
          status: 'published',
          description: 'Historical product bound only to disabled Default Sales Channel.',
          thumbnail: null,
          images: [],
          categories: [],
          tags: [],
          sales_channels: [
            { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: true },
          ],
          options: [{ id: 'opt_ld', title: 'Style', is_exclusive: true, values: [{ id: 'ov_ld', value: 'Default' }] }],
          variants: [{ id: 'var_ld', title: 'Default', sku: 'LEG-DIS-1', manage_inventory: false, prices: [{ id: 'pr_ld', currency_code: 'usd', amount: 220 }], options: [], inventory_items: [] }],
          metadata: {},
        }
      )

      // 9a. Single enabled channel (365D4U Storefront) + disabled Default Sales Channel filtered out
      state.salesChannelsOverride = [
        { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: true },
        { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
      ]
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })

      // Create product in single-channel mode: read-only locked card, ZERO checkboxes, disabled channel hidden, submits sole channel ID
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="sales-channel-single-locked"]')
      assert.equal(
        await page.locator('[data-testid="sales-channel-locked-name"]').textContent(),
        '365D4U Storefront'
      )
      assert.equal(
        await page.locator('[data-testid="product-sales-channels-section"] button[role="checkbox"]').count(),
        0,
        'Single-channel mode MUST NOT render any uncheckable checkbox'
      )
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_default_empty"]').count(),
        0,
        'Disabled channel MUST be filtered out'
      )
      const createsBeforeSingle = state.capturedProductCreates.length
      await page.fill('[data-testid="product-title-input"]', 'Single Channel Guard Necklace')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedProductCreates.length, createsBeforeSingle + 1)
      assert.deepEqual(
        state.capturedProductCreates[createsBeforeSingle].sales_channels,
        [{ id: 'sc_365d_storefront' }]
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Edit historical unassigned product (sales_channels: []) -> locked card + auto-assign notice + save ALWAYS carries sole channel ID
      await page.click('[data-testid="edit-product-btn-prod_legacy_unassigned"]')
      await page.waitForSelector('[data-testid="sales-channel-single-locked"]')
      await page.waitForSelector('[data-testid="sales-channel-auto-assign-notice"]')
      assert.equal(
        await page.locator('[data-testid="product-sales-channels-section"] button[role="checkbox"]').count(),
        0
      )
      const updatesBeforeUnassigned = state.capturedProductUpdates.length
      await page.fill('[data-testid="product-subtitle-input"]', 'Auto-assigned on save')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedProductUpdates.length, updatesBeforeUnassigned + 1)
      assert.deepEqual(
        state.capturedProductUpdates[updatesBeforeUnassigned].body.sales_channels,
        [{ id: 'sc_365d_storefront' }],
        'Single-channel edit MUST always send the sole enabled sales channel ID'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Edit historical product bound to disabled channel -> shows read-only disabled notice (no checkbox) and migrates to sole channel on save
      await page.click('[data-testid="edit-product-btn-prod_legacy_disabled_sc"]')
      await page.waitForSelector('[data-testid="sales-channel-single-locked"]')
      await page.waitForSelector('[data-testid="sales-channel-disabled-bound-notice"]')
      await page.waitForSelector('[data-testid="sales-channel-disabled-item-sc_default_empty"]')
      assert.equal(
        await page.locator('[data-testid="product-sales-channels-section"] button[role="checkbox"]').count(),
        0
      )
      const updatesBeforeDisabledMigrate = state.capturedProductUpdates.length
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedProductUpdates.length, updatesBeforeDisabledMigrate + 1)
      assert.deepEqual(
        state.capturedProductUpdates[updatesBeforeDisabledMigrate].body.sales_channels,
        [{ id: 'sc_365d_storefront' }],
        'Saving disabled-bound product in single-channel mode MUST migrate to sole enabled channel'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // 9b. Multi-channel mode (>1 enabled + 1 disabled): restores checkboxes, hides disabled from options, blocks zero selection, allows removing legacy disabled binding
      const legacyDisabledRec = products.find(p => p.id === 'prod_legacy_disabled_sc')!
      legacyDisabledRec.sales_channels = [
        { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
        { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: true },
      ]
      state.salesChannelsOverride = [
        { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: true },
        { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
        { id: 'sc_wholesale', name: 'Wholesale Portal', is_disabled: false },
      ]
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })

      await page.click('[data-testid="edit-product-btn-prod_legacy_disabled_sc"]')
      await page.waitForSelector('[data-testid="sales-channel-multi-list"]')
      assert.equal(await page.locator('[data-testid="sales-channel-single-locked"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sales-channel-checkbox-sc_365d_storefront"]').count(), 1)
      assert.equal(await page.locator('[data-testid="sales-channel-checkbox-sc_wholesale"]').count(), 1)
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_default_empty"]').count(),
        0,
        'Disabled channel MUST NOT appear as a selectable checkbox in multi-channel mode'
      )
      await page.waitForSelector('[data-testid="sales-channel-disabled-item-sc_default_empty"]')
      await page.click('[data-testid="remove-disabled-sales-channel-sc_default_empty"]')
      await page.waitForSelector('[data-testid="sales-channel-disabled-item-sc_default_empty"]', {
        state: 'detached',
      })

      // Unchecking last enabled channel MUST show warning & disable Save button (cannot submit sales_channels: [])
      await page.click('[data-testid="sales-channel-checkbox-sc_365d_storefront"]')
      await page.waitForSelector('[data-testid="sales-channel-empty-warning"]')
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        true,
        'Multi-channel edit MUST block saving when 0 enabled channels are selected'
      )

      // Re-select enabled channel -> Save unlocks and persists clean enabled-only channel list!
      await page.click('[data-testid="sales-channel-checkbox-sc_wholesale"]')
      assert.equal(await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(), false)
      const updatesBeforeMultiSave = state.capturedProductUpdates.length
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedProductUpdates.length, updatesBeforeMultiSave + 1)
      assert.deepEqual(
        state.capturedProductUpdates[updatesBeforeMultiSave].body.sales_channels,
        [{ id: 'sc_wholesale' }]
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // 9c. Zero enabled channels (all disabled) -> explicit alert & blocks BOTH Create and Edit until recovered!
      state.salesChannelsOverride = [
        { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: true },
        { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: true },
      ]
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })

      // Create blocked when 0 enabled channels
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="editor-sales-channels-empty-error"]')
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        true,
        'Create MUST be blocked when 0 enabled sales channels exist'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Edit blocked when 0 enabled channels, then recovers on Retry when 1 enabled channel returns
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="editor-sales-channels-empty-error"]')
      assert.equal(
        await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(),
        true,
        'Edit MUST be blocked when 0 enabled sales channels exist'
      )
      state.salesChannelsOverride = [
        { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
      ]
      await page.click('[data-testid="editor-sales-channels-retry-btn"]')
      await page.waitForSelector('[data-testid="sales-channel-single-locked"]')
      assert.equal(await page.locator('[data-testid="save-product-basic-btn"]').isDisabled(), false)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Restore default overrides
      state.salesChannelsOverride = null
      state.storesOverride = null
    })

    // Sanity-check prod_tennis still has its edited relations intact
    const serverProd = products.find(p => p.id === 'prod_tennis')!
    assert.equal((serverProd.categories as unknown[]).length, 2)

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
