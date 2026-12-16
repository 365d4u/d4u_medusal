import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildUpstreamAdminUrl,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  translateCustomerAccountType,
  translatePaymentCardStatus,
  translateProductStatus,
  translateReviewStatus,
} from '../../src/lib/format.ts'
import {
  buildModerationReviewPayload,
  buildPendingModerationQueue,
  buildProductCommentThreads,
  buildProductPricingFormState,
  classifyCategoryVisibility,
  formatCustomProductPricingDisplay,
  isOfficialConciergeReply,
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  mergeProductMetadataSafely,
  normalizeProductAttributes,
  OFFICIAL_CONCIERGE_NAME,
  projectCategoryTree,
  validateProductPricingForm,
  validateR2PresignedPutUrl,
  validateVideoFileForR2,
} from '../../src/lib/phase2-domains.ts'

test('Phase 2 proxy-guard allows new catalog & media prefixes and blocks traversal/SSRF', () => {
  const allowed: string[][] = [
    ['product-categories'],
    ['product-categories', 'pcat_01'],
    ['product-tags'],
    ['collections'],
    ['r2-video-upload'],
    ['uploads'],
  ]

  for (const segs of allowed) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(segs)} to be allowed`)
  }

  const blocked: string[][] = [
    ['product-categories', '..'],
    ['uploads', '%2e%2e', 'secret'],
    ['r2-video-upload', 'http://evil.com'],
    ['unknown-phase2-route'],
  ]
  for (const segs of blocked) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be blocked`)
  }

  assert.equal(
    buildUpstreamAdminUrl('http://127.0.0.1:9000', '/admin/product-categories', '?limit=50'),
    'http://127.0.0.1:9000/admin/product-categories?limit=50'
  )
})

test('Custom product pricing validation enforces exact cents, bounds, range, note length, and preview kinds', () => {
  // Exact decimal conversion with zero float drift (19.99 -> 1999, 1250.50 -> 125050)
  const validRange = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '19.99',
      estimated_min_major: '950',
      estimated_max_major: '1250.50',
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
  assert.equal(validRange.display?.primary_label, 'Est. $950 – $1,250.50')

  // min > max must fail
  const badRange = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '100',
      estimated_min_major: '2000',
      estimated_max_major: '1500',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'zh-CN'
  )
  assert.equal(badRange.valid, false)
  assert.ok(badRange.errors.range)

  // deposit > min must fail
  const badDeposit = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '1200',
      estimated_min_major: '1000',
      estimated_max_major: '1800',
      estimated_price_note: '',
      self_serve_deposit_enabled: false,
    },
    'en'
  )
  assert.equal(badDeposit.valid, false)
  assert.ok(badDeposit.errors.deposit_exceeds_min)

  // Amount exceeding MAX_ORDER_CENTS ($1,000,000) or having 3 decimals must fail
  const overMax = validateProductPricingForm(
    {
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_major: '100.123',
      estimated_min_major: '2000000',
      estimated_max_major: '',
      estimated_price_note: 'x'.repeat(MAX_ESTIMATED_PRICE_NOTE_LENGTH + 1),
      self_serve_deposit_enabled: false,
    },
    'zh-CN'
  )
  assert.equal(overMax.valid, false)
  assert.ok(overMax.errors.deposit)
  assert.ok(overMax.errors.estimated_min)
  assert.ok(overMax.errors.note)

  // Standard mode resets all custom fields cleanly
  const stdRes = validateProductPricingForm(
    {
      pricing_mode: 'standard',
      currency_code: 'usd',
      deposit_major: '100',
      estimated_min_major: '950',
      estimated_max_major: '1500',
      estimated_price_note: 'old note',
      self_serve_deposit_enabled: true,
    },
    'zh-CN'
  )
  assert.equal(stdRes.valid, true)
  assert.equal(stdRes.payload?.deposit_cents, null)
  assert.equal(stdRes.payload?.self_serve_deposit_enabled, false)
  assert.equal(stdRes.display, null)

  // Preview kinds: single, deposit_only, quote_only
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
  assert.equal(
    formatCustomProductPricingDisplay({
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: null,
      estimated_total_max_cents: null,
      estimated_price_note: null,
    }).kind,
    'deposit_only'
  )
  assert.equal(
    formatCustomProductPricingDisplay({
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: null,
      estimated_total_min_cents: null,
      estimated_total_max_cents: null,
      estimated_price_note: null,
    }).kind,
    'quote_only'
  )

  // buildProductPricingFormState preserves self_serve_deposit_enabled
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
  assert.equal(form.estimated_min_major, '1000.50')
  assert.equal(form.self_serve_deposit_enabled, true)
})

