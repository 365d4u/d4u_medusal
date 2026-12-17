import assert from 'node:assert/strict'
import test from 'node:test'
import { AdminApiError } from '../../src/lib/api-client.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  classifyPromotionMethodEditability,
  clearPriceListUnverified,
  countPromotionRules,
  DEFAULT_365D_IAM_PORTAL_URL,
  diffPriceListPricesForBatch,
  fetchAllPriceListPricesStrict,
  fetchAllPromotionsForStatusFilter,
  formatMarketingError,
  formatPromotionDiscountSummary,
  getLockedMarketingRecordIds,
  getUnverifiedPriceListIds,
  isUncertainWriteError,
  markPriceListUnverified,
  normalizePriceListPrice,
  normalizePromotionCode,
  priceListToFormState,
  promotionToFormState,
  resolveSafeIamPortalUrl,
  runMarketingRecordWrite,
  summarizePromotionRules,
  validateAndBuildPriceListPayload,
  validateAndBuildPriceListUpdatePayload,
  validateAndBuildPromotionCreatePayload,
  validateAndBuildPromotionUpdatePayload,
  validatePromotionCode,
  verifyBatchPriceListPricesResponse,
  verifyPriceListUpdateResponse,
  waitForMarketingRecordWrite,
  type AdminPriceList,
  type AdminPromotion,
  type NormalizedPriceListPrice,
  type PromotionFormState,
} from '../../src/lib/phase4-marketing-api.ts'

test('BFF proxy-guard allowlists promotions and price-lists while blocking traversal & unknown prefixes', () => {
  const promoList = validateAdminProxySegments(['promotions'])
  assert.equal(promoList.ok, true)
  if (promoList.ok) assert.equal(promoList.adminPath, '/admin/promotions')

  const promoDetail = validateAdminProxySegments(['promotions', 'promo_01'])
  assert.equal(promoDetail.ok, true)
  if (promoDetail.ok) assert.equal(promoDetail.adminPath, '/admin/promotions/promo_01')

  const plBatch = validateAdminProxySegments(['price-lists', 'plist_01', 'prices', 'batch'])
  assert.equal(plBatch.ok, true)
  if (plBatch.ok) assert.equal(plBatch.adminPath, '/admin/price-lists/plist_01/prices/batch')

  const traversal = validateAdminProxySegments(['promotions', '..', 'users'])
  assert.equal(traversal.ok, false)

  const forbidden = validateAdminProxySegments(['campaigns'])
  assert.equal(forbidden.ok, false)
})

