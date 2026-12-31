import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildUpstreamAdminUrl,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  parseMajorToCents,
  translateCustomerAccountType,
  translateOrderStatus,
  translatePaymentCardStatus,
  translateProductStatus,
  translateReviewStatus,
} from '../../src/lib/format.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import {
  areProductVideoUrlsDuplicate,
  buildModerationReviewPayload,
  buildPendingModerationQueue,
  buildProductAttributesSavePayload,
  buildProductCommentThreads,
  buildProductPricingFormState,
  buildVariantPriceUpdatePayload,
  classifyCategoryVisibility,
  formatCustomProductPricingDisplay,
  formatNativeOrderMajorAmount,
  hasPositiveDepositMajor,
  isSelfServeDepositEligible,
  isStoredSpecSelfServeEnabled,
  isTrustedOfficialDiscussionAuthor,
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  mergeProductMetadataSafely,
  normalizeComparableVideoUrl,
  normalizeProductAttributes,
  OFFICIAL_CONCIERGE_NAME,
  OFFICIAL_SUPPORT_NAME,
  productHintsCustomQuote,
  projectCategoryTree,
  resolveEditableVariantBaseUsdPrice,
  resolveHighCustomCategoryIds,
  resolveSavedProductAttributesFromResponse,
  updateProductPricingDeposit,
  updateProductPricingMode,
  updateProductPricingSelfServe,
  validateProductPricingForm,
  validateR2PresignedPutUrl,
  validateVideoFileForR2,
} from '../../src/lib/phase2-domains.ts'
import {
  detectImageMagicMime,
  readRequestStreamWithLimit,
  validateMultipartImageUpload,
} from '../../src/lib/upload-validation.ts'

test('Phase 2 proxy-guard allows catalog/video prefixes and blocks unused collections, direct uploads bypass, and traversal', () => {
  for (const segs of [
    ['product-categories'],
    ['product-categories', 'pcat_01'],
    ['product-tags'],
    ['r2-video-upload'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(segs)} to be allowed`)
  }

  // P1-10: `collections` (unused) and `uploads` (must go through hardened /api/admin-upload) are blocked
  for (const segs of [
    ['collections'],
    ['uploads'],
    ['product-categories', '..'],
    ['r2-video-upload', '%2e%2e'],
    ['r2-video-upload', 'http://evil.com'],
    ['unknown-phase2-route'],
  ]) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be blocked`)
  }

  assert.equal(
    buildUpstreamAdminUrl('http://127.0.0.1:9000', '/admin/product-categories', '?limit=50'),
    'http://127.0.0.1:9000/admin/product-categories?limit=50'
  )
})

test('P0-1: Lossless variant base USD price update preserves EUR/regional/tiered/complex-rule prices WITHOUT sending rules on existing IDs, and blocks JPY-only/ambiguous', () => {
  const multiCurrencyVariant = {
    prices: [
      { id: 'price_usd_base', currency_code: 'usd', amount: 249, rules: {} },
      { id: 'price_eur_1', currency_code: 'eur', amount: 225 },
      { id: 'price_usd_reg', currency_code: 'usd', amount: 240, rules: { region_id: 'reg_us' } },
      {
        id: 'price_usd_subtotal',
        currency_code: 'usd',
        amount: 215,
        rules: { item_subtotal: '200' },
      },
      { id: 'price_usd_tier', currency_code: 'usd', amount: 210, min_quantity: 5, max_quantity: 20 },
      { id: 'price_promo', currency_code: 'usd', amount: 199, price_list_id: 'plist_bf' },
    ],
  }

  const resolved = resolveEditableVariantBaseUsdPrice(multiCurrencyVariant)
  assert.equal(resolved.kind, 'found')
  if (resolved.kind === 'found') {
    assert.equal(resolved.price.id, 'price_usd_base')
  }

  const built = buildVariantPriceUpdatePayload(multiCurrencyVariant, 299)
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.equal(built.prices.length, 5)
    // CRITICAL P0-1: Existing prices with `id` MUST OMIT `rules` so Medusa pricing-module
    // preserves multi-condition / operator rules (e.g. item_subtotal >= 200 && < 400).
    for (const p of built.prices) {
      assert.equal('rules' in p, false, `Expected 'rules' to be omitted for existing price ${p.id}`)
    }
    assert.deepEqual(built.prices[0], { id: 'price_usd_base', currency_code: 'usd', amount: 299 })
    assert.deepEqual(built.prices[1], { id: 'price_eur_1', currency_code: 'eur', amount: 225 })
    assert.deepEqual(built.prices[2], {
      id: 'price_usd_reg',
      currency_code: 'usd',
      amount: 240,
    })
    assert.deepEqual(built.prices[3], {
      id: 'price_usd_subtotal',
      currency_code: 'usd',
      amount: 215,
    })
    assert.deepEqual(built.prices[4], {
      id: 'price_usd_tier',
      currency_code: 'usd',
      amount: 210,
      min_quantity: 5,
      max_quantity: 20,
    })
  }

  // JPY-only variant MUST NOT resolve as editable USD base price
  const jpyOnly = { prices: [{ id: 'price_jpy', currency_code: 'jpy', amount: 42000 }] }
  assert.equal(resolveEditableVariantBaseUsdPrice(jpyOnly).kind, 'no_base_usd')
  assert.deepEqual(buildVariantPriceUpdatePayload(jpyOnly, 100), { ok: false, reason: 'no_base_usd' })

  // Ambiguous duplicate base USD prices MUST block blind overwrite
  const ambiguous = {
    prices: [
      { id: 'p1', currency_code: 'usd', amount: 100 },
      { id: 'p2', currency_code: 'usd', amount: 120 },
    ],
  }
  assert.equal(resolveEditableVariantBaseUsdPrice(ambiguous).kind, 'ambiguous')
  assert.deepEqual(buildVariantPriceUpdatePayload(ambiguous, 150), { ok: false, reason: 'ambiguous' })
})

