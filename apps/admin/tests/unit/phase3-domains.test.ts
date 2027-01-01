import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client'
import {
  CUSTOM_ORDER_ROLES,
  EMAIL_LOG_STATES,
  KNOWN_PAYMENT_METHOD_IDS,
  PAYMENT_METHOD_DISPLAY_META,
  STAFF_PAGE_IDS,
  TRACKING_ADAPTERS,
  TRACKING_ADAPTER_CARD_STATUSES,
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
  readLivestreamSettings,
  filterByTimeWindow,
  formatLocaleNumber,
  formatPhase3Error,
  formatSuccessRatePercent,
  getAttributionLockState,
  isSafeStorefrontInternalHref,
  isTrackingEventReplayable,
  isWebsiteVersionConflictError,
  looksLikeMaskedSecret,
  normalizeBlockedWords,
  normalizeStorePaymentSettings,
  omitFrozenContactChannelsFromHomepage,
  parseTrackingOverviewStrict,
  reorderTopAds,
  sortIamIdentities,
  translateCustomOrderRole,
  translateEmailState,
  translateEmailType,
  translateStaffPage,
  translateTrackingAdapter,
  translateTrackingAdapterCardStatus,
  translateTrackingAdapterNote,
  translateTrackingBrowserNote,
  translateTrackingDeliveryStatus,
  translateTrackingEntity,
  translateTrackingEventName,
  translateTrackingMode,
  translateTrackingOrderType,
  translateTrackingPaymentStage,
  translateTrackingStatus,
  translateTrackingWarning,
  validateBlockedWords,
  validateStaffIamIntegrity,
  validateStaffUserIntegrity,
  validateStorePaymentSettings,
  validateTopAds,
  validateLivestreamSettings,
  validateTrackingFilterInput,
  validateWebsiteRecord,
  type StaffIamIdentityRecord,
} from '../../src/lib/phase3-api'

test('Phase 3 Tracking: all tracking & delivery enums and BUSINESS_ENVIRONMENT warning translate cleanly in zh-CN and en', () => {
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
  // P2-4: BUSINESS_ENVIRONMENT=production warning localized in zh-CN
  const bizEnvWarn =
    'Production requires NODE_ENV=production, BUSINESS_ENVIRONMENT=production if set, and an allowed storefront origin'
  assert.match(translateTrackingWarning(bizEnvWarn, 'zh-CN'), /生产模式要求/)
  assert.equal(formatSuccessRatePercent(null), '—')
  assert.equal(formatSuccessRatePercent(0.9625), '96.3%')
  assert.equal(formatLocaleNumber(12345, 'en'), '12,345')
  assert.equal(formatLocaleNumber(12345, 'zh-CN'), '12,345')
})