test('P2: resolveSafeIamPortalUrl restricts strictly to trusted https://iam.365d4u.com allowlist', () => {
  assert.equal(resolveSafeIamPortalUrl(undefined, null, ''), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com/'), 'https://iam.365d4u.com')
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com/apps'), 'https://iam.365d4u.com/apps')

  // Reject non-standard ports, arbitrary HTTPS domains, HTTP loopback, javascript:, data:, credentials, control chars
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com:8443/apps'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://evil.example.com/apps'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com.evil.com'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('http://iam.365d4u.com'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('http://127.0.0.1:4100/portal'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('javascript:alert(1)'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('data:text/html,hi'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://user:pass@iam.365d4u.com'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com\r\nX-Inject: 1'), DEFAULT_365D_IAM_PORTAL_URL)
})

test('Promotion code normalization & validation', () => {
  assert.equal(normalizePromotionCode('  SUMMER 20  '), 'SUMMER20')
  assert.equal(validatePromotionCode('  SAVE_15-US ').valid, true)
  assert.equal(validatePromotionCode('  SAVE_15-US ').code, 'SAVE_15-US')
  assert.equal(validatePromotionCode('').valid, false)
  assert.equal(validatePromotionCode('A').valid, false)
  assert.equal(validatePromotionCode('BAD!CODE').valid, false)
})

test('Promotion create payload validates percentage, fixed USD, items-each max_quantity, free shipping & automatic limit rule', () => {
  const pctForm: PromotionFormState = {
    code: ' SPRING 20 ',
    is_automatic: false,
    status: 'active',
    limit: '100',
    discount_mode: 'percentage',
    target_type: 'order',
    allocation: 'across',
    max_quantity: '1',
    value: '20',
  }
  const pctRes = validateAndBuildPromotionCreatePayload(pctForm, 'zh-CN')
  assert.equal(pctRes.valid, true)
  assert.deepEqual(pctRes.payload, {
    code: 'SPRING20',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    limit: 100,
    application_method: {
      type: 'percentage',
      target_type: 'order',
      value: 20,
      allocation: 'across',
      currency_code: null,
    },
  })

  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...pctForm, value: '0' }, 'zh-CN').valid,
    false
  )
  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...pctForm, value: '101' }, 'zh-CN').valid,
    false
  )

  const fixedEachForm: PromotionFormState = {
    code: 'VIP50',
    is_automatic: false,
    status: 'draft',
    limit: '',
    discount_mode: 'fixed',
    target_type: 'items',
    allocation: 'each',
    max_quantity: '3',
    value: '50.25',
  }
  const fixedRes = validateAndBuildPromotionCreatePayload(fixedEachForm, 'en')
  assert.equal(fixedRes.valid, true)
  assert.deepEqual(fixedRes.payload?.application_method, {
    type: 'fixed',
    target_type: 'items',
    value: 50.25,
    allocation: 'each',
    currency_code: 'usd',
    max_quantity: 3,
  })
  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...fixedEachForm, max_quantity: '0' }, 'en').valid,
    false
  )
  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...fixedEachForm, value: '12.345' }, 'en').valid,
    false
  )

  const freeShipForm: PromotionFormState = {
    code: 'FREESHIP',
    is_automatic: true,
    status: 'active',
    limit: '50',
    discount_mode: 'free_shipping',
    target_type: 'order',
    allocation: 'across',
    max_quantity: '1',
    value: '100',
  }
  const shipRes = validateAndBuildPromotionCreatePayload(freeShipForm, 'zh-CN')
  assert.equal(shipRes.valid, true)
  assert.equal(shipRes.payload?.limit, undefined)
  assert.deepEqual(shipRes.payload?.application_method, {
    type: 'percentage',
    target_type: 'shipping_methods',
    value: 100,
    allocation: 'across',
    currency_code: null,
  })
})