test('P1-5: Strict parseMajorToCents rejects malformed comma groupings and enforces max cents', () => {
  assert.equal(parseMajorToCents('1,000.25'), 100025)
  assert.equal(parseMajorToCents('$1,280.50'), 128050)
  assert.equal(parseMajorToCents('1,000,000'), 100_000_000)
  assert.equal(parseMajorToCents('1,000,000.01'), null)
  assert.equal(parseMajorToCents('12,34'), null)
  assert.equal(parseMajorToCents('1,,2'), null)
  assert.equal(parseMajorToCents(',500'), null)
  assert.equal(parseMajorToCents('01,000'), null)
  assert.equal(parseMajorToCents('100.123'), null)
})

test('P1-3: Non-superadmin page permissions match backend staff-access write capabilities', () => {
  const staffGrant = {
    enabled: true,
    super_admin: false,
    pages: ['products', 'customers', 'reviews', 'product-reviews'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff' as const,
  }
  const perms = resolveNavPermissions(staffGrant)
  assert.equal(perms.canAccessProducts, true)
  assert.equal(perms.canAccessCustomers, true)
  assert.equal(perms.canAccessReviews, true)
  assert.equal(perms.canWriteNativeProducts, true)
  assert.equal(perms.canWriteProductPricingSpec, true)
  assert.equal(perms.canWriteProductAttributesAndVideo, true)
  assert.equal(perms.canWriteCustomers, true)
  assert.equal(perms.canWriteStoreReviews, true)
  assert.equal(perms.canWriteProductReviews, true)

  const superPerms = resolveNavPermissions({ ...staffGrant, super_admin: true })
  assert.equal(superPerms.canWriteNativeProducts, true)
  assert.equal(superPerms.canWriteCustomers, true)
  assert.equal(superPerms.canWriteStoreReviews, true)
  assert.equal(superPerms.canWriteProductReviews, true)
})

test('P1-4: Native order major formatting respects JPY/KWD/USD precision and never guesses USD when missing', () => {
  assert.equal(formatNativeOrderMajorAmount(42000, 'jpy', 'zh-CN'), 'JPY 42,000')
  assert.equal(formatNativeOrderMajorAmount(12.5, 'kwd', 'en'), 'KWD 12.500')
  assert.equal(formatNativeOrderMajorAmount(249.5, 'usd', 'zh-CN'), '$249.50')
  assert.equal(formatNativeOrderMajorAmount(42000, undefined, 'zh-CN'), '42,000（缺失币种）')
  assert.equal(formatNativeOrderMajorAmount(42000, '', 'en'), '42,000 (Missing currency)')
  assert.ok(!formatNativeOrderMajorAmount(42000, null, 'zh-CN').includes('$'))
})

test('Custom product pricing validation enforces exact cents, bounds, range, note length, and preview kinds', () => {
  const validRange = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '19.99',
      estimated_min_major: '950',
      estimated_max_major: '1,250.50',
      estimated_price_note: 'Final price depends on 14K weight.',
      self_serve_deposit_enabled: true,
    },
    'zh-CN'
  )
  assert.equal(validRange.valid, true)
  assert.deepEqual(validRange.payload, {
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: 1999,
    estimated_total_min_cents: 95000,
    estimated_total_max_cents: 125050,
    estimated_price_note: 'Final price depends on 14K weight.',
    self_serve_deposit_enabled: true,
  })
  assert.equal(validRange.display?.kind, 'range')

  const badComma = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '12,34',
      estimated_min_major: '1,,2',
      estimated_max_major: '1500',
      estimated_price_note: 'x'.repeat(MAX_ESTIMATED_PRICE_NOTE_LENGTH + 1),
      self_serve_deposit_enabled: false,
    },
    'zh-CN'
  )
  assert.equal(badComma.valid, false)
  assert.ok(badComma.errors.deposit)
  assert.ok(badComma.errors.estimated_min)
  assert.ok(badComma.errors.note)

  assert.equal(
    formatCustomProductPricingDisplay({
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: null,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 120000,
      estimated_price_note: null,
    }).kind,
    'single'
  )

  const form = buildProductPricingFormState({
    pricing_mode: 'custom_quote',
    currency_code: 'USD',
    deposit_cents: 15000,
    estimated_total_min_cents: 100050,
    estimated_total_max_cents: 200000,
    estimated_price_note: 'Note',
    self_serve_deposit_enabled: true,
  })
  assert.equal(form.currency_code, 'usd')
  assert.equal(form.deposit_major, '150')
  assert.equal(form.self_serve_deposit_enabled, true)
})

