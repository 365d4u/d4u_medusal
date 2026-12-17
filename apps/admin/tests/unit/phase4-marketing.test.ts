import assert from 'node:assert/strict'
import test from 'node:test'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  countPromotionRules,
  DEFAULT_365D_IAM_PORTAL_URL,
  diffPriceListPricesForBatch,
  formatPromotionDiscountSummary,
  normalizePriceListPrice,
  normalizePromotionCode,
  resolveSafeIamPortalUrl,
  summarizePromotionRules,
  validateAndBuildPriceListPayload,
  validateAndBuildPromotionCreatePayload,
  validateAndBuildPromotionUpdatePayload,
  validatePromotionCode,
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

test('resolveSafeIamPortalUrl accepts https & loopback http and rejects unsafe schemes', () => {
  assert.equal(resolveSafeIamPortalUrl(undefined, null, ''), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com/'), 'https://iam.365d4u.com')
  assert.equal(resolveSafeIamPortalUrl('https://iam.365d4u.com/apps'), 'https://iam.365d4u.com/apps')
  assert.equal(resolveSafeIamPortalUrl('http://127.0.0.1:4100/portal'), 'http://127.0.0.1:4100/portal')

  // Unsafe inputs fall back to default
  assert.equal(resolveSafeIamPortalUrl('javascript:alert(1)'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('data:text/html,hi'), DEFAULT_365D_IAM_PORTAL_URL)
  assert.equal(resolveSafeIamPortalUrl('http://evil.example.com'), DEFAULT_365D_IAM_PORTAL_URL)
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
  // Percentage order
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

  // Out of range percentage rejected
  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...pctForm, value: '0' }, 'zh-CN').valid,
    false
  )
  assert.equal(
    validateAndBuildPromotionCreatePayload({ ...pctForm, value: '101' }, 'zh-CN').valid,
    false
  )

  // Fixed USD items-each requires max_quantity >= 1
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

  // Free shipping + automatic strips usage limit (Medusa refinement)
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

test('Promotion update payload preserves complex rules, clears max_quantity when switching each->across, and protects buyget', () => {
  const existingWithRules: AdminPromotion = {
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

  assert.equal(countPromotionRules(existingWithRules).total, 2)
  assert.equal(summarizePromotionRules(existingWithRules).length, 2)
  assert.ok(formatPromotionDiscountSummary(existingWithRules, 'zh-CN').includes('$15.00'))

  const updateRes = validateAndBuildPromotionUpdatePayload(
    {
      code: 'VIP15',
      is_automatic: false,
      status: 'inactive',
      limit: '80',
      discount_mode: 'fixed',
      target_type: 'items',
      allocation: 'across',
      max_quantity: '2',
      value: '20',
    },
    existingWithRules,
    'zh-CN'
  )
  assert.equal(updateRes.valid, true)
  assert.equal('rules' in (updateRes.payload as Record<string, unknown>), false)
  assert.equal(updateRes.payload?.application_method?.allocation, 'across')
  assert.equal(updateRes.payload?.application_method?.max_quantity, null)

  // BuyGet protection: omits application_method entirely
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
  const bgRes = validateAndBuildPromotionUpdatePayload(
    {
      code: 'B2G1',
      is_automatic: false,
      status: 'inactive',
      limit: '',
      discount_mode: 'percentage',
      target_type: 'order',
      allocation: 'across',
      max_quantity: '1',
      value: '10',
    },
    existingBuyGet,
    'zh-CN'
  )
  assert.equal(bgRes.valid, true)
  assert.equal(bgRes.payload?.application_method, undefined)
  assert.equal(bgRes.payload?.status, 'inactive')
})

test('Price list metadata validation checks required title and start/end ordering', () => {
  const missingTitle = validateAndBuildPriceListPayload(
    { title: '   ', description: '', type: 'sale', status: 'draft', starts_at: '', ends_at: '' },
    'zh-CN'
  )
  assert.equal(missingTitle.valid, false)
  assert.ok(missingTitle.errors.title)

  const badWindow = validateAndBuildPriceListPayload(
    {
      title: 'Flash Sale',
      description: 'Weekend',
      type: 'sale',
      status: 'active',
      starts_at: '2026-12-20T10:00',
      ends_at: '2026-12-19T10:00',
    },
    'en'
  )
  assert.equal(badWindow.valid, false)
  assert.ok(badWindow.errors.ends_at)

  const ok = validateAndBuildPriceListPayload(
    {
      title: 'Holiday Sale',
      description: '  Winter promo ',
      type: 'override',
      status: 'active',
      starts_at: '2026-12-20T10:00',
      ends_at: '2026-12-25T23:59',
    },
    'zh-CN'
  )
  assert.equal(ok.valid, true)
  assert.equal(ok.payload?.title, 'Holiday Sale')
  assert.equal(ok.payload?.description, 'Winter promo')
  assert.equal(ok.payload?.type, 'override')
  assert.ok(ok.payload?.starts_at?.endsWith('Z'))
  assert.ok(ok.payload?.ends_at?.endsWith('Z'))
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

  // Invalid amount rejected
  const invalidAmt = diffPriceListPricesForBatch(
    original,
    [{ variant_id: 'var_new', currency_code: 'usd', amount_input: '-5' }],
    'en'
  )
  assert.equal(invalidAmt.valid, false)

  // Duplicate active variant rejected
  const dup = diffPriceListPricesForBatch(
    [],
    [
      { variant_id: 'var_dup', currency_code: 'usd', amount_input: '50' },
      { variant_id: 'var_dup', currency_code: 'usd', amount_input: '60' },
    ],
    'en'
  )
  assert.equal(dup.valid, false)
})