test('P0-1 & P0-2: Promotion update is diff-only (omits untouched application_method & status) and marks non-lossless discounts read-only', () => {
  // 1. Editable promotion: changing ONLY code omits application_method AND status
  const editablePromo: AdminPromotion = {
    id: 'promo_rules',
    code: 'VIP15',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    limit: 50,
    used: 12,
    rules: [{ id: 'pr_1', attribute: 'customer_group_id', operator: 'in', values: [{ value: 'cg_vip' }] }],
    application_method: {
      id: 'am_1',
      type: 'fixed',
      target_type: 'items',
      allocation: 'each',
      max_quantity: 2,
      value: 15,
      currency_code: 'usd',
      target_rules: [{ id: 'tr_1', attribute: 'items.product.id', operator: 'in', values: [{ value: 'prod_1' }] }],
    },
  }

  assert.equal(classifyPromotionMethodEditability(editablePromo).editable, true)
  assert.equal(countPromotionRules(editablePromo).total, 2)
  assert.equal(summarizePromotionRules(editablePromo).length, 2)
  assert.ok(formatPromotionDiscountSummary(editablePromo, 'zh-CN').includes('$15.00'))

  const codeOnlyForm = { ...promotionToFormState(editablePromo), code: 'VIP15_NEW' }
  const codeOnlyRes = validateAndBuildPromotionUpdatePayload(codeOnlyForm, editablePromo, 'zh-CN')
  assert.equal(codeOnlyRes.valid, true)
  assert.equal(codeOnlyRes.hasChanges, true)
  assert.deepEqual(codeOnlyRes.payload, { code: 'VIP15_NEW' })
  assert.equal('application_method' in (codeOnlyRes.payload as Record<string, unknown>), false)
  assert.equal('status' in (codeOnlyRes.payload as Record<string, unknown>), false)

  // Switching allocation each -> across sends application_method with max_quantity: null
  const switchAllocRes = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(editablePromo), allocation: 'across', value: '20', status: 'inactive' },
    editablePromo,
    'zh-CN'
  )
  assert.equal(switchAllocRes.valid, true)
  assert.equal(switchAllocRes.payload?.status, 'inactive')
  assert.equal(switchAllocRes.payload?.application_method?.allocation, 'across')
  assert.equal(switchAllocRes.payload?.application_method?.max_quantity, null)
  assert.equal('rules' in (switchAllocRes.payload as Record<string, unknown>), false)

  // 2. Partial shipping discount ($5 off shipping, or 20% off shipping) -> read-only, NEVER coerced to 100% free shipping!
  const partialShipFixed: AdminPromotion = {
    id: 'promo_ship5',
    code: 'SHIP5',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'fixed',
      target_type: 'shipping_methods',
      allocation: 'across',
      value: 5,
      currency_code: 'usd',
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(partialShipFixed), {
    editable: false,
    reason: 'partial_shipping',
  })
  const ship5Update = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(partialShipFixed), code: 'SHIP5_V2' },
    partialShipFixed,
    'zh-CN'
  )
  assert.equal(ship5Update.valid, true)
  assert.deepEqual(ship5Update.payload, { code: 'SHIP5_V2' })

  const partialShipPct: AdminPromotion = {
    id: 'promo_ship20',
    code: 'SHIP20',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'percentage',
      target_type: 'shipping_methods',
      allocation: 'across',
      value: 20,
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(partialShipPct), {
    editable: false,
    reason: 'partial_shipping',
  })

  // 3. Non-USD fixed discount -> read-only, NEVER overwritten as USD!
  const eurPromo: AdminPromotion = {
    id: 'promo_eur',
    code: 'EUR20',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'fixed',
      target_type: 'order',
      allocation: 'across',
      value: 20,
      currency_code: 'eur',
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(eurPromo), {
    editable: false,
    reason: 'non_usd_fixed',
  })
  const eurUpdate = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(eurPromo), code: 'EUR20_NEW' },
    eurPromo,
    'en'
  )
  assert.deepEqual(eurUpdate.payload, { code: 'EUR20_NEW' })

  // 4. items/once allocation -> read-only, NEVER rewritten to across / max_quantity: null!
  const oncePromo: AdminPromotion = {
    id: 'promo_once',
    code: 'ONCE10',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'fixed',
      target_type: 'items',
      allocation: 'once',
      max_quantity: 1,
      value: 10,
      currency_code: 'usd',
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(oncePromo), {
    editable: false,
    reason: 'unsupported_allocation',
  })
  const onceUpdate = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(oncePromo), code: 'ONCE10_NEW' },
    oncePromo,
    'en'
  )
  assert.deepEqual(onceUpdate.payload, { code: 'ONCE10_NEW' })

  // 5. BuyGet protection
  const existingBuyGet: AdminPromotion = {
    id: 'promo_bg',
    code: 'B2G1',
    is_automatic: false,
    type: 'buyget',
    status: 'active',
    application_method: {
      type: 'percentage',
      target_type: 'items',
      allocation: 'each',
      max_quantity: 1,
      apply_to_quantity: 1,
      buy_rules_min_quantity: 2,
      value: 100,
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(existingBuyGet), {
    editable: false,
    reason: 'buyget',
  })
  const bgRes = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(existingBuyGet), status: 'inactive' },
    existingBuyGet,
    'zh-CN'
  )
  assert.deepEqual(bgRes.payload, { status: 'inactive' })
})