test('Item 297: Self-serve deposit defaults on for newly configured deposits, preserves explicit opt-out, and forces false when ineligible', () => {
  // 1. Standard product -> custom_quote -> entering a positive deposit defaults self_serve_deposit_enabled to true
  const standardForm = buildProductPricingFormState({
    pricing_mode: 'standard',
    currency_code: 'usd',
    deposit_cents: null,
    estimated_total_min_cents: null,
    estimated_total_max_cents: null,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  })
  assert.equal(standardForm.self_serve_deposit_enabled, false)
  assert.equal(isSelfServeDepositEligible(standardForm), false)

  const quoteNoDeposit = updateProductPricingMode(standardForm, 'custom_quote')
  assert.equal(quoteNoDeposit.pricing_mode, 'custom_quote')
  assert.equal(quoteNoDeposit.self_serve_deposit_enabled, false)
  assert.equal(isSelfServeDepositEligible(quoteNoDeposit), false)

  const quoteWithDeposit = updateProductPricingDeposit(quoteNoDeposit, '125')
  assert.equal(isSelfServeDepositEligible(quoteWithDeposit), true)
  assert.equal(quoteWithDeposit.self_serve_deposit_enabled, true)
  const validNewDeposit = validateProductPricingForm(quoteWithDeposit, 'en')
  assert.equal(validNewDeposit.valid, true)
  assert.equal(validNewDeposit.payload?.deposit_cents, 12500)
  assert.equal(validNewDeposit.payload?.self_serve_deposit_enabled, true)

  // 2. Custom quote product previously without deposit (e.g. legacy heuristic) defaults to true once deposit is entered
  const quoteOnlySpecForm = buildProductPricingFormState({
    pricing_mode: 'custom_quote',
    currency_code: 'usd',
    deposit_cents: null,
    estimated_total_min_cents: 96000,
    estimated_total_max_cents: 150000,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  })
  assert.equal(quoteOnlySpecForm.self_serve_deposit_enabled, false)
  const quoteOnlyEnteredDeposit = updateProductPricingDeposit(quoteOnlySpecForm, '200')
  assert.equal(quoteOnlyEnteredDeposit.self_serve_deposit_enabled, true)
  assert.equal(
    validateProductPricingForm(quoteOnlyEnteredDeposit, 'zh-CN').payload?.self_serve_deposit_enabled,
    true
  )

  // 3. Stored custom_quote spec with positive deposit & missing self_serve_deposit_enabled defaults to true
  const omittedFlagSpec = {
    pricing_mode: 'custom_quote' as const,
    currency_code: 'usd',
    deposit_cents: 15000,
    estimated_total_min_cents: 96000,
    estimated_total_max_cents: 150000,
    estimated_price_note: null,
  }
  assert.equal(isStoredSpecSelfServeEnabled(omittedFlagSpec), true)
  assert.equal(buildProductPricingFormState(omittedFlagSpec).self_serve_deposit_enabled, true)

  // 4. Existing stored spec with explicit self_serve_deposit_enabled: false preserves false across load, deposit edits, and save
  const optedOutSpec = {
    pricing_mode: 'custom_quote' as const,
    currency_code: 'usd',
    deposit_cents: 12500,
    estimated_total_min_cents: 96000,
    estimated_total_max_cents: 150000,
    estimated_price_note: null,
    self_serve_deposit_enabled: false,
  }
  assert.equal(isStoredSpecSelfServeEnabled(optedOutSpec), false)
  const optedOutForm = buildProductPricingFormState(optedOutSpec)
  assert.equal(optedOutForm.self_serve_deposit_enabled, false)
  assert.equal(isSelfServeDepositEligible(optedOutForm), true)

  const optedOutValidation = validateProductPricingForm(optedOutForm, 'en')
  assert.equal(optedOutValidation.valid, true)
  assert.equal(optedOutValidation.payload?.self_serve_deposit_enabled, false)
  assert.equal(Object.hasOwn(optedOutValidation.payload!, 'self_serve_deposit_enabled'), true)

  // Retyping deposit (clear -> new positive amount) on an opted-out spec MUST NOT silently re-enable self-serve
  const retypedOptedOut = updateProductPricingDeposit(
    updateProductPricingDeposit(optedOutForm, ''),
    '250'
  )
  assert.equal(retypedOptedOut.self_serve_deposit_enabled, false)
  assert.equal(validateProductPricingForm(retypedOptedOut, 'en').payload?.self_serve_deposit_enabled, false)

  // Explicit toggle on clears opt-out; toggling off re-applies opt-out
  const reEnabled = updateProductPricingSelfServe(retypedOptedOut, true)
  assert.equal(reEnabled.self_serve_deposit_enabled, true)
  const reDisabled = updateProductPricingSelfServe(reEnabled, false)
  assert.equal(reDisabled.self_serve_deposit_enabled, false)
  assert.equal(validateProductPricingForm(reDisabled, 'en').payload?.self_serve_deposit_enabled, false)

  // 5. Clearing deposit or entering nonpositive deposit forces self_serve_deposit_enabled: false
  assert.equal(hasPositiveDepositMajor(''), false)
  assert.equal(hasPositiveDepositMajor('0'), false)
  assert.equal(hasPositiveDepositMajor('-10'), false)
  assert.equal(hasPositiveDepositMajor('12,34'), false)
  assert.equal(hasPositiveDepositMajor('125.50'), true)

  const clearedDeposit = updateProductPricingDeposit(quoteWithDeposit, '')
  assert.equal(isSelfServeDepositEligible(clearedDeposit), false)
  assert.equal(clearedDeposit.self_serve_deposit_enabled, false)
  const clearedValidation = validateProductPricingForm(clearedDeposit, 'en')
  assert.equal(clearedValidation.valid, true)
  assert.equal(clearedValidation.payload?.deposit_cents, null)
  assert.equal(clearedValidation.payload?.self_serve_deposit_enabled, false)

  // Even if form somehow carries stale self_serve_deposit_enabled: true with empty deposit, payload MUST serialize false
  const staleTrueNoDeposit = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '',
      estimated_min_major: '1000',
      estimated_max_major: '1500',
      estimated_price_note: '',
      self_serve_deposit_enabled: true,
    },
    'en'
  )
  assert.equal(staleTrueNoDeposit.valid, true)
  assert.equal(staleTrueNoDeposit.payload?.self_serve_deposit_enabled, false)

  // Well-formed nonpositive deposit values (0, 0.00, -1, -10.50, -$5, $-5) normalize cleanly to null / false
  for (const rawNonPositive of ['0', '0.00', '$0', '-0', '-1', '-10.50', '-$5', '$-5']) {
    const nonPosForm = updateProductPricingDeposit(quoteWithDeposit, rawNonPositive)
    assert.equal(
      isSelfServeDepositEligible(nonPosForm),
      false,
      `Expected ${rawNonPositive} to be ineligible`
    )
    assert.equal(nonPosForm.self_serve_deposit_enabled, false)
    const res = validateProductPricingForm(nonPosForm, 'en')
    assert.equal(res.valid, true, `Expected ${rawNonPositive} to normalize cleanly`)
    assert.equal(res.payload?.deposit_cents, null)
    assert.equal(res.payload?.self_serve_deposit_enabled, false)
    assert.equal(Object.hasOwn(res.payload!, 'self_serve_deposit_enabled'), true)
  }

  // Malformed deposit strings, >2 decimal places, and bad commas MUST still fail validation
  for (const rawInvalid of ['abc', '-abc', '1.234', '-1.234', '12,34', '-12,34', '--1', '-', '-$ $1']) {
    const invalidForm = updateProductPricingDeposit(quoteWithDeposit, rawInvalid)
    assert.equal(isSelfServeDepositEligible(invalidForm), false)
    const res = validateProductPricingForm(invalidForm, 'en')
    assert.equal(res.valid, false, `Expected malformed deposit ${rawInvalid} to be rejected`)
    assert.ok(res.errors.deposit)
  }

  // Estimated min/max validation MUST remain strict (0 and negative values rejected)
  const nonPosRange = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '0',
      estimated_min_major: '0',
      estimated_max_major: '-1',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(nonPosRange.valid, false)
  assert.equal(nonPosRange.errors.deposit, undefined)
  assert.ok(nonPosRange.errors.estimated_min)
  assert.ok(nonPosRange.errors.estimated_max)

  // 6. Switching to standard mode forces self_serve_deposit_enabled: false on form & serialized payload
  const switchedStandard = updateProductPricingMode(quoteWithDeposit, 'standard')
  assert.equal(switchedStandard.self_serve_deposit_enabled, false)
  assert.equal(isSelfServeDepositEligible(switchedStandard), false)
  const standardValidation = validateProductPricingForm(switchedStandard, 'en')
  assert.equal(standardValidation.valid, true)
  assert.equal(standardValidation.payload?.pricing_mode, 'standard')
  assert.equal(standardValidation.payload?.deposit_cents, null)
  assert.equal(standardValidation.payload?.self_serve_deposit_enabled, false)

  // Switching back to custom_quote with pre-filled positive deposit (and no opt-out) re-enables self-serve
  const switchedBackCustom = updateProductPricingMode(switchedStandard, 'custom_quote')
  assert.equal(switchedBackCustom.self_serve_deposit_enabled, true)

  // Switching to standard from an opted-out quote and back to custom_quote preserves opt-out
  const optedOutSwitchedBack = updateProductPricingMode(
    updateProductPricingMode(optedOutForm, 'standard'),
    'custom_quote'
  )
  assert.equal(optedOutSwitchedBack.self_serve_deposit_enabled, false)
})

