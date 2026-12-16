import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CUSTOM_ORDER_ROLES,
  EMAIL_LOG_STATES,
  STAFF_PAGE_IDS,
  TRACKING_ADAPTERS,
  TRACKING_DELIVERY_STATUSES,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_MODES,
  TRACKING_ORDER_TYPES,
  TRACKING_PAYMENT_STAGES,
  TRACKING_STATUSES,
  applyTopAdsToHomepage,
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  collectAttributionClickIds,
  evaluateTrackingReadiness,
  extractTopAdsFromHomepage,
  filterByTimeWindow,
  formatSuccessRatePercent,
  getAttributionLockState,
  isTrackingEventReplayable,
  normalizeBlockedWords,
  reorderTopAds,
  sortIamIdentities,
  translateCustomOrderRole,
  translateEmailState,
  translateEmailType,
  translateStaffPage,
  translateTrackingAdapter,
  translateTrackingDeliveryStatus,
  translateTrackingEntity,
  translateTrackingEventName,
  translateTrackingMode,
  translateTrackingOrderType,
  translateTrackingPaymentStage,
  translateTrackingStatus,
  translateTrackingWarning,
  validateStorePaymentSettings,
  validateTopAds,
  validateTrackingFilterInput,
  type StaffIamIdentityRecord,
} from '../../src/lib/phase3-api'

test('Phase 3 Tracking: all tracking & delivery enums translate cleanly in zh-CN and en', () => {
  for (const mode of TRACKING_MODES) {
    assert.notEqual(translateTrackingMode(mode, 'zh-CN'), mode)
    assert.notEqual(translateTrackingMode(mode, 'en'), mode)
  }
  for (const status of TRACKING_STATUSES) {
    assert.notEqual(translateTrackingStatus(status, 'zh-CN'), status)
    assert.notEqual(translateTrackingStatus(status, 'en'), status)
  }
  for (const dStatus of TRACKING_DELIVERY_STATUSES) {
    assert.notEqual(translateTrackingDeliveryStatus(dStatus, 'zh-CN'), dStatus)
    assert.notEqual(translateTrackingDeliveryStatus(dStatus, 'en'), dStatus)
  }
  for (const ev of TRACKING_EVENTS) {
    assert.notEqual(translateTrackingEventName(ev, 'zh-CN'), ev)
    assert.notEqual(translateTrackingEventName(ev, 'en'), ev)
  }
  for (const ent of TRACKING_ENTITIES) {
    assert.notEqual(translateTrackingEntity(ent, 'zh-CN'), ent)
    assert.notEqual(translateTrackingEntity(ent, 'en'), ent)
  }
  for (const ot of TRACKING_ORDER_TYPES) {
    assert.notEqual(translateTrackingOrderType(ot, 'zh-CN'), ot)
    assert.notEqual(translateTrackingOrderType(ot, 'en'), ot)
  }
  for (const stage of TRACKING_PAYMENT_STAGES) {
    assert.notEqual(translateTrackingPaymentStage(stage, 'zh-CN'), stage)
    assert.notEqual(translateTrackingPaymentStage(stage, 'en'), stage)
  }
  for (const adapter of TRACKING_ADAPTERS) {
    assert.ok(translateTrackingAdapter(adapter, 'zh-CN').length > 0)
    assert.ok(translateTrackingAdapter(adapter, 'en').length > 0)
  }
  assert.match(translateTrackingWarning('Dry run only. No network delivery.', 'zh-CN'), /演练模式/)
  assert.match(translateTrackingWarning('Dry run only. No network delivery.', 'en'), /Dry run only/)
  assert.equal(formatSuccessRatePercent(null), '—')
  assert.equal(formatSuccessRatePercent(0.9625), '96.3%')
})

