import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { MedusaError } from '@medusajs/framework/utils'
import { Migration20261223054600 as AuditMigration } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { effective, hasAdminAccess, type Directory, type Person } from '../src/modules/staff-iam/access'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { allowsStaffRequest, STAFF_PAGES } from '../src/lib/staff-access'
import { staffAudit } from '../src/lib/staff-audit'
import { catalogAccess, payCliEnabled, payPermissions, requireCliStaffAuth } from '../src/lib/catalog-cli/auth'
import { payRoute, type PayCliRouteDeps } from '../src/lib/catalog-cli/pay'
import {
  getCliPayInvoiceRow,
  listCliPayInvoices,
  shareableCliPaymentUrl,
  toPayCliDetail,
} from '../src/lib/catalog-cli/pay-query'
import { enqueueInvoiceEmail } from '../src/lib/invoice-email'
import { invoicePayPath } from '../src/lib/invoices'
import { flowTransitionCapabilities } from '../src/lib/flow-transition-guards'
import { database, sha256 } from '../src/modules/payment-shared/security'
import middlewaresConfig from '../src/api/middlewares'
import type { CliStaffUser, StaffAuditLog, StaffPermission } from '../src/shared/contracts'

const TOKEN_HEX = 'a'.repeat(64)
const STOREFRONT = 'https://testmedusa.365d4u.com'
const UUID_1 = '123e4567-e89b-42d3-a456-426614174000'
const UUID_2 = '223e4567-e89b-42d3-a456-426614174001'

function makeDirectory(roles: Directory['roles'] = []): Directory {
  return {
    revision: 'rev-1',
    sync: {
      upstreamProvider: 'feishu',
      upstreamAppId: 'app-1',
      directoryFresh: true,
      departmentAccessEnabled: true,
      snapshotAt: new Date().toISOString(),
      lastSyncedAt: new Date().toISOString(),
      lastTrustedAt: new Date().toISOString(),
      nextSyncAt: null,
      manualSyncAfter: null,
      consecutiveFailures: 0,
      lastError: null,
      maxAgeSeconds: 2700,
    },
    departments: new Map(),
    people: new Map(),
    roles,
  }
}

function makePerson(permissions: StaffPermission[], isSuperAdmin = false): Person {
  return {
    openId: 'ou_pay_user',
    name: 'Pay Staff',
    avatarUrl: null,
    departmentIds: [],
    ancestorDepartmentIds: [],
    membershipsKnown: true,
    status: 'active',
    userId: 'user_pay_1',
    lastLoginAt: new Date().toISOString(),
    permissionVersion: 1,
    directGrant: { isSuperAdmin, permissions },
  }
}

async function createAuditDb() {
  const pg = new PGlite()
  const migration = new AuditMigration(null!, null!)
  await migration.up()
  for (const sql of migration.getQueries()) {
    await pg.query(String(sql))
  }
  return pg
}

function createFakeReq(
  actor: CliStaffUser | null,
  options: {
    method: string
    url: string
    body?: unknown
    query?: Record<string, unknown>
    params?: Record<string, string>
    headers?: Record<string, string>
    scope?: any
  },
) {
  const headers: Record<string, string | undefined> = {
    'x-d4u-cli-version': '0.15.0',
    'user-agent': 'd4u-cli/0.15.0',
    ...Object.fromEntries(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
  }
  const req: any = {
    method: options.method,
    originalUrl: options.url,
    body: options.body,
    query: options.query ?? {},
    params: options.params ?? {},
    scope: options.scope ?? { resolve: () => ({ warn() {} }) },
    get(key: string) {
      return headers[key.toLowerCase()]
    },
  }
  return { req, actor }
}

const IAM_ENV = {
  STAFF_IAM_ENABLED: 'true',
  STAFF_IAM_UPSTREAM_APP_ID: 'app',
  IAM_ISSUER: 'https://iam.test/auth',
  IAM_CLIENT_ID: 'ops',
  IAM_CLIENT_SECRET: 'fixture-secret',
  IAM_SCOPES: 'openid profile',
  IAM_RESOURCE: 'https://backend.test/resource',
  IAM_INTERNAL_RESOURCE: 'https://iam.test/internal',
  IAM_REDIRECT_URI: 'https://backend.test/auth/staff/iam/callback',
  COOKIE_SECRET: 'fixture-cookie',
  DATABASE_URL: 'postgres://pay-cli-auth-fixture',
}

async function attachActor(req: any, actor: CliStaffUser | null, _t: any) {
  if (!actor) return
  const prevEnv = { ...process.env }
  Object.assign(process.env, IAM_ENV)
  const cfg = iamConfig(process.env)
  const sid = randomToken()
  const bearer = cliBearer(cfg, sid)
  const origGet = req.get.bind(req)
  req.get = (key: string) => (key.toLowerCase() === 'authorization' ? 'Bearer ' + bearer : origGet(key))

  const pool = database(IAM_ENV.DATABASE_URL)
  const origQuery = pool.query.bind(pool)
  ;(pool as any).query = async (sql: string) => {
    if (sql.includes('d4u_staff_iam_session')) {
      return {
        rows: [
          {
            id: 'sess_1',
            session_token_hash: sha256(sid),
            issuer: cfg.issuer,
            subject: actor.open_id,
            iam_session_id: 'iam_sess_1',
            client_id: cfg.clientId,
            user_id: actor.user_id,
            access_token_enc: seal(cfg.key, 'session:sess_1', actor.user_id),
            scopes_json: [],
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            revoked_at: null,
            idle_at: null,
            upstream_subject: actor.open_id,
            display_name: actor.name,
            email: null,
            avatar_url: null,
            permission_version: 1,
            session_permission_version: 1,
            user_email: 'staff@365d4u.com',
            tombstone: false,
          },
        ],
      }
    }
    if (sql.includes('d4u_staff_directory_state')) {
      return {
        rows: [
          {
            state: { directory_fresh: true, last_trusted_at: new Date().toISOString(), revision: 'rev-1' },
            people: [
              {
                open_id: actor.open_id,
                name: actor.name,
                listed: true,
                departed: false,
                memberships_known: true,
                departments: [],
                avatar_url: null,
                display_name: actor.name,
                login_avatar: null,
                user_id: actor.user_id,
                last_login_at: new Date().toISOString(),
                permission_version: 1,
                permissions: actor.permissions,
                is_super_admin: actor.is_super_admin,
              },
            ],
            departments: [],
            roles: [],
          },
        ],
      }
    }
    return { rows: [] }
  }
  try {
    const res = createFakeRes()
    let passed = false
    await requireCliStaffAuth(req, res as any, () => {
      passed = true
    })
    assert.equal(passed, true, `Expected requireCliStaffAuth to attach actor (got ${res.statusCode}: ${JSON.stringify(res.body)})`)
  } finally {
    ;(pool as any).query = origQuery
    for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k]
    Object.assign(process.env, prevEnv)
  }
}

function createFakeRes() {
  const res: any = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as any,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v
    },
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: any) {
      this.body = payload
      this.emit('finish')
      return this
    },
  })
  return res
}