test('P0-3: Price list update preserves original starts_at/ends_at seconds & ms and omits unchanged status', () => {
  const missingTitle = validateAndBuildPriceListPayload(
    { title: '   ', description: '', type: 'sale', status: 'draft', starts_at: '', ends_at: '' },
    'zh-CN'
  )
  assert.equal(missingTitle.valid, false)

  const existing: AdminPriceList = {
    id: 'plist_ms',
    title: 'Holiday Sale',
    description: 'Winter',
    type: 'sale',
    status: 'active',
    starts_at: '2026-12-15T00:00:15.250Z',
    ends_at: '2026-12-31T23:59:59.999Z',
  }

  // Only edit title -> starts_at, ends_at, status MUST be omitted (no truncation to 23:59:00.000Z!)
  const form = { ...priceListToFormState(existing), title: 'Holiday Sale Renamed' }
  const update = validateAndBuildPriceListUpdatePayload(form, existing, 'zh-CN')
  assert.equal(update.valid, true)
  assert.equal(update.hasMetadataChanges, true)
  assert.deepEqual(update.payload, { title: 'Holiday Sale Renamed' })
  assert.equal('ends_at' in (update.payload as Record<string, unknown>), false)
  assert.equal('starts_at' in (update.payload as Record<string, unknown>), false)
  assert.equal('status' in (update.payload as Record<string, unknown>), false)

  // Range check still compares against exact original ends_at when only starts_at is changed
  const badStartForm = { ...priceListToFormState(existing), starts_at: '2027-01-05T00:00' }
  const badRange = validateAndBuildPriceListUpdatePayload(badStartForm, existing, 'en')
  assert.equal(badRange.valid, false)
  assert.ok(badRange.errors.ends_at)
})

test('normalizePriceListPrice supports both Medusa query.graph price_set.variant.id and flat variant_id', () => {
  const fromGraph = normalizePriceListPrice({
    id: 'price_1',
    currency_code: 'USD',
    amount: 249.5,
    price_set: { variant: { id: 'var_1' } },
  })
  assert.deepEqual(fromGraph, {
    id: 'price_1',
    variant_id: 'var_1',
    currency_code: 'usd',
    amount: 249.5,
    min_quantity: null,
    max_quantity: null,
    has_extra_rules: false,
  })

  const withRules = normalizePriceListPrice({
    id: 'price_2',
    currency_code: 'usd',
    amount: 199,
    variant_id: 'var_2',
    min_quantity: 5,
  })
  assert.equal(withRules?.has_extra_rules, true)
})

test('diffPriceListPricesForBatch computes exact create/update/delete payloads and rejects duplicates or invalid amounts', () => {
  const original: NormalizedPriceListPrice[] = [
    {
      id: 'price_keep',
      variant_id: 'var_keep',
      currency_code: 'usd',
      amount: 120,
      min_quantity: null,
      max_quantity: null,
      has_extra_rules: false,
    },
    {
      id: 'price_edit',
      variant_id: 'var_edit',
      currency_code: 'usd',
      amount: 200,
      min_quantity: null,
      max_quantity: null,
      has_extra_rules: false,
    },
    {
      id: 'price_del',
      variant_id: 'var_del',
      currency_code: 'usd',
      amount: 300,
      min_quantity: null,
      max_quantity: null,
      has_extra_rules: false,
    },
  ]

  const diff = diffPriceListPricesForBatch(
    original,
    [
      { id: 'price_keep', variant_id: 'var_keep', currency_code: 'usd', amount_input: '120.00' },
      { id: 'price_edit', variant_id: 'var_edit', currency_code: 'usd', amount_input: '175.50' },
      { id: 'price_del', variant_id: 'var_del', currency_code: 'usd', amount_input: '300', marked_deleted: true },
      { variant_id: 'var_new', currency_code: 'usd', amount_input: '89.99' },
    ],
    'zh-CN'
  )

  assert.equal(diff.valid, true)
  assert.equal(diff.hasChanges, true)
  assert.deepEqual(diff.summary, { createCount: 1, updateCount: 1, deleteCount: 1 })
  assert.deepEqual(diff.batch, {
    create: [{ variant_id: 'var_new', currency_code: 'usd', amount: 89.99 }],
    update: [{ id: 'price_edit', variant_id: 'var_edit', currency_code: 'usd', amount: 175.5 }],
    delete: ['price_del'],
  })

  assert.equal(
    diffPriceListPricesForBatch(
      original,
      [{ variant_id: 'var_new', currency_code: 'usd', amount_input: '-5' }],
      'en'
    ).valid,
    false
  )
  assert.equal(
    diffPriceListPricesForBatch(
      [],
      [
        { variant_id: 'var_dup', currency_code: 'usd', amount_input: '50' },
        { variant_id: 'var_dup', currency_code: 'usd', amount_input: '60' },
      ],
      'en'
    ).valid,
    false
  )
})