test('Custom quote heuristic hints and high-custom category tree descendants', () => {
  assert.equal(productHintsCustomQuote({ metadata: { requires_quote: true } }), true)
  assert.equal(productHintsCustomQuote({ metadata: {} }), false)

  // P1-9: High-custom category tree descendants + legacy.category_slugs + is_ready_to_ship override
  const highCustomIds = resolveHighCustomCategoryIds([
    { id: 'c_hc', name: 'High Custom', handle: 'high-custom', is_active: true, parent_category_id: null },
    { id: 'c_hc_child', name: 'Diamond Pendants', handle: 'diamond-pendants', is_active: true, parent_category_id: 'c_hc' },
    { id: 'c_hc_grand', name: 'VVS Bustdown', handle: 'vvs-bustdown', is_active: true, parent_category_id: 'c_hc_child' },
    { id: 'c_hc_inactive', name: 'Hidden', handle: 'hidden', is_active: false, parent_category_id: 'c_hc' },
    { id: 'c_std', name: 'Chains', handle: 'chains', is_active: true, parent_category_id: null },
    { id: 'c_cyc1', name: 'Cyc1', handle: 'cyc1', is_active: true, parent_category_id: 'c_cyc2' },
    { id: 'c_cyc2', name: 'Cyc2', handle: 'cyc2', is_active: true, parent_category_id: 'c_cyc1' },
  ])
  assert.equal(highCustomIds.has('c_hc'), true)
  assert.equal(highCustomIds.has('c_hc_child'), true)
  assert.equal(highCustomIds.has('c_hc_grand'), true)
  assert.equal(highCustomIds.has('c_hc_inactive'), false)
  assert.equal(highCustomIds.has('c_std'), false)

  // Descendant category without explicit pricing_spec hints custom quote
  assert.equal(
    productHintsCustomQuote(
      { categories: [{ id: 'c_hc_grand', name: 'VVS Bustdown', handle: 'vvs-bustdown' }], metadata: {} },
      highCustomIds
    ),
    true
  )
  // Legacy category_slugs includes 'high-custom'
  assert.equal(
    productHintsCustomQuote(
      { metadata: { legacy: { category_slugs: ['pendants', 'high-custom'], is_ready_to_ship: false } } },
      highCustomIds
    ),
    true
  )
  // Ready-to-ship legacy flag overrides high-custom category hint & legacy.is_semi (matches storefront-pricing.ts:16-28)
  assert.equal(
    productHintsCustomQuote(
      {
        categories: [{ id: 'c_hc_child', name: 'Diamond Pendants', handle: 'diamond-pendants' }],
        metadata: { legacy: { category_slugs: ['high-custom'], is_semi: true, is_ready_to_ship: true } },
      },
      highCustomIds
    ),
    false
  )
  assert.equal(
    productHintsCustomQuote(
      {
        metadata: { legacy: { is_semi: true, is_ready_to_ship: true } },
      },
      highCustomIds
    ),
    false
  )
  // Inactive high-custom category does not trigger custom quote hint
  assert.equal(
    productHintsCustomQuote(
      {
        categories: [{ id: 'c_hc', name: 'High Custom', handle: 'high-custom', is_active: false }],
        metadata: {},
      },
      highCustomIds
    ),
    false
  )
  // Explicit requires_quote still wins even if is_ready_to_ship is true
  assert.equal(
    productHintsCustomQuote(
      { metadata: { requires_quote: true, legacy: { is_ready_to_ship: true } } },
      highCustomIds
    ),
    true
  )
})

