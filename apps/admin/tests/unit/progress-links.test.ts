import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildCustomerProgressMessage,
  buildIssuedLinkFollowUpMessage,
  buildProgressLinkCreatePayload,
  centsStringToUsdInput,
  checkDraftExceedsRemaining,
  computeQuickProgressPresetFromOrder,
  createDraftFromQueueItem,
  createInitialOrderDraft,
  findExactMatchedOrderFromSearch,
  formatNotifyBucketBadge,
  inferDefaultFocusStage,
  isOrderCollectionLocked,
  isOrderEligibleForQuickProgressLink,
  isSafePreviewThumbnailUrl,
  mergeProgressCustomerCandidates,
  NOTIFY_BUCKET_FILTER_OPTIONS,
  parseProgressAmountCents,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
  translateQueueStatus,
  translateTriggerSource,
  type ProgressLinkOrderDraft,
} from '../../src/lib/progress-links-helpers.ts'
import {
  buildBillShortLinkPayload,
  buildGeneralShortLinkPayload,
  formatShortLinkErrorMessage,
  isValidCustomShortCode,
  isValidShortLinkTargetUrl,
  resolveShortLinkTtlDays,
  SHORT_LINK_PERMANENT_TTL_DAYS,
  translateShortLinkCategory,
  translateShortLinkStatus,
  shortLinkDisplayText,
  truncateTargetUrl,
} from '../../src/lib/short-links-helpers.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import { getPermissionLabel, STAFF_PERMISSION_CODES } from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