test('Product metadata shallow merge preserves unrelated top-level and legacy keys', () => {
  const existing = {
    seo_title: 'Keep Me',
    legacy_id: '42',
    legacy: {
      id: '42',
      original_sku: 'OLD-SKU',
      video: 'https://img.3654u.top/old.mp4',
    },
  }
  const merged = mergeProductMetadataSafely(existing, {
    legacy: {
      video: 'https://img.3654u.top/new.mp4',
      cd_no: 'CD-998',
    },
  })
  assert.equal(merged.seo_title, 'Keep Me')
  assert.equal(merged.legacy_id, '42')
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
    video: 'https://img.3654u.top/v.mp4',
  })
  assert.equal(attrs.full_payment_only, true)
  assert.equal(attrs.semi_full_payment_only, true)
  assert.equal(attrs.sort, 12)
  assert.equal(attrs.video, 'https://img.3654u.top/v.mp4')
})

test('Category tree projection handles hierarchy, rank sorting, visibility badges, and cycle safety', () => {
  const tree = projectCategoryTree([
    { id: 'c_child_b', name: 'Name Pendants', handle: 'name-pendants', parent_category_id: 'c_root', rank: 2, is_active: true, is_internal: false, products: [{ id: 'p1' }, { id: 'p2' }] },
    { id: 'c_child_a', name: 'Photo Pendants', handle: 'photo-pendants', parent_category_id: 'c_root', rank: 1, is_active: false, is_internal: false, products: [] },
    { id: 'c_root', name: 'Custom Pendants', handle: 'custom-pendants', parent_category_id: null, rank: 0, is_active: true, is_internal: false, products: [{ id: 'p3' }] },
    { id: 'c_internal', name: 'VIP Drafts', handle: 'vip-drafts', parent_category_id: null, rank: 1, is_active: true, is_internal: true, products: [] },
    // Cycle pair
    { id: 'c_cyc1', name: 'Cycle 1', handle: 'cyc1', parent_category_id: 'c_cyc2', rank: 5 },
    { id: 'c_cyc2', name: 'Cycle 2', handle: 'cyc2', parent_category_id: 'c_cyc1', rank: 6 },
  ])

  assert.equal(tree.length, 6)
  assert.equal(tree[0].category.id, 'c_root')
  assert.equal(tree[0].depth, 0)
  assert.equal(tree[0].hasChildren, true)
  assert.equal(tree[1].category.id, 'c_child_a')
  assert.equal(tree[1].depth, 1)
  assert.equal(tree[1].visibilityKind, 'inactive')
  assert.equal(tree[2].category.id, 'c_child_b')
  assert.equal(tree[2].productCount, 2)
  assert.equal(tree[3].category.id, 'c_internal')
  assert.equal(tree[3].visibilityKind, 'internal')
  assert.equal(classifyCategoryVisibility({ is_active: true, is_internal: false }), 'public_active')
})