test('Phase 3 Tracking: strict overview parser (P1-3), ad_id validator (P2-1), readiness, and time windowing', () => {
  // P1-3: Missing or unknown mode MUST throw (fail-closed)
  assert.throws(() =>
    parseTrackingOverviewStrict({
      enabled_adapters: ['meta_capi'],
      counts: { pending: 0, sent: 1, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
      test_code_configured: true,
      success_rate_24h: 1,
      warnings: [],
    })
  )
  assert.throws(() =>
    parseTrackingOverviewStrict({
      mode: 'staging_unknown',
      enabled_adapters: [],
      counts: { pending: 0, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
      test_code_configured: false,
      success_rate_24h: null,
      warnings: [],
    })
  )
  const parsed = parseTrackingOverviewStrict({
    mode: 'production',
    enabled_adapters: ['meta_capi'],
    counts: { pending: 1, sent: 10, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
    test_code_configured: true,
    success_rate_24h: 0.95,
    warnings: ['Production mode can send real conversions.'],
  })
  assert.equal(parsed.mode, 'production')

  assert.deepEqual(evaluateTrackingReadiness(parsed), { ready: true, reason: 'production_ready' })
  assert.equal(isTrackingEventReplayable('failed'), true)
  assert.equal(isTrackingEventReplayable('partial_failed'), true)
  assert.equal(isTrackingEventReplayable('skipped_dry_run'), true)
  assert.equal(isTrackingEventReplayable('sent'), false)
  assert.equal(isTrackingEventReplayable('pending'), false)

  // P2-1: ad_id strict 128-char & charset validation (rejects spaces and 129 chars)
  assert.ok(validateTrackingFilterInput('AB CD', 'ad_id', 'zh-CN'))
  assert.ok(validateTrackingFilterInput('a'.repeat(129), 'ad_id', 'en'))
  assert.equal(validateTrackingFilterInput('a'.repeat(128), 'ad_id', 'en'), null)
  assert.equal(validateTrackingFilterInput('ad_1203:abc+1=2', 'ad_id', 'zh-CN'), null)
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
  assert.deepEqual(
    collectAttributionClickIds({ fbclid: 'fb.1', gclid: null, ttclid: '', fbp: 'fbp_1', fbc: null }),
    [
      { key: 'fbclid', value: 'fb.1' },
      { key: 'fbp', value: 'fbp_1' },
    ]
  )
})

test('Phase 3 Staff IAM: integrity validation (P0-2), sorting, self-lockout, and payload builder', () => {
  // P0-2: Distinguish valid explicit grant:null and missing optional custom_order_role vs missing grant property
  assert.equal(validateStaffUserIntegrity({ id: 'u1', email: 'a@b.com', grant: null }).valid, true)
  assert.equal(
    validateStaffUserIntegrity({
      id: 'u2',
      email: 'a@b.com',
      grant: {
        enabled: true,
        super_admin: false,
        pages: ['orders'],
        create_invoices: false,
        manage_payment_limit: false,
        // custom_order_role omitted is legal per backend contract!
      },
    }).valid,
    true
  )
  // Missing `grant` property MUST be rejected
  assert.equal(validateStaffUserIntegrity({ id: 'u3', email: 'ada@365d4u.com' }).valid, false)
  // Corrupted grant fields MUST be rejected
  assert.equal(validateStaffUserIntegrity({ id: 'u4', grant: { enabled: 'yes' } }).valid, false)
  assert.equal(
    validateStaffIamIntegrity({ id: 'iam_1', subject: 'sub_1', user_id: null, grant: null }).valid,
    true
  )
  assert.equal(validateStaffIamIntegrity({ id: 'iam_2', subject: 'sub_2', user_id: null }).valid, false)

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
    ['b_pending_new', 'b_bound']
  )

  const selfDowngrade = checkSelfLockoutGuard({
    selfUserId: 'usr_super',
    targetUserId: 'usr_super',
    enabled: true,
    superAdmin: false,
    locale: 'zh-CN',
  })
  assert.equal(selfDowngrade.blocked, true)

  const validCreate = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_super',
    mode: 'iam_create',
    userId: '',
    iamBindingId: 'b_pending_new',
    selectedIamIdentity: identities[1],
    expectedBindingUserId: null,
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
      create_new_user: true,
      expected_binding_user_id: null,
      enabled: true,
      super_admin: false,
      pages: ['orders', 'custom-orders'],
      custom_order_role: 'supervisor',
      create_invoices: true,
      manage_payment_limit: false,
    })
  }

  // P0 CAS: iam_bind carries expected_binding_user_id and expected_grant_updated_at
  const validBind = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_super',
    mode: 'iam_bind',
    userId: 'usr_ada',
    iamBindingId: 'b_pending_new',
    selectedIamIdentity: identities[1],
    expectedBindingUserId: null,
    expectedGrantUpdatedAt: '2026-12-15T09:30:00.000Z',
    enabled: true,
    superAdmin: false,
    pages: ['orders'],
    customOrderRole: 'staff',
    createInvoices: false,
    managePaymentLimit: false,
    validPageIds: STAFF_PAGE_IDS,
    locale: 'en',
  })
  assert.equal(validBind.ok, true)
  if (validBind.ok) {
    assert.equal(validBind.payload.expected_binding_user_id, null)
    assert.equal(validBind.payload.expected_grant_updated_at, '2026-12-15T09:30:00.000Z')
    assert.equal(validBind.payload.create_new_user, undefined)
  }

  // P0 CAS: user_edit carries expected_grant_updated_at (or null if unconfigured)
  const validUserEdit = buildStaffAccessSubmitPayload({
    iamEnabled: true,
    selfUserId: 'usr_super',
    mode: 'user_edit',
    userId: 'usr_ada',
    iamBindingId: '',
    expectedGrantUpdatedAt: null,
    enabled: true,
    superAdmin: false,
    pages: ['orders'],
    customOrderRole: 'finance',
    createInvoices: true,
    managePaymentLimit: false,
    validPageIds: STAFF_PAGE_IDS,
    locale: 'zh-CN',
  })
  assert.equal(validUserEdit.ok, true)
  if (validUserEdit.ok) {
    assert.equal(validUserEdit.payload.expected_grant_updated_at, null)
    assert.equal(validUserEdit.payload.user_id, 'usr_ada')
  }

  for (const pageId of STAFF_PAGE_IDS) {
    assert.notEqual(translateStaffPage(pageId, 'zh-CN'), pageId)
  }
  for (const role of CUSTOM_ORDER_ROLES) {
    assert.notEqual(translateCustomOrderRole(role, 'zh-CN'), role)
  }
})