test('BFF proxy guard allowlists order-progress-links, order-progress-queue & short-links routes with strict method and segment checks', () => {
  // Positive: order-progress-links routes
  const listOrCreateGet = validateAdminProxySegments(['order-progress-links'], 'GET')
  assert.equal(listOrCreateGet.ok, true)
  if (listOrCreateGet.ok) {
    assert.equal(listOrCreateGet.prefix, 'order-progress-links')
    assert.equal(listOrCreateGet.adminPath, '/admin/order-progress-links')
    assert.equal(validateAdminProxyMethod(listOrCreateGet.prefix, listOrCreateGet.adminPath, 'GET').ok, true)
    assert.equal(validateAdminProxyMethod(listOrCreateGet.prefix, listOrCreateGet.adminPath, 'POST').ok, true)
    assert.equal(validateAdminProxyMethod(listOrCreateGet.prefix, listOrCreateGet.adminPath, 'DELETE').ok, false)
  }

  const customerOrders = validateAdminProxySegments(['order-progress-links', 'orders'], 'GET')
  assert.equal(customerOrders.ok, true)
  if (customerOrders.ok) {
    assert.equal(customerOrders.adminPath, '/admin/order-progress-links/orders')
    assert.equal(validateAdminProxyMethod(customerOrders.prefix, customerOrders.adminPath, 'GET').ok, true)
    const postOrdersMethod = validateAdminProxyMethod(customerOrders.prefix, customerOrders.adminPath, 'POST')
    assert.equal(postOrdersMethod.ok, false)
    if (!postOrdersMethod.ok) assert.equal(postOrdersMethod.status, 405)
  }
  const postOrdersSeg = validateAdminProxySegments(['order-progress-links', 'orders'], 'POST')
  assert.equal(postOrdersSeg.ok, false)
  if (!postOrdersSeg.ok) assert.equal(postOrdersSeg.status, 405)

  const search = validateAdminProxySegments(['order-progress-links', 'customers', 'search'], 'GET')
  assert.equal(search.ok, true)
  if (search.ok) {
    assert.equal(search.adminPath, '/admin/order-progress-links/customers/search')
  }
  assert.equal(validateAdminProxySegments(['order-progress-links', 'customers', 'search'], 'POST').ok, false)

  const revokeProgress = validateAdminProxySegments(
    ['order-progress-links', 'OPL_11112222333344445555666677778888', 'revoke'],
    'POST'
  )
  assert.equal(revokeProgress.ok, true)
  if (revokeProgress.ok) {
    assert.equal(
      revokeProgress.adminPath,
      '/admin/order-progress-links/OPL_11112222333344445555666677778888/revoke'
    )
  }
  assert.equal(
    validateAdminProxySegments(
      ['order-progress-links', 'OPL_11112222333344445555666677778888', 'revoke'],
      'GET'
    ).ok,
    false
  )

  // Positive & Negative: order-progress-queue routes (Item 648)
  const queueGet = validateAdminProxySegments(['order-progress-queue'], 'GET')
  assert.equal(queueGet.ok, true)
  if (queueGet.ok) {
    assert.equal(queueGet.prefix, 'order-progress-queue')
    assert.equal(queueGet.adminPath, '/admin/order-progress-queue')
    assert.equal(validateAdminProxyMethod(queueGet.prefix, queueGet.adminPath, 'GET').ok, true)
    for (const disallowed of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const mRes = validateAdminProxyMethod(queueGet.prefix, queueGet.adminPath, disallowed)
      assert.equal(mRes.ok, false)
      if (!mRes.ok) assert.equal(mRes.status, 405)
      const sRes = validateAdminProxySegments(['order-progress-queue'], disallowed)
      assert.equal(sRes.ok, false)
      if (!sRes.ok) assert.equal(sRes.status, 405)
    }
  }

  for (const validOrderId of ['ORD_0123456789ABCDEF', 'a', 'order-id_123', 'A'.repeat(128)]) {
    const dismissRes = validateAdminProxySegments(['order-progress-queue', validOrderId, 'dismiss'], 'POST')
    assert.equal(dismissRes.ok, true, `Expected POST /order-progress-queue/${validOrderId}/dismiss to pass`)
    if (dismissRes.ok) {
      assert.equal(dismissRes.adminPath, `/admin/order-progress-queue/${validOrderId}/dismiss`)
      assert.equal(validateAdminProxyMethod(dismissRes.prefix, dismissRes.adminPath, 'POST').ok, true)
      for (const disallowed of ['GET', 'PUT', 'PATCH', 'DELETE']) {
        const mRes = validateAdminProxyMethod(dismissRes.prefix, dismissRes.adminPath, disallowed)
        assert.equal(mRes.ok, false)
        if (!mRes.ok) assert.equal(mRes.status, 405)
        const sRes = validateAdminProxySegments(['order-progress-queue', validOrderId, 'dismiss'], disallowed)
        assert.equal(sRes.ok, false)
        if (!sRes.ok) assert.equal(sRes.status, 405)
      }
    }
  }

  for (const blockedQueue of [
    ['order-progress-queue', 'unknown'],
    ['order-progress-queue', 'dismiss'],
    ['order-progress-queue', 'ORD_123', 'delete'],
    ['order-progress-queue', 'ORD_123', 'dismiss', 'extra'],
    ['order-progress-queue', 'A'.repeat(129), 'dismiss'], // > 128 chars
    ['order-progress-queue', 'bad.id', 'dismiss'], // dot not allowed
    ['order-progress-queue', '..', 'users'],
  ]) {
    const res = validateAdminProxySegments(blockedQueue)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(blockedQueue)} to be rejected`)
  }

  // Positive: short-links routes
  for (const method of ['GET', 'POST'] as const) {
    const slRoot = validateAdminProxySegments(['short-links'], method)
    assert.equal(slRoot.ok, true, `Expected ${method} /short-links to pass`)
    if (slRoot.ok) {
      assert.equal(slRoot.prefix, 'short-links')
      assert.equal(slRoot.adminPath, '/admin/short-links')
      assert.equal(validateAdminProxyMethod(slRoot.prefix, slRoot.adminPath, method).ok, true)
    }
  }
  for (const disallowed of ['PUT', 'PATCH', 'DELETE']) {
    const segRes = validateAdminProxySegments(['short-links'], disallowed)
    assert.equal(segRes.ok, false)
    if (!segRes.ok) assert.equal(segRes.status, 405)
    const methRes = validateAdminProxyMethod('short-links', '/admin/short-links', disallowed)
    assert.equal(methRes.ok, false)
    if (!methRes.ok) assert.equal(methRes.status, 405)
  }

  for (const ns of ['p', 'pay', 'g'] as const) {
    for (const code of ['Ab1', 'Ab12Cd34', 'spring_2026-vip', '0aB_9-z']) {
      const revokeSl = validateAdminProxySegments(['short-links', ns, code, 'revoke'], 'POST')
      assert.equal(revokeSl.ok, true, `Expected POST /short-links/${ns}/${code}/revoke to pass`)
      if (revokeSl.ok) {
        assert.equal(revokeSl.adminPath, `/admin/short-links/${ns}/${code}/revoke`)
        assert.equal(validateAdminProxyMethod(revokeSl.prefix, revokeSl.adminPath, 'POST').ok, true)
        const getMethod = validateAdminProxyMethod(revokeSl.prefix, revokeSl.adminPath, 'GET')
        assert.equal(getMethod.ok, false)
        if (!getMethod.ok) assert.equal(getMethod.status, 405)
      }
      const getSeg = validateAdminProxySegments(['short-links', ns, code, 'revoke'], 'GET')
      assert.equal(getSeg.ok, false)
      if (!getSeg.ok) assert.equal(getSeg.status, 405)
    }
  }

  // Negative: invalid paths, extra segments, bad namespaces, bad short codes, traversal
  for (const blocked of [
    ['order-progress-links', 'unknown'],
    ['order-progress-links', 'orders', 'extra'],
    ['order-progress-links', 'customers', 'export'],
    ['order-progress-links', 'OPL_123', 'delete'],
    ['order-progress-links', '..', 'users'],
    ['order-progress-links', 'OPL_123', 'revoke', 'extra'],
    ['short-links', 'extra'],
    ['short-links', 'p', 'Ab12Cd34'],
    ['short-links', 'p', 'Ab12Cd34', 'revoke', 'extra'],
    ['short-links', 'p', 'Ab12Cd34', 'delete'],
    ['short-links', 'x', 'Ab12Cd34', 'revoke'],
    ['short-links', 'P', 'Ab12Cd34', 'revoke'],
    ['short-links', 'admin', 'Ab12Cd34', 'revoke'],
    ['short-links', 'g', 'ab', 'revoke'], // < 3 chars
    ['short-links', 'g', '-abc', 'revoke'], // starts with hyphen
    ['short-links', 'g', '_abc', 'revoke'], // starts with underscore
    ['short-links', 'g', 'a'.repeat(33), 'revoke'], // > 32 chars
    ['short-links', 'g', 'abc.def', 'revoke'], // dot not allowed
    ['short-links', '..', 'users', 'revoke'],
  ]) {
    const res = validateAdminProxySegments(blocked)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(blocked)} to be rejected`)
  }
})