test('Pending review queue, comment threading, official concierge detection, and bilingual translations work accurately', () => {
  const queue = buildPendingModerationQueue(
    [
      { id: 'r1', reviewer_name: 'Alice', content: 'Great ring', rating: 5, status: 'pending', review_date: '2026-12-15T10:00:00Z' },
      { id: 'r2', reviewer_name: 'Bob', content: 'Already live', rating: 5, status: 'approved', review_date: '2026-12-16T10:00:00Z' },
    ],
    [
      { id: 'q1', reviewer_name: 'Chris', content: 'Can I customize 18K?', rating: null, status: 'pending', product_id: 'prod_1', review_date: '2026-12-16T12:00:00Z' },
    ]
  )
  assert.equal(queue.length, 2)
  assert.equal(queue[0].review.id, 'q1')
  assert.equal(queue[0].source, 'product-reviews')
  assert.equal(queue[1].review.id, 'r1')
  assert.equal(queue[1].source, 'reviews')

  const threads = buildProductCommentThreads([
    { id: 'c1', reviewer_name: 'Buyer', content: 'Weight?', rating: null, status: 'approved', product_id: 'p1', review_date: '2026-12-15T09:00:00Z' },
    { id: 'c2', reviewer_name: OFFICIAL_CONCIERGE_NAME, content: 'Approx 18g in 14K.', rating: null, status: 'approved', product_id: 'p1', parent_id: 'c1', review_date: '2026-12-15T10:00:00Z' },
  ])
  assert.equal(threads.length, 1)
  assert.equal(threads[0].replies.length, 1)
  assert.equal(isOfficialConciergeReply(threads[0].replies[0]), true)
  assert.equal(isOfficialConciergeReply(threads[0].root), false)

  const modPayload = buildModerationReviewPayload(threads[0].root, 'spam', true)
  assert.equal(modPayload.status, 'spam')
  assert.equal(modPayload.product_id, 'p1')
  assert.equal(modPayload.rating, null)

  // Bilingual translations without raw English leaks in zh-CN
  assert.equal(translateProductStatus('published', 'zh-CN'), '已上架')
  assert.equal(translateProductStatus('draft', 'zh-CN'), '草稿')
  assert.equal(translateProductStatus('published', 'en'), 'Published')
  assert.equal(translateReviewStatus('pending', 'zh-CN'), '待审核')
  assert.equal(translateReviewStatus('approved', 'zh-CN'), '已通过')
  assert.equal(translateReviewStatus('spam', 'zh-CN'), '已隐藏')
  assert.equal(translateReviewStatus('trash', 'zh-CN'), '已删除')
  assert.equal(translateReviewStatus('spam', 'en'), 'Hidden')
  assert.equal(translatePaymentCardStatus('processing', 'zh-CN'), '支付处理中')
  assert.equal(translatePaymentCardStatus('expired', 'en'), 'Expired')
  assert.equal(translateCustomerAccountType(true, 'zh-CN'), '注册会员')
  assert.equal(translateCustomerAccountType(false, 'en'), 'Guest')
})

test('R2 video upload URL and file validators accept valid targets and reject unsafe hosts or bad files', () => {
  assert.equal(
    validateR2PresignedPutUrl('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/bucket/pending-video/x.mp4?X-Amz-Signature=abc'),
    true
  )
  assert.equal(validateR2PresignedPutUrl('http://127.0.0.1:9999/mock-r2-put'), true)
  assert.equal(validateR2PresignedPutUrl('https://evil.example.com/upload'), false)
  assert.equal(validateR2PresignedPutUrl('javascript:alert(1)'), false)

  assert.equal(validateVideoFileForR2({ name: 'pendant.mp4', type: 'video/mp4', size: 1024 }, 'zh-CN'), null)
  assert.ok(validateVideoFileForR2({ name: 'photo.jpg', type: 'image/jpeg', size: 1024 }, 'zh-CN'))
  assert.ok(validateVideoFileForR2({ name: 'huge.mp4', type: 'video/mp4', size: 60 * 1024 * 1024 }, 'en'))
})