test('Store Settings: livestream starts hidden, preserves homepage fields and rejects invalid links', () => {
  const defaults = readLivestreamSettings({})
  assert.deepEqual(defaults, { enabled: false, label: 'Livestream', url: '' })
  assert.equal(validateLivestreamSettings(defaults, 'en'), null)
  const live = { enabled: true, label: 'Watch live', url: 'https://live.example.test/watch?id=1' }
  assert.equal(validateLivestreamSettings(live, 'en'), null)
  for (const url of ['', 'javascript:alert(1)', 'http://example.test/', 'https://user:pass@example.test/']) {
    assert.ok(validateLivestreamSettings({ ...live, url }, 'en'))
  }
  assert.ok(validateLivestreamSettings({ ...live, label: ' ' }, 'zh-CN'))
  const base = { data: { contact_email: 'info@example.test', livestream: { extra: 42 } } }
  const saved = applyTopAdsToHomepage(base, [], live)
  assert.deepEqual(readLivestreamSettings(saved), live)
  const disabled = { ...live, enabled: false }
  const updated = applyTopAdsToHomepage(saved, [], disabled)
  assert.deepEqual(updated.data, { ...base.data, top_ads: [], livestream: { extra: 42, ...disabled } })
})

test('Phase 3 Store Settings & Email Log: P0-3 website validation, P1-8 extra field preservation, P2-1/P2-2 guards', () => {
  // P0-3: Website record validation
  assert.equal(validateWebsiteRecord({ key: 'homepage_settings', version: 'abc123', value: {} }).valid, true)
  assert.equal(validateWebsiteRecord({ key: 'homepage_settings', version: 'abc123' }).valid, false) // missing value!
  assert.equal(validateWebsiteRecord({ key: 'homepage_settings', version: '', value: {} }).valid, false) // empty version
  assert.equal(validateWebsiteRecord({ key: 'homepage_settings', version: 'abc', value: null }).valid, false)
  assert.equal(
    validateWebsiteRecord({
      key: 'homepage_settings',
      version: 'abc',
      value: { data: { top_ads: 'not-an-array' } },
    }).valid,
    false
  )

  // P1-8: Preserve unknown fields (id, color) across extract -> reorder -> apply
  const rawHomepage = {
    data: {
      top_ads: [
        { id: 'ad_1', color: '#111111', text: 'Free Express Shipping Over $300', link_url: '/collections/custom' },
        { id: 'ad_2', color: '#222222', text: 'Custom 3D CAD in 48 Hours', link_url: '/custom' },
      ],
      contact_email: 'support@365d4u.com',
      sibling_flag: true,
    },
  }

  const ads = extractTopAdsFromHomepage(rawHomepage)
  assert.equal(ads.length, 2)
  assert.equal(ads[0].rawExtra?.id, 'ad_1')
  assert.equal(ads[0].rawExtra?.color, '#111111')

  const reordered = reorderTopAds(ads, 1, 0)
  const merged = applyTopAdsToHomepage(rawHomepage, reordered)
  const mergedData = merged.data as Record<string, unknown>
  const mergedAds = mergedData.top_ads as Array<Record<string, unknown>>
  assert.equal(mergedData.contact_email, 'support@365d4u.com')
  assert.equal(mergedData.sibling_flag, true)
  assert.equal(mergedAds[0].id, 'ad_2')
  assert.equal(mergedAds[0].color, '#222222')
  assert.equal(mergedAds[1].id, 'ad_1')

  // P2-1: Storefront internal href validation
  assert.equal(isSafeStorefrontInternalHref('/collections/custom'), true)
  assert.equal(isSafeStorefrontInternalHref('https://www.365d4u.com/shop'), true)
  assert.equal(isSafeStorefrontInternalHref('#top-promo'), true)
  assert.equal(isSafeStorefrontInternalHref('https://evil.example.com/phish'), false)
  assert.equal(isSafeStorefrontInternalHref('//evil.example.com/phish'), false)
  assert.equal(isSafeStorefrontInternalHref('javascript:alert(1)'), false)

  assert.equal(validateTopAds(reordered, 'zh-CN').ok, true)
  assert.equal(validateTopAds([{ text: '', link_url: '' }], 'zh-CN').ok, false)
  assert.equal(validateTopAds([{ text: '<script>alert(1)</script>', link_url: '' }], 'en').ok, false)
  assert.equal(validateTopAds([{ text: 'Promo', link_url: 'https://external.invalid/x' }], 'en').ok, false)

  // P2-1: Payment settings must include all 5 known methods exactly once
  assert.equal(KNOWN_PAYMENT_METHOD_IDS.length, 5)
  assert.deepEqual([...KNOWN_PAYMENT_METHOD_IDS], [
    'pp_paypal_paypal',
    'pp_oceanpayment_oceanpayment',
    'pp_oceanpayment-applepay_oceanpayment',
    'pp_oceanpayment-klarna_oceanpayment',
    'pp_oceanpayment-afterpay_oceanpayment',
  ])
  for (const id of KNOWN_PAYMENT_METHOD_IDS) {
    const meta = PAYMENT_METHOD_DISPLAY_META[id]
    assert.ok(meta && meta.nameZh && meta.nameEn && meta.scopeZh && meta.scopeEn)
    assert.equal(meta.nameZh.includes('pp_') || meta.nameEn.includes('pp_'), false)
    assert.equal(/medusa/i.test(`${meta.nameZh} ${meta.nameEn} ${meta.scopeZh} ${meta.scopeEn}`), false)
  }

  const allFive = KNOWN_PAYMENT_METHOD_IDS.map((id, i) => ({
    id,
    label: `Method ${i + 1}`,
    enabled: i === 0,
  }))
  const okWithoutOcean = validateStorePaymentSettings({
    revision: 1,
    methods: allFive,
  })
  assert.equal(okWithoutOcean.ok, true)
  if (okWithoutOcean.ok) {
    assert.deepEqual(okWithoutOcean.normalized.ocean, {
      enabled: false,
      threshold: 1000,
      currency: 'usd',
    })
  }
  // P2: 80 'A's + trailing space trims to exact 80 chars in BOTH validation and normalized payload
  const eightyPlusSpace = `${'A'.repeat(80)} `
  const trimmedCheck = validateStorePaymentSettings({
    revision: 1,
    methods: [
      { ...allFive[0], label: eightyPlusSpace },
      ...allFive.slice(1),
    ],
    ocean: { enabled: true, threshold: 1500, currency: 'USD' },
  })
  assert.equal(trimmedCheck.ok, true)
  if (trimmedCheck.ok) {
    assert.equal(trimmedCheck.normalized.methods[0].label.length, 80)
    assert.equal(trimmedCheck.normalized.methods[0].label, 'A'.repeat(80))
    assert.equal(trimmedCheck.normalized.ocean?.enabled, false)
    assert.equal(trimmedCheck.normalized.ocean?.currency, 'usd')
    assert.deepEqual(
      trimmedCheck.normalized,
      normalizeStorePaymentSettings({
        revision: 1,
        methods: [
          { ...allFive[0], label: eightyPlusSpace },
          ...allFive.slice(1),
        ],
        ocean: { enabled: true, threshold: 1500, currency: 'USD' },
      })
    )
  }
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [
        { ...allFive[0], label: 'A'.repeat(81) },
        ...allFive.slice(1),
      ],
      ocean: { enabled: false, threshold: 1500, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: allFive.slice(0, 3), // Legacy 3-method payload missing Klarna/Afterpay -> rejected
      ocean: { enabled: false, threshold: 1500, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: allFive.map(m => ({ ...m, enabled: false })),
      ocean: { enabled: false, threshold: 1500, currency: 'usd' },
    }).ok,
    false
  )

  // P2-1: Blocked words explicit validation (>100 chars or >200 words)
  assert.equal(validateBlockedWords(['a'.repeat(101)], 'zh-CN').ok, false)
  assert.equal(
    validateBlockedWords(Array.from({ length: 201 }, (_, i) => `word_${i}`), 'en').ok,
    false
  )
  assert.equal(validateBlockedWords(['Fake', 'SCAM'], 'en').ok, true)
  assert.deepEqual(normalizeBlockedWords([' Fake ', 'SCAM', 'fake', '']), ['fake', 'scam'])

  // P2-2: Masked secret detection
  assert.equal(looksLikeMaskedSecret('********'), true)
  assert.equal(looksLikeMaskedSecret('••••••••'), true)
  assert.equal(looksLikeMaskedSecret('****9182'), true)
  assert.equal(looksLikeMaskedSecret('sk_real_secret_key_9182'), false)

  for (const st of EMAIL_LOG_STATES) {
    assert.notEqual(translateEmailState(st, 'zh-CN'), st)
    assert.notEqual(translateEmailState(st, 'en'), st)
  }
  assert.equal(translateEmailType('Invoice', 'zh-CN'), '发票与收款链接')
  assert.equal(translateEmailType('Payment received - customer', 'en'), 'Payment Received (Customer)')
})

