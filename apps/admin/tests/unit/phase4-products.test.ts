import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  awaitInFlightInventoryWritesForItemIds,
  buildCreateProductInitialVariants,
  buildLosslessVariantUpdatePayload,
  buildOptionValuesBatchDiff,
  enqueueInventoryLevelWrite,
  extractVariantOptionMap,
  extractVariantPrimaryInventoryItem,
  hasBareFieldToken,
  isInventoryWriteInFlight,
  mergeAuthoritativeInventoryItemsIntoVariants,
  mergePartialProductPreservingRelations,
  orderLocationsWithDefaultFirst,
  parseCommaSeparatedOptionValues,
  parseNonNegativeInventoryQuantity,
  PHASE4_PRODUCT_DETAIL_FIELDS,
  PHASE4_VARIANT_INVENTORY_FIELDS,
  resetInventoryWriteQueueForTests,
  resolveDefaultCreateSalesChannelIds,
  resolveInventoryLevelMutation,
  resolveStoreDefaults,
  subscribeInventoryWriteEvents,
  validateProductDetailIntegrity,
  type AdminInventoryItem,
  type AdminSalesChannel,
  type AdminStoreRecord,
  type InventoryWriteEvent,
  type Phase4ProductDetail,
  type Phase4ProductVariant,
} from '../../src/lib/phase4-catalog-api.ts'

test('Phase 4B proxy-guard allows inventory-items, stock-locations, and product-options while blocking traversal', () => {
  for (const segs of [
    ['inventory-items'],
    ['inventory-items', 'iitem_01', 'location-levels'],
    ['inventory-items', 'iitem_01', 'location-levels', 'sloc_warehouse'],
    ['stock-locations'],
    ['product-options', 'opt_01'],
    ['products', 'prod_01', 'options', 'batch'],
    ['products', 'prod_01', 'variants', 'var_01'],
    ['product-tags', 'ptag_01'],
    ['stores'],
    ['sales-channels'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(segs)} to be allowed`)
  }

  for (const segs of [
    ['inventory-items', '..', 'secret'],
    ['stock-locations', 'sloc_1%2f..'],
    ['uploads'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be rejected`)
  }
})

