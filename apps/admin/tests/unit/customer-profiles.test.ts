import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { StaffGrant, StaffSession } from '../../src/lib/admin-types.ts'
import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildAddIdentityPayload,
  buildMergeCustomersPayload,
  buildRevokeIdentityPayload,
  canAccessCustomerProfiles,
  createMergeRequestId,
  evaluateCustomerMergePrecheck,
  formatCustomerProfileError,
  getCustomerProfileErrorMessage,
  isCustomerProfileVersionConflict,
  resolveCustomerProfilePreviewCustomerId,
  resolveStableMergeRequestId,
  resolveStorefrontPreviewAccess,
  toStorefrontPreviewCustomerItem,
  translateCustomerIdentityStatus,
  translateCustomerProfileSource,
  translateCustomerProfileStatus,
  type AdminCustomerIdentity,
  type AdminCustomerProfileDetail,
} from '../../src/lib/customer-profiles-api.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

const VALID_CID = 'CID_0123456789ABCDEF0123456789ABCDEF'

function makeGrant(overrides: Partial<StaffGrant> = {}): StaffGrant {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
    ...overrides,
  }
}

function makeIdentity(overrides: Partial<AdminCustomerIdentity> = {}): AdminCustomerIdentity {
  return {
    id: VALID_CID,
    customer_no: 'CUS0001',
    email_normalized: 'alice@example.com',
    medusa_customer_id: 'cus_01',
    is_primary: true,
    status: 'active',
    verified_at: '2026-12-01T10:00:00.000Z',
    source: 'website_auth',
    source_id: null,
    snapshot_at: null,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

function makeProfileDetail(
  overrides: Partial<AdminCustomerProfileDetail> = {}
): AdminCustomerProfileDetail {
  const customerNo = overrides.customer_no ?? 'CUS0001'
  return {
    customer_no: customerNo,
    crm_id: 'CRM-1001',
    primary_medusa_customer_id: 'cus_01',
    primary_email: 'alice@example.com',
    merged_into_customer_no: null,
    status: 'active',
    display_name: 'Alice Chen',
    phone: '+1 305-555-0101',
    contact_channel: 'whatsapp',
    audit_status: 'ok',
    source: 'website',
    version: 3,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-20T10:00:00.000Z',
    root_customer_no: customerNo,
    identities: [makeIdentity({ customer_no: customerNo })],
    merged_from_customer_nos: [],
    merge_logs: [],
    order_stats: { flow_count: 2, native_count: 3 },
    ...overrides,
  }
}

test('proxy guard strictly allowlists the 5 customer-profiles paths and blocks traversal or arbitrary subpaths', () => {
  const allowedCases: Array<{ segments: string[]; expectedPath: string }> = [
    { segments: ['customer-profiles'], expectedPath: '/admin/customer-profiles' },
    { segments: ['customer-profiles', 'CUS0001'], expectedPath: '/admin/customer-profiles/CUS0001' },
    {
      segments: ['customer-profiles', 'CUS0001', 'identities'],
      expectedPath: '/admin/customer-profiles/CUS0001/identities',
    },
    {
      segments: ['customer-profiles', 'CUS0001', 'identities', VALID_CID, 'revoke'],
      expectedPath: `/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`,
    },
    { segments: ['customer-profiles', 'merge'], expectedPath: '/admin/customer-profiles/merge' },
  ]

  for (const c of allowedCases) {
    const res = validateAdminProxySegments(c.segments)
    assert.equal(res.ok, true, `Expected ${JSON.stringify(c.segments)} to be allowed`)
    if (res.ok) {
      assert.equal(res.prefix, 'customer-profiles')
      assert.equal(res.adminPath, c.expectedPath)
    }
  }

  const blockedCases: string[][] = [
    ['customer-profiles', '..'],
    ['customer-profiles', '%2e%2e'],
    ['customer-profiles', 'CUS0001', '..'],
    ['customer-profiles', 'CUS0001?evil=1'],
    ['customer-profiles', 'CUS0001#frag'],
    ['customer-profiles', 'identities'],
    ['customer-profiles', 'merge', 'identities'],
    ['customer-profiles', 'merge', 'extra'],
    ['customer-profiles', 'CUS0001', 'delete'],
    ['customer-profiles', 'CUS0001', 'merge'],
    ['customer-profiles', 'CUS0001', 'identities', VALID_CID],
    ['customer-profiles', 'CUS0001', 'identities', 'cid_lowercase_invalid', 'revoke'],
    ['customer-profiles', 'CUS0001', 'identities', 'CID_SHORT', 'revoke'],
    ['customer-profiles', 'CUS0001', 'identities', VALID_CID, 'delete'],
    ['customer-profiles', 'CUS0001', 'identities', VALID_CID, 'revoke', 'extra'],
  ]

  for (const segments of blockedCases) {
    const res = validateAdminProxySegments(segments)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segments)} to be rejected`)
  }
})

test('proxy method guard enforces exact GET/POST methods on customer-profiles endpoints', () => {
  const getOnlyPaths = ['/admin/customer-profiles', '/admin/customer-profiles/CUS0001']
  for (const p of getOnlyPaths) {
    assert.equal(validateAdminProxyMethod('customer-profiles', p, 'GET').ok, true)
    for (const badMethod of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const check = validateAdminProxyMethod('customer-profiles', p, badMethod)
      assert.equal(check.ok, false, `Expected ${badMethod} ${p} to be blocked`)
      if (!check.ok) {
        assert.equal(check.status, 405)
        assert.equal(check.allow, 'GET')
      }
    }
  }

  const postOnlyPaths = [
    '/admin/customer-profiles/merge',
    '/admin/customer-profiles/CUS0001/identities',
    `/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`,
  ]
  for (const p of postOnlyPaths) {
    assert.equal(validateAdminProxyMethod('customer-profiles', p, 'POST').ok, true)
    for (const badMethod of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const check = validateAdminProxyMethod('customer-profiles', p, badMethod)
      assert.equal(check.ok, false, `Expected ${badMethod} ${p} to be blocked`)
      if (!check.ok) {
        assert.equal(check.status, 405)
        assert.equal(check.allow, 'POST')
      }
    }
  }
})

test('customer profiles reuses existing customers StaffGrant permission accurately', () => {
  const superAdminGrant = makeGrant({ super_admin: true, pages: [] })
  const customersGrant = makeGrant({ pages: ['customers'] })
  const ordersOnlyGrant = makeGrant({ pages: ['orders', 'products'] })
  const disabledGrant = makeGrant({ enabled: false, super_admin: true, pages: ['customers'] })

  assert.equal(canAccessCustomerProfiles(superAdminGrant), true)
  assert.equal(resolveNavPermissions(superAdminGrant).canAccessCustomers, true)

  assert.equal(canAccessCustomerProfiles(customersGrant), true)
  assert.equal(resolveNavPermissions(customersGrant).canAccessCustomers, true)

  assert.equal(canAccessCustomerProfiles(ordersOnlyGrant), false)
  assert.equal(canAccessCustomerProfiles(disabledGrant), false)
  assert.equal(canAccessCustomerProfiles(null), false)

  const activeSession: StaffSession = {
    authenticated: true,
    pending_access: false,
    grant: customersGrant,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
  }
  assert.equal(canAccessCustomerProfiles(activeSession), true)

  const pendingSession: StaffSession = {
    ...activeSession,
    pending_access: true,
  }
  assert.equal(canAccessCustomerProfiles(pendingSession), false)
})

test('error code mapper produces clear Chinese operational prompts and identifies version conflicts', () => {
  const codes = [
    'CRM_ID_CONFLICT',
    'CUSTOMER_VERSION_CONFLICT',
    'VERSION_CONFLICT',
    'CUSTOMER_IDENTITY_CONFLICT',
    'EMAIL_CONFLICT',
    'CUSTOMER_SELF_MERGE',
    'SELF_MERGE',
    'CYCLE_DETECTED',
    'CUSTOMER_NOT_ACTIVE',
    'ALREADY_MERGED',
    'IDENTITY_ALREADY_REVOKED',
    'MERGE_REQUEST_CONFLICT',
  ]

  for (const code of codes) {
    const zh = getCustomerProfileErrorMessage(code, 'zh-CN')
    const en = getCustomerProfileErrorMessage(code, 'en')
    assert.ok(zh.length >= 10, `Expected non-empty Chinese message for ${code}`)
    assert.ok(en.length >= 10, `Expected non-empty English message for ${code}`)
    assert.equal(/[\u4e00-\u9fff]/.test(zh), true, `Expected Chinese text for ${code}`)
  }

  assert.match(getCustomerProfileErrorMessage('CRM_ID_CONFLICT', 'zh-CN'), /CRM/)
  assert.match(getCustomerProfileErrorMessage('VERSION_CONFLICT', 'zh-CN'), /版本/)
  assert.match(getCustomerProfileErrorMessage('EMAIL_CONFLICT', 'zh-CN'), /邮箱/)
  assert.match(getCustomerProfileErrorMessage('CYCLE_DETECTED', 'zh-CN'), /循环/)

  const versionErr1 = new AdminApiError(409, 'Conflict', 'CUSTOMER_VERSION_CONFLICT')
  const versionErr2 = new AdminApiError(409, 'Conflict', 'VERSION_CONFLICT')
  const crmErr = new AdminApiError(409, 'Conflict', 'CRM_ID_CONFLICT')

  assert.equal(isCustomerProfileVersionConflict(versionErr1), true)
  assert.equal(isCustomerProfileVersionConflict(versionErr2), true)
  assert.equal(isCustomerProfileVersionConflict(crmErr), false)
  assert.equal(
    formatCustomerProfileError(crmErr, 'zh-CN'),
    getCustomerProfileErrorMessage('CRM_ID_CONFLICT', 'zh-CN')
  )
})

test('merge precheck blocks CRM conflicts, self-merges, and non-active profiles while surfacing warnings', () => {
  const source = makeProfileDetail({
    customer_no: 'CUS0002',
    crm_id: 'CRM-2002',
    identities: [
      makeIdentity({
        id: 'CID_11111111111111111111111111111111',
        customer_no: 'CUS0002',
        email_normalized: 'bob@example.com',
        status: 'active',
      }),
      makeIdentity({
        id: 'CID_22222222222222222222222222222222',
        customer_no: 'CUS0002',
        email_normalized: 'revoked@example.com',
        is_primary: false,
        status: 'revoked',
      }),
    ],
  })
  const targetDifferentCrm = makeProfileDetail({
    customer_no: 'CUS0001',
    crm_id: 'CRM-1001',
  })

  // Different CRM IDs must block
  const crmBlocked = evaluateCustomerMergePrecheck(source, targetDifferentCrm, 'zh-CN')
  assert.equal(crmBlocked.canSubmit, false)
  assert.equal(crmBlocked.blockingCode, 'CRM_ID_CONFLICT')
  assert.equal(crmBlocked.movableIdentities.length, 1)
  assert.equal(crmBlocked.unmovedIdentities.length, 1)

  // Self-merge must block
  const selfBlocked = evaluateCustomerMergePrecheck(source, source, 'zh-CN')
  assert.equal(selfBlocked.canSubmit, false)
  assert.equal(selfBlocked.blockingCode, 'SELF_MERGE')

  // Merged profile must block
  const mergedSource = makeProfileDetail({
    customer_no: 'CUS0003',
    status: 'merged',
    merged_into_customer_no: 'CUS0001',
  })
  const mergedBlocked = evaluateCustomerMergePrecheck(mergedSource, targetDifferentCrm, 'zh-CN')
  assert.equal(mergedBlocked.canSubmit, false)
  assert.equal(mergedBlocked.blockingCode, 'ALREADY_MERGED')

  // Compatible CRM (target null, source has CRM-2002) + overlapping email -> allowed with warnings
  const targetNoCrm = makeProfileDetail({
    customer_no: 'CUS0001',
    crm_id: null,
    identities: [
      makeIdentity({
        id: 'CID_33333333333333333333333333333333',
        customer_no: 'CUS0001',
        email_normalized: 'bob@example.com',
        status: 'active',
      }),
    ],
  })
  const allowed = evaluateCustomerMergePrecheck(source, targetNoCrm, 'zh-CN')
  assert.equal(allowed.canSubmit, true)
  assert.equal(allowed.resultingCrmId, 'CRM-2002')
  assert.deepEqual(allowed.overlappingEmails, ['bob@example.com'])
  assert.equal(allowed.warnings.length, 3)
})

test('payload builders and stable request_id reuse behave safely on retry and parameter changes', () => {
  const addPayload = buildAddIdentityPayload({
    email: '  VIP.New@Example.COM ',
    version: 4,
    is_primary: true,
  })
  assert.deepEqual(addPayload, {
    email: 'vip.new@example.com',
    version: 4,
    is_primary: true,
  })
  assert.throws(() => buildAddIdentityPayload({ email: 'not-an-email', version: 1 }))
  assert.throws(() => buildAddIdentityPayload({ email: 'a@b.com', version: 0 }))

  assert.deepEqual(buildRevokeIdentityPayload(5), { version: 5 })
  assert.throws(() => buildRevokeIdentityPayload(0))

  const reqId = createMergeRequestId()
  assert.match(reqId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)

  const mergeInput = {
    from_customer_no: 'cus0002',
    to_customer_no: 'cus0001',
    from_version: 2,
    to_version: 5,
    reason: '  Confirmed duplicate customer via support chat  ',
    evidence_ref: '  TICKET-523  ',
  }

  const firstAttempt = resolveStableMergeRequestId(null, mergeInput)
  // Retrying with identical semantic parameters reuses the exact same request_id
  const retryAttempt = resolveStableMergeRequestId(firstAttempt, {
    ...mergeInput,
    from_customer_no: 'CUS0002',
    reason: 'Confirmed duplicate customer via support chat',
    evidence_ref: 'TICKET-523',
  })
  assert.equal(retryAttempt.request_id, firstAttempt.request_id)

  // Changing version (e.g. after refreshing from version conflict) issues a fresh UUID
  const updatedAttempt = resolveStableMergeRequestId(firstAttempt, {
    ...mergeInput,
    to_version: 6,
  })
  assert.notEqual(updatedAttempt.request_id, firstAttempt.request_id)

  const mergePayload = buildMergeCustomersPayload({
    request_id: retryAttempt.request_id,
    ...mergeInput,
  })
  assert.deepEqual(mergePayload, {
    request_id: retryAttempt.request_id,
    from_customer_no: 'CUS0002',
    to_customer_no: 'CUS0001',
    from_version: 2,
    to_version: 5,
    reason: 'Confirmed duplicate customer via support chat',
    evidence_ref: 'TICKET-523',
  })

  assert.throws(() =>
    buildMergeCustomersPayload({
      ...mergePayload,
      from_customer_no: 'CUS0001',
      to_customer_no: 'CUS0001',
    })
  )
  assert.throws(() =>
    buildMergeCustomersPayload({
      ...mergePayload,
      reason: '   ',
    })
  )

  assert.equal(translateCustomerProfileStatus('active', 'zh-CN'), '活跃')
  assert.equal(translateCustomerProfileStatus('hold', 'zh-CN'), '待核')
  assert.equal(translateCustomerProfileStatus('merged', 'zh-CN'), '已合并')
  assert.equal(translateCustomerIdentityStatus('revoked', 'zh-CN'), '已撤销')
  assert.equal(translateCustomerProfileSource('legacy_flow_migration', 'zh-CN'), '历史数据迁移')
})

test('Customer master UI files enforce zero backdrop-blur, zero low-level jargon, and preserve /customers preview', () => {
  const uiFiles = [
    'app/(console)/customer-profiles/page.tsx',
    'components/customers/customer-profile-detail-sheet.tsx',
    'components/customers/customer-profile-merge-dialog.tsx',
    'components/layout/admin-shell.tsx',
    'components/layout/command-search.tsx',
  ]

  for (const rel of uiFiles) {
    const abs = path.join(ADMIN_SRC, rel)
    assert.equal(existsSync(abs), true, `Expected ${rel} to exist`)
    const src = readFileSync(abs, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${rel} must not contain backdrop-blur or backdrop-filter`
    )
  }

  for (const rel of uiFiles.slice(0, 3)) {
    const src = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    assert.equal(
      /HttpOnly|\bRedis\b|\bJWT\b|\bBFF\b|\bPostgreSQL\b|\bMedusa\b/i.test(src),
      false,
      `${rel} must not expose low-level technical jargon in UI`
    )
  }

  // Ensure existing /customers page remains intact with Storefront Customer View
  const existingCustomersPage = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customers/page.tsx'),
    'utf8'
  )
  assert.equal(existingCustomersPage.includes('StorefrontOrdersDialog'), true)
  assert.equal(existingCustomersPage.includes('前台客户视角'), true)

  // Ensure /customer-profiles list and detail sheet both expose 订单数 and 前台客户视角 without 前台订单视角
  const profilesPage = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customer-profiles/page.tsx'),
    'utf8'
  )
  const profileSheet = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-detail-sheet.tsx'),
    'utf8'
  )
  assert.equal(profilesPage.includes("t('订单数', 'Orders')"), true)
  assert.equal(profilesPage.includes('StorefrontOrdersDialog'), true)
  assert.equal(profilesPage.includes('前台客户视角'), true)
  assert.equal(profilesPage.includes('前台订单视角'), false)
  assert.equal(profileSheet.includes('StorefrontOrdersDialog'), true)
  assert.equal(profileSheet.includes('profile-detail-storefront-preview-btn'), true)
  assert.equal(profileSheet.includes('前台客户视角'), true)
  assert.equal(profileSheet.includes('前台订单视角'), false)
})