test('Item 372 Store Settings cleanup: website saves omit frozen contact fields, format CONTACT_CHANNELS_MOVED, and preserve solid-surface guardrail', () => {
  // 1. Version conflict & CONTACT_CHANNELS_MOVED error handling
  assert.equal(
    isWebsiteVersionConflictError(new AdminApiError(400, 'This section changed. Reload it first.')),
    true
  )
  assert.equal(
    isWebsiteVersionConflictError(new AdminApiError(500, 'This section changed. Reload it first.')),
    false
  )
  const movedErr = new AdminApiError(409, 'Edit live chat and SMS in Contact Channels.', 'CONTACT_CHANNELS_MOVED')
  assert.match(formatPhase3Error(movedErr, 'zh-CN'), /联系渠道/)
  assert.match(formatPhase3Error(movedErr, 'en'), /Contact Channels/)

  // 2. Homepage save helper strips frozen crisp_enabled & sms_rotation from both root and data
  const frozenDoc = {
    status: 200,
    crisp_enabled: true,
    sms_rotation: { enabled: true, cookie_days: 30, numbers: [] },
    data: {
      top_ads: [{ id: 'b1', text: 'Original Banner', link_url: '/shop' }],
      contact_email: 'support@365d4u.com',
      crisp_enabled: true,
      sms_rotation: { enabled: true, cookie_days: 30, numbers: [] },
    },
  }
  const clean = omitFrozenContactChannelsFromHomepage(frozenDoc)
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'sms_rotation'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(clean.data as Record<string, unknown>, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(clean.data as Record<string, unknown>, 'sms_rotation'), false)
  assert.equal((clean.data as Record<string, unknown>).contact_email, 'support@365d4u.com')

  const applied = applyTopAdsToHomepage(frozenDoc, [
    { text: 'New Banner', link_url: '/shop', rawExtra: { id: 'b1' } },
  ])
  const appliedData = applied.data as Record<string, unknown>
  assert.equal(Object.prototype.hasOwnProperty.call(appliedData, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(appliedData, 'sms_rotation'), false)

  // validateWebsiteRecord still rejects non-object sms_rotation
  assert.equal(
    validateWebsiteRecord({
      key: 'homepage_settings',
      version: 'v1',
      value: { data: { sms_rotation: 'invalid' } },
    }).valid,
    false
  )

  // 3. Solid surface / zero backdrop-blur guardrail across Store Settings & Contact Channels components
  const adminRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  for (const rel of [
    'src/app/(console)/settings/layout.tsx',
    'src/app/(console)/settings/page.tsx',
    'src/app/(console)/settings/storefront/page.tsx',
    'src/app/(console)/settings/payments/page.tsx',
    'src/app/(console)/settings/payment-gateways/page.tsx',
    'src/app/(console)/settings/sync/page.tsx',
    'src/app/(console)/settings/store/page.tsx',
    'src/components/settings/storefront-settings-panel.tsx',
    'src/components/settings/payment-methods-panel.tsx',
    'src/components/settings/payment-gateways-panel.tsx',
    'src/components/settings/contact-channels-panel.tsx',
    'src/components/settings/contact-number-pool-editor.tsx',
    'src/components/ui/switch.tsx',
  ]) {
    const src = readFileSync(path.join(adminRoot, rel), 'utf8')
    assert.equal(
      /backdrop-(?:blur|filter)/i.test(src),
      false,
      `${rel} must not contain backdrop-blur or backdrop-filter`
    )
  }
})

test('Item 402: live GA4 stays visible when Zernio is disabled and cannot bypass production confirmation', () => {
  const overview = {
    mode: 'production',
    enabled_adapters: ['ga4_mp'],
    counts: { pending: 1, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
    test_code_configured: false,
    success_rate_24h: null,
    warnings: [
      'ANALYTICS_ZERNIO_ENABLED must be true',
      'Missing ANALYTICS_ZERNIO_API_KEY',
      'Missing ANALYTICS_ZERNIO_PROFILE_ID',
      'Missing ANALYTICS_ZERNIO_TEST_CODE',
      'Production mode can send real conversions.',
    ],
    adapter_cards: [
      {
        key: 'zernio', status: 'disabled', enabled: false, mode: 'test', implemented: true,
        covers: ['meta_capi_relay'], missing_env: ['ANALYTICS_ZERNIO_ENABLED'], note: 'Zernio relay',
      },
      {
        key: 'ga4_mp', status: 'active', enabled: true, mode: 'production', implemented: true,
        supported_events: ['purchase'], missing_env: [], measurement_id: 'G-TEST402',
      },
    ],
  }
  const parsed = parseTrackingOverviewStrict(overview)
  assert.deepEqual(evaluateTrackingReadiness(parsed), { ready: true, reason: 'production_ready' })
  assert.deepEqual(parsed.warnings, overview.warnings)
  for (const warning of ['Missing ANALYTICS_GA4_API_SECRET', 'Unknown configuration warning']) {
    assert.equal(evaluateTrackingReadiness({ ...parsed, warnings: [...parsed.warnings, warning] }).ready, false)
  }
  assert.equal(evaluateTrackingReadiness({ ...parsed, adapter_cards: undefined }).ready, false)
  for (const mode of ['dry_run', 'test']) {
    assert.throws(() => parseTrackingOverviewStrict({ ...overview, mode }), AdminApiError)
    const zernio = { ...overview.adapter_cards[0], status: 'active', enabled: true, mode: 'production' }
    assert.throws(() => parseTrackingOverviewStrict({
      ...overview, mode, enabled_adapters: ['zernio'], adapter_cards: [zernio],
    }), AdminApiError)
  }
})

test('Item 402 Wave 2: parseTrackingOverviewStrict multi-adapter cards, legacy staggered rollout, GA4 readiness, bilingual labels, and zero backdrop-blur across apps/admin/src', () => {
  const baseCounts = { pending: 2, sent: 14, partial_failed: 0, failed: 1, skipped_dry_run: 3 }

  // 1. Full Wave 1 overview with adapter_cards + browser_tracking_note
  const fullOverview = parseTrackingOverviewStrict({
    mode: 'production',
    enabled_adapters: ['zernio', 'ga4_mp'],
    counts: baseCounts,
    test_code_configured: true,
    success_rate_24h: 0.933,
    warnings: [
      'Production mode can send real conversions.',
      'Missing ANALYTICS_GA4_API_SECRET',
    ],
    adapter_cards: [
      {
        key: 'zernio',
        status: 'active',
        mode: 'production',
        enabled: true,
        implemented: true,
        covers: ['meta_capi_relay'],
        missing_env: [],
        note: 'Zernio relays Meta conversions according to its profile forwarding rules or configured destinations.',
        // Extra secret fields must NEVER survive strict parsing
        api_key: 'sk_live_must_strip',
      },
      {
        key: 'ga4_mp',
        status: 'active',
        mode: 'production',
        enabled: true,
        implemented: true,
        measurement_id: 'G-5XQ68B4WML',
        supported_events: ['purchase'],
        missing_env: [],
        api_secret: 'super_secret_must_strip',
      },
      {
        key: 'meta_capi',
        status: 'delegated',
        delegated_to: 'zernio',
        implemented: false,
        enabled: false,
        note: 'Meta CAPI uses the Zernio relay. Direct Graph delivery is disabled to avoid duplicates.',
      },
    ],
    browser_tracking_note:
      'Browser tags are configured separately on the storefront. GA4 server delivery covers purchases only.',
  })

  assert.equal(fullOverview.adapter_cards?.length, 3)
  assert.equal(fullOverview.adapter_cards?.[0].key, 'zernio')
  assert.equal(fullOverview.adapter_cards?.[1].key, 'ga4_mp')
  assert.equal(
    fullOverview.adapter_cards?.[1].key === 'ga4_mp' ? fullOverview.adapter_cards[1].measurement_id : undefined,
    'G-5XQ68B4WML'
  )
  assert.equal(
    Object.prototype.hasOwnProperty.call(fullOverview.adapter_cards?.[0] ?? {}, 'api_key'),
    false
  )
  assert.equal(
    Object.prototype.hasOwnProperty.call(fullOverview.adapter_cards?.[1] ?? {}, 'api_secret'),
    false
  )
  assert.equal(fullOverview.adapter_cards?.[2].key, 'meta_capi')
  assert.equal(fullOverview.adapter_cards?.[2].status, 'delegated')
  assert.match(fullOverview.browser_tracking_note ?? '', /Browser tags are configured separately/)

  // 2. Unvalidated / secret-like measurement_id is omitted cleanly
  const unvalidatedMeasurement = parseTrackingOverviewStrict({
    mode: 'dry_run',
    enabled_adapters: [],
    counts: baseCounts,
    test_code_configured: false,
    success_rate_24h: null,
    warnings: [],
    adapter_cards: [
      {
        key: 'ga4_mp',
        status: 'unconfigured',
        mode: 'dry_run',
        enabled: false,
        implemented: true,
        measurement_id: 'not-a-valid-stream-secret',
        supported_events: ['purchase'],
        missing_env: [
          'ANALYTICS_GA4_MEASUREMENT_ID',
          'ANALYTICS_GA4_API_SECRET',
          'ANALYTICS_GA4_MP_ENABLED',
        ],
      },
    ],
  })
  assert.equal(
    unvalidatedMeasurement.adapter_cards?.[0].key === 'ga4_mp'
      ? unvalidatedMeasurement.adapter_cards[0].measurement_id
      : 'unexpected',
    undefined
  )

  // 3. Staggered rollout: legacy backend omitting adapter_cards & browser_tracking_note succeeds without fabricating cards
  const legacyOverview = parseTrackingOverviewStrict({
    mode: 'dry_run',
    enabled_adapters: ['zernio'],
    counts: baseCounts,
    test_code_configured: false,
    success_rate_24h: null,
    warnings: ['Dry run only. No network delivery.'],
  })
  assert.equal(legacyOverview.adapter_cards, undefined)
  assert.equal(legacyOverview.browser_tracking_note, undefined)

  // 4. Malformed adapter_cards / browser_tracking_note fail closed
  assert.throws(() =>
    parseTrackingOverviewStrict({
      mode: 'dry_run',
      enabled_adapters: [],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: [],
      adapter_cards: 'not-an-array',
    })
  )
  assert.throws(() =>
    parseTrackingOverviewStrict({
      mode: 'dry_run',
      enabled_adapters: [],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: [],
      adapter_cards: [
        {
          key: 'ga4_mp',
          status: 'bogus_status',
          mode: 'dry_run',
          enabled: false,
          implemented: true,
          supported_events: ['purchase'],
          missing_env: [],
        },
      ],
    })
  )
  assert.throws(() =>
    parseTrackingOverviewStrict({
      mode: 'dry_run',
      enabled_adapters: [],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: [],
      browser_tracking_note: 42,
    })
  )

  // 5. GA4-only test mode does NOT require Zernio's test_code_configured to be ready
  const ga4TestOnly = parseTrackingOverviewStrict({
    mode: 'test',
    enabled_adapters: ['ga4_mp'],
    counts: baseCounts,
    test_code_configured: false,
    success_rate_24h: 1,
    warnings: [],
    adapter_cards: [
      {
        key: 'zernio',
        status: 'dry_run',
        mode: 'dry_run',
        enabled: false,
        implemented: true,
        covers: ['meta_capi_relay'],
        missing_env: ['ANALYTICS_ZERNIO_ENABLED'],
        note: 'Zernio relays Meta conversions according to its profile forwarding rules or configured destinations.',
      },
      {
        key: 'ga4_mp',
        status: 'test',
        mode: 'test',
        enabled: true,
        implemented: true,
        measurement_id: 'G-5XQ68B4WML',
        supported_events: ['purchase'],
        missing_env: [],
      },
      {
        key: 'meta_capi',
        status: 'delegated',
        delegated_to: 'zernio',
        implemented: false,
        enabled: false,
        note: 'Meta CAPI uses the Zernio relay. Direct Graph delivery is disabled to avoid duplicates.',
      },
    ],
  })
  assert.deepEqual(evaluateTrackingReadiness(ga4TestOnly), { ready: true, reason: 'test_ready' })

  // 6. All card statuses, notes, browser note, and GA4 warnings translate cleanly in ZH & EN
  for (const status of TRACKING_ADAPTER_CARD_STATUSES) {
    assert.notEqual(translateTrackingAdapterCardStatus(status, 'zh-CN'), status)
    assert.notEqual(translateTrackingAdapterCardStatus(status, 'en'), status)
  }
  assert.equal(translateTrackingAdapterCardStatus('delegated', 'zh-CN'), '由 Zernio 统一转发')
  assert.equal(translateTrackingAdapterCardStatus('delegated', 'en'), 'Relayed via Zernio')
  assert.match(
    translateTrackingAdapterNote(
      'Meta CAPI uses the Zernio relay. Direct Graph delivery is disabled to avoid duplicates.',
      'zh-CN'
    ),
    /Zernio/
  )
  assert.match(
    translateTrackingBrowserNote(
      'Browser tags are configured separately on the storefront. GA4 server delivery covers purchases only.',
      'zh-CN'
    ),
    /apps\/web/
  )
  assert.match(translateTrackingWarning('Missing ANALYTICS_GA4_API_SECRET', 'zh-CN'), /ANALYTICS_GA4_API_SECRET/)
  assert.match(
    translateTrackingWarning(
      'GA4 production requires a production environment and an allowed HTTPS storefront origin',
      'zh-CN'
    ),
    /ANALYTICS_STOREFRONT_ORIGIN/
  )

  // 7. Zero backdrop-blur / backdrop-filter across entire apps/admin/src tree
  const adminSrcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src')
  const walk = (dir: string): string[] => {
    const out: string[] = []
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) out.push(...walk(full))
      else if (/\.(?:ts|tsx|css|mjs|js)$/.test(entry)) out.push(full)
    }
    return out
  }
  const hits: string[] = []
  for (const file of walk(adminSrcRoot)) {
    const src = readFileSync(file, 'utf8')
    if (/backdrop-(?:blur|filter)/i.test(src)) {
      hits.push(path.relative(adminSrcRoot, file))
    }
  }
  assert.deepEqual(hits, [], `Forbidden backdrop-blur/backdrop-filter found in apps/admin/src: ${hits.join(', ')}`)
})