function makeBillRow(overrides: Record<string, any> = {}) {
  return {
    source: 'medusa_invoice',
    origin: 'manual',
    number: '123456',
    ref: '123456',
    bill_key: 'medusa_invoice:123456',
    medusa_id: 'order_inv_123456',
    created_at: '2026-12-28T10:00:00.000Z',
    paid_at: null,
    basis: 'unpaid',
    gross: 100,
    captured: 0,
    refunded: 0,
    status: 'unpaid',
    risk: 'clear',
    issues: [],
    gateway: null,
    tx: null,
    paypal: null,
    info: {
      billing: null,
      shipping: null,
      payer: null,
      order_status: 'pending',
      no_ocean_limit: false,
      authorized: false,
      active: false,
      unified_active: false,
    },
    payload: {
      order_id: 'order_inv_123456',
      display_id: 123456,
      token: TOKEN_HEX,
      amount: 100,
      currency_code: 'usd',
      created_by: 'user_pay_1',
      target_order_id: null,
      email: 'alice@example.com',
      invoice_email_recipient: 'alice@example.com',
      note: 'Custom pendant deposit',
      customer_note: 'Custom pendant deposit',
      contact_version: 2,
      items: [{ title: 'Custom Pendant', quantity: 1, unit_price: 100 }],
    },
    native_items: [{ title: 'Custom Pendant', quantity: 1, unit_price: 100 }],
    ...overrides,
  }
}