test('Phase 3 Tracking: channel readiness, replayability, filter validation, and time windowing', () => {
  assert.deepEqual(
    evaluateTrackingReadiness({
      mode: 'dry_run',
      enabled_adapters: [],
      counts: { pending: 0, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 3 },
      test_code_configured: false,
      success_rate_24h: null,
      warnings: ['Dry run only. No network delivery.'],
    }),
    { ready: true, reason: 'dry_run_local' }
  )

  assert.deepEqual(
    evaluateTrackingReadiness({
      mode: 'test',
      enabled_adapters: ['meta_capi'],
      counts: { pending: 0, sent: 1, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
      test_code_configured: false,
      success_rate_24h: 1,
      warnings: [],
    }),
    { ready: false, reason: 'missing_test_code' }
  )

  assert.deepEqual(
    evaluateTrackingReadiness({
      mode: 'production',
      enabled_adapters: ['meta_capi', 'google_ads'],
      counts: { pending: 2, sent: 10, partial_failed: 1, failed: 0, skipped_dry_run: 0 },
      test_code_configured: true,
      success_rate_24h: 0.91,
      warnings: ['Production mode can send real conversions.'],
    }),
    { ready: true, reason: 'production_ready' }
  )

  assert.equal(isTrackingEventReplayable('failed'), true)
  assert.equal(isTrackingEventReplayable('partial_failed'), true)
  assert.equal(isTrackingEventReplayable('skipped_dry_run'), true)
  assert.equal(isTrackingEventReplayable('sent'), false)
  assert.equal(isTrackingEventReplayable('pending'), false)

  assert.ok(validateTrackingFilterInput('user@example.com', 'text', 'zh-CN'))
  assert.ok(validateTrackingFilterInput('bad id with space', 'id', 'en'))
  assert.equal(validateTrackingFilterInput('order_9188', 'id', 'zh-CN'), null)

  const now = Date.parse('2026-12-16T12:00:00.000Z')
  const rows = [
    { id: '1', created_at: '2026-12-16T10:00:00.000Z' },
    { id: '2', created_at: '2026-12-12T10:00:00.000Z' },
    { id: '3', created_at: '2026-11-01T10:00:00.000Z' },
  ]
  assert.deepEqual(filterByTimeWindow(rows, '24h', now).map(r => r.id), ['1'])
  assert.deepEqual(filterByTimeWindow(rows, '7d', now).map(r => r.id), ['1', '2'])
  assert.deepEqual(filterByTimeWindow(rows, 'all', now).map(r => r.id), ['1', '2', '3'])

  assert.equal(
    getAttributionLockState({ entity_type: 'order', source_locked: true, crm_contact_id: 'crm_1' }),
    'crm_locked'
  )
  assert.equal(
    getAttributionLockState({ entity_type: 'session', source_locked: true, crm_contact_id: null }),
    'session_first_touch_locked'
  )
  assert.deepEqual(
    collectAttributionClickIds({ fbclid: 'fb.1', gclid: null, ttclid: '', fbp: 'fbp_1', fbc: null }),
    [
      { key: 'fbclid', value: 'fb.1' },
      { key: 'fbp', value: 'fbp_1' },
    ]
  )
})

test('Phase 3 Staff IAM: sorting pins pending first, self-lockout blocks self-downgrade, and payload builder validates matrix', () => {
  const identities: StaffIamIdentityRecord[] = [
    {
      id: 'b_bound',
      issuer: 'https://iam.365d4u.com',
      subject: 'sub_a',
      display_name: 'Wilson',
      email: 'wilson@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_1',
      user_id: 'usr_super',
      last_login_at: '2026-12-16T10:00:00.000Z',
      grant: null,
    },
    {
      id: 'b_pending_old',
      issuer: 'https://iam.365d4u.com',
      subject: 'sub_b',
      display_name: 'Kevin',
      email: 'kevin@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_2',
      user_id: null,
      last_login_at: '2026-12-15T08:00:00.000Z',
      grant: null,
    },
    {
      id: 'b_pending_new',
      issuer: 'https://iam.365d4u.com',
      subject: 'sub_c',
      display_name: 'Luna',
      email: 'luna@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_3',
      user_id: null,
      last_login_at: '2026-12-16T09:00:00.000Z',
      grant: null,
    },
  ]

  assert.deepEqual(
    sortIamIdentities(identities).map(i => i.id),
    ['b_pending_new', 'b_pending_old', 'b_bound']
  )

  const selfDowngrade = checkSelfLockoutGuard({
    selfUserId: 'usr_super',
    targetUserId: 'usr_super',
    enabled: true,
    superAdmin: false,
    locale: 'zh-CN',
  })
  assert.equal(selfDowngrade.blocked, true)
  assert.equal(selfDowngrade.isSelfAccount, true)

  const selfRebind = checkSelfLockoutGuard({
    selfUserId: 'usr_super',
    targetUserId: 'usr_other',
    selectedIamIdentity: identities[0],
    enabled: true,
    superAdmin: true,
    locale: 'en',
  })
  assert.equal(selfRebind.blocked, true)
  assert.equal(selfRebind.isSelfIamIdentity, true)

  const badPage = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_super',
    mode: 'iam_create',
    userId: '',
    iamBindingId: 'b_pending_new',
    selectedIamIdentity: identities[2],
    enabled: true,
    superAdmin: false,
    pages: ['nonexistent-page'],
    customOrderRole: 'staff',
    createInvoices: false,
    managePaymentLimit: false,
    validPageIds: STAFF_PAGE_IDS,
    locale: 'zh-CN',
  })
  assert.equal(badPage.ok, false)

  const validCreate = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_super',
    mode: 'iam_create',
    userId: '',
    iamBindingId: 'b_pending_new',
    selectedIamIdentity: identities[2],
    enabled: true,
    superAdmin: false,
    pages: ['orders', 'custom-orders', 'orders'],
    customOrderRole: 'supervisor',
    createInvoices: true,
    managePaymentLimit: false,
    validPageIds: STAFF_PAGE_IDS,
    locale: 'zh-CN',
  })
  assert.equal(validCreate.ok, true)
  if (validCreate.ok) {
    assert.deepEqual(validCreate.payload, {
      iam_binding_id: 'b_pending_new',
      enabled: true,
      super_admin: false,
      pages: ['orders', 'custom-orders'],
      custom_order_role: 'supervisor',
      create_invoices: true,
      manage_payment_limit: false,
    })
  }

  for (const pageId of STAFF_PAGE_IDS) {
    assert.notEqual(translateStaffPage(pageId, 'zh-CN'), pageId)
  }
  for (const role of CUSTOM_ORDER_ROLES) {
    assert.notEqual(translateCustomOrderRole(role, 'zh-CN'), role)
  }
})