test('short-links and custom-orders IAM permissions gate access and management accurately', () => {
  assert.ok(STAFF_PERMISSION_CODES.includes('short-links'))
  assert.equal(getPermissionLabel('short-links', 'zh-CN'), '短链管理')

  const superAdmin = resolveNavPermissions({
    enabled: true,
    super_admin: true,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'admin',
  })
  assert.equal(superAdmin.canAccessCustomOrders, true)
  assert.equal(superAdmin.canAccessShortLinks, true)
  assert.equal(superAdmin.canManageShortLinks, true)

  const shortLinksOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['short-links'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(shortLinksOnly.canAccessCustomOrders, false)
  assert.equal(shortLinksOnly.canAccessShortLinks, true)
  assert.equal(shortLinksOnly.canManageShortLinks, true)

  const withCustomOrdersOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['custom-orders'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(withCustomOrdersOnly.canAccessCustomOrders, true)
  assert.equal(withCustomOrdersOnly.canAccessShortLinks, true)
  assert.equal(withCustomOrdersOnly.canManageShortLinks, false)

  const withoutEither = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['products'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(withoutEither.canAccessCustomOrders, false)
  assert.equal(withoutEither.canAccessShortLinks, false)
  assert.equal(withoutEither.canManageShortLinks, false)
})

test('order progress helpers support 5 buckets including finished, unpriced $0 lock, and omit focus_stage & milestone_label', () => {
  assert.equal(NOTIFY_BUCKET_FILTER_OPTIONS.length, 6)
  assert.equal(NOTIFY_BUCKET_FILTER_OPTIONS[5]?.value, 'finished')
  assert.equal(NOTIFY_BUCKET_FILTER_OPTIONS[5]?.labelZh, '成品')
  assert.equal(NOTIFY_BUCKET_FILTER_OPTIONS[5]?.labelEn, 'Finished Piece')

  assert.equal(inferDefaultFocusStage({ sketch: 2, cad: 3, wax: 0, casting: 0, finished: 0 }), 'cad')
  assert.equal(inferDefaultFocusStage({ sketch: 2, cad: 3, wax: 1, casting: 1, finished: 2 }), 'finished')
  assert.equal(inferDefaultFocusStage({ sketch: 0, cad: 0, wax: 0, casting: 0, finished: 0 }), null)

  assert.equal(formatNotifyBucketBadge('sketch', 2, 'zh'), '平面稿 · v2')
  assert.equal(formatNotifyBucketBadge('finished', 1, 'zh'), '成品 · v1')
  assert.equal(formatNotifyBucketBadge('finished', 1, 'en'), 'Finished Piece · v1')

  assert.equal(translateTriggerSource('stage_media_commit').zh, '新素材')
  assert.equal(translateTriggerSource('new_version').zh, '新版本')
  assert.equal(translateTriggerSource('backfill').zh, '存量清洗')
  assert.equal(translateQueueStatus('pending').zh, '待通知')
  assert.equal(translateQueueStatus('notified').zh, '已通知待确认')
  assert.equal(translateQueueStatus('confirmed').zh, '客户已确认')

  assert.equal(centsStringToUsdInput('30000'), '300')
  assert.equal(centsStringToUsdInput('12550'), '125.50')
  assert.equal(centsStringToUsdInput('5'), '0.05')
  assert.equal(centsStringToUsdInput('0'), '0')
  assert.equal(centsStringToUsdInput(null), '0')

  assert.equal(isOrderCollectionLocked(true, '100000'), false)
  assert.equal(isOrderCollectionLocked(false, '100000'), true)
  assert.equal(isOrderCollectionLocked(true, null), true)

  const queueDraft = createDraftFromQueueItem(
    {
      order_id: 'ORD_FIN',
      order_no: 'CD260401009',
      notify_bucket: 'finished',
      grand_total_cents: '100000',
      remaining_cents: '40000',
      suggested_amount_cents: '40000',
    },
    true
  )
  assert.equal(queueDraft.amount_input, '400')
  assert.equal(queueDraft.is_unpriced, false)

  const unpricedQueueDraft = createDraftFromQueueItem(
    {
      order_id: 'ORD_UNPRICED',
      order_no: 'CD260401010',
      notify_bucket: 'sketch',
      grand_total_cents: null,
      remaining_cents: null,
      suggested_amount_cents: '30000',
    },
    true
  )
  assert.equal(unpricedQueueDraft.amount_input, '0')
  assert.equal(unpricedQueueDraft.is_unpriced, true)

  const initialDraft = createInitialOrderDraft(
    {
      order_id: 'ORD_A',
      order_no: 'CD260401001',
      media_counts: { sketch: 1, cad: 2, wax: 0, casting: 0, finished: 0 },
      grand_total_cents: '100000',
      remaining_cents: '50000',
      suggested_payment_cents: '30000',
    },
    true
  )
  assert.equal(initialDraft.amount_input, '300')
  assert.equal(initialDraft.notify_bucket, 'cad')

  assert.equal(parseProgressAmountCents(''), 0)
  assert.equal(parseProgressAmountCents('0'), 0)
  assert.equal(parseProgressAmountCents('300'), 30000)
  assert.equal(parseProgressAmountCents('1,250.50'), 125050)
  assert.equal(parseProgressAmountCents('-10'), null)
  assert.equal(parseProgressAmountCents('abc'), null)

  assert.equal(checkDraftExceedsRemaining(30000, '50000'), false)
  assert.equal(checkDraftExceedsRemaining(50000, '50000'), false)
  assert.equal(checkDraftExceedsRemaining(50001, '50000'), true)
  assert.equal(checkDraftExceedsRemaining(0, '0'), false)
  assert.equal(checkDraftExceedsRemaining(30000, null), false)

  // Multi-order payload: omits focus_stage AND milestone_label on all items, locks unpriced to $0
  const drafts: ProgressLinkOrderDraft[] = [
    {
      order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      order_no: 'CD001',
      notify_bucket: 'sketch',
      amount_input: '0',
      remaining_cents: '40000',
      is_unpriced: false,
    },
    {
      order_id: 'ORD_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      order_no: 'CD002',
      notify_bucket: 'cad',
      amount_input: '300.00',
      remaining_cents: '50000',
      is_unpriced: false,
    },
    {
      order_id: 'ORD_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      order_no: 'CD003',
      notify_bucket: 'finished',
      amount_input: '200',
      remaining_cents: null,
      is_unpriced: true,
    },
  ]

  const summary = summarizeProgressDraft(drafts, true)
  assert.deepEqual(summary, {
    selectedCount: 3,
    paidItemsCount: 1,
    zeroItemsCount: 2,
    totalAmountCents: 30000,
    hasInvalidAmount: false,
    overRemainingCount: 0,
  })

  const built = buildProgressLinkCreatePayload({
    drafts,
    canCollect: true,
  })
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.equal(built.totalAmountCents, 30000)
    assert.deepEqual(built.payload, {
      items: [
        {
          order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          amount_cents: 0,
        },
        {
          order_id: 'ORD_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
          amount_cents: 30000,
        },
        {
          order_id: 'ORD_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
          amount_cents: 0,
        },
      ],
      ttl_days: 90,
      currency_code: 'usd',
      create_short_link: true,
    })
  }

  // Over remaining balance rejected
  const overDrafts: ProgressLinkOrderDraft[] = [{ ...drafts[1], amount_input: '600' }]
  assert.equal(summarizeProgressDraft(overDrafts, true).overRemainingCount, 1)
  assert.equal(buildProgressLinkCreatePayload({ drafts: overDrafts, canCollect: true }).ok, false)

  // When can_collect is false, all amounts lock to $0
  const noCollectBuilt = buildProgressLinkCreatePayload({ drafts, canCollect: false })
  assert.equal(noCollectBuilt.ok, true)
  if (noCollectBuilt.ok) {
    assert.equal(noCollectBuilt.totalAmountCents, 0)
    assert.equal(
      noCollectBuilt.payload.items.every((item) => 'amount_cents' in item && item.amount_cents === 0),
      true
    )
  }

  // Customer candidate deduping + exact order search match
  const progressCustomers = [
    {
      crm_id: 'CRM1',
      customer_no: 'CUS0001',
      customer_id: 'cus_1',
      customer_email: 'alice@example.com',
      can_collect: true,
      orders: [
        {
          order_id: 'ORD_1',
          order_no: 'CD26DEC0001',
          legacy_order_no: 'LEG-100',
        } as never,
      ],
    },
  ]
  const exactHit = findExactMatchedOrderFromSearch('cd26dec0001', progressCustomers)
  assert.deepEqual(exactHit, { customer_no: 'CUS0001', order_id: 'ORD_1' })
  assert.equal(findExactMatchedOrderFromSearch('alice@example.com', progressCustomers), null)

  const candidates = mergeProgressCustomerCandidates(progressCustomers, [
    {
      customer_no: 'CUS0001',
      display_name: 'Alice Wang',
      primary_email: 'alice@example.com',
      crm_id: 'CRM1',
    },
    {
      customer_no: 'CUS0002',
      display_name: 'Bob Li',
      primary_email: 'bob@example.com',
      crm_id: null,
    },
  ])
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].display_name, 'Alice Wang')

  // Rejects > 20 items
  const tooMany = Array.from({ length: PROGRESS_LINK_MAX_ITEMS + 1 }, (_, i) => ({
    order_id: `ORD_${String(i).padStart(32, '0')}`,
    order_no: `CD${i}`,
    amount_input: '0',
  }))
  assert.equal(buildProgressLinkCreatePayload({ drafts: tooMany, canCollect: true }).ok, false)
})