test('IAM: pay-cli-* permissions expand read prerequisites, block web console access, enforce D4U_CLI_PAY_ENABLED and super_admin forbidden zones', async t => {
  // 1. STAFF_PAGES entries have empty paths/api
  for (const id of ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage']) {
    const entry = STAFF_PAGES.find(p => p.id === id)
    assert.ok(entry, `Expected ${id} in STAFF_PAGES`)
    assert.deepEqual(entry.paths, [])
    assert.deepEqual(entry.api, [])
  }

  // 2. effective() implications: create -> read, manage -> read, create & manage mutually independent
  const dir = makeDirectory()
  const readOnly = effective(dir, makePerson(['pay-cli-read']))
  assert.deepEqual(readOnly.permissions, ['pay-cli-read'])
  assert.equal(hasAdminAccess(readOnly), false)

  const createOnly = effective(dir, makePerson(['pay-cli-create']))
  assert.deepEqual(createOnly.permissions, ['pay-cli-read', 'pay-cli-create'])
  assert.equal(createOnly.permissions.includes('pay-cli-manage'), false)
  assert.equal(hasAdminAccess(createOnly), false)

  const manageOnly = effective(dir, makePerson(['pay-cli-manage']))
  assert.deepEqual(manageOnly.permissions, ['pay-cli-read', 'pay-cli-manage'])
  assert.equal(manageOnly.permissions.includes('pay-cli-create'), false)
  assert.equal(hasAdminAccess(manageOnly), false)

  const allThree = effective(dir, makePerson(['pay-cli-read', 'pay-cli-create', 'pay-cli-manage']))
  assert.equal(hasAdminAccess(allThree), false)

  // Web staff-access allowsStaffRequest denies /admin/invoices and /admin/payment-bills for pay-cli-only
  const payGrant = {
    enabled: false,
    super_admin: false,
    pages: ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'],
    create_invoices: false,
    manage_payment_limit: false,
  }
  assert.equal(allowsStaffRequest(payGrant, 'GET', '/admin/invoices'), false)
  assert.equal(allowsStaffRequest({ ...payGrant, enabled: true }, 'GET', '/admin/invoices'), false)
  assert.equal(allowsStaffRequest({ ...payGrant, enabled: true }, 'POST', '/admin/invoices'), false)
  assert.equal(allowsStaffRequest({ ...payGrant, enabled: true }, 'GET', '/admin/payment-bills'), false)

  // 3. payPermissions exact method + path matching
  assert.deepEqual(payPermissions('POST /admin/catalog-cli/pay/invoices'), ['pay-cli-create'])
  assert.deepEqual(payPermissions('GET /admin/catalog-cli/pay/invoices'), ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'])
  assert.deepEqual(payPermissions('GET /admin/catalog-cli/pay/invoices/123'), ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'])
  assert.deepEqual(payPermissions('GET /admin/catalog-cli/pay/invoices/123/link'), ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'])
  assert.deepEqual(payPermissions('POST /admin/catalog-cli/pay/invoices/123/link', { short: false }), ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'])
  assert.deepEqual(payPermissions('POST /admin/catalog-cli/pay/invoices/123/link', { short: true }), ['pay-cli-create'])
  assert.deepEqual(payPermissions('POST /admin/catalog-cli/pay/invoices/123/resend'), ['pay-cli-manage'])
  assert.deepEqual(payPermissions('POST /admin/catalog-cli/pay/invoices/123/void'), ['pay-cli-manage'])

  // Forbidden actions are undefined (default-deny even for super_admin)
  for (const forbidden of [
    'POST /admin/catalog-cli/pay/invoices/123/refund',
    'POST /admin/catalog-cli/pay/invoices/123/mark-paid',
    'POST /admin/catalog-cli/pay/invoices/123/payment-policy',
    'POST /admin/catalog-cli/pay/invoices/123/capture',
    'POST /admin/catalog-cli/pay/invoices/123/webhook-simulate',
    'DELETE /admin/catalog-cli/pay/invoices/123',
    'POST /admin/catalog-cli/pay/cards',
    'GET /admin/catalog-cli/pay/invoices/123/void',
  ]) {
    assert.equal(payPermissions(forbidden), undefined, `Expected default-deny for ${forbidden}`)
  }

  // 4. catalogAccess enforces super_admin forbidden zones + kill switch D4U_CLI_PAY_ENABLED='false'
  const superActor: CliStaffUser = {
    user_id: 'user_super',
    name: 'Boss',
    open_id: 'ou_super',
    department_names: [],
    is_super_admin: true,
    permissions: ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'],
    cli_domains: ['catalog'],
  }
  const { req: refundReq } = createFakeReq(superActor, {
    method: 'POST',
    url: '/admin/catalog-cli/pay/invoices/123/refund',
  })
  await attachActor(refundReq, superActor, t)
  const refundRes = createFakeRes()
  let nextCalled = false
  catalogAccess(refundReq, refundRes, () => {
    nextCalled = true
  })
  assert.equal(nextCalled, false)
  assert.equal(refundRes.statusCode, 403)
  assert.equal(refundRes.body.ok, false)
  assert.equal(refundRes.body.code, 'FORBIDDEN_ACTION')

  // D4U_CLI_PAY_ENABLED='false' kills all /admin/catalog-cli/pay/* immediately
  const prev = process.env.D4U_CLI_PAY_ENABLED
  process.env.D4U_CLI_PAY_ENABLED = 'false'
  t.after(() => {
    if (prev === undefined) delete process.env.D4U_CLI_PAY_ENABLED
    else process.env.D4U_CLI_PAY_ENABLED = prev
  })
  assert.equal(payCliEnabled(), false)
  const { req: disabledReq } = createFakeReq(superActor, {
    method: 'GET',
    url: '/admin/catalog-cli/pay/invoices',
  })
  await attachActor(disabledReq, superActor, t)
  const disabledRes = createFakeRes()
  catalogAccess(disabledReq, disabledRes, () => {
    nextCalled = true
  })
  assert.equal(nextCalled, false)
  assert.equal(disabledRes.statusCode, 503)
  assert.equal(disabledRes.body.code, 'PAY_CLI_DISABLED')
})

test('staff-audit.ts allowlists pay commands, route literals, and pay field keys without leaking values', t => {
  const rows: StaffAuditLog[] = []
  t.mock.method(auditQueue, 'add', (row: StaffAuditLog) => rows.push(row))
  const secretEmail = 'vip-customer@secret.test'
  const secretNote = 'DO-NOT-LOG-NOTE'

  for (const [cmd, method, path] of [
    ['pay create', 'POST', '/admin/catalog-cli/pay/invoices'],
    ['pay list', 'GET', '/admin/catalog-cli/pay/invoices'],
    ['pay get', 'GET', '/admin/catalog-cli/pay/invoices/INV-123456'],
    ['pay link', 'POST', '/admin/catalog-cli/pay/invoices/INV-123456/link'],
    ['pay resend', 'POST', '/admin/catalog-cli/pay/invoices/INV-123456/resend'],
    ['pay void', 'POST', '/admin/catalog-cli/pay/invoices/INV-123456/void'],
    ['pay update-contact', 'POST', '/admin/catalog-cli/pay/invoices/INV-123456/contact'],
  ] as const) {
    const req: any = {
      method,
      originalUrl: path + '?email=' + encodeURIComponent(secretEmail),
      query: { email: secretEmail, status: 'unpaid' },
      body: { email: secretEmail, note: secretNote, short: true, confirmed: true, contact_version: 2 },
      get: (k: string) =>
        ({ 'x-d4u-cli-version': '0.15.0', 'x-d4u-cli-command': cmd, 'user-agent': 'd4u-cli/0.15.0' }[k.toLowerCase()]),
    }
    const res = createFakeRes()
    staffAudit(req, res, () => {
      res.statusCode = 403
      res.emit('finish')
    })
    const row = rows.at(-1)!
    assert.equal(row.cli_command, cmd)
    assert.equal(row.resource_type, 'pay')
    assert.doesNotMatch(row.route_template, /INV-123456/)
    assert.ok(row.safe_summary_json.body_keys.includes('email'))
    assert.ok(row.safe_summary_json.body_keys.includes('note'))
    assert.ok(row.safe_summary_json.body_keys.includes('short'))
    assert.ok(row.safe_summary_json.body_keys.includes('confirmed'))
    assert.ok(row.safe_summary_json.body_keys.includes('contact_version'))
    assert.ok(row.safe_summary_json.query_keys.includes('email'))
  }
  assert.doesNotMatch(JSON.stringify(rows), /vip-customer@secret\.test|DO-NOT-LOG-NOTE/)
})

test('create route: amount 100->10000 cents, multi-line sum, 2000.00 vs 2000.01 confirm gate, dry-run, mail states, Flow transition pass-through, forbidden fields, idempotency replay & 409 conflict', async t => {
  const prevEnv = { ...process.env }
  process.env.STOREFRONT_URL = STOREFRONT
  process.env.BUSINESS_ENVIRONMENT = 'test'
  delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
  delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
  process.env.INVOICE_EMAIL_ENABLED = 'true'
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k]
    Object.assign(process.env, prevEnv)
  })

  // Confirm Flow transition guard is read-only by default, yet plain manual invoice creation succeeds!
  assert.equal(flowTransitionCapabilities().custom_order_admin_mutations_enabled, false)

  const auditDb = await createAuditDb()
  t.after(() => auditDb.close())

  const actor: CliStaffUser = {
    user_id: 'user_pay_1',
    name: 'Alice',
    open_id: 'ou_alice',
    department_names: [],
    is_super_admin: false,
    permissions: ['pay-cli-read', 'pay-cli-create'],
    cli_domains: [],
  }

  let createCalls = 0
  let capturedInputs: any[] = []
  let activeRow = makeBillRow({ gross: 100, payload: { ...makeBillRow().payload, amount: 100 } })

  const deps: PayCliRouteDeps = {
    auditDb,
    createInvoice: async (_scope, input, actorId, requestId, options) => {
      createCalls++
      capturedInputs.push({ input, actorId, requestId })
      if (requestId === UUID_1 && createCalls === 2) {
        // Different params with same key -> conflict
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'This request ID was already used for a different invoice.')
      }
      if (options?.onRecordTx) {
        await options.onRecordTx(auditDb as any, { orderId: 'order_inv_123456', displayId: '123456', replayed: false })
      }
      if (input.email && process.env.INVOICE_EMAIL_ENABLED === 'true' && options?.onEmailTx) {
        await options.onEmailTx(auditDb as any, { orderId: 'order_inv_123456', displayId: '123456' })
        options.onEmailResult?.({ queued: true })
      } else {
        options?.onEmailResult?.({ queued: false })
      }
      return {
        id: 'order_inv_123456',
        display_id: 123456,
        payment_url: STOREFRONT + '/payit/123456/wc_order_legacyshouldnotleak',
      }
    },
    getInvoiceRow: async () => activeRow,
  }

  const handler = payRoute('create', deps)

  // 1. dry_run: multi-line total 80*1 + 10*2 = 10000 cents, no createInvoice call, mail=pending_confirm
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'x-d4u-cli-command': 'pay create' },
      body: {
        items: [
          { title: 'Pendant', unit_price: '80.00', quantity: 1 },
          { title: 'Engraving', unit_price: '10', quantity: 2 },
        ],
        email: 'buyer@example.com',
        note: 'Sensitive customer note',
        dry_run: true,
      },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(createCalls, 0)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.data.dry_run, true)
    assert.equal(res.body.data.gross_cents, 10000)
    assert.equal(res.body.data.amount, '100.00')
    assert.equal(res.body.data.mail, 'pending_confirm')
    assert.equal(res.body.data.payment_url, null)
    assert.equal(res.body.data.confirm_required, false)
  }

  // 2. Reject forbidden fields (target_order_id, no_ocean_limit, metadata, provider, unknown)
  for (const extra of [
    { target_order_id: 'ord_123' },
    { no_ocean_limit: true },
    { request_ocean_limit_exemption: true },
    { metadata: { hack: 1 } },
    { provider: 'pp_paypal_paypal' },
    { unknown_field: 'x' },
  ]) {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_1 },
      body: { items: [{ title: 'Ring', unit_price: '100', quantity: 1 }], ...extra },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.ok, false)
    assert.equal(createCalls, 0)
  }

  // 3. Threshold boundary: USD 2000.01 without confirmed:true -> 409 CONFIRM_REQUIRED
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_1 },
      body: { items: [{ title: 'High Value', unit_price: '2000.01', quantity: 1 }] },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.code, 'CONFIRM_REQUIRED')
    assert.equal(res.body.gross_cents, 200001)
    assert.equal(res.body.amount, '2000.01')
    assert.equal(createCalls, 0)
  }

  // 4. Threshold boundary: USD 2000.00 without confirmed -> succeeds (201), returns /pay/inv_... NEVER /payit/...
  {
    activeRow = makeBillRow({ gross: 2000, payload: { ...makeBillRow().payload, amount: 2000, email: '' } })
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_1, 'x-d4u-cli-command': 'pay create' },
      body: { items: [{ title: 'Exact Threshold', unit_price: '2000', quantity: 1 }] },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.idempotency_key, UUID_1)
    assert.equal(res.body.data.bill_no, 'INV-123456')
    assert.equal(res.body.data.gross_cents, 200000)
    assert.equal(res.body.data.mail, 'not_requested')
    assert.equal(res.body.data.payment_url, STOREFRONT + invoicePayPath({ display_id: 123456, token: TOKEN_HEX }))
    assert.doesNotMatch(res.body.data.payment_url, /\/payit\//)
    assert.equal(capturedInputs[0].input.items[0].unit_price, '2000.00')
  }

  // 5. Same key with different payload -> 409 IDEMPOTENCY_CONFLICT
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_1 },
      body: { items: [{ title: 'Different Item', unit_price: '100', quantity: 1 }] },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.code, 'IDEMPOTENCY_CONFLICT')
  }

  // 6. Email disabled -> mail: 'disabled'; Email enabled -> mail: 'queued'
  {
    process.env.INVOICE_EMAIL_ENABLED = 'false'
    activeRow = makeBillRow({ gross: 100 })
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_2 },
      body: { items: [{ title: 'Ring', unit_price: '100', quantity: 1 }], email: 'alice@example.com' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await handler(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.data.mail, 'disabled')

    process.env.INVOICE_EMAIL_ENABLED = 'true'
    const { req: req2 } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': randomUUID() },
      body: { items: [{ title: 'Ring', unit_price: '100', quantity: 1 }], email: 'alice@example.com' },
    })
    await attachActor(req2, actor, t)
    const res2 = createFakeRes()
    await handler(req2, res2)
    assert.equal(res2.statusCode, 201)
    assert.equal(res2.body.data.mail, 'queued')
  }

  // Verify zero PII or payment URL tokens leaked into d4u_staff_audit_log
  const audits = await auditDb.query('SELECT * FROM public.d4u_staff_audit_log')
  assert.ok(audits.rows.length >= 6)
  assert.doesNotMatch(JSON.stringify(audits.rows), /buyer@example\.com|alice@example\.com|Sensitive customer note|\/pay\/inv_|\/payit\//)
})