test('Product metadata shallow merge preserves unrelated top-level and legacy keys', () => {
  const merged = mergeProductMetadataSafely(
    {
      seo_title: 'Keep Me',
      legacy: { id: '42', original_sku: 'OLD-SKU', video: 'https://img.3654u.top/old.mp4' },
    },
    { legacy: { video: 'https://img.3654u.top/new.mp4', cd_no: 'CD-998' } }
  )
  assert.equal(merged.seo_title, 'Keep Me')
  assert.deepEqual(merged.legacy, {
    id: '42',
    original_sku: 'OLD-SKU',
    video: 'https://img.3654u.top/new.mp4',
    cd_no: 'CD-998',
  })

  const attrs = normalizeProductAttributes({
    specifications: '14K Gold',
    semi_full_payment_only: true,
    sort: '12',
    catalog_cover_video: 'https://img.365d4u.com/cover.mp4',
    video: 'https://img.3654u.top/v.mp4',
  })
  assert.equal(attrs.full_payment_only, true)
  assert.equal(attrs.semi_full_payment_only, true)
  assert.equal(attrs.sort, 12)
  assert.equal(attrs.catalog_cover_video, 'https://img.365d4u.com/cover.mp4')
  assert.equal(attrs.video, 'https://img.3654u.top/v.mp4')

  const attrsWithoutCover = normalizeProductAttributes({
    catalog_cover_video: null,
    video: 'https://img.3654u.top/detail.mp4',
  })
  assert.equal(attrsWithoutCover.catalog_cover_video, '')
  assert.equal(attrsWithoutCover.video, 'https://img.3654u.top/detail.mp4')

  // Partial save payload omits unchanged video slots and attaches expected baseline for dirty slots
  const baseline = { catalog_cover_video: '', video: '' }
  const onlyDetailChanged = buildProductAttributesSavePayload(
    { ...attrsWithoutCover, catalog_cover_video: '', video: 'https://img.365d4u.com/detail-new.mp4' },
    baseline
  )
  assert.equal(Object.hasOwn(onlyDetailChanged, 'catalog_cover_video'), false)
  assert.equal(Object.hasOwn(onlyDetailChanged, 'expected_catalog_cover_video'), false)
  assert.equal(onlyDetailChanged.video, 'https://img.365d4u.com/detail-new.mp4')
  assert.equal(onlyDetailChanged.expected_video, '')

  const onlyCoverChanged = buildProductAttributesSavePayload(
    { ...attrsWithoutCover, catalog_cover_video: 'https://img.365d4u.com/cover-new.mp4', video: '' },
    baseline
  )
  assert.equal(onlyCoverChanged.catalog_cover_video, 'https://img.365d4u.com/cover-new.mp4')
  assert.equal(onlyCoverChanged.expected_catalog_cover_video, '')
  assert.equal(Object.hasOwn(onlyCoverChanged, 'video'), false)
  assert.equal(Object.hasOwn(onlyCoverChanged, 'expected_video'), false)

  // Duplicate URL detection normalizes host case, fragment, and RFC 3986 unreserved percent-encoding while preserving path case & reserved %2F
  assert.equal(normalizeComparableVideoUrl('https://IMG.365D4U.COM/clip.mp4#t=1'), 'https://img.365d4u.com/clip.mp4')
  assert.equal(normalizeComparableVideoUrl('https://img.3654u.top/test_c365/medusa/%63atalog.mp4'), 'https://img.3654u.top/test_c365/medusa/catalog.mp4')
  assert.equal(normalizeComparableVideoUrl('https://img.3654u.top/test_c365/medusa/%2f%e5%9b%be.mp4'), 'https://img.3654u.top/test_c365/medusa/%2F%E5%9B%BE.mp4')
  assert.equal(
    areProductVideoUrlsDuplicate('https://img.365d4u.com/clip.mp4', 'https://IMG.365D4U.COM/clip.mp4'),
    true
  )
  assert.equal(
    areProductVideoUrlsDuplicate('https://img.3654u.top/test_c365/medusa/catalog.mp4', 'https://img.3654u.top/test_c365/medusa/%63atalog.mp4'),
    true
  )
  assert.equal(
    areProductVideoUrlsDuplicate('https://img.3654u.top/test_c365/medusa/Catalog.mp4', 'https://img.3654u.top/test_c365/medusa/%63atalog.mp4'),
    false
  )
  assert.equal(
    areProductVideoUrlsDuplicate('https://img.365d4u.com/cover.mp4', 'https://img.365d4u.com/detail.mp4'),
    false
  )

  // Response reconciliation syncs concurrent changes from server metadata
  const reconciled = resolveSavedProductAttributesFromResponse(
    { ...attrsWithoutCover, catalog_cover_video: '', video: 'https://img.365d4u.com/detail-new.mp4' },
    baseline,
    {
      metadata: {
        catalog_cover_video: 'https://img.365d4u.com/tab-a-cover.mp4',
        legacy: { video: 'https://img.365d4u.com/detail-new.mp4' },
      },
    }
  )
  assert.equal(reconciled.attrs.catalog_cover_video, 'https://img.365d4u.com/tab-a-cover.mp4')
  assert.equal(reconciled.baseline.catalog_cover_video, 'https://img.365d4u.com/tab-a-cover.mp4')
  assert.equal(reconciled.attrs.video, 'https://img.365d4u.com/detail-new.mp4')
})