test('P1-2: fetchAllPriceListPricesStrict loads 1,001 items completely and throws INCOMPLETE_PRICES_LOAD on truncation/empty page/over-cap', async () => {
  // 1,001 prices across 11 pages
  const all1001 = Array.from({ length: 1001 }, (_, i) => ({
    id: `plp_${i + 1}`,
    currency_code: 'usd',
    amount: 100 + i,
    variant_id: `var_${i + 1}`,
  }))

  let pageCalls = 0
  const loaded = await fetchAllPriceListPricesStrict(async ({ limit, offset }) => {
    pageCalls++
    return {
      prices: all1001.slice(offset, offset + limit),
      count: all1001.length,
      offset,
      limit,
    }
  })
  assert.equal(loaded.prices.length, 1001)
  assert.equal(loaded.prices[1000].id, 'plp_1001')
  assert.equal(pageCalls, 11)

  // Early empty page throws INCOMPLETE_PRICES_LOAD (must lock writes!)
  await assert.rejects(
    () =>
      fetchAllPriceListPricesStrict(async ({ offset }) => ({
        prices: offset === 0 ? all1001.slice(0, 100) : [],
        count: 150,
        offset,
        limit: 100,
      })),
    (err: { code?: string }) => err.code === 'INCOMPLETE_PRICES_LOAD'
  )

  // Exceeding maxPrices throws INCOMPLETE_PRICES_LOAD (must lock writes!)
  await assert.rejects(
    () =>
      fetchAllPriceListPricesStrict(
        async ({ offset }) => ({
          prices: all1001.slice(offset, offset + 100),
          count: 1001,
          offset,
          limit: 100,
        }),
        { maxPrices: 500 }
      ),
    (err: { code?: string }) => err.code === 'INCOMPLETE_PRICES_LOAD'
  )
})

test('P1-2: fetchAllPromotionsForStatusFilter scans past 100 items to find 101st draft and rejects incomplete scans', async () => {
  const all105: AdminPromotion[] = Array.from({ length: 105 }, (_, i) => ({
    id: `promo_${i + 1}`,
    code: `CODE_${i + 1}`,
    type: 'standard',
    status: i === 100 ? 'draft' : 'active',
  }))

  const scanned = await fetchAllPromotionsForStatusFilter(async ({ limit, offset }) => ({
    promotions: all105.slice(offset, offset + limit),
    count: all105.length,
    offset,
    limit,
  }))
  assert.equal(scanned.promotions.length, 105)
  const drafts = scanned.promotions.filter(p => p.status === 'draft')
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].id, 'promo_101')

  // Early empty page fails honestly
  await assert.rejects(
    () =>
      fetchAllPromotionsForStatusFilter(async ({ offset }) => ({
        promotions: offset === 0 ? all105.slice(0, 100) : [],
        count: 105,
        offset,
        limit: 100,
      })),
    (err: { code?: string }) => err.code === 'INCOMPLETE_PROMOTIONS_SCAN'
  )
})