test('UnifiedOrderDetailSheet quick progress link eligibility & Caliber B preset calculation', () => {
  const baseOrder = {
    id: 'ORD_BESPOKE_1',
    order_no: 'CD26DEC0101',
    fulfillment_mode: 'bespoke' as const,
    status: 'active',
    current_stage: 'cad' as const,
    is_test: false,
    customer_no: 'CUS0001',
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '100000',
    shipping_fee_cents: '0',
    adjustment_cents: '0',
    grand_total_cents: '100000',
    total_paid_cents: '30000',
  }

  for (const current_stage of [null, 'cad', 'production', 'shipping'] as const) {
    const input = { ...baseOrder, current_stage }
    const custom = computeQuickProgressPresetFromOrder(input, true)
    const standard = computeQuickProgressPresetFromOrder({ ...input, fulfillment_mode: 'standard' }, true)
    assert.equal(standard.activeBucket, custom.activeBucket)
    assert.equal(standard.suggestedAmountCents, custom.suggestedAmountCents)
  }
  const standard = computeQuickProgressPresetFromOrder({
    ...baseOrder, fulfillment_mode: 'standard',
    stage_media: [{ gallery_kind: 'sketch', is_visible: true }, { gallery_kind: 'finished', is_visible: true }],
  }, true, false)
  assert.deepEqual([standard.activeBucket, standard.visibleMediaCount, standard.draft.amount_input], ['finished', 2, '0'])
  for (const fulfillment_mode of ['standard', 'bespoke'] as const) {
    const revision = computeQuickProgressPresetFromOrder({
      ...baseOrder, fulfillment_mode,
      stage_media: [{ gallery_kind: 'sketch', is_visible: true }, { gallery_kind: 'finished', is_visible: true }],
      latest_progress_status: {
        queue_status: 'pending', notify_bucket: 'sketch', version_no: 2,
        latest_link_id: null, latest_short_url: null, notified_at: null, confirmed_at: null,
      },
    }, true, false)
    assert.equal(revision.draft.notify_bucket, 'sketch')
  }
  const sketchOnly = computeQuickProgressPresetFromOrder({
    ...baseOrder, fulfillment_mode: 'standard',
    stage_media: [{ gallery_kind: 'sketch', is_visible: true }, { gallery_kind: 'finished', is_visible: false }],
  }, false)
  assert.deepEqual([sketchOnly.draft.notify_bucket, sketchOnly.visibleMediaCount], ['sketch', 1])
  const message = buildCustomerProgressMessage({
    includesStandard: true, itemCount: 1, totalAmountCents: 0,
    orderNumbers: ['#687'], url: 'https://example.test/p/687',
  })
  assert.match(message, /#687.*https:\/\/example.test\/p\/687/)
  assert.doesNotMatch(message, /custom|design|payment/i)
  // Eligibility checks
  assert.equal(isOrderEligibleForQuickProgressLink(baseOrder), true)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, fulfillment_mode: 'standard' }), true)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, status: 'cancelled' }), false)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, status: 'delivered' }), false)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, status: 'completed' }), false)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, current_stage: 'delivered' }), false)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, is_test: true, current_stage: 'ready' }), true)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, status: 'draft', current_stage: 'shipping' }), true)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, customer_no: '  ' }), false)
  assert.equal(isOrderEligibleForQuickProgressLink({ ...baseOrder, customer_no: null }), false)

  // Sketch visible media -> Policy B 3D design threshold ($100 + 20% of $1000 = $300), paid $100 -> suggested $200
  const sketchPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      current_stage: 'sketch',
      total_paid_cents: '10000',
      stage_media: [{ gallery_kind: 'sketch', is_visible: true }],
    },
    true
  )
  assert.equal(sketchPreset.activeBucket, 'sketch')
  assert.equal(sketchPreset.visibleMediaCount, 1)
  assert.equal(sketchPreset.draft.amount_input, '200')

  // CAD visible media -> Policy B production threshold (60% = $600), paid $300 -> suggested $300
  const cadPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      stage_media: [
        { gallery_kind: 'sketch', is_visible: true },
        { gallery_kind: 'cad', is_visible: true },
      ],
    },
    true
  )
  assert.equal(cadPreset.activeBucket, 'cad')
  assert.equal(cadPreset.visibleMediaCount, 2)
  assert.equal(cadPreset.draft.amount_input, '300')

  // Wax / casting -> $0 production update
  const waxPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      current_stage: 'production',
      stage_media: [{ gallery_kind: 'wax', is_visible: true }],
    },
    true
  )
  assert.equal(waxPreset.activeBucket, 'wax')
  assert.equal(waxPreset.draft.amount_input, '0')

  // Finished -> remaining balance ($1000 - $300 = $700)
  const finishedPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      current_stage: 'production',
      stage_media: [{ gallery_kind: 'finished', is_visible: true }],
    },
    true
  )
  assert.equal(finishedPreset.activeBucket, 'finished')
  assert.equal(finishedPreset.draft.amount_input, '700')

  // 0 visible media reports visibleMediaCount = 0
  const zeroMediaPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      stage_media: [{ gallery_kind: 'sketch', is_visible: false }],
    },
    true
  )
  assert.equal(zeroMediaPreset.visibleMediaCount, 0)

  // Unpriced or no-collect locks to $0
  const unpricedPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      product_total_cents: null,
      grand_total_cents: null,
      stage_media: [{ gallery_kind: 'cad', is_visible: true }],
    },
    true
  )
  assert.equal(unpricedPreset.draft.amount_input, '0')
  assert.equal(unpricedPreset.draft.is_unpriced, true)

  const noEmailPreset = computeQuickProgressPresetFromOrder(
    {
      ...baseOrder,
      stage_media: [{ gallery_kind: 'cad', is_visible: true }],
    },
    false
  )
  assert.equal(noEmailPreset.draft.amount_input, '0')
})

