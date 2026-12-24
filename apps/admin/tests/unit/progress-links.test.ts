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
  buildEnglishSmsTemplate,
  buildProgressLinkCreatePayload,
  centsStringToUsdInput,
  checkDraftExceedsRemaining,
  createInitialOrderDraft,
  inferDefaultFocusStage,
  isSafePreviewThumbnailUrl,
  mergeProgressCustomerCandidates,
  MILESTONE_LABEL_OPTIONS,
  parseProgressAmountCents,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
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

test('BFF proxy guard allowlists order-progress-links & short-links routes with strict method and segment checks', () => {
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

test('order progress helpers convert suggested cents, validate per-order custom amounts & $0, and build amount_cents payload', () => {
  assert.equal(inferDefaultFocusStage({ sketch: 2, cad: 3, wax: 0, casting: 0 }), 'cad')
  assert.equal(inferDefaultFocusStage({ sketch: 0, cad: 0, wax: 0, casting: 0 }), null)

  assert.equal(centsStringToUsdInput('30000'), '300')
  assert.equal(centsStringToUsdInput('12550'), '125.50')
  assert.equal(centsStringToUsdInput('5'), '0.05')
  assert.equal(centsStringToUsdInput('0'), '0')
  assert.equal(centsStringToUsdInput(null), '0')

  const initialDraft = createInitialOrderDraft(
    {
      order_id: 'ORD_A',
      order_no: 'CD260401001',
      media_counts: { sketch: 1, cad: 2, wax: 0, casting: 0 },
      remaining_cents: '50000',
      suggested_payment_cents: '30000',
    },
    true
  )
  assert.equal(initialDraft.amount_input, '300')
  assert.equal(initialDraft.focus_stage, 'cad')
  assert.equal(initialDraft.remaining_cents, '50000')

  const initialNoCollect = createInitialOrderDraft(
    {
      order_id: 'ORD_A',
      order_no: 'CD260401001',
      media_counts: { sketch: 1, cad: 0, wax: 0, casting: 0 },
      remaining_cents: '50000',
      suggested_payment_cents: '30000',
    },
    false
  )
  assert.equal(initialNoCollect.amount_input, '0')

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

  // Multi-order: A ($300), B ($200), C ($0 / blank -> confirmation only)
  const drafts: ProgressLinkOrderDraft[] = [
    {
      order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      order_no: 'CD001',
      focus_stage: 'sketch',
      milestone_label: null,
      amount_input: '',
      remaining_cents: '40000',
    },
    {
      order_id: 'ORD_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      order_no: 'CD002',
      focus_stage: 'cad',
      milestone_label: '3D Design Fee',
      amount_input: '300.00',
      remaining_cents: '50000',
    },
    {
      order_id: 'ORD_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      order_no: 'CD003',
      focus_stage: 'wax',
      milestone_label: 'Production Deposit',
      amount_input: '200',
      remaining_cents: '25000',
    },
  ]

  const summary = summarizeProgressDraft(drafts, true)
  assert.deepEqual(summary, {
    selectedCount: 3,
    paidItemsCount: 2,
    zeroItemsCount: 1,
    totalAmountCents: 50000,
    hasInvalidAmount: false,
    overRemainingCount: 0,
  })

  const built = buildProgressLinkCreatePayload({
    drafts,
    ttlDaysInput: '90',
    canCollect: true,
  })
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.equal(built.totalAmountCents, 50000)
    assert.deepEqual(built.payload, {
      items: [
        {
          order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          amount_cents: 0,
          focus_stage: 'sketch',
          milestone_label: null,
        },
        {
          order_id: 'ORD_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
          amount_cents: 30000,
          focus_stage: 'cad',
          milestone_label: '3D Design Fee',
        },
        {
          order_id: 'ORD_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
          amount_cents: 20000,
          focus_stage: 'wax',
          milestone_label: 'Production Deposit',
        },
      ],
      ttl_days: 90,
      currency_code: 'usd',
      create_short_link: true,
    })
  }

  // Over remaining balance rejected with friendly message
  const overDrafts: ProgressLinkOrderDraft[] = [
    {
      ...drafts[1],
      amount_input: '600',
    },
  ]
  assert.equal(summarizeProgressDraft(overDrafts, true).overRemainingCount, 1)
  const overBuilt = buildProgressLinkCreatePayload({
    drafts: overDrafts,
    ttlDaysInput: '90',
    canCollect: true,
  })
  assert.equal(overBuilt.ok, false)

  // When can_collect is false, amounts are locked to $0
  const noCollectSummary = summarizeProgressDraft(drafts, false)
  assert.equal(noCollectSummary.totalAmountCents, 0)
  const noCollectBuilt = buildProgressLinkCreatePayload({
    drafts,
    ttlDaysInput: '30',
    canCollect: false,
  })
  assert.equal(noCollectBuilt.ok, true)
  if (noCollectBuilt.ok) {
    assert.equal(noCollectBuilt.totalAmountCents, 0)
    assert.equal(
      noCollectBuilt.payload.items.every((item) => 'amount_cents' in item && item.amount_cents === 0),
      true
    )
  }

  // Customer candidate deduping across progress search and customer profiles
  const candidates = mergeProgressCustomerCandidates(
    [
      {
        crm_id: 'CRM1',
        customer_no: 'CUS0001',
        customer_id: 'cus_1',
        customer_email: 'alice@example.com',
        can_collect: true,
        orders: [{ order_id: 'ORD_1' } as never],
      },
    ],
    [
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
    ]
  )
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].display_name, 'Alice Wang')
  assert.equal(candidates[0].order_count, 1)
  assert.equal(candidates[1].customer_no, 'CUS0002')

  // Rejects > 20 items and invalid TTL
  const tooMany = Array.from({ length: PROGRESS_LINK_MAX_ITEMS + 1 }, (_, i) => ({
    order_id: `ORD_${String(i).padStart(32, '0')}`,
    order_no: `CD${i}`,
    focus_stage: null,
    milestone_label: null,
    amount_input: '0',
  }))
  assert.equal(
    buildProgressLinkCreatePayload({ drafts: tooMany, ttlDaysInput: '90', canCollect: true }).ok,
    false
  )
  assert.equal(
    buildProgressLinkCreatePayload({ drafts, ttlDaysInput: '400', canCollect: true }).ok,
    false
  )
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

  // Blank optional fields omitted
  const okAutoCode = buildGeneralShortLinkPayload({
    targetUrl: 'https://www.365d4u.com/custom',
    title: '   ',
    customCode: '   ',
    ttlPreset: 'permanent',
    customTtlDays: '',
  })
  assert.equal(okAutoCode.ok, true)
  if (okAutoCode.ok) {
    assert.deepEqual(okAutoCode.payload, {
      namespace: 'g',
      target_url: 'https://www.365d4u.com/custom',
      ttl_days: 365,
    })
  }

  // Invalid custom code / URL rejected
  assert.equal(
    buildGeneralShortLinkPayload({
      targetUrl: 'https://www.365d4u.com/custom',
      title: '',
      customCode: '-bad',
      ttlPreset: '7d',
      customTtlDays: '',
    }).ok,
    false
  )
  assert.equal(
    buildGeneralShortLinkPayload({
      targetUrl: 'http://insecure.example/x',
      title: '',
      customCode: '',
      ttlPreset: '7d',
      customTtlDays: '',
    }).ok,
    false
  )

  // Idempotent bill short link payload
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

test('SMS template, share URL preference, status badges, and safe thumbnail checks', () => {
  assert.equal(
    resolvePreferredShareUrl({
      short_url: 'https://s.365d4u.com/p/Ab12Cd34',
      track_url: 'https://www.365d4u.com/track/pt_xxx',
    }),
    'https://s.365d4u.com/p/Ab12Cd34'
  )
  assert.equal(
    resolvePreferredShareUrl({
      track_url: 'https://www.365d4u.com/track/pt_xxx',
    }),
    'https://www.365d4u.com/track/pt_xxx'
  )

  const smsPaidMulti = buildEnglishSmsTemplate({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 2,
    totalAmountCents: 60000,
    orderNumbers: ['CD002', 'CD003'],
  })
  assert.ok(smsPaidMulti.includes('365D4U'))
  assert.ok(smsPaidMulti.includes('CD002, CD003'))
  assert.ok(smsPaidMulti.includes('$600.00'))
  assert.ok(smsPaidMulti.includes('https://s.365d4u.com/p/Ab12Cd34'))

  const smsZeroSingle = buildEnglishSmsTemplate({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 1,
    totalAmountCents: 0,
    orderNumbers: ['CD001'],
  })
  assert.ok(smsZeroSingle.includes('Order CD001'))
  assert.ok(smsZeroSingle.includes('confirm your design'))
  assert.equal(smsZeroSingle.includes('$0'), false)

  assert.equal(MILESTONE_LABEL_OPTIONS.length, 12)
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

test('progress-links and short-links UI & helper sources contain zero backdrop-blur/backdrop-filter and zero engineering jargon in copy', () => {
  const files = [
    'app/(console)/progress-links/page.tsx',
    'app/(console)/short-links/page.tsx',
    'lib/progress-links-helpers.ts',
    'lib/short-links-helpers.ts',
    'components/payment-bills/create-payment-bill-sheet.tsx',
    'components/payment-bills/payment-bill-detail-sheet.tsx',
  ]
  const forbiddenBlur = new RegExp('backdrop' + '-(blur|filter)', 'i')
  for (const rel of files) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbiddenBlur, `${rel} must not use backdrop-blur/backdrop-filter`)
  }

  // Ensure zero engineering terms in user-facing UI pages
  const uiPages = [
    'app/(console)/progress-links/page.tsx',
    'app/(console)/short-links/page.tsx',
  ]
  const forbiddenUiCopy = /\b(?:croper|BFF)\b/i
  for (const rel of uiPages) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbiddenUiCopy, `${rel} must not contain engineering jargon`)
  }
})
