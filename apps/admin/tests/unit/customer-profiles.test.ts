import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { identityStatusLabel } from '../../src/components/customers/identity-status-label.ts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { StaffGrant, StaffSession } from '../../src/lib/admin-types.ts'
import {
  AdminApiError,
  registerTransitionDeniedHandler,
  registerUnauthorizedHandler,
} from '../../src/lib/api-client.ts'
import {
  CONSOLE_BFF_SECRET_HEADER,
  CONSOLE_IAM_SID_COOKIE_NAME,
  STAFF_IAM_SID_COOKIE_NAME,
} from '../../src/lib/bff/config.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  DELETE as adminProxyDelete,
  GET as adminProxyGet,
  PATCH as adminProxyPatch,
  POST as adminProxyPost,
  PUT as adminProxyPut,
} from '../../src/app/api/admin/[...path]/route.ts'
import {
  buildAddIdentityPayload,
  buildCreateProfilePayload,
  buildMergeCustomersPayload,
  buildMergePreviewPayload,
  buildRevokeIdentityPayload,
  buildUpdateProfilePayload,
  canAccessCustomerProfiles,
  createMergeRequestId,
  customerProfilesApi,
  evaluateCustomerMergePrecheck,
  formatCustomerProfileError,
  getCustomerMergeTransitionDeniedMessage,
  getCustomerProfileErrorMessage,
  isCustomerMergeTransitionDenied,
  isCustomerProfileVersionConflict,
  resolveCustomerMergeAccess,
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
    preview_medusa_customer_id: 'cus_01',
    primary_email: 'alice@example.com',
    merged_into_customer_no: null,
    status: 'active',
    display_name: 'Alice Chen',
    phone: '+1 305-555-0101',
    contact_channel: 'whatsapp',
    audit_status: 'ok',
    source: 'website',
    order_count: 2,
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

test('proxy guard strictly allowlists the 6 customer-profiles path shapes and blocks traversal and arbitrary subpaths', () => {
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
    {
      segments: ['customer-profiles', 'merge', 'preview'],
      expectedPath: '/admin/customer-profiles/merge/preview',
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
    ['unified-orders', 'UO_1', 'invalid'],
    ['customer-profiles', '..'],
    ['customer-profiles', '%2e%2e'],
    ['customer-profiles', 'CUS0001', '..'],
    ['customer-profiles', 'CUS0001?evil=1'],
    ['customer-profiles', 'CUS0001#frag'],
    ['customer-profiles', 'identities'],
    ['customer-profiles', 'merge', 'identities'],
    ['customer-profiles', 'merge', 'extra'],
    ['customer-profiles', 'merge', 'preview', 'extra'],
    ['customer-profiles', 'CUS0001', 'delete'],
    ['customer-profiles', 'CUS0001', 'merge'],
    ['customer-profiles', 'CUS0001', 'identities', VALID_CID],
    ['customer-profiles', 'CUS0001', 'identities', 'cid_lowercase_invalid', 'revoke'],
    ['customer-profiles', 'CUS0001', 'identities', 'CID_SHORT', 'revoke'],
    ['customer-profiles', 'CUS0001', 'identities', VALID_CID, 'revoke', 'extra'],
  ]

  for (const segs of blockedCases) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be blocked`)
  }
})

test('proxy method validation strictly enforces GET/POST/PATCH per customer-profiles route and blocks DELETE/PUT', () => {
  const validMethodCases: Array<[string, string]> = [
    ['/admin/customer-profiles', 'GET'],
    ['/admin/customer-profiles', 'POST'],
    ['/admin/customer-profiles/CUS0001', 'GET'],
    ['/admin/customer-profiles/CUS0001', 'PATCH'],
    ['/admin/customer-profiles/CUS0001/identities', 'POST'],
    [`/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`, 'POST'],
    ['/admin/customer-profiles/merge/preview', 'POST'],
    ['/admin/customer-profiles/merge', 'POST'],
  ]

  for (const [adminPath, method] of validMethodCases) {
    const res = validateAdminProxyMethod('customer-profiles', adminPath, method)
    assert.equal(res.ok, true, `Expected ${method} ${adminPath} to be allowed`)
  }

  const invalidMethodCases: Array<[string, string, string]> = [
    ['/admin/customer-profiles', 'PATCH', 'GET, POST'],
    ['/admin/customer-profiles', 'PUT', 'GET, POST'],
    ['/admin/customer-profiles', 'DELETE', 'GET, POST'],
    ['/admin/customer-profiles/CUS0001', 'POST', 'GET, PATCH'],
    ['/admin/customer-profiles/CUS0001', 'PUT', 'GET, PATCH'],
    ['/admin/customer-profiles/CUS0001', 'DELETE', 'GET, PATCH'],
    ['/admin/customer-profiles/CUS0001/identities', 'GET', 'POST'],
    ['/admin/customer-profiles/CUS0001/identities', 'DELETE', 'POST'],
    [`/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`, 'GET', 'POST'],
    [`/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`, 'DELETE', 'POST'],
    ['/admin/customer-profiles/merge/preview', 'GET', 'POST'],
    ['/admin/customer-profiles/merge/preview', 'PATCH', 'POST'],
    ['/admin/customer-profiles/merge', 'GET', 'POST'],
    ['/admin/customer-profiles/merge', 'DELETE', 'POST'],
  ]

  for (const [adminPath, method, expectedAllow] of invalidMethodCases) {
    const res = validateAdminProxyMethod('customer-profiles', adminPath, method)
    assert.equal(res.ok, false, `Expected ${method} ${adminPath} to be rejected`)
    if (!res.ok) {
      assert.equal(res.status, 405)
      assert.equal(res.code, 'METHOD_NOT_ALLOWED')
      assert.equal(res.allow, expectedAllow)
    }
  }
})

test('BFF route handler forwards IAM session + Origin on customer-profiles GET/POST/PATCH and rejects DELETE/PUT with 405', async () => {
  const prevBackendUrl = process.env.MEDUSA_BACKEND_URL
  const prevOrigin = process.env.STAFF_CONSOLE_ORIGIN
  const prevSecret = process.env.STAFF_CONSOLE_BFF_SECRET
  const prevFetch = globalThis.fetch

  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'
  process.env.STAFF_CONSOLE_ORIGIN = 'https://admin.365d4u.com'
  process.env.STAFF_CONSOLE_BFF_SECRET = 'test_bff_secret_item599'

  const captured: Array<{ url: string; method: string; headers: Headers; body?: unknown }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    captured.push({
      url: String(input),
      method: init?.method || 'GET',
      headers,
      body: init?.body,
    })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const cookieHeader = `${CONSOLE_IAM_SID_COOKIE_NAME}=sid_staff_599`

    // GET list
    const getRes = await adminProxyGet(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles?status=active&limit=20', {
        method: 'GET',
        headers: { cookie: cookieHeader },
      }),
      { params: Promise.resolve({ path: ['customer-profiles'] }) }
    )
    assert.equal(getRes.status, 200)
    assert.equal(getRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(captured[0].url, 'http://127.0.0.1:9000/admin/customer-profiles?status=active&limit=20')
    assert.equal(captured[0].headers.get('cookie'), `${STAFF_IAM_SID_COOKIE_NAME}=sid_staff_599`)
    assert.equal(captured[0].headers.get('origin'), 'https://admin.365d4u.com')
    assert.equal(captured[0].headers.get(CONSOLE_BFF_SECRET_HEADER), 'test_bff_secret_item599')
    assert.equal(captured[0].headers.get('authorization'), null)

    // PATCH update profile (same-origin CSRF header required)
    const patchRes = await adminProxyPatch(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles/CUS0001', {
        method: 'PATCH',
        headers: {
          cookie: cookieHeader,
          origin: 'https://admin.365d4u.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ version: 1, display_name: 'Alice' }),
      }),
      { params: Promise.resolve({ path: ['customer-profiles', 'CUS0001'] }) }
    )
    assert.equal(patchRes.status, 200)
    assert.equal(captured[1].method, 'PATCH')
    assert.equal(captured[1].url, 'http://127.0.0.1:9000/admin/customer-profiles/CUS0001')

    // POST merge preview
    const previewRes = await adminProxyPost(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles/merge/preview', {
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          origin: 'https://admin.365d4u.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from_customer_no: 'CUS0002',
          to_customer_no: 'CUS0001',
          from_version: 1,
          to_version: 2,
        }),
      }),
      { params: Promise.resolve({ path: ['customer-profiles', 'merge', 'preview'] }) }
    )
    assert.equal(previewRes.status, 200)
    assert.equal(captured[2].url, 'http://127.0.0.1:9000/admin/customer-profiles/merge/preview')

    // DELETE blocked with 405
    const deleteRes = await adminProxyDelete(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles/CUS0001', {
        method: 'DELETE',
        headers: {
          cookie: cookieHeader,
          origin: 'https://admin.365d4u.com',
        },
      }),
      { params: Promise.resolve({ path: ['customer-profiles', 'CUS0001'] }) }
    )
    assert.equal(deleteRes.status, 405)
    assert.equal(deleteRes.headers.get('allow'), 'GET, PATCH')

    // PUT blocked with 405
    const putRes = await adminProxyPut(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles', {
        method: 'PUT',
        headers: {
          cookie: cookieHeader,
          origin: 'https://admin.365d4u.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ path: ['customer-profiles'] }) }
    )
    assert.equal(putRes.status, 405)
    assert.equal(putRes.headers.get('allow'), 'GET, POST')

    // Cross-origin POST blocked with 403 CSRF
    const csrfRes = await adminProxyPost(
      new Request('https://admin.365d4u.com/api/admin/customer-profiles', {
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          origin: 'https://evil.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ display_name: 'Bad' }),
      }),
      { params: Promise.resolve({ path: ['customer-profiles'] }) }
    )
    assert.equal(csrfRes.status, 403)
  } finally {
    globalThis.fetch = prevFetch
    if (prevBackendUrl === undefined) delete process.env.MEDUSA_BACKEND_URL
    else process.env.MEDUSA_BACKEND_URL = prevBackendUrl
    if (prevOrigin === undefined) delete process.env.STAFF_CONSOLE_ORIGIN
    else process.env.STAFF_CONSOLE_ORIGIN = prevOrigin
    if (prevSecret === undefined) delete process.env.STAFF_CONSOLE_BFF_SECRET
    else process.env.STAFF_CONSOLE_BFF_SECRET = prevSecret
  }
})

test('permission gate allows super_admin or customers page holders and blocks unauthorized sessions', () => {
  assert.equal(canAccessCustomerProfiles(makeGrant({ super_admin: true })), true)
  assert.equal(canAccessCustomerProfiles(makeGrant({ pages: ['customers'] })), true)
  assert.equal(canAccessCustomerProfiles(makeGrant({ pages: ['orders', 'custom-orders'] })), false)
  assert.equal(canAccessCustomerProfiles(makeGrant({ enabled: false, pages: ['customers'] })), false)
  assert.equal(canAccessCustomerProfiles(null), false)

  const pendingSession: StaffSession = {
    authenticated: true,
    pending_access: true,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
    grant: makeGrant({ pages: ['customers'] }),
  }
  assert.equal(canAccessCustomerProfiles(pendingSession), false)

  const activeSession: StaffSession = {
    authenticated: true,
    pending_access: false,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
    grant: makeGrant({ pages: ['customers'] }),
  }
  assert.equal(canAccessCustomerProfiles(activeSession), true)
})

test('create and update profile payload builders strictly validate fields and omit/null semantics', () => {
  // Create requires at least one non-empty field
  assert.throws(() => buildCreateProfilePayload({ display_name: '   ', email: '' }))
  assert.throws(() => buildCreateProfilePayload({ email: 'not-an-email' }))

  const created = buildCreateProfilePayload({
    display_name: '  Alice Chen  ',
    email: '  Alice@Example.com  ',
    phone: '  +1 305-555-0101 ',
    contact_channel: '',
  })
  assert.deepEqual(created, {
    display_name: 'Alice Chen',
    email: 'alice@example.com',
    phone: '+1 305-555-0101',
  })
  assert.equal('contact_channel' in created, false)

  // Update preserves omitted fields, turns empty string into null to clear, and requires version >= 1
  assert.throws(() => buildUpdateProfilePayload({ version: 0, display_name: 'A' }))
  assert.throws(() => buildUpdateProfilePayload({ version: 2 }))

  const updated = buildUpdateProfilePayload({
    version: 3,
    display_name: '  Alice Lin ',
    phone: '   ',
  })
  assert.deepEqual(updated, {
    version: 3,
    display_name: 'Alice Lin',
    phone: null,
  })
  assert.equal('contact_channel' in updated, false)
})

test('identity add/revoke and merge preview/confirm payload builders enforce Stage 1 contract fields', () => {
  assert.deepEqual(
    buildAddIdentityPayload({ email: '  Bob@Example.COM ', version: 2, is_primary: true }),
    { email: 'bob@example.com', version: 2, is_primary: true }
  )
  assert.deepEqual(
    buildAddIdentityPayload({ email: 'sub@example.com', version: 2 }),
    { email: 'sub@example.com', version: 2 }
  )
  assert.throws(() => buildAddIdentityPayload({ email: 'bad-email', version: 2 }))
  assert.throws(() => buildAddIdentityPayload({ email: 'a@b.com', version: 0 }))

  assert.deepEqual(buildRevokeIdentityPayload(4), { version: 4 })
  assert.throws(() => buildRevokeIdentityPayload(-1))

  const previewPayload = buildMergePreviewPayload({
    from_customer_no: ' cus0002 ',
    to_customer_no: 'cus0001',
    from_version: 2,
    to_version: 5,
  })
  assert.deepEqual(previewPayload, {
    from_customer_no: 'CUS0002',
    to_customer_no: 'CUS0001',
    from_version: 2,
    to_version: 5,
  })
  assert.throws(() =>
    buildMergePreviewPayload({
      from_customer_no: 'CUS0001',
      to_customer_no: 'cus0001',
      from_version: 1,
      to_version: 1,
    })
  )

  const reqId = createMergeRequestId()
  const mergePayload = buildMergeCustomersPayload({
    request_id: reqId,
    from_customer_no: 'cus0002',
    to_customer_no: 'cus0001',
    from_version: 2,
    to_version: 5,
    reason: '  Same VIP customer using two emails  ',
    evidence_ref: '  TICKET-992  ',
  })
  assert.deepEqual(mergePayload, {
    request_id: reqId,
    from_customer_no: 'CUS0002',
    to_customer_no: 'CUS0001',
    from_version: 2,
    to_version: 5,
    reason: 'Same VIP customer using two emails',
    evidence_ref: 'TICKET-992',
  })

  assert.throws(() =>
    buildMergeCustomersPayload({
      request_id: reqId,
      from_customer_no: 'CUS0002',
      to_customer_no: 'CUS0001',
      from_version: 2,
      to_version: 5,
      reason: '   ',
    })
  )
})

test('resolveStableMergeRequestId reuses UUID on identical retry and issues fresh UUID when any param changes', () => {
  let seq = 0
  const fakeUuid = () => {
    seq += 1
    return `11111111-2222-4333-8444-55555555550${seq}`
  }

  const base = {
    from_customer_no: 'CUS0002',
    to_customer_no: 'CUS0001',
    from_version: 1,
    to_version: 3,
    reason: 'Duplicate profile',
    evidence_ref: 'ZD-100',
  }

  const first = resolveStableMergeRequestId(null, base, fakeUuid)
  const retry = resolveStableMergeRequestId(first, { ...base, reason: '  Duplicate profile  ' }, fakeUuid)
  assert.equal(retry.request_id, first.request_id)

  const changedVersion = resolveStableMergeRequestId(first, { ...base, to_version: 4 }, fakeUuid)
  assert.notEqual(changedVersion.request_id, first.request_id)

  const changedReason = resolveStableMergeRequestId(
    changedVersion,
    { ...base, to_version: 4, reason: 'Updated reason' },
    fakeUuid
  )
  assert.notEqual(changedReason.request_id, changedVersion.request_id)
})

test('evaluateCustomerMergePrecheck blocks CRM conflict, self-merge, non-active profiles, and flags warnings', () => {
  const target = makeProfileDetail({ customer_no: 'CUS0001', crm_id: 'CRM-1001' })
  const sourceConflict = makeProfileDetail({ customer_no: 'CUS0002', crm_id: 'CRM-9999' })

  const crmBlocked = evaluateCustomerMergePrecheck(sourceConflict, target, 'zh-CN')
  assert.equal(crmBlocked.canSubmit, false)
  assert.equal(crmBlocked.blockingCode, 'CRM_ID_CONFLICT')

  const selfBlocked = evaluateCustomerMergePrecheck(target, target, 'zh-CN')
  assert.equal(selfBlocked.canSubmit, false)
  assert.equal(selfBlocked.blockingCode, 'SELF_MERGE')

  const mergedSource = makeProfileDetail({ customer_no: 'CUS0003', status: 'merged', crm_id: null })
  const mergedBlocked = evaluateCustomerMergePrecheck(mergedSource, target, 'zh-CN')
  assert.equal(mergedBlocked.canSubmit, false)
  assert.equal(mergedBlocked.blockingCode, 'ALREADY_MERGED')

  const holdSource = makeProfileDetail({ customer_no: 'CUS0004', status: 'hold', crm_id: null })
  const holdBlocked = evaluateCustomerMergePrecheck(holdSource, target, 'zh-CN')
  assert.equal(holdBlocked.canSubmit, false)
  assert.equal(holdBlocked.blockingCode, 'CUSTOMER_NOT_ACTIVE')

  // Valid merge: target has no CRM, source has CRM + 1 active + 1 revoked identity
  const targetNoCrm = makeProfileDetail({ customer_no: 'CUS0010', crm_id: null })
  const sourceWithCrm = makeProfileDetail({
    customer_no: 'CUS0011',
    crm_id: 'CRM-5555',
    identities: [
      makeIdentity({
        id: 'CID_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        customer_no: 'CUS0011',
        email_normalized: 'second@example.com',
        status: 'active',
      }),
      makeIdentity({
        id: 'CID_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        customer_no: 'CUS0011',
        email_normalized: 'revoked@example.com',
        status: 'revoked',
        is_primary: false,
      }),
    ],
  })
  const ok = evaluateCustomerMergePrecheck(sourceWithCrm, targetNoCrm, 'zh-CN')
  assert.equal(ok.canSubmit, true)
  assert.equal(ok.resultingCrmId, 'CRM-5555')
  assert.equal(ok.movableIdentities.length, 1)
  assert.equal(ok.unmovedIdentities.length, 1)
  assert.equal(ok.warnings.length, 2)
})

test('customerProfilesApi calls exact Stage 1 BFF routes for list, detail, create, update, bind, revoke, previewMerge, and merge', async () => {
  const prevFetch = globalThis.fetch
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = []

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method || 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ url: String(input), method, body })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    await customerProfilesApi.list({ q: 'alice', status: 'active', limit: 20, offset: 0 })
    await customerProfilesApi.getDetail('CUS0001')
    await customerProfilesApi.create({ display_name: 'Alice', email: 'Alice@Example.com' })
    await customerProfilesApi.update('CUS0001', { version: 2, phone: '+1-555-0100', contact_channel: '' })
    await customerProfilesApi.addIdentity('CUS0001', { email: 'sub@example.com', version: 3, is_primary: true })
    await customerProfilesApi.revokeIdentity('CUS0001', VALID_CID, 4)
    await customerProfilesApi.previewMerge({
      from_customer_no: 'CUS0002',
      to_customer_no: 'CUS0001',
      from_version: 1,
      to_version: 5,
    })
    await customerProfilesApi.merge({
      request_id: '11111111-2222-4333-8444-555555555555',
      from_customer_no: 'CUS0002',
      to_customer_no: 'CUS0001',
      from_version: 1,
      to_version: 5,
      reason: 'Confirmed duplicate',
      evidence_ref: 'TK-1',
    })

    assert.equal(calls.length, 8)
    assert.deepEqual(
      calls.map(c => `${c.method} ${c.url}`),
      [
        'GET /api/admin/customer-profiles?q=alice&status=active&limit=20&offset=0',
        'GET /api/admin/customer-profiles/CUS0001',
        'POST /api/admin/customer-profiles',
        'PATCH /api/admin/customer-profiles/CUS0001',
        'POST /api/admin/customer-profiles/CUS0001/identities',
        `POST /api/admin/customer-profiles/CUS0001/identities/${VALID_CID}/revoke`,
        'POST /api/admin/customer-profiles/merge/preview',
        'POST /api/admin/customer-profiles/merge',
      ]
    )
    assert.deepEqual(calls[2].body, { display_name: 'Alice', email: 'alice@example.com' })
    assert.deepEqual(calls[3].body, { version: 2, phone: '+1-555-0100', contact_channel: null })
    assert.deepEqual(calls[4].body, { email: 'sub@example.com', version: 3, is_primary: true })
    assert.deepEqual(calls[5].body, { version: 4 })
    assert.deepEqual(calls[6].body, {
      from_customer_no: 'CUS0002',
      to_customer_no: 'CUS0001',
      from_version: 1,
      to_version: 5,
    })
    assert.deepEqual(calls[7].body, {
      request_id: '11111111-2222-4333-8444-555555555555',
      from_customer_no: 'CUS0002',
      to_customer_no: 'CUS0001',
      from_version: 1,
      to_version: 5,
      reason: 'Confirmed duplicate',
      evidence_ref: 'TK-1',
    })
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('error localization, version conflict detection, and de-engineered bilingual translators work cleanly', () => {
  const vErr = new AdminApiError(409, 'Conflict', 'CUSTOMER_VERSION_CONFLICT')
  assert.equal(isCustomerProfileVersionConflict(vErr), true)
  assert.match(formatCustomerProfileError(vErr, 'zh-CN'), /刷新/)

  for (const code of [
    'INVALID_CUSTOMER_REQUEST',
    'IAM_LOGIN_REQUIRED',
    'CUSTOMER_ACCESS_DENIED',
    'CUSTOMER_NOT_FOUND',
    'CUSTOMER_MASTER_UNAVAILABLE',
    'CUSTOMER_VERSION_CONFLICT',
    'CUSTOMER_NOT_ACTIVE',
    'CUSTOMER_IDENTITY_CONFLICT',
    'IDENTITY_ALREADY_REVOKED',
    'CUSTOMER_SELF_MERGE',
    'CRM_ID_CONFLICT',
    'MERGE_REQUEST_CONFLICT',
  ]) {
    const zh = getCustomerProfileErrorMessage(code, 'zh-CN')
    const en = getCustomerProfileErrorMessage(code, 'en')
    assert.ok(zh.length > 0 && en.length > 0, `Missing message for ${code}`)
    assert.equal(zh.includes('客户主档'), false, `${code} must not contain jargon 客户主档`)
  }

  assert.equal(translateCustomerProfileStatus('active', 'zh-CN'), '活跃')
  assert.equal(translateCustomerProfileStatus('hold', 'zh-CN'), '待核')
  assert.equal(translateCustomerProfileStatus('merged', 'zh-CN'), '已合并')
  assert.equal(translateCustomerIdentityStatus('revoked', 'zh-CN'), '已撤销')
  assert.equal(translateCustomerIdentityStatus('conflict', 'en'), 'Conflict')

  // De-engineered source labels (no 官网建档)
  assert.equal(translateCustomerProfileSource('website', 'zh-CN'), '官网')
  assert.equal(translateCustomerProfileSource('legacy_flow_migration', 'zh-CN'), '历史导入')
  assert.equal(translateCustomerProfileSource('admin_manual', 'zh-CN'), '手动创建')
})

test('Storefront Customer View access and linked-account resolution preserve strict IAM gating', () => {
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

  const linkedActive = makeProfileDetail({
    status: 'active',
    preview_medusa_customer_id: 'cus_preview_1',
    primary_medusa_customer_id: 'cus_01',
    order_count: 5,
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(linkedActive), 'cus_preview_1')
  const previewItem = toStorefrontPreviewCustomerItem(linkedActive)
  assert.ok(previewItem)
  assert.equal(previewItem.id, 'cus_preview_1')
  assert.equal(previewItem.order_count, 5)

  const fallbackIdentity = makeProfileDetail({
    status: 'active',
    preview_medusa_customer_id: null,
    primary_medusa_customer_id: null,
    identities: [
      makeIdentity({ is_primary: true, medusa_customer_id: null, status: 'active' }),
      makeIdentity({
        id: 'CID_22222222222222222222222222222222',
        is_primary: false,
        medusa_customer_id: 'cus_alt',
        status: 'active',
      }),
    ],
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(fallbackIdentity), 'cus_alt')

  const unlinkedActive = makeProfileDetail({
    status: 'active',
    preview_medusa_customer_id: null,
    primary_medusa_customer_id: null,
    identities: [makeIdentity({ medusa_customer_id: null })],
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(unlinkedActive), null)
  assert.equal(toStorefrontPreviewCustomerItem(unlinkedActive), null)

  const mergedProfile = makeProfileDetail({
    status: 'merged',
    preview_medusa_customer_id: null,
    primary_medusa_customer_id: 'cus_01',
    merged_into_customer_no: 'CUS9999',
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(mergedProfile), null)
})

test('UI static guardrails: zero backdrop-blur, unified orders links, zero engineering jargon, and full slice wiring', () => {
  const uiFiles = [
    'app/(console)/customer-profiles/page.tsx',
    'components/customers/customer-profile-create-dialog.tsx',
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

  assert.equal(existsSync(path.join(ADMIN_SRC, 'app/(console)/unified-orders')), true)

  // De-engineered minimalist copy check across customer-profiles UI files
  for (const rel of uiFiles.slice(0, 4)) {
    const src = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    assert.equal(
      /客户主档|官网建档|数据表|HttpOnly|\bRedis\b|\bJWT\b|\bBFF\b|\bPostgreSQL\b|\bMedusa\b|前台订单视角/i.test(
        src
      ),
      false,
      `${rel} must not contain forbidden engineering jargon or legacy labels`
    )
  }

  // Page & component feature wiring checks
  const profilesPage = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customer-profiles/page.tsx'),
    'utf8'
  )
  const detailSheet = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-detail-sheet.tsx'),
    'utf8'
  )
  const mergeDialog = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-merge-dialog.tsx'),
    'utf8'
  )

  // Concise title "客户" + create customer + clickable order_count + conditional Storefront View
  assert.equal(profilesPage.includes("t('客户', 'Customers')"), true)
  assert.equal(profilesPage.includes("t('新建客户', 'New Customer')"), true)
  assert.equal(profilesPage.includes("t('订单数', 'Orders')"), true)
  assert.equal(profilesPage.includes('CustomerProfileCreateDialog'), true)
  assert.equal(profilesPage.includes('StorefrontOrdersDialog'), true)
  assert.equal(profilesPage.includes('前台客户视角'), true)
  assert.equal(profilesPage.includes('max-w-[260px] truncate'), true)
  assert.equal(profilesPage.includes('title={p.display_name}'), true)
  assert.equal(profilesPage.includes('href={buildCustomerOrdersHref(p.customer_no)}'), true)
  assert.equal(profilesPage.includes('permissions.canAccessUnifiedOrders'), true)

  // Detail sheet has inline edit, multi-email bind/revoke, merge trigger, independent order stats, version-keyed preview
  assert.equal(detailSheet.includes('customerProfilesApi.update'), true)
  assert.equal(detailSheet.includes('customerProfilesApi.addIdentity'), true)
  assert.equal(detailSheet.includes('customerProfilesApi.revokeIdentity'), true)
  assert.equal(detailSheet.includes('profile-detail-storefront-preview-btn'), true)
  assert.equal(detailSheet.includes('order-stats-flow'), true)
  assert.equal(detailSheet.includes('order-stats-native'), true)
  assert.equal(detailSheet.includes('href={buildCustomerOrdersHref(profile.customer_no)}'), true)
  assert.equal(detailSheet.includes('permissions.canAccessUnifiedOrders'), true)

  // Merge dialog calls server-side previewMerge and shows affected_accounts_count + moved_identities_count
  assert.equal(mergeDialog.includes('.previewMerge('), true)
  assert.equal(mergeDialog.includes('affected_accounts_count'), true)
  assert.equal(mergeDialog.includes('moved_identities_count'), true)
  assert.equal(mergeDialog.includes('resolveStableMergeRequestId'), true)

  // Existing /customers page remains intact
  const existingCustomersPage = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customers/page.tsx'),
    'utf8'
  )
  assert.equal(existingCustomersPage.includes('StorefrontOrdersDialog'), true)
  assert.equal(existingCustomersPage.includes('前台客户视角'), true)
})

test('Item 659 Stage 2: resolveCustomerMergeAccess enforces fail-closed transition gating across on/off, default/loading/error, and both merge directions', () => {
  const customersGrant = makeGrant({ pages: ['customers'] })
  const customersPermissions = resolveNavPermissions(customersGrant)
  const makeSession = (
    transition_capabilities?: StaffSession['transition_capabilities'],
    overrides: Partial<StaffSession> = {}
  ): StaffSession => ({
    authenticated: true,
    pending_access: false,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
    grant: customersGrant,
    ...(transition_capabilities !== undefined ? { transition_capabilities } : {}),
    ...overrides,
  })

  // 1. Switch OFF (including when payment switch is ON) -> both directions closed
  const offState = resolveCustomerMergeAccess({
    session: makeSession({
      order_progress_payment_enabled: true,
      custom_order_admin_mutations_enabled: false,
    }),
    permissions: customersPermissions,
    transitionCapabilities: {
      order_progress_payment_enabled: true,
      custom_order_admin_mutations_enabled: false,
    },
    loading: false,
    pendingAccess: false,
    error: null,
    profileStatus: 'active',
  })
  assert.deepEqual(offState, {
    canMerge: false,
    canAbsorbOther: false,
    canMergeIntoOther: false,
    mutationsEnabled: false,
  })

  // 2. Switch ON (strictly boolean true, independent of payment switch) -> both directions open
  const onState = resolveCustomerMergeAccess({
    session: makeSession({
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: true,
    }),
    permissions: customersPermissions,
    transitionCapabilities: {
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: true,
    },
    loading: false,
    pendingAccess: false,
    error: null,
    profileStatus: 'active',
  })
  assert.deepEqual(onState, {
    canMerge: true,
    canAbsorbOther: true,
    canMergeIntoOther: true,
    mutationsEnabled: true,
  })

  // 3. Default / missing / loading / pending / error / malformed values -> fail closed
  const failClosedCases = [
    null,
    undefined,
    {
      session: makeSession(undefined),
      permissions: customersPermissions,
      profileStatus: 'active',
    },
    {
      session: makeSession({
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      }),
      permissions: customersPermissions,
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      loading: true,
      profileStatus: 'active',
    },
    {
      session: makeSession({
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      }),
      permissions: customersPermissions,
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      pendingAccess: true,
      profileStatus: 'active',
    },
    {
      session: makeSession({
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      }),
      permissions: customersPermissions,
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      error: 'Network error',
      profileStatus: 'active',
    },
    {
      session: makeSession(undefined),
      permissions: customersPermissions,
      transitionCapabilities: { custom_order_admin_mutations_enabled: 'true' },
      profileStatus: 'active',
    },
    {
      session: makeSession(undefined),
      permissions: customersPermissions,
      transitionCapabilities: { custom_order_admin_mutations_enabled: 1 },
      profileStatus: 'active',
    },
    {
      session: makeSession(undefined),
      permissions: customersPermissions,
      transitionCapabilities: null,
      profileStatus: 'active',
    },
    // Preserves existing staff permission and profile status checks even when switch is ON
    {
      session: makeSession(
        {
          order_progress_payment_enabled: false,
          custom_order_admin_mutations_enabled: true,
        },
        { grant: makeGrant({ pages: ['orders'] }) }
      ),
      permissions: resolveNavPermissions(makeGrant({ pages: ['orders'] })),
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      profileStatus: 'active',
    },
    {
      session: makeSession({
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      }),
      permissions: customersPermissions,
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      profileStatus: 'merged',
    },
    {
      session: makeSession({
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      }),
      permissions: customersPermissions,
      transitionCapabilities: {
        order_progress_payment_enabled: false,
        custom_order_admin_mutations_enabled: true,
      },
      profileStatus: 'hold',
    },
  ]

  for (const tc of failClosedCases) {
    const res = resolveCustomerMergeAccess(tc)
    assert.equal(res.canMerge, false)
    assert.equal(res.canAbsorbOther, false)
    assert.equal(res.canMergeIntoOther, false)
  }
})

test('Item 659 Stage 2: 403 TRANSITION_MANAGED_BY_FLOW on customer merge shows gentle Chinese message and preserves staff session', async () => {
  const err403 = new AdminApiError(403, 'raw backend error', 'TRANSITION_MANAGED_BY_FLOW')
  assert.equal(isCustomerMergeTransitionDenied(err403), true)
  assert.equal(
    isCustomerMergeTransitionDenied(new AdminApiError(403, 'raw', 'CUSTOMER_ACCESS_DENIED')),
    false
  )
  assert.equal(
    isCustomerMergeTransitionDenied(new AdminApiError(409, 'raw', 'TRANSITION_MANAGED_BY_FLOW')),
    false
  )

  const zhMsg = formatCustomerProfileError(err403, 'zh-CN')
  const enMsg = formatCustomerProfileError(err403, 'en')
  assert.equal(zhMsg, getCustomerMergeTransitionDeniedMessage('zh-CN'))
  assert.ok(zhMsg.includes('手工合并客户'))
  assert.ok(zhMsg.includes('合并记录查看不受影响'))
  assert.doesNotMatch(zhMsg, /\b(?:Flow|BFF|R2|Medusa|API)\b|客户主档|403/i)
  assert.ok(enMsg.includes('Manual customer merges'))
  assert.doesNotMatch(enMsg, /\b(?:Flow|BFF|R2|Medusa|API)\b|403/i)

  // End-to-end client call returning 403 TRANSITION_MANAGED_BY_FLOW must preserve session (no 401 handler)
  const prevFetch = globalThis.fetch
  let unauthorizedCalls = 0
  const deniedCodes: string[] = []
  registerUnauthorizedHandler(() => {
    unauthorizedCalls += 1
  })
  registerTransitionDeniedHandler(code => {
    deniedCodes.push(code)
  })

  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 'TRANSITION_MANAGED_BY_FLOW',
          message: 'Blocked during transition',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch

    await assert.rejects(
      () =>
        customerProfilesApi.merge({
          request_id: '11111111-2222-4333-8444-555555555555',
          from_customer_no: 'CUS0002',
          to_customer_no: 'CUS0001',
          from_version: 1,
          to_version: 2,
          reason: 'Duplicate profile',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AdminApiError)
        assert.equal(err.status, 403)
        assert.equal(err.code, 'TRANSITION_MANAGED_BY_FLOW')
        assert.equal(isCustomerMergeTransitionDenied(err), true)
        assert.ok(formatCustomerProfileError(err, 'zh-CN').includes('手工合并客户'))
        return true
      }
    )

    assert.equal(unauthorizedCalls, 0, '403 TRANSITION_MANAGED_BY_FLOW must never log out staff')
    assert.deepEqual(deniedCodes, ['TRANSITION_MANAGED_BY_FLOW'])
  } finally {
    globalThis.fetch = prevFetch
    registerUnauthorizedHandler(null)
    registerTransitionDeniedHandler(null)
  }
})

test('Item 659 Stage 2: unrelated customer features (secondary emails, conflict revoke, storefront preview, merge history) stay intact when merge is locked', async () => {
  const lockedSession: StaffSession = {
    authenticated: true,
    pending_access: false,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
    grant: makeGrant({ pages: ['customers', 'orders', 'custom-orders'] }),
    transition_capabilities: {
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: false,
    },
  }
  const perms = resolveNavPermissions(lockedSession.grant)

  // Merge is locked
  assert.equal(
    resolveCustomerMergeAccess({
      session: lockedSession,
      permissions: perms,
      transitionCapabilities: lockedSession.transition_capabilities,
      profileStatus: 'active',
    }).canMerge,
    false
  )

  // Customer access & storefront preview stay fully open
  assert.equal(canAccessCustomerProfiles(lockedSession), true)
  const previewAccess = resolveStorefrontPreviewAccess(perms)
  assert.equal(previewAccess.canPreview, true)
  const conflictIdentity = makeIdentity({
    id: 'CID_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
    email_normalized: 'conflict@example.com',
    is_primary: false,
    status: 'conflict',
    medusa_customer_id: null,
  })
  const profileWithHistoryAndConflict = makeProfileDetail({
    status: 'active',
    identities: [makeIdentity(), conflictIdentity],
    merge_logs: [
      {
        id: 'MGL_1',
        request_id: '11111111-2222-4333-8444-555555555555',
        from_customer_no: 'CUS0009',
        to_customer_no: 'CUS0001',
        reason: 'Historical merge record',
        evidence_ref: 'TK-9',
        actor_id: 'staff_1',
        moved_identities_count: 1,
        created_at: '2026-12-10T10:00:00.000Z',
      },
    ],
  })
  assert.equal(resolveCustomerProfilePreviewCustomerId(profileWithHistoryAndConflict), 'cus_01')
  assert.ok(toStorefrontPreviewCustomerItem(profileWithHistoryAndConflict))

  // Secondary email bind + conflict identity revoke + profile query/detail continue to work
  const prevFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method || 'GET'} ${String(input)}`)
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    await customerProfilesApi.list({ q: 'alice' })
    await customerProfilesApi.getDetail('CUS0001')
    await customerProfilesApi.addIdentity('CUS0001', {
      email: 'secondary@example.com',
      version: 3,
      is_primary: false,
    })
    await customerProfilesApi.revokeIdentity('CUS0001', conflictIdentity.id, 4)

    assert.deepEqual(calls, [
      'GET /api/admin/customer-profiles?q=alice',
      'GET /api/admin/customer-profiles/CUS0001',
      'POST /api/admin/customer-profiles/CUS0001/identities',
      `POST /api/admin/customer-profiles/CUS0001/identities/${conflictIdentity.id}/revoke`,
    ])
  } finally {
    globalThis.fetch = prevFetch
  }

  // UI wiring verification for detail sheet & merge dialog
  const detailSheet = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-detail-sheet.tsx'),
    'utf8'
  )
  const mergeDialog = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/customer-profile-merge-dialog.tsx'),
    'utf8'
  )

  // Detail sheet uses transitionCapabilities + resolveCustomerMergeAccess to gate both merge buttons and dialog
  assert.equal(detailSheet.includes('transitionCapabilities'), true)
  assert.equal(detailSheet.includes('resolveCustomerMergeAccess'), true)
  assert.equal(detailSheet.includes('{canMergeCustomers ? ('), true)
  assert.equal(detailSheet.includes('mergeAccess.canAbsorbOther'), true)
  assert.equal(detailSheet.includes('mergeAccess.canMergeIntoOther'), true)
  assert.equal(detailSheet.includes('{profile && canMergeCustomers ? ('), true)
  assert.equal(detailSheet.includes('data-testid="merge-transition-denied-notice"'), true)
  // Historical merge logs, secondary email bind/revoke (incl. conflict), and storefront preview remain independent
  assert.equal(detailSheet.includes('data-testid="merge-logs-section"'), true)
  assert.equal(detailSheet.includes('identity.status !== \'revoked\''), true)
  assert.equal(detailSheet.includes('data-testid="add-identity-form"'), true)
  assert.equal(detailSheet.includes('data-testid="profile-detail-storefront-preview-btn"'), true)

  // Merge dialog blocks submission & hides itself if switch disables while dialog is open
  assert.equal(mergeDialog.includes('useStaffSession'), true)
  assert.equal(mergeDialog.includes('resolveCustomerMergeAccess'), true)
  assert.equal(mergeDialog.includes('if (!canMergeCustomers)'), true)
  assert.equal(mergeDialog.includes('if (!canMergeCustomers) return null'), true)
  assert.equal(mergeDialog.includes('isCustomerMergeTransitionDenied'), true)
})

test('conflict badges render each peer as a switch to that profile, with a compact fallback', () => {
  const selected: string[] = []
  const select = (no: string) => selected.push(no)
  const row = makeIdentity({ status: 'conflict', conflict_peer_customer_nos: ['CUS009138', 'CUS014099'] })
  const nodes = identityStatusLabel(row, 'zh-CN', select)
  assert.ok(Array.isArray(nodes))
  assert.match(renderToStaticMarkup(nodes), /^与 <button.*CUS009138.*CUS014099.* 冲突$/)
  for (const node of nodes) {
    if (typeof node !== 'string') node.props.onClick()
  }
  assert.deepEqual(selected, row.conflict_peer_customer_nos)
  assert.equal(identityStatusLabel({ ...row, conflict_peer_customer_nos: [] }, 'zh-CN', select), '冲突')
  assert.equal(identityStatusLabel({ ...row, status: 'active' }, 'zh-CN', select), '正常')
})