test('short link verification, revoked/expired degradation without rollback, and link --short fallback preserving payment_url', async t => {
  const prevUrl = process.env.STOREFRONT_URL
  process.env.STOREFRONT_URL = STOREFRONT
  t.after(() => {
    if (prevUrl === undefined) delete process.env.STOREFRONT_URL
    else process.env.STOREFRONT_URL = prevUrl
  })

  const auditDb = await createAuditDb()
  t.after(() => auditDb.close())

  const actor: CliStaffUser = {
    user_id: 'user_pay_1',
    name: 'Alice',
    open_id: 'ou_alice',
    department_names: [],
    is_super_admin: false,
    permissions: ['pay-cli-read', 'pay-cli-create'],
    cli_domains: [],
  }
  const row = makeBillRow()
  const expectedLongUrl = STOREFRONT + invoicePayPath({ display_id: 123456, token: TOKEN_HEX })

  // 1. Create with short:true when short link is revoked -> 201 + short_url: null + warnings: ['SHORT_UNAVAILABLE'] (no rollback!)
  const createHandler = payRoute('create', {
    auditDb,
    createInvoice: async (_scope, _input, _actor, _reqId, opts) => {
      await opts?.onRecordTx?.(auditDb as any, { orderId: 'order_inv_123456', displayId: '123456', replayed: false })
      return { id: 'order_inv_123456', display_id: 123456 }
    },
    getInvoiceRow: async () => row,
    shortLink: {
      auditDb,
      createShortLink: async (payload: any) => {
        assert.equal(payload.namespace, 'pay')
        assert.equal(payload.entity_type, 'invoice')
        assert.equal(payload.entity_ref, 'INV-123456')
        assert.equal(payload.target_url, expectedLongUrl)
        return {
          id: 'sl_1',
          namespace: 'pay',
          code: 'abc123',
          title: 'INV-123456',
          short_url: 'https://s.example/pay/abc123',
          target_url: expectedLongUrl,
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
        }
      },
      listShortLinks: async () => ({
        count: 1,
        limit: 20,
        offset: 0,
        links: [
          {
            id: 'sl_1',
            namespace: 'pay',
            code: 'abc123',
            title: 'INV-123456',
            short_url: 'https://s.example/pay/abc123',
            target_url: expectedLongUrl,
            expires_at: new Date(Date.now() + 86400_000).toISOString(),
            status: 'revoked',
            created_by: 'user_pay_1',
            created_at: new Date().toISOString(),
            revoked_at: new Date().toISOString(),
            entity_type: 'invoice',
            entity_ref: 'INV-123456',
            click_count: 0,
            bot_click_count: 0,
            last_clicked_at: null,
          },
        ],
      }),
    },
  })
  const { req: cReq } = createFakeReq(actor, {
    method: 'POST',
    url: '/admin/catalog-cli/pay/invoices',
    headers: { 'idempotency-key': UUID_1 },
    body: { items: [{ title: 'Ring', unit_price: '100.00', quantity: 1 }], short: true },
  })
  await attachActor(cReq, actor, t)
  const cRes = createFakeRes()
  await createHandler(cReq, cRes)
  assert.equal(cRes.statusCode, 201)
  assert.equal(cRes.body.data.bill_no, 'INV-123456')
  assert.equal(cRes.body.data.payment_url, expectedLongUrl)
  assert.equal(cRes.body.data.short_url, null)
  assert.deepEqual(cRes.body.warnings, ['SHORT_UNAVAILABLE'])

  // 2. POST /link with short:true when expired -> 409 SHORT_LINK_INACTIVE while preserving usable payment_url!
  const linkExpiredHandler = payRoute('link', {
    auditDb,
    getInvoiceRow: async () => row,
    shortLink: {
      auditDb,
      createShortLink: async () => ({
        id: 'sl_2',
        namespace: 'pay',
        code: 'exp123',
        title: 'INV-123456',
        short_url: 'https://s.example/pay/exp123',
        target_url: expectedLongUrl,
        expires_at: new Date(Date.now() - 1000).toISOString(),
      }),
      listShortLinks: async () => ({
        count: 1,
        limit: 20,
        offset: 0,
        links: [
          {
            id: 'sl_2',
            namespace: 'pay',
            code: 'exp123',
            title: 'INV-123456',
            short_url: 'https://s.example/pay/exp123',
            target_url: expectedLongUrl,
            expires_at: new Date(Date.now() - 1000).toISOString(),
            status: 'active',
            created_by: 'user_pay_1',
            created_at: new Date().toISOString(),
            revoked_at: null,
            entity_type: 'invoice',
            entity_ref: 'INV-123456',
            click_count: 0,
            bot_click_count: 0,
            last_clicked_at: null,
          },
        ],
      }),
    },
  })
  const { req: lReq } = createFakeReq(actor, {
    method: 'POST',
    url: '/admin/catalog-cli/pay/invoices/INV-123456/link',
    params: { number: 'INV-123456' },
    body: { short: true },
  })
  await attachActor(lReq, actor, t)
  const lRes = createFakeRes()
  await linkExpiredHandler(lReq, lRes)
  assert.equal(lRes.statusCode, 409)
  assert.equal(lRes.body.code, 'SHORT_LINK_INACTIVE')
  assert.equal(lRes.body.payment_url, expectedLongUrl)

  // 3. POST /link with short:true when create times out -> recovers active link by entity_ref lookup
  const linkRecoverHandler = payRoute('link', {
    auditDb,
    getInvoiceRow: async () => row,
    shortLink: {
      auditDb,
      createShortLink: async () => {
        throw new Error('timeout')
      },
      listShortLinks: async (q: any) => {
        assert.equal(q.q, 'INV-123456')
        return {
          count: 1,
          limit: 20,
          offset: 0,
          links: [
            {
              id: 'sl_3',
              namespace: 'pay',
              code: 'ok9999',
              title: 'INV-123456',
              short_url: 'https://s.example/pay/ok9999',
              target_url: expectedLongUrl,
              expires_at: new Date(Date.now() + 86400_000).toISOString(),
              status: 'active',
              created_by: 'user_pay_1',
              created_at: new Date().toISOString(),
              revoked_at: null,
              entity_type: 'invoice',
              entity_ref: 'INV-123456',
              click_count: 0,
              bot_click_count: 0,
              last_clicked_at: null,
            },
          ],
        }
      },
    },
  })
  const { req: rReq } = createFakeReq(actor, {
    method: 'POST',
    url: '/admin/catalog-cli/pay/invoices/123456/link',
    params: { number: '123456' },
    body: { short: true },
  })
  await attachActor(rReq, actor, t)
  const rRes = createFakeRes()
  await linkRecoverHandler(rReq, rRes)
  assert.equal(rRes.statusCode, 200)
  assert.equal(rRes.body.data.short_url, 'https://s.example/pay/ok9999')
  assert.equal(rRes.body.data.payment_url, expectedLongUrl)
})