test('customer profiles Storefront Customer View access and linked-account resolution preserve strict IAM gating', () => {
  // Permission matrix matches backend previewPermissions(): customers + at least one order kind
  const superPerms = resolveStorefrontPreviewAccess(
    resolveNavPermissions(makeGrant({ super_admin: true }))
  )
  assert.equal(superPerms.canPreview, true)
  assert.deepEqual(superPerms.authorizedOrderKinds, ['standard', 'custom', 'invoice'])
  assert.equal(superPerms.allowedStudioOrders, true)
  assert.equal(superPerms.allowedChatHistory, true)

  const custAndCustom = resolveStorefrontPreviewAccess(
    resolveNavPermissions(makeGrant({ pages: ['customers', 'custom-orders'] }))
  )
  assert.equal(custAndCustom.canPreview, true)
  assert.deepEqual(custAndCustom.authorizedOrderKinds, ['custom'])
  assert.equal(custAndCustom.allowedStudioOrders, true)

  const customersOnly = resolveStorefrontPreviewAccess(
    resolveNavPermissions(makeGrant({ pages: ['customers'] }))
  )
  assert.equal(customersOnly.canPreview, false)
  assert.deepEqual(customersOnly.authorizedOrderKinds, [])

  const ordersOnly = resolveStorefrontPreviewAccess(
    resolveNavPermissions(makeGrant({ pages: ['orders', 'custom-orders'] }))
  )
  assert.equal(ordersOnly.canPreview, false)

  // Linked storefront account resolution: active only, supports primary or fallback identity, blocks merged/hold/unlinked
  const linkedActive = makeProfileDetail({
    status: 'active',
    primary_medusa_customer_id: 'cus_01',
    order_count: 5,
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(linkedActive), 'cus_01')
  const previewItem = toStorefrontPreviewCustomerItem(linkedActive)
  assert.ok(previewItem)
  assert.equal(previewItem.id, 'cus_01')
  assert.equal(previewItem.order_count, 5)

  const fallbackIdentity = makeProfileDetail({
    status: 'active',
    primary_medusa_customer_id: null,
    identities: [
      makeIdentity({ is_primary: true, medusa_customer_id: null, status: 'active' }),
      makeIdentity({ id: 'CID_22222222222222222222222222222222', is_primary: false, medusa_customer_id: 'cus_alt', status: 'active' }),
    ],
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(fallbackIdentity), 'cus_alt')

  const unlinkedActive = makeProfileDetail({
    status: 'active',
    primary_medusa_customer_id: null,
    identities: [makeIdentity({ medusa_customer_id: null })],
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(unlinkedActive), null)
  assert.equal(toStorefrontPreviewCustomerItem(unlinkedActive), null)

  const mergedProfile = makeProfileDetail({
    status: 'merged',
    primary_medusa_customer_id: 'cus_01',
    merged_into_customer_no: 'CUS9999',
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(mergedProfile), null)
})