test('R2 P0-1: Currency-restricted percentage and free_shipping are read-only and never send currency_code: null', () => {
  const eurPctPromo: AdminPromotion = {
    id: 'promo_eur_pct',
    code: 'EURPCT20',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'percentage',
      target_type: 'order',
      allocation: 'across',
      value: 20,
      currency_code: 'eur',
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(eurPctPromo), {
    editable: false,
    reason: 'currency_restricted',
  })
  assert.ok(formatPromotionDiscountSummary(eurPctPromo, 'zh-CN').includes('EUR'))

  const eurPctUpdate = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(eurPctPromo), code: 'EURPCT20_V2' },
    eurPctPromo,
    'zh-CN'
  )
  assert.equal(eurPctUpdate.valid, true)
  assert.deepEqual(eurPctUpdate.payload, { code: 'EURPCT20_V2' })
  assert.equal('application_method' in (eurPctUpdate.payload as Record<string, unknown>), false)

  const eurFreeShip: AdminPromotion = {
    id: 'promo_eur_ship',
    code: 'EURFREESHIP',
    is_automatic: false,
    type: 'standard',
    status: 'active',
    application_method: {
      type: 'percentage',
      target_type: 'shipping_methods',
      allocation: 'across',
      value: 100,
      currency_code: 'eur',
    },
  }
  assert.deepEqual(classifyPromotionMethodEditability(eurFreeShip), {
    editable: false,
    reason: 'currency_restricted',
  })
  const eurShipUpdate = validateAndBuildPromotionUpdatePayload(
    { ...promotionToFormState(eurFreeShip), code: 'EURFREESHIP_V2' },
    eurFreeShip,
    'en'
  )
  assert.deepEqual(eurShipUpdate.payload, { code: 'EURFREESHIP_V2' })
})

test('R2 P1-1: verifyBatchPriceListPricesResponse & isUncertainWriteError guard against silent empty results and 503 retries', () => {
  // Valid confirmation passes
  assert.doesNotThrow(() =>
    verifyBatchPriceListPricesResponse(
      {
        create: [{ variant_id: 'v1', currency_code: 'usd', amount: 50 }],
        update: [{ id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 60 }],
        delete: ['p3'],
      },
      {
        created: [{ id: 'p1', currency_code: 'usd', amount: 50, variant_id: 'v1' }],
        updated: [{ id: 'p2', currency_code: 'usd', amount: 60, variant_id: 'v2' }],
        deleted: { ids: ['p3'], object: 'price', deleted: true },
      }
    )
  )

  // 200 with updated: [] for a requested update MUST throw BATCH_RESULT_UNCONFIRMED
  assert.throws(
    () =>
      verifyBatchPriceListPricesResponse(
        { update: [{ id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 77 }] },
        { created: [], updated: [], deleted: { ids: [], object: 'price', deleted: true } }
      ),
    (err: { code?: string }) => err.code === 'BATCH_RESULT_UNCONFIRMED'
  )

  // Missing created item throws
  assert.throws(
    () =>
      verifyBatchPriceListPricesResponse(
        { create: [{ variant_id: 'v1', currency_code: 'usd', amount: 50 }] },
        { created: [], updated: [], deleted: { ids: [], object: 'price', deleted: true } }
      ),
    (err: { code?: string }) => err.code === 'BATCH_RESULT_UNCONFIRMED'
  )

  // Uncertain error classification
  assert.equal(isUncertainWriteError(new AdminApiError(503, 'Unavailable')), true)
  assert.equal(isUncertainWriteError(new AdminApiError(502, 'Unconfirmed', 'BATCH_RESULT_UNCONFIRMED')), true)
  assert.equal(isUncertainWriteError(new AdminApiError(408, 'Timeout')), true)
  assert.equal(isUncertainWriteError(new Error('Network dropped')), true)
  assert.equal(isUncertainWriteError(new AdminApiError(400, 'Bad input')), false)
  assert.equal(isUncertainWriteError(new AdminApiError(422, 'Validation')), false)
})

test('R2 P1-2: fetchAllPriceListPricesStrict rejects mid-pagination count drift (1100 -> 1101)', async () => {
  await assert.rejects(
    () =>
      fetchAllPriceListPricesStrict(async ({ limit, offset }) => {
        const count = offset === 0 ? 200 : 201
        const prices = Array.from({ length: limit }, (_, i) => ({
          id: `plp_${offset + i + 1}`,
          currency_code: 'usd',
          amount: 90,
          variant_id: `var_${offset + i + 1}`,
        }))
        return { prices, count, offset, limit }
      }),
    (err: { code?: string }) => err.code === 'INCOMPLETE_PRICES_LOAD'
  )
})