test('Category tree projection handles hierarchy, rank sorting, visibility badges, and cycle safety', () => {
  const tree = projectCategoryTree([
    { id: 'c_child_b', name: 'Name Pendants', handle: 'name-pendants', parent_category_id: 'c_root', rank: 2, is_active: true, is_internal: false, products: [{ id: 'p1' }, { id: 'p2' }] },
    { id: 'c_child_a', name: 'Photo Pendants', handle: 'photo-pendants', parent_category_id: 'c_root', rank: 1, is_active: false, is_internal: false, products: [] },
    { id: 'c_root', name: 'Custom Pendants', handle: 'custom-pendants', parent_category_id: null, rank: 0, is_active: true, is_internal: false, products: [{ id: 'p3' }] },
    { id: 'c_internal', name: 'VIP Drafts', handle: 'vip-drafts', parent_category_id: null, rank: 1, is_active: true, is_internal: true, products: [] },
    { id: 'c_cyc1', name: 'Cycle 1', handle: 'cyc1', parent_category_id: 'c_cyc2', rank: 5 },
    { id: 'c_cyc2', name: 'Cycle 2', handle: 'cyc2', parent_category_id: 'c_cyc1', rank: 6 },
  ])
  assert.equal(tree.length, 6)
  assert.equal(tree[0].category.id, 'c_root')
  assert.equal(tree[1].visibilityKind, 'inactive')
  assert.equal(tree[3].visibilityKind, 'internal')
  assert.equal(classifyCategoryVisibility({ is_active: true, is_internal: false }), 'public_active')
})