test('platform-neutral English message, partial-payment follow-up accuracy, share URL preference, and safe thumbnails', () => {
  assert.equal(
    resolvePreferredShareUrl({
      short_url: 'https://s.365d4u.com/p/Ab12Cd34',
      track_url: 'https://www.365d4u.com/track/pt_xxx',
    }),
    'https://s.365d4u.com/p/Ab12Cd34'
  )

  const msgPaidMulti = buildCustomerProgressMessage({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 2,
    totalAmountCents: 60000,
    orderNumbers: ['CD002', 'CD003'],
  })
  assert.ok(msgPaidMulti.includes('365D4U'))
  assert.ok(msgPaidMulti.includes('CD002, CD003'))
  assert.ok(msgPaidMulti.includes('$600.00'))
  assert.doesNotMatch(msgPaidMulti, /\b(?:sms|text message)\b/i)

  const msgZeroSingle = buildCustomerProgressMessage({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 1,
    totalAmountCents: 0,
    orderNumbers: ['CD001'],
  })
  assert.ok(msgZeroSingle.includes('Order CD001'))
  assert.ok(msgZeroSingle.includes('view your studio previews'))
  assert.ok(msgZeroSingle.includes('reply directly'))
  assert.doesNotMatch(msgZeroSingle, /confirm your design|tap approve|approve and confirm/i)
  assert.doesNotMatch(msgZeroSingle, /\b(?:sms|text message)\b/i)
  assert.equal(msgZeroSingle.includes('$0'), false)

  // Partial payment fix: 3-order link where 1 is paid ($300), 1 is approved ($0), 1 is pending ($200)
  // Follow-up message must mention ONLY 1 order (CD003) and $200.00!
  const partialFollowUp = buildIssuedLinkFollowUpMessage({
    status: 'active',
    short_url: 'https://s.365d4u.com/p/Ab12Cd34',
    items: [
      {
        item_id: 'i1',
        order_id: 'ORD_1',
        order_no: 'CD001',
        product_title: 'Ring',
        thumbnail_url: null,
        current_stage: 'cad',
        focus_stage: 'cad',
        milestone_label: 'Production Deposit',
        amount_cents: 30000,
        next_amount_cents: 30000,
        status: 'paid',
        confirmed_at: '2026-12-24T00:00:00Z',
        paid_at: '2026-12-24T00:05:00Z',
        payment_card_id: 'pc_1',
      },
      {
        item_id: 'i2',
        order_id: 'ORD_2',
        order_no: 'CD002',
        product_title: 'Pendant',
        thumbnail_url: null,
        current_stage: 'sketch',
        focus_stage: 'sketch',
        milestone_label: null,
        amount_cents: 0,
        next_amount_cents: 0,
        status: 'confirmed_no_payment',
        confirmed_at: '2026-12-24T00:02:00Z',
        paid_at: null,
        payment_card_id: null,
      },
      {
        item_id: 'i3',
        order_id: 'ORD_3',
        order_no: 'CD003',
        product_title: 'Bracelet',
        thumbnail_url: null,
        current_stage: 'finished',
        focus_stage: 'finished',
        milestone_label: 'Final Balance',
        amount_cents: 20000,
        next_amount_cents: 20000,
        status: 'pending',
        confirmed_at: null,
        paid_at: null,
        payment_card_id: null,
      } as never,
    ],
  })
  assert.ok(partialFollowUp)
  assert.ok(partialFollowUp.includes('Order CD003'))
  assert.ok(partialFollowUp.includes('$200.00'))
  assert.equal(partialFollowUp.includes('CD001'), false)
  assert.equal(partialFollowUp.includes('CD002'), false)
  assert.equal(partialFollowUp.includes('3 custom jewelry pieces'), false)

  // Fully settled link or expired link returns null
  assert.equal(
    buildIssuedLinkFollowUpMessage({
      status: 'active',
      short_url: 'https://s.365d4u.com/p/Ab12Cd34',
      items: [
        {
          item_id: 'i1',
          order_id: 'ORD_1',
          order_no: 'CD001',
          product_title: 'Ring',
          thumbnail_url: null,
          current_stage: 'cad',
          focus_stage: 'cad',
          milestone_label: 'Production Deposit',
          amount_cents: 30000,
          next_amount_cents: 30000,
          status: 'paid',
          confirmed_at: '2026-12-24T00:00:00Z',
          paid_at: '2026-12-24T00:05:00Z',
          payment_card_id: 'pc_1',
        },
      ],
    }),
    null
  )
  assert.equal(
    buildIssuedLinkFollowUpMessage({
      status: 'expired',
      short_url: 'https://s.365d4u.com/p/Ab12Cd34',
      items: [],
    }),
    null
  )

  assert.equal(translateProgressLinkStatus('active').en, 'Active')
  assert.equal(translateProgressLinkStatus('revoked').zh, '已停用')
  assert.equal(translateProgressItemStatus('confirmed_unpaid').zh, '已确认待付')
  assert.equal(translateProgressItemStatus('paid').zh, '已付款')

  assert.equal(
    isSafePreviewThumbnailUrl('https://img.3654u.top/track/ring.jpg'),
    'https://img.3654u.top/track/ring.jpg'
  )
  assert.equal(isSafePreviewThumbnailUrl('https://evil.example/a.jpg'), null)
  assert.equal(isSafePreviewThumbnailUrl('https://img.3654u.top/a%40b.jpg'), null)
})