test('R2 P1-3: Module-level record write lock prevents concurrent writes and supports awaiting completion', async () => {
  let releaseFirst!: () => void
  const firstStarted = new Promise<void>(resolve => {
    void runMarketingRecordWrite('promotions', 'promo_lock_test', async () => {
      resolve()
      await new Promise<void>(r => {
        releaseFirst = r
      })
    })
  })
  await firstStarted
  assert.equal(getLockedMarketingRecordIds('promotions').has('promo_lock_test'), true)

  // Second concurrent write on the same ID is rejected immediately
  const secondStarted = await runMarketingRecordWrite('promotions', 'promo_lock_test', async () => {})
  assert.equal(secondStarted, false)

  let waited = false
  const waitPromise = waitForMarketingRecordWrite('promotions', 'promo_lock_test').then(() => {
    waited = true
  })
  assert.equal(waitPromise !== undefined, true)
  releaseFirst()
  await waitPromise
  assert.equal(waited, true)
  assert.equal(getLockedMarketingRecordIds('promotions').has('promo_lock_test'), false)
})

test('R3 P1-1 & P1-2: Strict per-item batch & deactivation verification, unverified registry, and honest 503 wording', () => {
  // Batch update returns same ID with OLD amount (1099 instead of 77) -> MUST throw
  assert.throws(
    () =>
      verifyBatchPriceListPricesResponse(
        { update: [{ id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 77 }] },
        {
          created: [],
          updated: [{ id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 1099 }],
          deleted: { ids: [], object: 'price', deleted: true },
        }
      ),
    (err: { code?: string }) => err.code === 'BATCH_RESULT_UNCONFIRMED'
  )

  // Batch update requested 1 item, server returned 2 -> MUST throw
  assert.throws(
    () =>
      verifyBatchPriceListPricesResponse(
        { update: [{ id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 77 }] },
        {
          created: [],
          updated: [
            { id: 'p2', variant_id: 'v2', currency_code: 'usd', amount: 77 },
            { id: 'p3', variant_id: 'v3', currency_code: 'usd', amount: 88 },
          ],
          deleted: { ids: [], object: 'price', deleted: true },
        }
      ),
    (err: { code?: string }) => err.code === 'BATCH_RESULT_UNCONFIRMED'
  )

  // Batch create returns WRONG variant_id -> MUST throw
  assert.throws(
    () =>
      verifyBatchPriceListPricesResponse(
        { create: [{ variant_id: 'v1', currency_code: 'usd', amount: 50 }] },
        {
          created: [{ id: 'p1', variant_id: 'v_wrong', currency_code: 'usd', amount: 50 }],
          updated: [],
          deleted: { ids: [], object: 'price', deleted: true },
        }
      ),
    (err: { code?: string }) => err.code === 'BATCH_RESULT_UNCONFIRMED'
  )

  // Deactivation response still says active -> MUST throw META_UPDATE_UNCONFIRMED
  assert.throws(
    () =>
      verifyPriceListUpdateResponse(
        'plist_1',
        { status: 'draft' },
        {
          id: 'plist_1',
          title: 'Test',
          description: '',
          type: 'sale',
          status: 'active',
        }
      ),
    (err: { code?: string }) => err.code === 'META_UPDATE_UNCONFIRMED'
  )
  assert.equal(isUncertainWriteError(new AdminApiError(502, 'Unconfirmed', 'META_UPDATE_UNCONFIRMED')), true)

  // Honest 503 write wording never asserts "本次保存未生效"
  const zh503 = formatMarketingError(new AdminApiError(503, 'Unavailable'), 'zh-CN', 'write')
  assert.equal(zh503.includes('本次保存未生效'), false)
  assert.ok(zh503.includes('未确认'))

  // Module-level unverified price list registry
  markPriceListUnverified('plist_unv_1')
  assert.equal(getUnverifiedPriceListIds().has('plist_unv_1'), true)
  clearPriceListUnverified('plist_unv_1')
  assert.equal(getUnverifiedPriceListIds().has('plist_unv_1'), false)
})