test('P1-8 & P2-2 & P2-3: Strict official author check, unified 365D4U Support name, cross-page reply parent ref, and complete status translations', () => {
  assert.equal(OFFICIAL_SUPPORT_NAME, '365D4U Support')
  assert.equal(OFFICIAL_CONCIERGE_NAME, '365D4U Support')
  // P1-8: Strictly align with apps/web/src/lib/catalog-api.ts isTrustedOfficialDiscussionAuthor
  assert.equal(
    isTrustedOfficialDiscussionAuthor({ id: 'reply_101', reviewer_name: OFFICIAL_SUPPORT_NAME }),
    false
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({ id: 'reply_102', reviewer_name: '365d4u Store' }),
    false
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({ id: 'reply_103', reviewer_name: 'Customer Support Team' }),
    false
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({
      id: 'reply_104',
      reviewer_name: 'Anything',
      is_official: true,
    }),
    true
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({
      id: 'reply_105',
      reviewer_name: 'Anything',
      author_role: 'official',
    }),
    true
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({
      id: 'wp-comment-999',
      reviewer_name: '365D4U',
    }),
    true
  )
  assert.equal(
    isTrustedOfficialDiscussionAuthor({
      id: 'wp-comment-999',
      reviewer_name: 'Random Buyer',
    }),
    false
  )

  // P2-2: Cross-page orphaned reply retains explicit missingParentId
  const threads = buildProductCommentThreads([
    {
      id: 'c_orphan',
      reviewer_name: 'Buyer',
      content: 'Follow-up reply',
      rating: null,
      status: 'approved',
      product_id: 'p1',
      parent_id: 'c_on_page_1',
      review_date: '2026-12-16T10:00:00Z',
    },
  ])
  assert.equal(threads.length, 1)
  assert.equal(threads[0].missingParentId, 'c_on_page_1')

  const queue = buildPendingModerationQueue(
    [{ id: 'r1', reviewer_name: 'Alice', content: 'Nice', rating: 5, status: 'pending', review_date: '2026-12-15T10:00:00Z' }],
    [{ id: 'q1', reviewer_name: 'Bob', content: 'Size?', rating: null, status: 'pending', product_id: 'p1', review_date: '2026-12-16T10:00:00Z' }]
  )
  assert.equal(queue.length, 2)
  assert.equal(queue[0].review.id, 'q1')

  const payload = buildModerationReviewPayload(queue[1].review, 'approved', false)
  assert.equal(payload.status, 'approved')

  // P2-3: Full bilingual order/product/review/card/customer status translations
  assert.equal(translateOrderStatus('pending', 'zh-CN'), '待处理')
  assert.equal(translateOrderStatus('requires_action', 'zh-CN'), '需人工处理')
  assert.equal(translateOrderStatus('archived', 'zh-CN'), '已归档')
  assert.equal(translateOrderStatus('requires_action', 'en'), 'Requires Action')
  assert.equal(translateProductStatus('proposed', 'zh-CN'), '待审核')
  assert.equal(translateProductStatus('rejected', 'zh-CN'), '已驳回')
  assert.equal(translateReviewStatus('spam', 'zh-CN'), '已隐藏')
  assert.equal(translatePaymentCardStatus('processing', 'zh-CN'), '支付处理中')
  assert.equal(translateCustomerAccountType(true, 'zh-CN'), '注册会员')
})