test('short-links helpers validate create payloads, TTL presets, custom codes, and idempotent bill short links', () => {
  assert.equal(isValidCustomShortCode('spring-2026'), true)
  assert.equal(isValidCustomShortCode('Ab1'), true)
  assert.equal(isValidCustomShortCode('ab'), false)
  assert.equal(isValidCustomShortCode('-spring'), false)
  assert.equal(isValidCustomShortCode('bad.code'), false)

  assert.equal(isValidShortLinkTargetUrl('https://www.365d4u.com/products/ring'), true)
  assert.equal(isValidShortLinkTargetUrl('http://www.365d4u.com/products/ring'), false)
  assert.equal(isValidShortLinkTargetUrl('https://user:pass@www.365d4u.com/a'), false)
  assert.equal(isValidShortLinkTargetUrl('not-a-url'), false)

  assert.equal(resolveShortLinkTtlDays('permanent', ''), SHORT_LINK_PERMANENT_TTL_DAYS)
  assert.equal(resolveShortLinkTtlDays('7d', ''), 7)
  assert.equal(resolveShortLinkTtlDays('30d', ''), 30)
  assert.equal(resolveShortLinkTtlDays('custom', '45'), 45)
  assert.equal(resolveShortLinkTtlDays('custom', '0'), null)
  assert.equal(resolveShortLinkTtlDays('custom', '400'), null)
  assert.equal(resolveShortLinkTtlDays('custom', 'abc'), null)

  const okCreate = buildGeneralShortLinkPayload({
    targetUrl: 'https://www.365d4u.com/collections/spring',
    title: '春季新品页',
    customCode: 'spring2026',
    ttlPreset: '30d',
    customTtlDays: '',
  })
  assert.equal(okCreate.ok, true)
  if (okCreate.ok) {
    assert.deepEqual(okCreate.payload, {
      namespace: 'g',
      target_url: 'https://www.365d4u.com/collections/spring',
      title: '春季新品页',
      custom_code: 'spring2026',
      ttl_days: 30,
    })
  }

  const billPayload = buildBillShortLinkPayload({
    targetUrl: 'https://www.365d4u.com/pay/inv_abc123',
    entityRef: 'INV-1042',
    title: 'Custom Ring Deposit',
  })
  assert.deepEqual(billPayload, {
    namespace: 'pay',
    target_url: 'https://www.365d4u.com/pay/inv_abc123',
    entity_type: 'invoice',
    entity_ref: 'INV-1042',
    title: 'Custom Ring Deposit',
  })

  assert.equal(translateShortLinkCategory('pay').zh, '收款链接')
  assert.equal(translateShortLinkCategory('p').zh, '订单推进')
  assert.equal(translateShortLinkCategory('g').zh, '通用推广')
  assert.equal(translateShortLinkStatus('active').zh, '生效中')
  assert.equal(translateShortLinkStatus('expired').zh, '已过期')
  assert.equal(translateShortLinkStatus('revoked').zh, '已停用')
  assert.ok(truncateTargetUrl('https://www.365d4u.com/' + 'a'.repeat(80), 40).endsWith('…'))
  assert.ok(formatShortLinkErrorMessage('SHORT_CODE_TAKEN', 'err', 'zh-CN').includes('已被占用'))
})