test('resolveDefaultCreateSalesChannelIds picks store default_sales_channel_id (365D4U Storefront), never unrelated Default Sales Channel', () => {
  const stores: AdminStoreRecord[] = [
    {
      id: 'store_01',
      name: '365D4U',
      default_sales_channel_id: 'sc_365d_storefront',
      default_location_id: 'sloc_365d_wh',
    },
  ]
  const channels: AdminSalesChannel[] = [
    { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: false },
    { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
  ]

  const defaults = resolveStoreDefaults(stores)
  assert.equal(defaults.defaultSalesChannelId, 'sc_365d_storefront')
  assert.equal(defaults.defaultLocationId, 'sloc_365d_wh')

  assert.deepEqual(
    resolveDefaultCreateSalesChannelIds(stores, channels),
    ['sc_365d_storefront'],
    'Must select 365D4U Storefront, never the empty Default Sales Channel'
  )

  // Missing default_sales_channel_id must NOT guess Default Sales Channel
  assert.deepEqual(
    resolveDefaultCreateSalesChannelIds(
      [{ id: 'store_02', name: 'No Default', default_sales_channel_id: null }],
      channels
    ),
    []
  )

  // Disabled default channel must NOT be auto-selected
  assert.deepEqual(
    resolveDefaultCreateSalesChannelIds(stores, [
      { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: false },
      { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: true },
    ]),
    []
  )
})

test('buildCreateProductInitialVariants generates 1-to-N variants with unique SKUs from comma-separated values', () => {
  assert.deepEqual(
    parseCommaSeparatedOptionValues('16 inch, 18 inch，20 inch, 18 inch,  '),
    ['16 inch', '18 inch', '20 inch']
  )

  const single = buildCreateProductInitialVariants({
    optionTitle: 'Style',
    rawValues: 'Default',
    skuPrefix: 'PENDANT-01',
    initialUsdAmount: 249.5,
  })
  assert.equal(single.variants.length, 1)
  assert.deepEqual(single.variants[0], {
    title: 'Default',
    sku: 'PENDANT-01',
    manage_inventory: true,
    allow_backorder: false,
    options: { Style: 'Default' },
    prices: [{ currency_code: 'usd', amount: 249.5 }],
  })

  const multi = buildCreateProductInitialVariants({
    optionTitle: 'Length',
    rawValues: '16 inch, 18 inch, 20 inch',
    skuPrefix: 'CHAIN-14K',
    initialUsdAmount: 320,
  })
  assert.deepEqual(multi.values, ['16 inch', '18 inch', '20 inch'])
  assert.equal(multi.variants.length, 3)
  assert.deepEqual(
    multi.variants.map(v => ({ title: v.title, sku: v.sku, opt: v.options.Length, price: v.prices[0]?.amount })),
    [
      { title: '16 inch', sku: 'CHAIN-14K-16-INCH', opt: '16 inch', price: 320 },
      { title: '18 inch', sku: 'CHAIN-14K-18-INCH', opt: '18 inch', price: 320 },
      { title: '20 inch', sku: 'CHAIN-14K-20-INCH', opt: '20 inch', price: 320 },
    ]
  )
})

test('mergePartialProductPreservingRelations never wipes categories, tags, sales_channels, or images on stripped Medusa write responses', () => {
  const existing: Phase4ProductDetail = {
    id: 'prod_01',
    title: 'Tennis Chain',
    categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
    tags: [{ id: 'ptag_best', value: 'best-seller' }],
    sales_channels: [{ id: 'sc_storefront', name: '365D4U Storefront' }],
    images: [{ id: 'img_1', url: 'https://img.3654u.top/1.jpg' }],
    options: [{ id: 'opt_1', title: 'Length', values: [{ id: 'ov_1', value: '16 inch' }] }],
    variants: [{ id: 'var_1', title: '16 inch', sku: 'CH-16', prices: [] }],
    metadata: { custom_key: 'keep' },
  }

  // Stripped Medusa variant write response omits categories, tags, sales_channels, images
  const strippedIncoming: Partial<Phase4ProductDetail> = {
    id: 'prod_01',
    title: 'Tennis Chain',
    variants: [
      { id: 'var_1', title: '16 inch', sku: 'CH-16', prices: [] },
      { id: 'var_2', title: '18 inch', sku: 'CH-18', prices: [] },
    ],
  }

  const merged = mergePartialProductPreservingRelations(
    existing,
    strippedIncoming,
    'variants_and_options_only'
  )
  assert.ok(merged)
  assert.equal(merged.variants?.length, 2)
  assert.deepEqual(merged.categories, existing.categories)
  assert.deepEqual(merged.tags, existing.tags)
  assert.deepEqual(merged.sales_channels, existing.sales_channels)
  assert.deepEqual(merged.images, existing.images)
  assert.deepEqual(merged.metadata, existing.metadata)
})

test('buildOptionValuesBatchDiff computes Medusa 2.23.2 options/batch add and remove diffs accurately', () => {
  const diff = buildOptionValuesBatchDiff(
    {
      values: [
        { id: 'optval_16', value: '16 inch' },
        { id: 'optval_18', value: '18 inch' },
      ],
    },
    ['18 inch', '20 inch', '22 inch']
  )
  assert.equal(diff.hasChanges, true)
  assert.deepEqual(diff.add, [{ value: '20 inch' }, { value: '22 inch' }])
  assert.deepEqual(diff.remove, ['optval_16'])

  const noop = buildOptionValuesBatchDiff(
    { values: [{ id: 'optval_16', value: '16 inch' }] },
    ['16 inch']
  )
  assert.equal(noop.hasChanges, false)
})

test('buildLosslessVariantUpdatePayload preserves multi-currency, tiered, and rule prices (P0-1)', () => {
  const multiPriceVariant: Phase4ProductVariant = {
    id: 'var_multi',
    title: '18 inch',
    sku: 'CH-18',
    manage_inventory: true,
    allow_backorder: false,
    options: [{ id: 'ov_18', value: '18 inch', option_id: 'opt_len' }],
    prices: [
      { id: 'pr_usd', currency_code: 'usd', amount: 250 },
      { id: 'pr_eur', currency_code: 'eur', amount: 230 },
      { id: 'pr_reg', currency_code: 'usd', amount: 240, rules: { region_id: 'reg_us' } },
      { id: 'pr_tier', currency_code: 'usd', amount: 220, min_quantity: 5, max_quantity: 20 },
    ],
  }

  // Option extraction resolves option title from product options
  assert.deepEqual(
    extractVariantOptionMap(multiPriceVariant, [{ id: 'opt_len', title: 'Length', values: [] }]),
    { Length: '18 inch' }
  )

  // Metadata-only update omits `prices` AND omits untouched `manage_inventory` (P0-1 + P1-1)
  const metaOnly = buildLosslessVariantUpdatePayload(multiPriceVariant, {
    title: '18 inch V2',
    sku: 'CH-18-V2',
    allow_backorder: true,
    options: { Length: '18 inch' },
  })
  assert.equal(metaOnly.ok, true)
  if (metaOnly.ok) {
    assert.equal('prices' in metaOnly.payload, false, 'Untouched prices must be omitted')
    assert.equal(
      'manage_inventory' in metaOnly.payload,
      false,
      'Untouched manage_inventory must be omitted to avoid unintended SKU unlinking'
    )
    assert.equal(metaOnly.payload.allow_backorder, true)
  }

  // Price update preserves all 4 prices and omits `rules` on existing prices with `id`
  const withPrice = buildLosslessVariantUpdatePayload(multiPriceVariant, {
    title: '18 inch',
    sku: 'CH-18',
    manage_inventory: true,
    allow_backorder: false,
    newBaseUsdAmount: 299,
  })
  assert.equal(withPrice.ok, true)
  if (withPrice.ok) {
    const prices = withPrice.payload.prices as Array<Record<string, unknown>>
    assert.equal(prices.length, 4)
    assert.equal(prices[0].id, 'pr_usd')
    assert.equal(prices[0].amount, 299)
    assert.equal(prices[1].id, 'pr_eur')
    assert.equal(prices[2].id, 'pr_reg')
    assert.equal('rules' in prices[2], false)
    assert.equal(prices[3].id, 'pr_tier')
  }

  // Non-USD-only variant blocks price overwrite while allowing metadata-only save
  const jpyOnly: Phase4ProductVariant = {
    id: 'var_jpy',
    title: 'JP Edition',
    prices: [{ id: 'pr_jpy', currency_code: 'jpy', amount: 42000 }],
  }
  const blocked = buildLosslessVariantUpdatePayload(jpyOnly, {
    title: 'JP Edition',
    sku: null,
    manage_inventory: true,
    allow_backorder: false,
    newBaseUsdAmount: 300,
  })
  assert.deepEqual(blocked, { ok: false, reason: 'protected_non_usd_prices' })

  // Completely unpriced variant safely accepts initial USD price
  const unpriced: Phase4ProductVariant = { id: 'var_empty', title: 'Empty', prices: [] }
  const initUsd = buildLosslessVariantUpdatePayload(unpriced, {
    title: 'Empty',
    sku: 'SKU-1',
    manage_inventory: true,
    allow_backorder: false,
    newBaseUsdAmount: 199,
  })
  assert.equal(initUsd.ok, true)
  if (initUsd.ok) {
    assert.deepEqual(initUsd.payload.prices, [{ currency_code: 'usd', amount: 199 }])
  }
})

test('parseNonNegativeInventoryQuantity & resolveInventoryLevelMutation validate integers and create vs update routes', () => {
  assert.deepEqual(parseNonNegativeInventoryQuantity('0'), { ok: true, value: 0 })
  assert.deepEqual(parseNonNegativeInventoryQuantity(' 42 '), { ok: true, value: 42 })
  assert.equal(parseNonNegativeInventoryQuantity('').ok, false)
  assert.equal(parseNonNegativeInventoryQuantity('-5').ok, false)
  assert.equal(parseNonNegativeInventoryQuantity('12.5').ok, false)
  assert.equal(parseNonNegativeInventoryQuantity('1e3').ok, false)
  assert.equal(parseNonNegativeInventoryQuantity('9999999999').ok, false)

  const invItem: AdminInventoryItem = {
    id: 'iitem_01',
    location_levels: [
      {
        id: 'ilev_01',
        inventory_item_id: 'iitem_01',
        location_id: 'sloc_wh_1',
        stocked_quantity: 10,
        reserved_quantity: 2,
        available_quantity: 8,
      },
    ],
  }

  assert.deepEqual(resolveInventoryLevelMutation(invItem, 'sloc_wh_1', 25), {
    mode: 'update',
    inventoryItemId: 'iitem_01',
    locationId: 'sloc_wh_1',
    body: { stocked_quantity: 25 },
  })

  assert.deepEqual(resolveInventoryLevelMutation(invItem, 'sloc_wh_2', 7), {
    mode: 'create',
    inventoryItemId: 'iitem_01',
    locationId: 'sloc_wh_2',
    body: { location_id: 'sloc_wh_2', stocked_quantity: 7 },
  })

  const extracted = extractVariantPrimaryInventoryItem({
    inventory_items: [{ inventory_item_id: 'iitem_01', inventory: invItem }],
  })
  assert.equal(extracted?.id, 'iitem_01')

  const ordered = orderLocationsWithDefaultFirst(
    [
      { id: 'sloc_b', name: 'Backup Warehouse' },
      { id: 'sloc_default', name: '365D4U Warehouse' },
      { id: 'sloc_a', name: 'Annex Warehouse' },
    ],
    'sloc_default'
  )
  assert.deepEqual(
    ordered.map(l => l.id),
    ['sloc_default', 'sloc_a', 'sloc_b']
  )
})

test('Phase 4B UI files contain zero forbidden backdrop-blur or backdrop-filter styles', () => {
  const files = [
    path.resolve(import.meta.dirname, '../../src/components/products/variant-inventory-panel.tsx'),
    path.resolve(import.meta.dirname, '../../src/components/products/tag-manager-dialog.tsx'),
    path.resolve(import.meta.dirname, '../../src/components/products/product-editor-sheet.tsx'),
    path.resolve(import.meta.dirname, '../../src/app/(console)/products/page.tsx'),
  ]
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter found in ${path.basename(file)}`
    )
  }
})

test('P0-1: PHASE4_PRODUCT_DETAIL_FIELDS & PHASE4_VARIANT_INVENTORY_FIELDS contain zero bare tokens and validateProductDetailIntegrity hard-locks incomplete payloads', () => {
  assert.equal(
    hasBareFieldToken(PHASE4_PRODUCT_DETAIL_FIELDS),
    false,
    `PHASE4_PRODUCT_DETAIL_FIELDS must only contain modifier-prefixed tokens, got: ${PHASE4_PRODUCT_DETAIL_FIELDS}`
  )
  assert.equal(
    hasBareFieldToken(PHASE4_VARIANT_INVENTORY_FIELDS),
    false,
    `PHASE4_VARIANT_INVENTORY_FIELDS must only contain modifier-prefixed tokens, got: ${PHASE4_VARIANT_INVENTORY_FIELDS}`
  )
  assert.equal(
    hasBareFieldToken('*categories,variants.prices.price_rules.attribute'),
    true,
    'Bare subfield token must be detected'
  )

  const okRes = validateProductDetailIntegrity(
    { id: 'prod_1', title: 'Chain', status: 'published', handle: 'chain' },
    'prod_1'
  )
  assert.equal(okRes.ok, true)

  // Stripped Medusa response when bare field broke FieldParser (missing title/status/handle!)
  const strippedRes = validateProductDetailIntegrity(
    { id: 'prod_1', categories: [], tags: [], variants: [], metadata: {} },
    'prod_1'
  )
  assert.equal(strippedRes.ok, false)
  if (!strippedRes.ok) {
    assert.deepEqual(strippedRes.missingFields, ['title', 'status', 'handle'])
  }
})

test('P0-2: Module-level inventory write queue strictly serializes overlapping writes per (inventory_item_id, location_id)', async () => {
  resetInventoryWriteQueueForTests()
  const executionOrder: string[] = []
  const events: InventoryWriteEvent[] = []
  const unsubscribe = subscribeInventoryWriteEvents(e => events.push(e))

  let releaseFirst!: () => void
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve
  })

  const p1 = enqueueInventoryLevelWrite('iitem_shared', 'sloc_wh', async () => {
    executionOrder.push('start:25')
    await firstGate
    executionOrder.push('end:25')
    return {
      inventory_item: {
        id: 'iitem_shared',
        location_levels: [
          {
            id: 'ilev_1',
            inventory_item_id: 'iitem_shared',
            location_id: 'sloc_wh',
            stocked_quantity: 25,
            reserved_quantity: 0,
            available_quantity: 25,
          },
        ],
      },
    }
  })

  const p2 = enqueueInventoryLevelWrite('iitem_shared', 'sloc_wh', async () => {
    executionOrder.push('start:34')
    executionOrder.push('end:34')
    return {
      inventory_item: {
        id: 'iitem_shared',
        location_levels: [
          {
            id: 'ilev_1',
            inventory_item_id: 'iitem_shared',
            location_id: 'sloc_wh',
            stocked_quantity: 34,
            reserved_quantity: 0,
            available_quantity: 34,
          },
        ],
      },
    }
  })

  await new Promise(resolve => setImmediate(resolve))
  assert.equal(isInventoryWriteInFlight('iitem_shared', 'sloc_wh'), true)
  assert.deepEqual(executionOrder, ['start:25'], 'Second write must wait until first settles')

  const waiter = awaitInFlightInventoryWritesForItemIds(['iitem_shared'])
  releaseFirst()
  await Promise.all([p1, p2, waiter])

  assert.deepEqual(executionOrder, ['start:25', 'end:25', 'start:34', 'end:34'])
  assert.equal(isInventoryWriteInFlight('iitem_shared', 'sloc_wh'), false)
  const settledEvents = events.filter(e => e.type === 'settled')
  assert.equal(settledEvents.length, 2)
  assert.equal(
    settledEvents[1].type === 'settled' ? settledEvents[1].updatedItem?.location_levels?.[0]?.stocked_quantity : null,
    34
  )
  unsubscribe()
  resetInventoryWriteQueueForTests()
})

test('P1-1 & P1-3: mergeAuthoritativeInventoryItemsIntoVariants overlays GET /admin/inventory-items and submittedOverrides prevents stale category revert', () => {
  const variants: Phase4ProductVariant[] = [
    {
      id: 'var_1',
      title: '18 inch',
      inventory_items: [{ variant_id: 'var_1', inventory_item_id: 'iitem_1', required_quantity: 1 }],
    },
  ]
  const authoritativeMap = new Map<string, AdminInventoryItem>([
    [
      'iitem_1',
      {
        id: 'iitem_1',
        sku: 'CH-18',
        location_levels: [
          {
            id: 'ilev_1',
            inventory_item_id: 'iitem_1',
            location_id: 'sloc_wh',
            stocked_quantity: 19,
            reserved_quantity: 1,
            available_quantity: 18,
          },
        ],
      },
    ],
  ])
  const mergedVars = mergeAuthoritativeInventoryItemsIntoVariants(variants, authoritativeMap)
  assert.equal(mergedVars[0].inventory_items?.[0]?.inventory?.location_levels?.[0]?.stocked_quantity, 19)

  // P1-3: Server omits categories on POST /admin/products/:id after switching A -> B; submittedOverrides MUST keep B!
  const before: Phase4ProductDetail = {
    id: 'prod_1',
    title: 'Chain',
    categories: [{ id: 'pcat_A', name: 'Category A', handle: 'cat-a' }],
  }
  const serverUpdateOmittingCategories: Partial<Phase4ProductDetail> = {
    id: 'prod_1',
    title: 'Chain',
  }
  const mergedAfterSave = mergePartialProductPreservingRelations(
    before,
    serverUpdateOmittingCategories,
    'full_preserving_undefined',
    { categories: [{ id: 'pcat_B', name: 'Category B', handle: 'cat-b' }] }
  )
  assert.deepEqual(
    mergedAfterSave?.categories?.map(c => c.id),
    ['pcat_B'],
    'Edited category B must NOT revert to stale pre-save category A'
  )
})