test('P1-10: Streaming upload byte-limiter and real image Magic Bytes validator', async () => {
  // Streaming reader aborts immediately when exceeding maxBytes
  let pulledChunks = 0
  const largeStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulledChunks += 1
      controller.enqueue(new Uint8Array(64))
    },
  })
  const overRes = await readRequestStreamWithLimit(largeStream, 100)
  assert.equal(overRes.ok, false)
  if (!overRes.ok) {
    assert.equal(overRes.status, 413)
    assert.equal(overRes.code, 'UPLOAD_TOO_LARGE')
  }
  assert.ok(pulledChunks <= 3, `Expected stream to cancel early, pulled ${pulledChunks} chunks`)

  // Magic Bytes detector
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
  const validGif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00])
  const validWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
  assert.equal(detectImageMagicMime(validPng), 'image/png')
  assert.equal(detectImageMagicMime(validJpeg), 'image/jpeg')
  assert.equal(detectImageMagicMime(validGif), 'image/gif')
  assert.equal(detectImageMagicMime(validWebp), 'image/webp')
  assert.equal(detectImageMagicMime(new TextEncoder().encode('<svg>evil</svg>')), null)

  // Valid multipart PNG passes
  const goodForm = new FormData()
  goodForm.append('files', new File([validPng], 'ok.png', { type: 'image/png' }))
  const goodReq = new Response(goodForm)
  const goodCt = goodReq.headers.get('content-type')!
  const goodBytes = new Uint8Array(await goodReq.arrayBuffer())
  const goodVal = await validateMultipartImageUpload(goodBytes, goodCt)
  assert.equal(goodVal.ok, true)

  // Spoofed PNG (plain text claiming image/png) -> 415 IMAGE_CONTENT_MISMATCH
  const spoofForm = new FormData()
  spoofForm.append(
    'files',
    new File([new TextEncoder().encode('<html>not a png</html>')], 'fake.png', { type: 'image/png' })
  )
  const spoofReq = new Response(spoofForm)
  const spoofVal = await validateMultipartImageUpload(
    new Uint8Array(await spoofReq.arrayBuffer()),
    spoofReq.headers.get('content-type')!
  )
  assert.equal(spoofVal.ok, false)
  if (!spoofVal.ok) {
    assert.equal(spoofVal.status, 415)
    assert.equal(spoofVal.code, 'IMAGE_CONTENT_MISMATCH')
  }

  // Unsupported SVG MIME -> 415 UNSUPPORTED_IMAGE_TYPE
  const svgForm = new FormData()
  svgForm.append('files', new File(['<svg></svg>'], 'x.svg', { type: 'image/svg+xml' }))
  const svgReq = new Response(svgForm)
  const svgVal = await validateMultipartImageUpload(
    new Uint8Array(await svgReq.arrayBuffer()),
    svgReq.headers.get('content-type')!
  )
  assert.equal(svgVal.ok, false)
  if (!svgVal.ok) {
    assert.equal(svgVal.status, 415)
    assert.equal(svgVal.code, 'UNSUPPORTED_IMAGE_TYPE')
  }

  // R2 video & image strict validators (rejects bare paths & localhost, requires valid R2 staging directory)
  assert.equal(
    validateR2PresignedPutUrl(
      'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4?X-Amz-Signature=abc',
      'video'
    ),
    true
  )
  assert.equal(
    validateR2PresignedPutUrl(
      'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp?X-Amz-Signature=abc',
      'image'
    ),
    true
  )
  assert.equal(
    validateR2PresignedPutUrl('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/b/k.mp4'),
    false
  )
  assert.equal(validateR2PresignedPutUrl('http://127.0.0.1:9000/mock-r2-put'), false)
  assert.equal(validateR2PresignedPutUrl('https://localhost/d4u-media/c365/medusa/pending-video/video-1.mp4'), false)
  assert.equal(validateR2PresignedPutUrl('https://evil.example.com/upload'), false)
  assert.equal(validateVideoFileForR2({ name: 'clip.mp4', type: 'video/mp4', size: 1024 }, 'zh-CN'), null)
  assert.ok(validateVideoFileForR2({ name: 'bad.jpg', type: 'image/jpeg', size: 1024 }, 'zh-CN'))
})

test('Order progress, short links, inventory, promotions and review permissions are independent', () => {
  const nav = (...pages: string[]) => resolveNavPermissions({
    enabled: true, super_admin: false, pages, create_invoices: false, manage_payment_limit: false,
  })
  for (const order of ['orders', 'custom-orders']) {
    assert.ok(nav(order).canAccessUnifiedOrders && nav(order).canAccessShortLinks)
    assert.equal(nav(order).canManageShortLinks, false)
    assert.equal(nav(order, 'short-links').canManageShortLinks, true)
  }
  assert.equal(nav('orders').canAccessCustomOrders, false)
  assert.equal(nav('store-settings-edit').canWriteWebsite, true)
  assert.equal(nav('store-settings').canWriteWebsite, false)
  assert.equal(nav('store-settings-edit').canAccessFinance, false)
  assert.equal(nav('email-log').canManageEmail, false)
  assert.equal(nav('email-manage').canManageEmail, true)
  assert.equal(nav('tracking').canManageTracking, false)
  assert.equal(nav('tracking-manage').canManageTracking, true)
  assert.equal(nav('short-links').canAccessUnifiedOrders, false)
  assert.equal(nav('short-links').canManageShortLinks, true)
  assert.equal(nav('products').canAdjustInventory, false)
  assert.equal(nav('products', 'inventory').canAdjustInventory, true)
  assert.equal(nav('inventory').canWriteNativeProducts, false)
  assert.equal(nav('products').canAccessPromotions, false)
  assert.equal(nav('promotions').canAccessPromotions, true)
  assert.equal(nav('promotions').canWriteNativeProducts, false)
  assert.equal(nav('reviews').canWriteProductReviews, false)
  assert.equal(nav('product-reviews').canWriteStoreReviews, false)
})

test('Combined supervisor and finance grants retain approvals without stage 4 or payment exemption', () => {
  const base = { enabled: true, super_admin: false, pages: ['custom-orders'], create_invoices: false, manage_payment_limit: false }
  const combined = resolveNavPermissions({ ...base, custom_order_role: 'finance', can_supervise: true })
  assert.ok(combined.canAccessFinance && combined.canOverrideStage1To3)
  assert.equal(combined.canAdminCustomOrders, false)
  assert.equal(resolveNavPermissions({...base, pages: [], custom_order_role: 'finance'}).canAccessSettingsStore, true)
  const admin = resolveNavPermissions({ ...base, custom_order_role: 'admin' })
  for (const p of [combined, admin]) {
    assert.equal(p.canExemptOcean, false)
    assert.equal(p.canOverrideStage4, p === admin)
    assert.equal(p.canAccessSettingsStaff, false)
  }
})