test('unified_active blocks link sharing & mutations; invoiceStaffWrite 409 conflicts, resend key/version binding, void confirm & uncertain handling, and fail-closed audit', async t => {
  const prevUrl = process.env.STOREFRONT_URL
  process.env.STOREFRONT_URL = STOREFRONT
  t.after(() => {
    if (prevUrl === undefined) delete process.env.STOREFRONT_URL
    else process.env.STOREFRONT_URL = prevUrl
  })

  const auditDb = await createAuditDb()
  t.after(() => auditDb.close())
  await auditDb.query(`CREATE TABLE d4u_content_record (
    id text PRIMARY KEY, key text NOT NULL, payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
  )`)
  await auditDb.query('CREATE UNIQUE INDEX idx_content_key ON d4u_content_record (key) WHERE deleted_at IS NULL')

  const actor: CliStaffUser = {
    user_id: 'user_pay_1',
    name: 'Alice',
    open_id: 'ou_alice',
    department_names: [],
    is_super_admin: false,
    permissions: ['pay-cli-read', 'pay-cli-manage'],
    cli_domains: [],
  }

  // 1. unified_active blocks payment_url in get and returns 409 in link
  const unifiedActiveRow = makeBillRow({
    info: { ...makeBillRow().info, unified_active: true },
  })
  assert.equal(shareableCliPaymentUrl(unifiedActiveRow), null)
  assert.equal(toPayCliDetail(unifiedActiveRow).payment_url, null)
  assert.equal(toPayCliDetail(unifiedActiveRow).unified_active, true)

  const linkUnifiedHandler = payRoute('link', {
    auditDb,
    getInvoiceRow: async () => unifiedActiveRow,
  })
  const { req: luReq } = createFakeReq(actor, {
    method: 'GET',
    url: '/admin/catalog-cli/pay/invoices/123456/link',
    params: { number: '123456' },
  })
  await attachActor(luReq, actor, t)
  const luRes = createFakeRes()
  await linkUnifiedHandler(luReq, luRes)
  assert.equal(luRes.statusCode, 409)
  assert.equal(luRes.body.code, 'INVOICE_NOT_PAYABLE')

  // 2. Resend rejects body email override, checks idempotency binding & contact_version conflict
  const baseRow = makeBillRow()
  const resendHandler = payRoute('resend', {
    auditDb,
    getInvoiceRow: async () => baseRow,
    invoiceAction: async (_scope, number, actorId, action, reqId, hooks) => {
      assert.equal(action, 'resend')
      const record = { ...baseRow.payload, display_id: Number(number) }
      await hooks?.assertRecord?.(record)
      const resendHash = sha256(actorId + ':' + reqId)
      await hooks?.onResendBeforeTx?.(auditDb as any, record, resendHash)
      await hooks?.onResendAfterTx?.(auditDb as any, record, resendHash)
      return { invoice: { contact_version: record.contact_version }, queued: true } as any
    },
  })

  // Reject temporary email override
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/resend',
      params: { number: '123456' },
      headers: { 'idempotency-key': UUID_1 },
      body: { email: 'other@example.com' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await resendHandler(req, res)
    assert.equal(res.statusCode, 400)
  }

  // First resend succeeds (202)
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/resend',
      params: { number: '123456' },
      headers: { 'idempotency-key': UUID_1 },
      body: {},
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await resendHandler(req, res)
    assert.equal(res.statusCode, 202)
    assert.equal(res.body.data.queued, true)
    assert.equal(res.body.data.contact_version, 2)
  }

  // Same key after contact_version changed -> 409 CONTACT_VERSION_CONFLICT
  {
    baseRow.payload.contact_version = 3
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/resend',
      params: { number: '123456' },
      headers: { 'idempotency-key': UUID_1 },
      body: {},
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await resendHandler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.code, 'CONTACT_VERSION_CONFLICT')
  }

  // Same key on different invoice number -> 409 IDEMPOTENCY_CONFLICT
  {
    baseRow.payload.contact_version = 2
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/999999/resend',
      params: { number: '999999' },
      headers: { 'idempotency-key': UUID_1 },
      body: {},
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await resendHandler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.code, 'IDEMPOTENCY_CONFLICT')
  }

  // 3. invoiceStaffWrite CONFLICT mapping (INVOICE_ON_HOLD / INVOICE_PAID) + void confirm gate + uncertain handling
  const voidConflictHandler = payRoute('void', {
    auditDb,
    getInvoiceRow: async () => baseRow,
    invoiceAction: async () => {
      throw new MedusaError(MedusaError.Types.CONFLICT, 'Resolve the existing payment before changing this invoice.', 'INVOICE_ON_HOLD')
    },
  })

  // Missing confirmed:true -> 409 CONFIRM_REQUIRED
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/void',
      params: { number: '123456' },
      body: {},
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await voidConflictHandler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.code, 'CONFIRM_REQUIRED')
    assert.equal(res.body.bill_no, 'INV-123456')
  }

  // Confirmed:true hitting invoiceStaffWrite INVOICE_ON_HOLD -> 409 INVOICE_ON_HOLD
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/void',
      params: { number: '123456' },
      body: { confirmed: true },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await voidConflictHandler(req, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.code, 'INVOICE_ON_HOLD')
  }

  // Void uncertain -> 502 VOID_UNCERTAIN
  const voidUncertainHandler = payRoute('void', {
    auditDb,
    getInvoiceRow: async () => baseRow,
    invoiceAction: async (_scope, _num, _actor, _action, _reqId, hooks) => {
      await hooks?.onVoidClaimTx?.(auditDb as any, baseRow.payload, 'ocn_1')
      await hooks?.onVoidUncertainTx?.(auditDb as any, baseRow.payload, 'ocn_1', new Error('workflow crash'))
      throw new Error('workflow crash')
    },
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/void',
      params: { number: '123456' },
      body: { confirmed: true },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await voidUncertainHandler(req, res)
    assert.equal(res.statusCode, 502)
    assert.equal(res.body.code, 'VOID_UNCERTAIN')
    assert.equal(res.body.retryable, false)
  }

  // 4. Audit failure fail-closed: NEVER reveals payment_url and NEVER runs createInvoice!
  const brokenAuditDb = {
    query: async () => {
      throw new Error('audit db down')
    },
  }
  const failClosedLink = payRoute('link', {
    auditDb: brokenAuditDb,
    getInvoiceRow: async () => baseRow,
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'GET',
      url: '/admin/catalog-cli/pay/invoices/123456/link',
      params: { number: '123456' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await failClosedLink(req, res)
    assert.equal(res.statusCode, 503)
    assert.equal(res.body.code, 'AUDIT_UNAVAILABLE')
    assert.equal(res.body.payment_url, undefined)
  }

  let sideEffect = false
  const failClosedCreate = payRoute('create', {
    auditDb: brokenAuditDb,
    createInvoice: async () => {
      sideEffect = true
      return { display_id: 123456 }
    },
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_2 },
      body: { items: [{ title: 'Ring', unit_price: '50', quantity: 1 }] },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await failClosedCreate(req, res)
    assert.equal(res.statusCode, 503)
    assert.equal(res.body.code, 'AUDIT_UNAVAILABLE')
    assert.equal(sideEffect, false)
  }
})

test('Graphile Worker transactional email + audit commit and atomic rollback on audit failure', async t => {
  const prevEnv = { ...process.env }
  process.env.INVOICE_EMAIL_ENABLED = 'true'
  process.env.INVOICE_EMAIL_DELIVERY_ENGINE = 'graphile_worker'
  process.env.BUSINESS_ENVIRONMENT = 'test'
  process.env.STOREFRONT_URL = STOREFRONT
  process.env.DATABASE_URL = 'postgres://graphile-pay-cli-fixture'
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k]
    Object.assign(process.env, prevEnv)
  })

  const pg = await createAuditDb()
  t.after(() => pg.close())
  await pg.query(`CREATE TABLE d4u_content_record (
    id text PRIMARY KEY, key text NOT NULL, payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
  )`)
  await pg.query('CREATE UNIQUE INDEX idx_cr_key ON d4u_content_record (key) WHERE deleted_at IS NULL')
  await pg.query(`CREATE SCHEMA graphile_worker`)
  await pg.query(`CREATE TABLE graphile_worker.jobs (
    id serial PRIMARY KEY, task_identifier text, payload json, key text, queue_name text,
    priority int, max_attempts int, attempts int DEFAULT 0, locked_at timestamptz, run_at timestamptz
  )`)
  await pg.query(`CREATE FUNCTION graphile_worker.add_job(
    identifier text, payload json, job_key text, job_key_mode text, priority int,
    queue_name text, max_attempts int, run_at timestamptz
  ) RETURNS graphile_worker.jobs AS $$
    INSERT INTO graphile_worker.jobs(task_identifier, payload, key, queue_name, priority, max_attempts, run_at)
    VALUES (identifier, payload, job_key, queue_name, priority, max_attempts, run_at)
    RETURNING *;
  $$ LANGUAGE sql`)

  const pool = database(process.env.DATABASE_URL!)
  t.mock.method(pool, 'query', (sql: string, params?: any[]) => pg.query(sql, params))
  t.mock.method(pool, 'connect', async () => ({
    query: (sql: string, params?: any[]) => pg.query(sql, params),
    release() {},
  }))

  const record = {
    order_id: 'order_gw_1',
    display_id: 200123,
    token: TOKEN_HEX,
    amount: 100,
    currency_code: 'usd',
    contact_version: 0,
    invoice_email_enabled: true,
    invoice_email_recipient: 'client@example.com',
  }
  const invoice = {
    display_id: 200123,
    amount: 100,
    email: 'client@example.com',
    customer_note: 'Deposit',
    payment_url: STOREFRONT + invoicePayPath(record),
    items: [{ title: 'Ring', quantity: 1 }],
  }

  // 1. Atomic rollback: when onTx audit write throws, BOTH d4u_content_record AND graphile_worker.jobs roll back!
  await assert.rejects(
    enqueueInvoiceEmail(record, invoice, 'key_rollback', {
      onTx: async () => {
        throw new Error('simulated audit write failure')
      },
    }),
    /simulated audit write failure/,
  )
  assert.equal((await pg.query<{ c: number }>("SELECT count(*)::int AS c FROM d4u_content_record WHERE key LIKE 'invoice-mail:%'")).rows[0].c, 0)
  assert.equal((await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM graphile_worker.jobs')).rows[0].c, 0)
  assert.equal((await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM public.d4u_staff_audit_log')).rows[0].c, 0)

  // 2. Atomic commit: envelopes + graphile_worker.jobs + d4u_staff_audit_log all commit in one transaction!
  const queued = await enqueueInvoiceEmail(record, invoice, 'key_commit', {
    onTx: async tx => {
      await tx.query(
        `INSERT INTO public.d4u_staff_audit_log
          SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log, $1::jsonb)`,
        [
          JSON.stringify({
            id: randomUUID(),
            occurred_at: new Date().toISOString(),
            request_id: randomUUID(),
            actor_type: 'cli_staff',
            actor_id: 'user_pay_1',
            actor_open_id: 'ou_alice',
            actor_name: 'Alice',
            source_channel: 'cli',
            cli_version: '0.15.0',
            cli_command: 'pay resend',
            http_method: 'POST',
            route_template: '/admin/catalog-cli/pay/invoices/:id/resend',
            action: 'POST /admin/catalog-cli/pay/invoices/:id/resend#committed',
            resource_type: 'pay',
            resource_id: 'INV-200123',
            status_code: 202,
            outcome: 'success',
            duration_ms: 5,
            safe_summary_json: { body_keys: [], query_keys: [], pay_phase: 'committed', mail_status: 'queued' },
            ip_hash: null,
            user_agent: 'd4u-cli/0.15.0',
          }),
        ],
      )
    },
  })
  assert.equal(queued, true)
  assert.equal((await pg.query<{ c: number }>("SELECT count(*)::int AS c FROM d4u_content_record WHERE key LIKE 'invoice-mail:%'")).rows[0].c, 2)
  assert.equal((await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM graphile_worker.jobs')).rows[0].c, 2)
  assert.equal((await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM public.d4u_staff_audit_log')).rows[0].c, 1)
})

test('SQL restricted projection filters by created_by, manual origin, no target_order_id before pagination, and projects unified_active from d4u_payment_intent', async t => {
  const prevEnv = { ...process.env }
  process.env.BUSINESS_ENVIRONMENT = 'test'
  process.env.STOREFRONT_URL = STOREFRONT
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k]
    Object.assign(process.env, prevEnv)
  })

  const pg = new PGlite()
  t.after(() => pg.close())
  await pg.exec(`
    CREATE TABLE d4u_content_record (
      id text PRIMARY KEY, key text NOT NULL, payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE order_address (
      id text PRIMARY KEY, first_name text, last_name text, phone text, email text, deleted_at timestamptz
    );
    CREATE TABLE "order" (
      id text PRIMARY KEY, display_id int NOT NULL, status text NOT NULL DEFAULT 'pending',
      email text, customer_id text, currency_code text NOT NULL DEFAULT 'usd',
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb, version int NOT NULL DEFAULT 1,
      billing_address_id text, shipping_address_id text, is_draft_order boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE order_line_item (
      id text PRIMARY KEY, title text NOT NULL, unit_price numeric, deleted_at timestamptz
    );
    CREATE TABLE order_item (
      id text PRIMARY KEY, order_id text NOT NULL, item_id text NOT NULL, version int NOT NULL DEFAULT 1,
      quantity int NOT NULL DEFAULT 1, unit_price numeric, created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE payment_collection (
      id text PRIMARY KEY, amount numeric NOT NULL, currency_code text NOT NULL DEFAULT 'usd',
      authorized_amount numeric DEFAULT 0, captured_amount numeric DEFAULT 0, refunded_amount numeric DEFAULT 0,
      deleted_at timestamptz
    );
    CREATE TABLE order_payment_collection (
      order_id text NOT NULL, payment_collection_id text NOT NULL, deleted_at timestamptz
    );
    CREATE TABLE payment_session (
      id text PRIMARY KEY, payment_collection_id text NOT NULL, provider_id text NOT NULL,
      status text NOT NULL, data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE payment (
      id text PRIMARY KEY, payment_collection_id text NOT NULL, payment_session_id text,
      provider_id text NOT NULL, amount numeric NOT NULL, currency_code text NOT NULL DEFAULT 'usd',
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      captured_at timestamptz, canceled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE d4u_custom_order (
      id text PRIMARY KEY, medusa_order_id text, deleted_at timestamptz
    );
    CREATE TABLE d4u_invoice_audit (
      id bigserial PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(),
      invoice_number text, source text, provenance text, operation text,
      before_value jsonb, after_value jsonb
    );
    CREATE TABLE capture (
      id text PRIMARY KEY, payment_id text NOT NULL, amount numeric NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz
    );
    CREATE TABLE refund (
      id text PRIMARY KEY, payment_id text NOT NULL, amount numeric NOT NULL,
      status text NOT NULL DEFAULT 'succeeded', deleted_at timestamptz
    );
    CREATE TABLE d4u_payment_gateway_evidence (
      business_env text NOT NULL, target_type text NOT NULL, target_ref text NOT NULL,
      session_id text, allocation_status text NOT NULL, psp_transaction_id text
    );
    CREATE TABLE d4u_payment_refund_guard (
      business_env text NOT NULL, session_id text NOT NULL, psp_refund_id text
    );
    CREATE TABLE d4u_payment_contact (
      business_env text NOT NULL, session_id text NOT NULL, target_type text NOT NULL,
      target_id text NOT NULL, provider_id text NOT NULL, collection_id text NOT NULL,
      payment_version text NOT NULL, contact_json jsonb NOT NULL
    );
    CREATE TABLE d4u_notification_review (
      business_env text NOT NULL, source_id text NOT NULL, job text NOT NULL, state text NOT NULL
    );
    CREATE TABLE d4u_payment_intent (
      id text PRIMARY KEY, business_env text NOT NULL, target_type text NOT NULL, target_id text NOT NULL,
      provider_id text NOT NULL, channel text NOT NULL DEFAULT 'card', clearing_kind text,
      status text NOT NULL, amount_cents int NOT NULL, currency_code text NOT NULL DEFAULT 'usd',
      authorized_at timestamptz, captured_at timestamptz, posting_session_id text,
      capture_lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  async function seedInvoice(opts: {
    displayId: number
    createdBy: string
    email: string
    amount: number
    status?: string
    targetOrderId?: string | null
    crm?: boolean
    unifiedStatus?: string
  }) {
    const orderId = 'order_' + opts.displayId
    const pcId = 'pcol_' + opts.displayId
    await pg.query(
      `INSERT INTO "order"(id, display_id, status, email, metadata) VALUES($1,$2,$3,$4,$5)`,
      [
        orderId,
        opts.displayId,
        opts.status ?? 'pending',
        opts.email,
        JSON.stringify({ is_invoice: true, ...(opts.crm ? { is_crm_order: 'true' } : {}) }),
      ],
    )
    await pg.query(`INSERT INTO payment_collection(id, amount) VALUES($1,$2)`, [pcId, opts.amount])
    await pg.query(`INSERT INTO order_payment_collection(order_id, payment_collection_id) VALUES($1,$2)`, [orderId, pcId])
    await pg.query(`INSERT INTO order_line_item(id, title, unit_price) VALUES($1,$2,$3)`, [
      'li_' + opts.displayId,
      'Item ' + opts.displayId,
      opts.amount,
    ])
    await pg.query(`INSERT INTO order_item(id, order_id, item_id, quantity, unit_price) VALUES($1,$2,$3,1,$4)`, [
      'oi_' + opts.displayId,
      orderId,
      'li_' + opts.displayId,
      opts.amount,
    ])
    await pg.query(`INSERT INTO d4u_content_record(id, key, payload) VALUES($1,$2,$3)`, [
      'cr_' + opts.displayId,
      'invoice:' + opts.displayId,
      JSON.stringify({
        order_id: orderId,
        display_id: opts.displayId,
        payment_collection_id: pcId,
        token: TOKEN_HEX,
        amount: opts.amount,
        currency_code: 'usd',
        created_by: opts.createdBy,
        target_order_id: opts.targetOrderId ?? null,
        email: opts.email,
        invoice_email_recipient: opts.email,
        contact_version: 0,
        items: [{ title: 'Item ' + opts.displayId, quantity: 1, unit_price: opts.amount }],
        created_at: '2026-12-28T10:00:00.000Z',
      }),
    ])
    if (opts.unifiedStatus) {
      await pg.query(
        `INSERT INTO d4u_payment_intent(id, business_env, target_type, target_id, provider_id, status, amount_cents)
         VALUES($1,'test','invoice',$2,'pp_paypal_paypal',$3,$4)`,
        ['upi_' + opts.displayId, orderId, opts.unifiedStatus, opts.amount * 100],
      )
    }
  }

  // Own plain manual invoice (unpaid)
  await seedInvoice({ displayId: 1001, createdBy: 'user_alice', email: 'alice-client@example.com', amount: 100 })
  // Own plain manual invoice with active unified payment intent (awaiting_customer -> unified_active=true!)
  await seedInvoice({
    displayId: 1002,
    createdBy: 'user_alice',
    email: 'unified@example.com',
    amount: 200,
    unifiedStatus: 'awaiting_customer',
  })
  // Own voided manual invoice
  await seedInvoice({ displayId: 1003, createdBy: 'user_alice', email: 'void@example.com', amount: 50, status: 'canceled' })
  // Another staff member's invoice -> MUST be invisible (404 on get, excluded from list total!)
  await seedInvoice({ displayId: 1004, createdBy: 'user_bob', email: 'bob-client@example.com', amount: 300 })
  // Own invoice with target_order_id -> MUST be excluded from CLI P1 scope!
  await seedInvoice({
    displayId: 1005,
    createdBy: 'user_alice',
    email: 'custom@example.com',
    amount: 400,
    targetOrderId: 'd4u_ord_1',
  })
  // CRM invoice -> MUST be excluded!
  await seedInvoice({ displayId: 1006, createdBy: 'user_alice', email: 'crm@example.com', amount: 500, crm: true })

  // List for user_alice: ONLY 1001, 1002, 1003 (total === 3)
  const all = await listCliPayInvoices('user_alice', { limit: 20, offset: 0 }, pg as any)
  assert.equal(all.total, 3)
  assert.deepEqual(
    all.rows.map(r => r.invoice_number).sort(),
    ['1001', '1002', '1003'],
  )
  // List masks email and never includes payment_url
  const row1001 = all.rows.find(r => r.invoice_number === '1001')!
  assert.equal(row1001.recipient_email_masked, 'al***@example.com')
  assert.equal('payment_url' in row1001, false)

  // Status filter void -> maps to canceled -> returns ONLY 1003
  const voidOnly = await listCliPayInvoices('user_alice', { status: 'void', limit: 20, offset: 0 }, pg as any)
  assert.equal(voidOnly.total, 1)
  assert.equal(voidOnly.rows[0].invoice_number, '1003')
  assert.equal(voidOnly.rows[0].payment_status, 'canceled')

  // Exact normalized email filter
  const emailMatch = await listCliPayInvoices('user_alice', { email: 'alice-client@example.com', limit: 20, offset: 0 }, pg as any)
  assert.equal(emailMatch.total, 1)
  assert.equal(emailMatch.rows[0].invoice_number, '1001')

  // Detail for 1001 -> shareable /pay/inv_... URL + full recipient email
  const detailRow1001 = await getCliPayInvoiceRow('user_alice', '1001', pg as any)
  assert.ok(detailRow1001)
  const detail1001 = toPayCliDetail(detailRow1001)
  assert.equal(detail1001.recipient_email, 'alice-client@example.com')
  assert.equal(detail1001.payment_url, STOREFRONT + invoicePayPath({ display_id: 1001, token: TOKEN_HEX }))

  // Detail for 1002 (has active d4u_payment_intent!) -> unified_active=true -> payment_url MUST BE null!
  const detailRow1002 = await getCliPayInvoiceRow('user_alice', '1002', pg as any)
  assert.ok(detailRow1002)
  const detail1002 = toPayCliDetail(detailRow1002)
  assert.equal(detail1002.unified_active, true)
  assert.equal(detail1002.payment_url, null)
  assert.equal(detail1002.can_share_link, false)

  // Cross-staff (1004), target_order_id (1005), and CRM (1006) MUST return null (-> 404)
  assert.equal(await getCliPayInvoiceRow('user_alice', '1004', pg as any), null)
  assert.equal(await getCliPayInvoiceRow('user_alice', '1005', pg as any), null)
  assert.equal(await getCliPayInvoiceRow('user_alice', '1006', pg as any), null)
})

test('list/get/void success, create same-key replay authoritative re-read, and middlewares 64kb registration', async t => {
  const prevUrl = process.env.STOREFRONT_URL
  process.env.STOREFRONT_URL = STOREFRONT
  t.after(() => {
    if (prevUrl === undefined) delete process.env.STOREFRONT_URL
    else process.env.STOREFRONT_URL = prevUrl
  })

  // Verify middlewares.ts registers /admin/catalog-cli/pay/* with 64kb body limit
  const middlewares = middlewaresConfig as { routes: Array<{ matcher: unknown; bodyParser?: { sizeLimit?: string }; middlewares?: unknown[] }> }
  const payRule = middlewares.routes.find(r => r.matcher === '/admin/catalog-cli/pay/*')
  assert.ok(payRule, 'Expected /admin/catalog-cli/pay/* matcher in middlewares.ts')
  assert.equal(payRule.bodyParser?.sizeLimit, '64kb')
  const cliRule = middlewares.routes.find(r => r.matcher === '/admin/catalog-cli/*')
  assert.deepEqual(cliRule?.middlewares, [requireCliStaffAuth, catalogAccess])

  const auditDb = await createAuditDb()
  t.after(() => auditDb.close())

  const actor: CliStaffUser = {
    user_id: 'user_pay_1',
    name: 'Alice',
    open_id: 'ou_alice',
    department_names: [],
    is_super_admin: false,
    permissions: ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'],
    cli_domains: [],
  }

  // 1. list route rejects sources param, returns rows on valid query
  const listHandler = payRoute('list', {
    auditDb,
    listInvoices: async () => ({
      rows: [
        {
          bill_no: 'INV-123456',
          invoice_number: '123456',
          title: 'Pendant',
          currency_code: 'usd',
          amount: '100.00',
          gross_cents: 10000,
          captured_cents: 0,
          refunded_cents: 0,
          net_cents: 0,
          payment_status: 'unpaid',
          risk_status: 'clear',
          gateway: null,
          recipient_email_masked: 'al***@example.com',
          created_at: '2026-12-28T10:00:00.000Z',
          paid_at: null,
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    }),
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'GET',
      url: '/admin/catalog-cli/pay/invoices?sources=woo_legacy',
      query: { sources: 'woo_legacy' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await listHandler(req, res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.code, 'FORBIDDEN_FIELD')
  }
  {
    const { req } = createFakeReq(actor, {
      method: 'GET',
      url: '/admin/catalog-cli/pay/invoices?status=unpaid',
      query: { status: 'unpaid' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await listHandler(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.data.total, 1)
  }

  // 2. get route: cross-staff returns 404; owned returns masked transaction_summary + full email
  const getHandler = payRoute('get', {
    auditDb,
    getInvoiceRow: async (actorId, num) =>
      actorId === 'user_pay_1' && num === '123456'
        ? makeBillRow({ tx: 'TXN_9876543210', gateway: 'pp_paypal_paypal' })
        : null,
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'GET',
      url: '/admin/catalog-cli/pay/invoices/999999',
      params: { number: '999999' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await getHandler(req, res)
    assert.equal(res.statusCode, 404)
    assert.equal(res.body.code, 'NOT_FOUND')
  }
  {
    const { req } = createFakeReq(actor, {
      method: 'GET',
      url: '/admin/catalog-cli/pay/invoices/INV-123456',
      params: { number: 'INV-123456' },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await getHandler(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.data.recipient_email, 'alice@example.com')
    assert.equal(res.body.data.transaction_summary, 'TXN_***3210')
  }

  // 3. create replay re-reads authoritative state (if already paid, payment_url is null!)
  const replayHandler = payRoute('create', {
    auditDb,
    createInvoice: async (_scope, _input, _actor, _reqId, opts) => {
      await opts?.onRecordTx?.(auditDb as any, { orderId: 'order_inv_123456', displayId: '123456', replayed: true })
      return { id: 'order_inv_123456', display_id: 123456, payment_url: STOREFRONT + '/payit/123456/stale' }
    },
    getInvoiceRow: async () =>
      makeBillRow({ status: 'paid', captured: 100, paid_at: '2026-12-28T11:00:00.000Z' }),
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices',
      headers: { 'idempotency-key': UUID_1 },
      body: { items: [{ title: 'Ring', unit_price: '100', quantity: 1 }] },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await replayHandler(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.data.status, 'paid')
    assert.equal(res.body.data.captured_cents, 10000)
    assert.equal(res.body.data.payment_url, null)
  }

  // 4. void success commits claim + applied audits and returns terminal status with payment_url: null
  let voided = false
  const voidOkHandler = payRoute('void', {
    auditDb,
    getInvoiceRow: async () =>
      voided
        ? makeBillRow({ status: 'canceled', info: { ...makeBillRow().info, order_status: 'canceled' } })
        : makeBillRow(),
    invoiceAction: async (_scope, _num, _actor, action, _reqId, hooks) => {
      assert.equal(action, 'void')
      await hooks?.assertRecord?.(makeBillRow().payload)
      await hooks?.onVoidClaimTx?.(auditDb as any, makeBillRow().payload, 'ocn_ok')
      voided = true
      await hooks?.onVoidAppliedTx?.(auditDb as any, makeBillRow().payload, 'ocn_ok')
      return { invoice: { status: 'canceled' } } as any
    },
  })
  {
    const { req } = createFakeReq(actor, {
      method: 'POST',
      url: '/admin/catalog-cli/pay/invoices/123456/void',
      params: { number: '123456' },
      body: { confirmed: true },
    })
    await attachActor(req, actor, t)
    const res = createFakeRes()
    await voidOkHandler(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.data.status, 'canceled')
    assert.equal(res.body.data.payment_url, null)
  }
})