test('short link rows hide internal progress IDs and keep business references and titles', () => {
  const id = 'OPL_0123456789abcdef0123456789ABCDEF'
  assert.equal(shortLinkDisplayText(id), null)
  assert.equal(shortLinkDisplayText(`  ${id.toUpperCase()}  `), null)
  assert.equal(shortLinkDisplayText(`Progress ${id}`), null)
  assert.equal(shortLinkDisplayText(null), null)
  assert.equal(shortLinkDisplayText('  '), null)
  assert.equal(shortLinkDisplayText('CD26DEC0101'), 'CD26DEC0101')
  assert.equal(shortLinkDisplayText('INV-1042'), 'INV-1042')
  assert.equal(shortLinkDisplayText('  戒指定金  '), '戒指定金')
})

test('order-progress, unified-order detail, and short-links UI sources contain zero backdrop-blur, zero fixed bottom-0, and zero engineering jargon', () => {
  const files = [
    'app/(console)/order-progress/page.tsx',
    'app/(console)/progress-links/page.tsx',
    'app/(console)/short-links/page.tsx',
    'components/orders/unified-order-detail-sheet.tsx',
    'lib/progress-links-helpers.ts',
    'lib/short-links-helpers.ts',
    'components/payment-bills/create-payment-bill-sheet.tsx',
    'components/payment-bills/payment-bill-detail-sheet.tsx',
  ]
  const forbiddenBlur = new RegExp('backdrop' + '-(blur|filter)', 'i')
  const forbiddenFixedBottom = /\bfixed\s+bottom-0\b/
  for (const rel of files) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbiddenBlur, `${rel} must not use backdrop-blur/backdrop-filter`)
    assert.doesNotMatch(src, forbiddenFixedBottom, `${rel} must not use fixed bottom-0`)
  }

  const uiPages = [
    'app/(console)/order-progress/page.tsx',
    'app/(console)/progress-links/page.tsx',
    'app/(console)/short-links/page.tsx',
    'components/orders/unified-order-detail-sheet.tsx',
  ]
  const forbiddenUiCopy = /\b(?:croper|BFF|R2)\b|预签名/i
  for (const rel of uiPages) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbiddenUiCopy, `${rel} must not contain engineering jargon`)
  }

  // Ensure zero stage-payment allocation dropdowns or milestone_label controls remain on /order-progress or order detail quick creator
  const orderProgressSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'app/(console)/order-progress/page.tsx'),
    'utf8'
  )
  assert.doesNotMatch(
    orderProgressSrc,
    /SelectTrigger|milestone_label|3D\s*设计款|生产定金|进度款|Progress Payment|3D Design Payment|Production Deposit/,
    'order-progress page must not render any stage-payment allocation dropdown or label'
  )
  const orderDetailSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  assert.doesNotMatch(
    orderDetailSrc,
    /milestone_label|autoMilestone|3D\s*设计款|进度款|Progress Payment|3D Design Payment/,
    'unified-order-detail-sheet must not render any stage-payment allocation label in quick progress creator'
  )
})
