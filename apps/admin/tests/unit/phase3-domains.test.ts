import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client'
import {
  CUSTOM_ORDER_ROLES,
  EMAIL_LOG_STATES,
  KNOWN_PAYMENT_METHOD_IDS,
  STAFF_PAGE_IDS,
  TRACKING_ADAPTERS,
  TRACKING_DELIVERY_STATUSES,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_MODES,
  TRACKING_ORDER_TYPES,
  TRACKING_PAYMENT_STAGES,
  TRACKING_STATUSES,
  applyCrispEnabledToHomepage,
  applySmsRotationToHomepage,
  applyTopAdsToHomepage,
  areSmsRotationDraftsEqual,
  buildCrispToggleSavePayload,
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  collectAttributionClickIds,
  DEFAULT_PRIMARY_SMS_DISPLAY,
  evaluateTrackingReadiness,
  extractCrispEnabledFromHomepage,
  extractTopAdsFromHomepage,
  formatSmsPhoneDisplay,
  readLivestreamSettings,
  readSmsRotationDraft,
  filterByTimeWindow,
  formatLocaleNumber,
  formatSuccessRatePercent,
  getAttributionLockState,
  isSafeStorefrontInternalHref,
  isTrackingEventReplayable,
  isWebsiteVersionConflictError,
  looksLikeMaskedSecret,
  nextSmsRotationEntryId,
  normalizeBlockedWords,
  normalizeSmsPhone,
  normalizeStorePaymentSettings,
  parseTrackingOverviewStrict,
  reconcileHomepageNonCrispFields,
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
  validateBlockedWords,
  validateSmsRotationDraft,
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

  // P2-1: Payment settings must include all 3 known methods exactly once
  const allThree = KNOWN_PAYMENT_METHOD_IDS.map((id, i) => ({
    id,
    label: `Method ${i + 1}`,
    enabled: i === 0,
  }))
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: allThree,
      ocean: { enabled: true, threshold: 1500, currency: 'usd' },
    }).ok,
    true
  )
  // P2: 80 'A's + trailing space trims to exact 80 chars in BOTH validation and normalized payload
  const eightyPlusSpace = `${'A'.repeat(80)} `
  const trimmedCheck = validateStorePaymentSettings({
    revision: 1,
    methods: [
      { ...allThree[0], label: eightyPlusSpace },
      allThree[1],
      allThree[2],
    ],
    ocean: { enabled: true, threshold: 1500, currency: 'usd' },
  })
  assert.equal(trimmedCheck.ok, true)
  if (trimmedCheck.ok) {
    assert.equal(trimmedCheck.normalized.methods[0].label.length, 80)
    assert.equal(trimmedCheck.normalized.methods[0].label, 'A'.repeat(80))
    assert.deepEqual(
      trimmedCheck.normalized,
      normalizeStorePaymentSettings({
        revision: 1,
        methods: [
          { ...allThree[0], label: eightyPlusSpace },
          allThree[1],
          allThree[2],
        ],
        ocean: { enabled: true, threshold: 1500, currency: 'usd' },
      })
    )
  }
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [
        { ...allThree[0], label: 'A'.repeat(81) },
        allThree[1],
        allThree[2],
      ],
      ocean: { enabled: true, threshold: 1500, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: [allThree[2]], // Only 1 method -> rejected!
      ocean: { enabled: true, threshold: 1500, currency: 'usd' },
    }).ok,
    false
  )
  assert.equal(
    validateStorePaymentSettings({
      revision: 1,
      methods: allThree.map(m => ({ ...m, enabled: false })),
      ocean: { enabled: true, threshold: 1500, currency: 'usd' },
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

test('Item 314: Crisp runtime toggle helpers in Store Settings (enveloped, flat, conflict, no-backdrop guard)', () => {
  // 1. Strict boolean extraction across enveloped & flat records
  assert.equal(
    extractCrispEnabledFromHomepage({ status: 200, msg: 'success', data: { crisp_enabled: true } }),
    true
  )
  assert.equal(
    extractCrispEnabledFromHomepage({ status: 200, msg: 'success', data: { crisp_enabled: false } }),
    false
  )
  assert.equal(extractCrispEnabledFromHomepage({ crisp_enabled: true }), true)
  assert.equal(extractCrispEnabledFromHomepage({ crisp_enabled: false }), false)
  // `data` takes precedence over root
  assert.equal(
    extractCrispEnabledFromHomepage({ data: { crisp_enabled: false }, crisp_enabled: true }),
    false
  )
  for (const invalid of [
    null,
    undefined,
    {},
    { data: {} },
    { data: { crisp_enabled: 'true' } },
    { data: { crisp_enabled: 1 } },
    { data: { crisp_enabled: null } },
    { crisp_enabled: 'true' },
  ]) {
    assert.equal(
      extractCrispEnabledFromHomepage(invalid as Record<string, unknown> | null | undefined),
      false
    )
  }

  // 2. Minimal Wave 1 contract payload builder (enveloped, empty, legacy flat)
  assert.deepEqual(
    buildCrispToggleSavePayload({ status: 200, data: { top_ads: [], crisp_enabled: false } }, true),
    { data: { crisp_enabled: true } }
  )
  assert.deepEqual(buildCrispToggleSavePayload({}, true), { data: { crisp_enabled: true } })
  assert.deepEqual(
    buildCrispToggleSavePayload({ hero_title: '365D4U', crisp_enabled: false }, true),
    { crisp_enabled: true }
  )
  assert.deepEqual(
    buildCrispToggleSavePayload({ hero_title: '365D4U', crisp_enabled: true }, false),
    { crisp_enabled: false }
  )

  // 3. applyCrispEnabledToHomepage preserves sibling fields and stores crisp_enabled in one place
  const envelopedUpdated = applyCrispEnabledToHomepage(
    { status: 200, crisp_enabled: false, data: { top_ads: [{ text: 'Hi' }], crisp_enabled: false } },
    true
  )
  assert.equal(Object.prototype.hasOwnProperty.call(envelopedUpdated, 'crisp_enabled'), false)
  assert.deepEqual(envelopedUpdated.data, { top_ads: [{ text: 'Hi' }], crisp_enabled: true })

  const flatUpdated = applyCrispEnabledToHomepage({ hero_title: '365D4U', crisp_enabled: false }, true)
  assert.deepEqual(flatUpdated, { hero_title: '365D4U', crisp_enabled: true })

  // 4. Version conflict classifier
  assert.equal(
    isWebsiteVersionConflictError(new AdminApiError(400, 'This section changed. Reload it first.')),
    true
  )
  assert.equal(
    isWebsiteVersionConflictError(new AdminApiError(400, 'crisp_enabled must be a boolean.')),
    false
  )
  assert.equal(
    isWebsiteVersionConflictError(new AdminApiError(500, 'This section changed. Reload it first.')),
    false
  )

  // 5. P1 Field-level reconciliation for non-Crisp homepage fields
  const baseDoc = {
    status: 200,
    msg: 'success',
    data: {
      top_ads: [{ id: 'b1', text: 'Original Banner', link_url: '/shop' }],
      contact_email: 'support@365d4u.com',
      whatsapp: '+1-212-555-0199',
      crisp_enabled: false,
    },
  }
  const postDoc = {
    ...baseDoc,
    data: { ...baseDoc.data, crisp_enabled: true },
  }
  // 5a. Non-overlapping: local edited top_ads, remote edited contact_email -> adopt remote email, keep local top_ads, NO conflict
  const remoteEmailChangedDoc = {
    ...postDoc,
    data: { ...postDoc.data, contact_email: 'other-admin@365d4u.com' },
  }
  const nonOverlap = reconcileHomepageNonCrispFields({
    baseValue: baseDoc,
    referenceValue: postDoc,
    workingValue: baseDoc,
    workingTopAds: [{ text: 'Local Edited Banner', link_url: '/shop', rawExtra: { id: 'b1' } }],
    remoteValue: remoteEmailChangedDoc,
  })
  assert.equal(nonOverlap.hasNonCrispConflict, false)
  assert.equal(nonOverlap.hasDirtyNonCrispDrafts, true)
  assert.equal(nonOverlap.mergedTopAds[0].text, 'Local Edited Banner')
  assert.equal((nonOverlap.mergedWorkingValue.data as Record<string, unknown>).contact_email, 'other-admin@365d4u.com')
  assert.equal((nonOverlap.mergedWorkingValue.data as Record<string, unknown>).crisp_enabled, true)

  // 5b. Overlapping: BOTH local and remote edited contact_email -> preserve local draft AND flag conflict!
  const overlap = reconcileHomepageNonCrispFields({
    baseValue: baseDoc,
    referenceValue: postDoc,
    workingValue: { ...baseDoc, data: { ...baseDoc.data, contact_email: 'local@365d4u.com' } },
    workingTopAds: extractTopAdsFromHomepage(baseDoc),
    remoteValue: remoteEmailChangedDoc,
  })
  assert.equal(overlap.hasNonCrispConflict, true)
  assert.deepEqual(overlap.conflictingFields, ['contact_email'])
  assert.equal((overlap.mergedWorkingValue.data as Record<string, unknown>).contact_email, 'local@365d4u.com')

  // 5c. Overlapping top_ads edit -> preserve local top_ads AND flag conflict!
  const remoteBannerChangedDoc = {
    ...postDoc,
    data: {
      ...postDoc.data,
      top_ads: [{ id: 'b1', text: 'Remote Banner', link_url: '/shop' }],
    },
  }
  const topAdsOverlap = reconcileHomepageNonCrispFields({
    baseValue: baseDoc,
    referenceValue: postDoc,
    workingValue: baseDoc,
    workingTopAds: [{ text: 'Local Banner', link_url: '/shop', rawExtra: { id: 'b1' } }],
    remoteValue: remoteBannerChangedDoc,
  })
  assert.equal(topAdsOverlap.hasNonCrispConflict, true)
  assert.deepEqual(topAdsOverlap.conflictingFields, ['top_ads'])
  assert.equal(topAdsOverlap.mergedTopAds[0].text, 'Local Banner')

  // 6. Solid surface / zero backdrop-blur guardrail
  const adminRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  for (const rel of [
    'src/components/settings/store-settings-panel.tsx',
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

test('Item 366: SMS Number Rotation helpers (pre-seed, E.164 normalization, inline validation, apply & reconcile)', () => {
  // 1. Pre-seed primary number when sms_rotation is absent or empty
  const emptyDraft = readSmsRotationDraft({ data: { top_ads: [] } })
  assert.equal(emptyDraft.enabled, false)
  assert.equal(emptyDraft.cookie_days, '30')
  assert.equal(emptyDraft.seededFromDefault, true)
  assert.deepEqual(emptyDraft.numbers, [
    { id: 'sms_1', phone: DEFAULT_PRIMARY_SMS_DISPLAY, label: '', enabled: true },
  ])

  const emptyNumbersDraft = readSmsRotationDraft({
    data: { sms_rotation: { enabled: false, cookie_days: 14, numbers: [] } },
  })
  assert.equal(emptyNumbersDraft.cookie_days, '14')
  assert.equal(emptyNumbersDraft.seededFromDefault, true)
  assert.equal(emptyNumbersDraft.numbers[0].phone, DEFAULT_PRIMARY_SMS_DISPLAY)

  // 2. Normalization & display formatting
  assert.equal(normalizeSmsPhone('+1 (929) 872-7151'), '+19298727151')
  assert.equal(normalizeSmsPhone('+44 7911 123456'), '+447911123456')
  assert.equal(normalizeSmsPhone('9298727151'), null)
  assert.equal(normalizeSmsPhone('+123456'), null)
  assert.equal(normalizeSmsPhone('+1234567890123456'), null)
  assert.equal(normalizeSmsPhone('+01234567'), null)
  assert.equal(normalizeSmsPhone('+1 (929) abc-7151'), null)
  assert.equal(formatSmsPhoneDisplay('+19298727151'), '+1 (929) 872-7151')
  assert.equal(formatSmsPhoneDisplay('+447911123456'), '+447911123456')

  // 3. Monotonic entry ID generation
  assert.equal(nextSmsRotationEntryId([]), 'sms_1')
  assert.equal(nextSmsRotationEntryId([{ id: 'sms_1' }, { id: 'sms_3' }]), 'sms_4')

  // 4. Valid draft normalization (preserves internal remark, omits empty remark, formats US display)
  const validResult = validateSmsRotationDraft(
    {
      enabled: true,
      cookie_days: '30',
      seededFromDefault: false,
      numbers: [
        { id: 'sms_1', phone: '+1 (929) 872-7151', label: ' 客服1号机 ', enabled: true },
        { id: 'sms_2', phone: '+16173097363', label: '   ', enabled: false },
      ],
    },
    'zh-CN'
  )
  assert.equal(validResult.ok, true)
  assert.deepEqual(validResult.normalized, {
    enabled: true,
    cookie_days: 30,
    numbers: [
      {
        id: 'sms_1',
        phone: '+19298727151',
        display: '+1 (929) 872-7151',
        label: '客服1号机',
        enabled: true,
      },
      {
        id: 'sms_2',
        phone: '+16173097363',
        display: '+1 (617) 309-7363',
        enabled: false,
      },
    ],
  })

  // 5. Inline validation catches invalid phone, duplicate E.164 phone, bad cookie_days, >60 label, and active with 0 enabled
  const dupAndInvalid = validateSmsRotationDraft(
    {
      enabled: true,
      cookie_days: '0',
      seededFromDefault: false,
      numbers: [
        { id: 'sms_1', phone: '+1 (929) 872-7151', label: 'x'.repeat(61), enabled: false },
        { id: 'sms_2', phone: '+19298727151', label: 'dup', enabled: false },
        { id: 'sms_3', phone: '929-872-7151', label: '', enabled: false },
      ],
    },
    'en'
  )
  assert.equal(dupAndInvalid.ok, false)
  assert.ok(dupAndInvalid.cookieDaysError)
  assert.ok(dupAndInvalid.masterError)
  assert.ok(dupAndInvalid.rowErrors.sms_1?.phone)
  assert.ok(dupAndInvalid.rowErrors.sms_1?.label)
  assert.ok(dupAndInvalid.rowErrors.sms_2?.phone)
  assert.ok(dupAndInvalid.rowErrors.sms_3?.phone)

  // Disabled rotation with 0 enabled numbers is allowed
  const disabledZero = validateSmsRotationDraft(
    {
      enabled: false,
      cookie_days: '365',
      seededFromDefault: false,
      numbers: [{ id: 'sms_1', phone: '+19298727151', label: 'Backup', enabled: false }],
    },
    'zh-CN'
  )
  assert.equal(disabledZero.ok, true)

  // >10 numbers rejected
  const elevenDraft = validateSmsRotationDraft(
    {
      enabled: true,
      cookie_days: '30',
      seededFromDefault: false,
      numbers: Array.from({ length: 11 }, (_, idx) => ({
        id: `sms_${idx + 1}`,
        phone: `+192987271${String(idx).padStart(2, '0')}`,
        label: '',
        enabled: true,
      })),
    },
    'en'
  )
  assert.equal(elevenDraft.ok, false)
  assert.ok(elevenDraft.masterError)

  // 6. applySmsRotationToHomepage preserves sibling fields & round-trips through readSmsRotationDraft
  const baseHomepage = {
    status: 200,
    sms_rotation: { stale: true },
    data: {
      top_ads: [{ text: 'VIP' }],
      crisp_enabled: true,
    },
  }
  const applied = applySmsRotationToHomepage(baseHomepage, validResult.normalized!)
  assert.equal(Object.prototype.hasOwnProperty.call(applied, 'sms_rotation'), false)
  assert.deepEqual((applied.data as Record<string, unknown>).top_ads, [{ text: 'VIP' }])
  assert.equal((applied.data as Record<string, unknown>).crisp_enabled, true)
  const roundTripped = readSmsRotationDraft(applied)
  assert.equal(roundTripped.seededFromDefault, false)
  assert.equal(roundTripped.numbers[0].phone, '+1 (929) 872-7151')
  assert.equal(roundTripped.numbers[0].label, '客服1号机')
  assert.equal(roundTripped.numbers[1].enabled, false)
  assert.equal(areSmsRotationDraftsEqual(roundTripped, structuredClone(roundTripped)), true)

  // validateWebsiteRecord rejects non-object sms_rotation
  assert.equal(
    validateWebsiteRecord({
      key: 'homepage_settings',
      version: 'v1',
      value: { data: { sms_rotation: 'invalid' } },
    }).valid,
    false
  )

  // 7. Field-level reconciliation handles remote sms_rotation updates & overlapping conflicts
  const remoteSmsDoc = applySmsRotationToHomepage(applied, {
    enabled: true,
    cookie_days: 60,
    numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151', enabled: true }],
  })
  const nonOverlap = reconcileHomepageNonCrispFields({
    baseValue: applied,
    referenceValue: applied,
    workingValue: applied,
    workingTopAds: [{ text: 'Local Banner', link_url: '' }],
    remoteValue: remoteSmsDoc,
  })
  assert.equal(nonOverlap.hasNonCrispConflict, false)
  assert.equal(readSmsRotationDraft(nonOverlap.mergedWorkingValue).cookie_days, '60')
  assert.equal(nonOverlap.mergedTopAds[0].text, 'Local Banner')

  const localSmsDoc = applySmsRotationToHomepage(applied, {
    enabled: true,
    cookie_days: 15,
    numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151', enabled: true }],
  })
  const overlap = reconcileHomepageNonCrispFields({
    baseValue: applied,
    referenceValue: applied,
    workingValue: localSmsDoc,
    workingTopAds: extractTopAdsFromHomepage(applied),
    remoteValue: remoteSmsDoc,
  })
  assert.equal(overlap.hasNonCrispConflict, true)
  assert.deepEqual(overlap.conflictingFields, ['sms_rotation'])
  assert.equal(readSmsRotationDraft(overlap.mergedWorkingValue).cookie_days, '15')
})