test('Phase 3 Store Settings & Email Log: top_ads CRUD/validation, payment limits, and email enums', () => {
  const rawHomepage = {
    data: {
      top_ads: [
        { text: 'Free Express Shipping Over $300', link_url: '/collections/custom', enabled: true },
        { text: 'Custom 3D CAD in 48 Hours', link_url: '/custom', enabled: false },
      ],
      contact_email: 'support@365d4u.com',
    },
  }

  const ads = extractTopAdsFromHomepage(rawHomepage)
  assert.equal(ads.length, 2)
  assert.equal(ads[1].enabled, false)

  const reordered = reorderTopAds(ads, 1, 0)
  assert.equal(reordered[0].text, 'Custom 3D CAD in 48 Hours')

  const merged = applyTopAdsToHomepage(rawHomepage, reordered)
  assert.equal((merged.data as Record<string, unknown>).contact_email, 'support@365d4u.com')
  assert.equal(extractTopAdsFromHomepage(merged)[0].text, 'Custom 3D CAD in 48 Hours')

  assert.equal(validateTopAds(reordered, 'zh-CN').ok, true)
  assert.equal(validateTopAds([{ text: '', link_url: '', enabled: true }], 'zh-CN').ok, false)
  assert.equal(
    validateTopAds([{ text: '<script>alert(1)</script>', link_url: '', enabled: true }], 'en').ok,
    false
  )
  assert.equal(
    validateTopAds([{ text: 'Promo', link_url: 'javascript:alert(1)', enabled: true }], 'en').ok,
    false
  )
  assert.equal(
    validateTopAds([{ text: 'Promo', link_url: 'ftp://bad.invalid', enabled: true }], 'en').ok,
    false
  )

  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [
        { id: 'pp_paypal_paypal', label: 'PayPal', enabled: false },
        { id: 'pp_oceanpayment_oceanpayment', label: 'Card', enabled: false },
      ],
      ocean: { enabled: true, threshold: 1000, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [{ id: 'pp_paypal_paypal', label: 'PayPal', enabled: true }],
      ocean: { enabled: true, threshold: 0, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [{ id: 'pp_paypal_paypal', label: 'PayPal', enabled: true }],
      ocean: { enabled: true, threshold: 1500, currency: 'usd' },
    }).ok,
    true
  )

  assert.deepEqual(normalizeBlockedWords([' Fake ', 'SCAM', 'fake', '']), ['fake', 'scam'])

  for (const st of EMAIL_LOG_STATES) {
    assert.notEqual(translateEmailState(st, 'zh-CN'), st)
    assert.notEqual(translateEmailState(st, 'en'), st)
  }
  assert.equal(translateEmailType('Invoice', 'zh-CN'), '发票与收款链接')
  assert.equal(translateEmailType('Payment received - customer', 'en'), 'Payment Received (Customer)')
})
