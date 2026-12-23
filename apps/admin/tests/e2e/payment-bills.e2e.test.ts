import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type { PaymentBillDetail, PaymentBillListItem } from '@d4u/contracts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const SHOT_DASHBOARD = '/tmp/item308-admin-dashboard.png'
const SHOT_INVOICES = '/tmp/item308-admin-invoices-desktop.png'
const SHOT_DETAIL = '/tmp/item308-admin-bill-detail-sheet.png'

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for server bind
    }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
  })
}

function createPaymentBillsMockMedusa() {
  let nextInvoiceNo = 200030
  let contactConflictOnce = true

  const state = {
    actorRole: 'superadmin' as 'superadmin' | 'invoices_only' | 'orders_only',
    anomaliesMode: 'empty' as 'empty' | 'full_page_50' | 'error_503',
    failNextCreateWith503: false,
    replayPaidNextCreate: false,
    failNextDetailGetFor: null as string | null,
    returnStatusConflictPaidOnceFor: null as string | null,
    return409PaidOnResendOnceFor: null as string | null,
    return409PaidOnVoidOnceFor: null as string | null,
    return409PaidOnPolicyOnceFor: null as string | null,
    returnVersionConflictOnceFor: null as string | null,
    extraSyntheticBillsCount: 0,
    holdPolicyOnce: false,
    policyStartedPromise: Promise.resolve(),
    releaseHeldPolicy: null as (() => void) | null,
    armHoldNextPolicy() {
      this.holdPolicyOnce = true
      let notifyStarted!: () => void
      this.policyStartedPromise = new Promise<void>(r => {
        notifyStarted = r
      })
      ;(this as unknown as { _notifyPolicyStarted: () => void })._notifyPolicyStarted = notifyStarted
    },
    holdVoidOnce: false,
    voidStartedPromise: Promise.resolve(),
    releaseHeldVoid: null as (() => void) | null,
    armHoldNextVoid() {
      this.holdVoidOnce = true
      let notifyStarted!: () => void
      this.voidStartedPromise = new Promise<void>(r => {
        notifyStarted = r
      })
      ;(this as unknown as { _notifyVoidStarted: () => void })._notifyVoidStarted = notifyStarted
    },
    holdContactOnce: false,
    contactStartedPromise: Promise.resolve(),
    releaseHeldContact: null as (() => void) | null,
    armHoldNextContact() {
      this.holdContactOnce = true
      let notifyStarted!: () => void
      this.contactStartedPromise = new Promise<void>(r => {
        notifyStarted = r
      })
      ;(this as unknown as { _notifyContactStarted: () => void })._notifyContactStarted = notifyStarted
    },
    holdDetailGetOnceFor: null as string | null,
    detailGetStartedPromise: Promise.resolve(),
    releaseHeldDetailGet: null as (() => void) | null,
    armHoldNextDetailGetFor(key: string) {
      this.holdDetailGetOnceFor = key
      let notifyStarted!: () => void
      this.detailGetStartedPromise = new Promise<void>(r => {
        notifyStarted = r
      })
      ;(this as unknown as { _notifyDetailGetStarted: () => void })._notifyDetailGetStarted = notifyStarted
    },
    holdCreateOnce: false,
    createStartedPromise: Promise.resolve(),
    releaseHeldCreate: null as (() => void) | null,
    armHoldNextCreate() {
      this.holdCreateOnce = true
      let notifyStarted!: () => void
      this.createStartedPromise = new Promise<void>(r => {
        notifyStarted = r
      })
      ;(this as unknown as { _notifyCreateStarted: () => void })._notifyCreateStarted = notifyStarted
    },
    capturedQueries: [] as Array<Record<string, string>>,
    capturedDetailGets: [] as string[],
    capturedCreates: [] as Array<{ idempotencyKey: string | null; body: Record<string, unknown> }>,
    capturedContactSaves: [] as Array<{ number: string; body: Record<string, unknown> }>,
    capturedResends: [] as Array<{ number: string; idempotencyKey: string | null }>,
    capturedVoids: [] as string[],
    capturedPolicies: [] as Array<{ number: string; noOceanLimit: unknown }>,
    capturedPdfRequests: [] as Array<{ accept: string; items: unknown }>,
    capturedAuditCursors: [] as string[],
  }

  const billAUnpaid: PaymentBillDetail = {
    pdf_available: true,
    self_serve_deposit: null,
    source: 'medusa_invoice',
    ref: '200027',
    bill_key: 'medusa_invoice:200027',
    origin: 'manual',
    display_number: '200027',
    title: '18K Solid Gold Custom Signet Ring',
    currency_code: 'usd',
    gross_cents: 125000,
    captured_cents: 0,
    refunded_cents: 0,
    net_cents: 0,
    payment_status: 'unpaid',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: null,
    transaction_id: null,
    paypal_order_id: null,
    recipient_email: 'alex.chen@example.com',
    payer_email: null,
    customer_name: 'Alex Chen',
    created_at: '2026-12-20T02:10:00.000Z',
    paid_at: null,
    time_basis: 'unpaid',
    created_by: 'usr_super',
    medusa_order_id: 'order_inv_200027',
    woo_order_number: null,
    capabilities: {
      can_copy_payment_url: true,
      can_edit_contact: true,
      can_resend: true,
      can_void: true,
      can_manage_payment_limit: true,
      can_export_pdf: true,
    },
    note: 'Size 9.5, inner engraving: A&M',
    creator_name: 'Wilson',
    order_status: 'pending',
    items: [
      {
        title: '18K Solid Gold Custom Signet Ring',
        quantity: 1,
        unit_price_cents: 125000,
        total_cents: 125000,
      },
    ],
    billing_address: {
      first_name: 'Alex',
      last_name: 'Chen',
      address_1: '880 Harrison St',
      city: 'San Francisco',
      province: 'CA',
      postal_code: '94107',
      country_code: 'us',
      phone: '+1 415-555-0192',
    },
    shipping_address: {
      first_name: 'Alex',
      last_name: 'Chen',
      address_1: '880 Harrison St',
      city: 'San Francisco',
      province: 'CA',
      postal_code: '94107',
      country_code: 'us',
    },
    payment_url: 'https://365d4u.com/payit/200027/abc123sharekey',
    contact_version: 2,
    no_ocean_limit: false,
    attempts: [
      {
        id: 'att_200027_1',
        provider_id: 'pp_oceanpayment_oceanpayment',
        payment_session_id: 'payses_200027_01',
        amount_cents: 125000,
        currency_code: 'usd',
        status: 'pending',
        created_at: '2026-12-20T02:15:00.000Z',
        authorized_at: null,
        captured_at: null,
        canceled_at: null,
        deleted_at: null,
        transaction_id: null,
        paypal_order_id: null,
        refund_id: null,
        receipt: {
          payment_id: 'OCN-20261220-001',
          order_number: '200027',
          order_currency: 'USD',
          order_amount: '1250.00',
          payment_status: '-1',
          payment_authType: '3DS2',
          details: 'Pending bank verification',
          risk: 'LOW',
          card_last_four: '4242',
        },
      },
    ],
    payments: [],
    captures: [],
    refunds: [],
    ocean_verified_receipt: null,
    notifications: [
      {
        type: 'Invoice',
        channel: 'smtp',
        recipient: 'alex.chen@example.com',
        state: 'sent',
        attempts: 1,
        sent_at: '2026-12-20T02:10:12.000Z',
        last_error: null,
      },
    ],
    receipt_events: [],
    legacy_receipt_review: false,
    audit_history: [
      {
        id: 'aud_200027_2',
        occurred_at: '2026-12-20T02:12:00.000Z',
        source: 'd4u_content_record',
        operation: 'UPDATE',
        actor: 'usr_super',
        actor_name: 'Wilson',
        provenance: null,
        before_value: { contact_version: 1, invoice_email: 'old@example.com' },
        after_value: { contact_version: 2, invoice_email: 'alex.chen@example.com' },
      },
    ],
    audit_next_cursor: 'cur_200027_page2',
  }

  const billAPaid: PaymentBillDetail = {
    pdf_available: true,
    self_serve_deposit: null,
    source: 'medusa_invoice',
    ref: '200025',
    bill_key: 'medusa_invoice:200025',
    origin: 'crm',
    display_number: '200025',
    title: 'Cuban Link Bracelet 14K White Gold',
    currency_code: 'usd',
    gross_cents: 45000,
    captured_cents: 45000,
    refunded_cents: 5000,
    net_cents: 40000,
    payment_status: 'partially_refunded',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'pp_paypal_paypal',
    transaction_id: 'PP-CAP-88123456',
    paypal_order_id: '5O190127TN364715T',
    recipient_email: 'maya.lin@example.com',
    payer_email: 'maya.paypal@example.com',
    customer_name: 'Maya Lin',
    created_at: '2026-12-20T00:10:00.000Z',
    paid_at: '2026-12-20T01:25:00.000Z',
    time_basis: 'capture_settled_at',
    created_by: 'usr_sales',
    medusa_order_id: 'order_inv_200025',
    woo_order_number: null,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: true,
    },
    note: 'VIP rush delivery',
    creator_name: 'Ada',
    order_status: 'completed',
    items: [
      {
        title: 'Cuban Link Bracelet 14K White Gold',
        quantity: 1,
        unit_price_cents: 45000,
        total_cents: 45000,
      },
    ],
    billing_address: {
      first_name: 'Maya',
      last_name: 'Lin',
      address_1: '215 Mercer St',
      city: 'New York',
      province: 'NY',
      postal_code: '10012',
      country_code: 'us',
    },
    shipping_address: null,
    payment_url: null,
    contact_version: 1,
    no_ocean_limit: false,
    attempts: [],
    payments: [
      {
        id: 'pay_200025_1',
        provider_id: 'pp_paypal_paypal',
        payment_session_id: 'payses_200025_1',
        amount_cents: 45000,
        currency_code: 'usd',
        status: 'captured',
        created_at: '2026-12-20T01:24:00.000Z',
        authorized_at: '2026-12-20T01:24:30.000Z',
        captured_at: '2026-12-20T01:25:00.000Z',
        canceled_at: null,
        deleted_at: null,
        transaction_id: 'PP-CAP-88123456',
        paypal_order_id: '5O190127TN364715T',
        refund_id: null,
        receipt: null,
      },
    ],
    captures: [
      {
        id: 'cap_200025_1',
        payment_id: 'pay_200025_1',
        amount_cents: 45000,
        created_at: '2026-12-20T01:25:00.000Z',
      },
    ],
    refunds: [
      {
        id: 'ref_200025_1',
        payment_id: 'pay_200025_1',
        amount_cents: 5000,
        created_at: '2026-12-20T03:00:00.000Z',
        status: 'succeeded',
        note: 'Partial adjustment',
        provider_refund_id: 'PP-REF-991122',
      },
    ],
    ocean_verified_receipt: null,
    notifications: [],
    receipt_events: [],
    legacy_receipt_review: false,
    audit_history: [
      {
        id: 'aud_200025_1',
        occurred_at: '2026-12-20T01:25:00.000Z',
        source: 'capture',
        operation: 'CAPTURED',
        actor: 'payment_link',
        actor_name: null,
        provenance: null,
        before_value: null,
        after_value: { amount: 450, capture_id: 'cap_200025_1' },
      },
    ],
    audit_next_cursor: null,
  }

  const billBWooLegacy: PaymentBillDetail = {
    pdf_available: true,
    self_serve_deposit: null,
    source: 'woo_legacy',
    ref: 'woo_189760_tx1',
    bill_key: 'woo_legacy:woo_189760_tx1',
    origin: 'woo_legacy',
    display_number: '189760',
    title: 'Iced Out Cross Pendant + Rope Chain',
    currency_code: 'usd',
    gross_cents: 38900,
    captured_cents: 38900,
    refunded_cents: 0,
    net_cents: 38900,
    payment_status: 'paid',
    risk_status: 'review',
    risk_reasons: ['LEGACY_RECEIPT_REVIEW', 'UNKNOWN_GATEWAY_FLAG'],
    gateway: 'ppcp-gateway',
    transaction_id: 'WOO-PP-189760-CAP',
    paypal_order_id: null,
    recipient_email: 'jordan.woo@example.com',
    payer_email: 'jordan.woo@example.com',
    customer_name: 'Jordan Brooks',
    created_at: '2026-12-19T22:00:00.000Z',
    paid_at: '2026-12-20T03:45:00.000Z',
    time_basis: 'receipt_received_at',
    created_by: null,
    medusa_order_id: null,
    woo_order_number: '189760',
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: true,
    },
    note: 'Imported Woo receipt',
    creator_name: null,
    order_status: 'processing',
    items: [
      {
        title: 'Iced Out Cross Pendant (Legacy Archive Item)',
        quantity: 1,
        unit_price_cents: null,
        total_cents: null,
      },
    ],
    billing_address: {
      first_name: 'Jordan',
      last_name: 'Brooks',
      address_1: '100 Peachtree St NW',
      city: 'Atlanta',
      province: 'GA',
      postal_code: '30303',
      country_code: 'us',
      email: 'jordan.woo@example.com',
    },
    shipping_address: {
      first_name: 'Jordan',
      last_name: 'Brooks',
      address_1: '100 Peachtree St NW',
      city: 'Atlanta',
      province: 'GA',
      postal_code: '30303',
      country_code: 'us',
    },
    payment_url: null,
    contact_version: null,
    no_ocean_limit: null,
    attempts: [],
    payments: [],
    captures: [],
    refunds: [],
    ocean_verified_receipt: null,
    notifications: [],
    receipt_events: [
      {
        state: 'declined',
        method: 'oceancreditcard',
        transaction_id: 'OCN-DECLINED-001',
        amount_cents: 38900,
        created_at: '2026-12-20T03:40:00.000Z',
        time_basis: 'receipt_received_at',
      },
      {
        state: 'captured',
        method: 'ppcp-gateway',
        transaction_id: 'WOO-PP-189760-CAP',
        amount_cents: 38900,
        created_at: '2026-12-20T03:45:00.000Z',
        time_basis: 'receipt_received_at',
      },
    ],
    legacy_receipt_review: true,
    audit_history: [],
    audit_next_cursor: null,
  }

  const bills: PaymentBillDetail[] = [billBWooLegacy, billAPaid, billAUnpaid]

  const staffPages = [
    { id: 'orders', label: 'Orders' },
    { id: 'custom-orders', label: 'Custom orders' },
    { id: 'invoices', label: 'Payment Bills' },
    { id: 'products', label: 'Products' },
    { id: 'customers', label: 'Customers' },
    { id: 'reviews', label: 'Store reviews' },
    { id: 'tracking', label: 'Tracking' },
    { id: 'store-settings', label: 'Store settings' },
  ]

  const superGrant = {
    enabled: true,
    super_admin: true,
    pages: staffPages.map(p => p.id),
    create_invoices: true,
    manage_payment_limit: true,
    custom_order_role: 'admin',
  }

  const toListItem = (d: PaymentBillDetail): PaymentBillListItem => ({
    pdf_available: d.pdf_available,
    self_serve_deposit: d.self_serve_deposit,
    source: d.source,
    ref: d.ref,
    bill_key: d.bill_key,
    origin: d.origin,
    display_number: d.display_number,
    title: d.title,
    currency_code: d.currency_code,
    gross_cents: d.gross_cents,
    captured_cents: d.captured_cents,
    refunded_cents: d.refunded_cents,
    net_cents: d.net_cents,
    payment_status: d.payment_status,
    risk_status: d.risk_status,
    risk_reasons: d.risk_reasons,
    gateway: d.gateway,
    transaction_id: d.transaction_id,
    paypal_order_id: d.paypal_order_id,
    recipient_email: d.recipient_email,
    payer_email: d.payer_email,
    customer_name: d.customer_name,
    created_at: d.created_at,
    paid_at: d.paid_at,
    time_basis: d.time_basis,
    created_by: d.created_by,
    medusa_order_id: d.medusa_order_id,
    woo_order_number: d.woo_order_number,
    capabilities: d.capabilities,
  })

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: false,
        console_iam_enabled: false,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      return sendJson(200, { token: 'tok_item308_super' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      const grant =
        state.actorRole === 'invoices_only'
          ? {
              enabled: true,
              super_admin: false,
              pages: ['invoices'],
              create_invoices: true,
              manage_payment_limit: true,
              custom_order_role: 'staff',
            }
          : state.actorRole === 'orders_only'
            ? {
                enabled: true,
                super_admin: false,
                pages: ['orders'],
                create_invoices: false,
                manage_payment_limit: false,
                custom_order_role: 'staff',
              }
            : superGrant
      return sendJson(200, {
        grant,
        auth_provider: 'emailpass',
        iam_profile: null,
        pages: staffPages,
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'usr_super', email: 'wilson@365d4u.com', first_name: 'Wilson', last_name: 'Admin' },
      })
    }

    if (pathname === '/admin/staff-access/directory' && method === 'GET') {
      return sendJson(200, {
        revision: 'rev_pb_1',
        sync: {
          upstreamProvider: 'feishu',
          upstreamAppId: 'cli_365d',
          directoryFresh: true,
          departmentAccessEnabled: true,
          snapshotAt: '2026-12-20T09:00:00.000Z',
          lastSyncedAt: '2026-12-20T09:00:00.000Z',
          lastTrustedAt: '2026-12-20T09:00:00.000Z',
          nextSyncAt: '2026-12-20T09:15:00.000Z',
          manualSyncAfter: null,
          consecutiveFailures: 0,
          lastError: null,
          maxAgeSeconds: 2700,
        },
        departments: [
          {
            id: '0',
            name: '365D HQ',
            parentId: null,
            directMemberCount: 2,
            totalMemberCount: 2,
            children: [],
          },
        ],
        people: [
          {
            openId: 'ou_ops_ada',
            name: 'Ada Ops',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: ['0'],
          },
        ],
      })
    }

    if (pathname === '/admin/staff-access/roles' && method === 'GET') {
      return sendJson(200, {
        revision: 'rev_pb_1',
        roles: [],
        permissionCodes: ['orders', 'invoices', 'create_invoices', 'manage_payment_limit'],
      })
    }

    const mockOpsEmployee = {
      openId: 'ou_ops_ada',
      name: 'Ada Ops',
      avatarUrl: null,
      membershipsKnown: true,
      departmentIds: ['0'],
      ancestorDepartmentIds: ['0'],
      userId: 'usr_ops',
      lastLoginAt: '2026-12-20T08:00:00.000Z',
      permissionVersion: 1,
      status: 'active',
      roleIds: [],
      directGrant: {
        isSuperAdmin: false,
        permissions: ['invoices', 'orders', 'create_invoices'],
      },
      effective: {
        enabled: true,
        isSuperAdmin: false,
        permissions: ['invoices', 'orders', 'create_invoices'],
        sources: {
          invoices: [{ type: 'direct' }],
          orders: [{ type: 'direct' }],
          create_invoices: [{ type: 'direct' }],
        },
      },
    }

    if (pathname === '/admin/staff-access/employees' && method === 'GET') {
      return sendJson(200, {
        revision: 'rev_pb_1',
        self: 'usr_super',
        employees: [mockOpsEmployee],
      })
    }

    if (pathname === '/admin/staff-access/employees/detail' && method === 'POST') {
      return sendJson(200, {
        revision: 'rev_pb_1',
        employee: mockOpsEmployee,
      })
    }

    if (pathname === '/admin/staff-access' && method === 'GET') {
      return sendJson(200, {
        iam_enabled: true,
        automatic: false,
        self: 'usr_super',
        pages: staffPages,
        iam_identities: [],
        identities: [],
        users: [
          {
            id: 'usr_super',
            email: 'wilson@365d4u.com',
            first_name: 'Wilson',
            last_name: 'Admin',
            grant: superGrant,
          },
          {
            id: 'usr_ops',
            email: 'ada@365d4u.com',
            first_name: 'Ada',
            last_name: 'Ops',
            grant: {
              enabled: true,
              super_admin: false,
              pages: ['invoices', 'orders'],
              create_invoices: true,
              manage_payment_limit: false,
              custom_order_role: 'staff',
            },
          },
        ],
      })
    }

    // ---- Payment Bills endpoints ----
    if (pathname === '/admin/payment-bills' && method === 'GET') {
      const qParams: Record<string, string> = {}
      for (const [k, v] of url.searchParams.entries()) qParams[k] = v
      state.capturedQueries.push(qParams)

      const q = (qParams.q || '').trim().toLowerCase()
      const status = qParams.status || ''
      const source = qParams.source || ''
      const risk = qParams.risk || ''
      const datePreset = qParams.date_preset || 'all'
      const paidFrom = qParams.paid_from || ''
      const paidTo = qParams.paid_to || ''
      const limit = Number(qParams.limit || 50)
      const offset = Number(qParams.offset || 0)

      // Mirror real backend validation: date_preset=custom requires at least one date and paid_from <= paid_to
      if (datePreset === 'custom') {
        if (!paidFrom && !paidTo) {
          return sendJson(400, {
            code: 'INVALID_DATE_RANGE',
            message: 'paid_from or paid_to is required when date_preset is custom',
          })
        }
        if (paidFrom && paidTo && paidFrom > paidTo) {
          return sendJson(400, {
            code: 'INVALID_DATE_RANGE',
            message: 'paid_from cannot be later than paid_to',
          })
        }
      }

      const visibleSources: Array<
        'medusa_invoice' | 'woo_legacy' | 'self_serve_deposit' | 'standard_checkout'
      > =
        state.actorRole === 'invoices_only'
          ? ['medusa_invoice']
          : state.actorRole === 'orders_only'
            ? ['woo_legacy']
            : ['medusa_invoice', 'woo_legacy']

      const allBills: PaymentBillDetail[] = [...bills]
      if (state.extraSyntheticBillsCount > 0) {
        for (let i = 0; i < state.extraSyntheticBillsCount; i += 1) {
          const synNo = String(190000 - i)
          allBills.push({
            ...billAPaid,
            ref: synNo,
            bill_key: `medusa_invoice:${synNo}`,
            display_number: synNo,
            title: `Synthetic Archive Bill #${synNo}`,
            medusa_order_id: `order_syn_${synNo}`,
          })
        }
      }

      let filtered = allBills.filter(b => {
        if (!visibleSources.includes(b.source)) return false
        if (source && b.source !== source) return false
        if (status && b.payment_status !== status) return false
        if (risk && b.risk_status !== risk) return false
        if (datePreset === 'today_shanghai' && !b.paid_at) return false
        if (datePreset === 'custom' && !b.paid_at) return false
        if (q) {
          const hay = [
            `#${b.display_number}`,
            b.display_number,
            `inv-${b.display_number}`,
            b.title,
            b.recipient_email,
            b.payer_email,
            b.customer_name,
            b.transaction_id,
            b.paypal_order_id,
            b.medusa_order_id,
            b.woo_order_number,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })

      if (qParams.sort === 'amount_desc') {
        filtered = [...filtered].sort((a, b) => b.gross_cents - a.gross_cents)
      }

      const paidItems = filtered.filter(b => Boolean(b.paid_at))
      const medusaToday = visibleSources.includes('medusa_invoice')
        ? { count: 7, gross_cents: 75000 }
        : { count: 0, gross_cents: 0 }
      const wooToday = visibleSources.includes('woo_legacy')
        ? { count: 15, gross_cents: 230900 }
        : { count: 0, gross_cents: 0 }
      return sendJson(200, {
        items: filtered.slice(offset, offset + limit).map(toListItem),
        total: filtered.length,
        limit,
        offset,
        visible_sources: visibleSources,
        summary: {
          shanghai_date: '2026-12-20',
          today_paid_count: medusaToday.count + wooToday.count,
          today_paid_gross_cents: medusaToday.gross_cents + wooToday.gross_cents,
          today_by_source: {
            medusa_invoice: medusaToday,
            woo_legacy: wooToday,
            self_serve_deposit: { count: 0, gross_cents: 0 },
            standard_checkout: { count: 0, gross_cents: 0 },
          },
          filtered_count: filtered.length,
          filtered_paid_count: paidItems.length,
          filtered_paid_gross_cents: paidItems.reduce((s, x) => s + x.gross_cents, 0),
          filtered_refunded_cents: filtered.reduce((s, x) => s + x.refunded_cents, 0),
          filtered_review_count: filtered.filter(x => x.risk_status === 'review').length,
        },
      })
    }

    if (pathname === '/admin/payment-bills/pdf' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedPdfRequests.push({
        accept: String(req.headers.accept || ''),
        items: body.items,
      })
      const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8')
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="365d4u-payment-bills.pdf"',
      })
      res.end(fakePdf)
      return
    }

    const detailMatch = /^\/admin\/payment-bills\/(medusa_invoice|woo_legacy)\/([^/]+)$/.exec(pathname)
    if (detailMatch && method === 'GET') {
      const [, src, ref] = detailMatch
      const decodedRef = decodeURIComponent(ref)
      const fullKey = `${src}:${decodedRef}`
      state.capturedDetailGets.push(fullKey)

      if (
        (state.actorRole === 'invoices_only' && src !== 'medusa_invoice') ||
        (state.actorRole === 'orders_only' && src !== 'woo_legacy')
      ) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Source not authorized' })
      }

      if (state.holdDetailGetOnceFor === fullKey || state.holdDetailGetOnceFor === decodedRef) {
        state.holdDetailGetOnceFor = null
        ;(state as unknown as { _notifyDetailGetStarted?: () => void })._notifyDetailGetStarted?.()
        await new Promise<void>(resolve => {
          state.releaseHeldDetailGet = resolve
        })
        state.releaseHeldDetailGet = null
      }

      if (state.failNextDetailGetFor === fullKey || state.failNextDetailGetFor === decodedRef) {
        state.failNextDetailGetFor = null
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary detail read error' })
      }

      const found = bills.find(b => b.source === src && b.ref === decodedRef)
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Bill not found' })

      const auditBefore = url.searchParams.get('audit_before')
      if (auditBefore) {
        state.capturedAuditCursors.push(auditBefore)
        return sendJson(200, {
          ...found,
          audit_history: [
            {
              id: 'aud_200027_1',
              occurred_at: '2026-12-20T02:10:00.000Z',
              source: 'd4u_content_record',
              operation: 'CREATED',
              actor: 'usr_super',
              actor_name: 'Wilson',
              provenance: null,
              before_value: null,
              after_value: { amount: 1250, invoice_email: 'old@example.com' },
            },
          ],
          audit_next_cursor: null,
        })
      }

      return sendJson(200, found)
    }

    // ---- Manual Invoice Write Routes (reused by Path A) ----
    if (pathname === '/admin/invoices' && method === 'POST') {
      const body = await readJsonBody(req)
      const idemp = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null
      state.capturedCreates.push({ idempotencyKey: idemp, body })

      if (state.holdCreateOnce) {
        state.holdCreateOnce = false
        ;(state as unknown as { _notifyCreateStarted?: () => void })._notifyCreateStarted?.()
        await new Promise<void>(resolve => {
          state.releaseHeldCreate = resolve
        })
        state.releaseHeldCreate = null
      }

      if (state.failNextCreateWith503) {
        state.failNextCreateWith503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary invoice service timeout' })
      }

      const isReplayPaid = state.replayPaidNextCreate
      state.replayPaidNextCreate = false

      const num = nextInvoiceNo++
      const rawItems = Array.isArray(body.items)
        ? (body.items as Array<{ title: string; unit_price: number; quantity: number }>)
        : []
      const grossCents = rawItems.reduce(
        (sum, x) => sum + Math.round(Number(x.unit_price) * 100) * Number(x.quantity),
        0
      )
      const email = typeof body.email === 'string' ? body.email : ''
      const note = typeof body.note === 'string' ? body.note : ''
      const legacyShareUrl = `https://365d4u.com/payit/${num}/share_${num}`
      const createdDetail: PaymentBillDetail = {
        pdf_available: true,
        self_serve_deposit: null,
        source: 'medusa_invoice',
        ref: String(num),
        bill_key: `medusa_invoice:${num}`,
        origin: 'manual',
        display_number: String(num),
        title: rawItems.map(x => x.title).join(', '),
        currency_code: 'usd',
        gross_cents: grossCents,
        captured_cents: isReplayPaid ? grossCents : 0,
        refunded_cents: 0,
        net_cents: isReplayPaid ? grossCents : 0,
        payment_status: isReplayPaid ? 'paid' : 'unpaid',
        risk_status: 'clear',
        risk_reasons: [],
        gateway: isReplayPaid ? 'pp_paypal_paypal' : null,
        transaction_id: isReplayPaid ? `PP-REPLAY-${num}` : null,
        paypal_order_id: null,
        recipient_email: email || null,
        payer_email: isReplayPaid ? email || null : null,
        customer_name: null,
        created_at: '2026-12-20T04:00:00.000Z',
        paid_at: isReplayPaid ? '2026-12-20T04:01:00.000Z' : null,
        time_basis: isReplayPaid ? 'capture_settled_at' : 'unpaid',
        created_by: 'usr_super',
        medusa_order_id: `order_inv_${num}`,
        woo_order_number: null,
        capabilities: {
          can_copy_payment_url: !isReplayPaid,
          can_edit_contact: !isReplayPaid,
          can_resend: !isReplayPaid,
          can_void: !isReplayPaid,
          can_manage_payment_limit: !isReplayPaid,
          can_export_pdf: true,
        },
        note: note || null,
        creator_name: 'Wilson',
        order_status: isReplayPaid ? 'completed' : 'pending',
        items: rawItems.map(x => ({
          title: x.title,
          quantity: x.quantity,
          unit_price_cents: Math.round(Number(x.unit_price) * 100),
          total_cents: Math.round(Number(x.unit_price) * 100) * x.quantity,
        })),
        billing_address: null,
        shipping_address: null,
        payment_url: isReplayPaid ? null : legacyShareUrl,
        contact_version: 1,
        no_ocean_limit: false,
        attempts: [],
        payments: [],
        captures: [],
        refunds: [],
        ocean_verified_receipt: null,
        notifications: [],
        receipt_events: [],
        legacy_receipt_review: false,
        audit_history: [],
        audit_next_cursor: null,
      }
      bills.unshift(createdDetail)

      return sendJson(201, {
        invoice: {
          id: `order_inv_${num}`,
          display_id: num,
          created_at: createdDetail.created_at,
          amount: grossCents / 100,
          currency_code: 'usd',
          status: isReplayPaid ? 'paid' : 'unpaid',
          email,
          invoice_email: email,
          note,
          contact_version: 1,
          // Even on paid replay, legacy endpoint may still include a URL; UI MUST gate strictly via authoritative detail!
          payment_url: legacyShareUrl,
        },
      })
    }

    const policyMatch = /^\/admin\/invoices\/(\d+)\/payment-policy$/.exec(pathname)
    if (policyMatch && method === 'POST') {
      const num = policyMatch[1]
      const body = await readJsonBody(req)
      state.capturedPolicies.push({ number: num, noOceanLimit: body.no_ocean_limit })
      if (state.holdPolicyOnce) {
        state.holdPolicyOnce = false
        ;(state as unknown as { _notifyPolicyStarted?: () => void })._notifyPolicyStarted?.()
        await new Promise<void>(resolve => {
          state.releaseHeldPolicy = resolve
        })
        state.releaseHeldPolicy = null
      }
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      if (state.return409PaidOnPolicyOnceFor === num) {
        state.return409PaidOnPolicyOnceFor = null
        target.payment_status = 'paid'
        target.paid_at = '2026-12-20T05:10:00.000Z'
        target.time_basis = 'capture_settled_at'
        target.payment_url = null
        target.capabilities.can_copy_payment_url = false
        target.capabilities.can_edit_contact = false
        target.capabilities.can_resend = false
        target.capabilities.can_void = false
        target.capabilities.can_manage_payment_limit = false
        return sendJson(409, {
          code: 'INVOICE_PAID',
          message: 'This invoice has already been paid and payment policy cannot be updated.',
        })
      }
      target.no_ocean_limit = body.no_ocean_limit === true
      return sendJson(200, { invoice: { id: target.medusa_order_id, display_id: Number(num), no_ocean_limit: target.no_ocean_limit } })
    }

    const resendMatch = /^\/admin\/invoices\/(\d+)\/resend$/.exec(pathname)
    if (resendMatch && method === 'POST') {
      const num = resendMatch[1]
      const idemp = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null
      state.capturedResends.push({ number: num, idempotencyKey: idemp })
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      if (state.return409PaidOnResendOnceFor === num) {
        state.return409PaidOnResendOnceFor = null
        target.payment_status = 'paid'
        target.paid_at = '2026-12-20T05:11:00.000Z'
        target.time_basis = 'capture_settled_at'
        target.payment_url = null
        target.capabilities.can_copy_payment_url = false
        target.capabilities.can_edit_contact = false
        target.capabilities.can_resend = false
        target.capabilities.can_void = false
        target.capabilities.can_manage_payment_limit = false
        return sendJson(409, {
          code: 'INVOICE_PAID',
          message: 'This invoice has already been paid and cannot be resent.',
        })
      }
      return sendJson(202, {
        invoice: { id: target.medusa_order_id, display_id: Number(num), invoice_email: target.recipient_email },
        queued: true,
      })
    }

    const voidMatch = /^\/admin\/invoices\/(\d+)\/void$/.exec(pathname)
    if (voidMatch && method === 'POST') {
      const num = voidMatch[1]
      state.capturedVoids.push(num)
      if (state.holdVoidOnce) {
        state.holdVoidOnce = false
        ;(state as unknown as { _notifyVoidStarted?: () => void })._notifyVoidStarted?.()
        await new Promise<void>(resolve => {
          state.releaseHeldVoid = resolve
        })
        state.releaseHeldVoid = null
      }
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      if (state.return409PaidOnVoidOnceFor === num) {
        state.return409PaidOnVoidOnceFor = null
        target.payment_status = 'paid'
        target.paid_at = '2026-12-20T05:12:00.000Z'
        target.time_basis = 'capture_settled_at'
        target.payment_url = null
        target.capabilities.can_copy_payment_url = false
        target.capabilities.can_edit_contact = false
        target.capabilities.can_resend = false
        target.capabilities.can_void = false
        target.capabilities.can_manage_payment_limit = false
        return sendJson(409, {
          code: 'INVOICE_PAID',
          message: 'This invoice has already been paid and cannot be voided.',
        })
      }
      target.payment_status = 'canceled'
      target.payment_url = null
      target.capabilities.can_copy_payment_url = false
      target.capabilities.can_edit_contact = false
      target.capabilities.can_resend = false
      target.capabilities.can_void = false
      target.capabilities.can_manage_payment_limit = false
      return sendJson(200, {
        invoice: { id: target.medusa_order_id, display_id: Number(num), status: 'canceled' },
      })
    }

    const contactMatch = /^\/admin\/invoices\/(\d+)$/.exec(pathname)
    if (contactMatch && method === 'POST') {
      const num = contactMatch[1]
      const body = await readJsonBody(req)
      state.capturedContactSaves.push({ number: num, body })
      if (state.holdContactOnce) {
        state.holdContactOnce = false
        ;(state as unknown as { _notifyContactStarted?: () => void })._notifyContactStarted?.()
        await new Promise<void>(resolve => {
          state.releaseHeldContact = resolve
        })
        state.releaseHeldContact = null
      }
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      if (state.returnStatusConflictPaidOnceFor === num) {
        state.returnStatusConflictPaidOnceFor = null
        target.payment_status = 'paid'
        target.paid_at = '2026-12-20T05:00:00.000Z'
        target.time_basis = 'capture_settled_at'
        target.payment_url = null
        target.capabilities.can_copy_payment_url = false
        target.capabilities.can_edit_contact = false
        target.capabilities.can_resend = false
        target.capabilities.can_void = false
        target.capabilities.can_manage_payment_limit = false
        return sendJson(409, {
          code: 'INVOICE_PAID',
          message: 'This invoice has already been paid and cannot be edited.',
        })
      }
      if (state.returnVersionConflictOnceFor === num) {
        state.returnVersionConflictOnceFor = null
        target.contact_version = Number(target.contact_version ?? 1) + 1
        return sendJson(409, {
          code: 'INVOICE_VERSION_CONFLICT',
          message: 'Invoice changed in another page (contact_version mismatch).',
        })
      }
      if (num === '200027' && contactConflictOnce) {
        contactConflictOnce = false
        target.contact_version = 3
        return sendJson(409, {
          code: 'INVOICE_VERSION_CONFLICT',
          message: 'Invoice changed in another page (contact_version mismatch).',
        })
      }
      target.recipient_email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null
      target.note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null
      target.contact_version = Number(target.contact_version ?? 0) + 1
      return sendJson(200, {
        invoice: {
          id: target.medusa_order_id,
          display_id: Number(num),
          invoice_email: target.recipient_email || '',
          note: target.note || '',
          contact_version: target.contact_version,
        },
      })
    }

    // ---- Order Center & Anomalies & Custom/Cards stubs ----
    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const isPendingStd =
        url.searchParams.get('order_kind') === 'standard' &&
        url.searchParams.get('fulfillment_status') === 'unfulfilled'
      if (isPendingStd) {
        return sendJson(200, { orders: [], count: 3, limit: 1, offset: 0 })
      }
      return sendJson(200, {
        orders: [
          {
            order_id: 'order_inv_200025',
            order_no: 'INV-200025',
            order_kind: 'invoice',
            source: 'manual_invoice',
            currency_code: 'usd',
            minor_digits: 2,
            amounts: {
              total_minor: 45000,
              captured_minor: 45000,
              refunded_minor: 0,
              net_minor: 45000,
              due_minor: 0,
            },
            order_status: 'review',
            payment_status: 'settled',
            refund_status: 'none',
            fulfillment_status: 'manual',
            risk_status: 'clear',
            custom_stage: null,
            created_at: '2026-12-20T01:25:00.000Z',
          },
          {
            order_id: 'order_std_501',
            order_no: '#501',
            order_kind: 'standard',
            source: 'storefront',
            currency_code: 'usd',
            minor_digits: 2,
            amounts: {
              total_minor: 18000,
              captured_minor: 18000,
              refunded_minor: 0,
              net_minor: 18000,
              due_minor: 0,
            },
            order_status: 'active',
            payment_status: 'settled',
            refund_status: 'none',
            fulfillment_status: 'unfulfilled',
            risk_status: 'review',
            custom_stage: null,
            created_at: '2026-12-20T02:00:00.000Z',
          },
        ],
        count: 2,
        limit: 20,
        offset: 0,
        totals: [{ currency_code: 'usd', minor_digits: 2, net_minor: 63000 }],
      })
    }

    if (pathname === '/admin/payment-reconciliation/anomalies' && method === 'GET') {
      if (state.anomaliesMode === 'error_503') {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Anomalies backend offline' })
      }
      if (state.anomaliesMode === 'full_page_50') {
        return sendJson(200, {
          anomalies: Array.from({ length: 50 }, (_, idx) => ({
            kind: 'capture',
            gateway_family: 'paypal',
            psp_transaction_id: `ANOM-${idx + 1}`,
            target_type: 'invoice',
            target_ref: String(200000 + idx),
            session_id: null,
            amount_minor: 1000,
            currency_code: 'usd',
            status: 'needs_review',
            note: null,
            psp_refund_id: null,
            updated_at: '2026-12-20T02:00:00.000Z',
          })),
        })
      }
      return sendJson(200, { anomalies: [] })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      return sendJson(200, { orders: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      return sendJson(200, { payment_cards: [], count: 0, limit: 50, offset: 0 })
    }

    if (pathname === '/admin/custom-orders/outbox' && method === 'GET') {
      return sendJson(200, { events: [], count: 0, limit: 1, offset: 0 })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return { server, state }
}

test('Item 308 E2E: Default Payment Bills focus workbench, Path A/B flows, SSO error, staff labels, flag toggle, and 2x screenshots', async t => {
  const mockPort = await getFreePort()
  const defaultPort = await getFreePort()
  const flagOnPort = await getFreePort()

  const { server: mockServer, state } = createPaymentBillsMockMedusa()
  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  let defaultProc: ChildProcess | null = null
  let flagOnProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    const defaultOrigin = `http://127.0.0.1:${defaultPort}`
    defaultProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(defaultPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: defaultOrigin,
        NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH: 'false',
      },
      stdio: 'pipe',
    })
    await waitForHttp(`${defaultOrigin}/login`)

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

    const assertZeroBackdropBlur = async (label: string) => {
      const hits = await page.evaluate(() => {
        const bad: string[] = []
        for (const el of Array.from(document.querySelectorAll('*'))) {
          const cs = getComputedStyle(el)
          const bf = (cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || '').trim()
          if (bf && bf !== 'none') {
            bad.push(`${el.tagName.toLowerCase()}: ${bf}`)
          }
        }
        return bad
      })
      assert.equal(hits.length, 0, `${label}: found forbidden backdrop-filter: ${hits.join(', ')}`)
    }

    await t.test('1. Login ?sso_error=1 renders clear bilingual error alert (ZH & EN)', async () => {
      await page.goto(`${defaultOrigin}/login?sso_error=1`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="login-sso-error"]')
      const zhText = await page.locator('[data-testid="login-sso-error"]').textContent()
      assert.ok(
        zhText?.includes('飞书账号尚未开通运营台访问权限，请联系管理员'),
        `Expected Chinese SSO error copy, got ${zhText}`
      )

      // Switch to EN and verify English copy
      await page.click('[data-testid="login-preferences-menu"]')
      await page.click('[data-testid="pref-lang-en"]')
      const enText = await page.locator('[data-testid="login-sso-error"]').textContent()
      assert.ok(
        enText?.includes('Your Feishu account has not been granted access. Contact the administrator.'),
        `Expected English SSO error copy, got ${enText}`
      )

      // Switch back to ZH and sign in
      await page.click('[data-testid="login-preferences-menu"]')
      await page.click('[data-testid="pref-lang-zh"]')
      await page.fill('#login-email', 'wilson@365d4u.com')
      await page.fill('#login-password', 'secret123')
      await page.click('[data-testid="login-submit"]')
      await page.waitForURL(`${defaultOrigin}/`)
    })

    await t.test('2. Default mode hides custom/payment-cards nav & shows real Today Paid KPI + Recent Paid Bills on Dashboard', async () => {
      await page.waitForSelector('[data-testid="dashboard-payment-bills-focus"]')
      await page.waitForSelector('[data-testid="dashboard-recent-bills-table"]')

      // Sidebar hides deferred custom/payment-cards, shows primary Payment Bills
      assert.equal(await page.locator('[data-testid="nav-payment-bills"]').count(), 1)
      assert.equal(await page.locator('[data-testid="nav-orders-custom"]').count(), 0)
      assert.equal(await page.locator('[data-testid="nav-orders-payment-cards"]').count(), 0)
      assert.equal(await page.locator('[data-testid="header-new-payment-card"]').count(), 0)
      assert.equal(await page.locator('[data-testid="header-new-payment-bill"]').count(), 1)

      // Dashboard hides custom/cards KPIs and shows real 22 bills / $3,059 breakdown
      assert.equal(await page.locator('[data-testid="kpi-custom-orders"]').count(), 0)
      assert.equal(await page.locator('[data-testid="kpi-payment-cards"]').count(), 0)
      assert.equal(
        await page.locator('[data-testid="dashboard-shanghai-date"]').textContent(),
        '2026-12-20 · 北京时间 (UTC+8)'
      )
      const dashboardKpiText = await page.locator('[data-testid="kpi-today-paid"]').textContent()
      assert.ok(dashboardKpiText?.includes('今日实付'), `Expected 今日实付 in ${dashboardKpiText}`)
      assert.ok(!dashboardKpiText?.includes('上海今日实付'), `Unexpected 上海今日实付 in ${dashboardKpiText}`)
      const dashboardTableHead = await page
        .locator('[data-testid="dashboard-recent-bills-table"] thead')
        .textContent()
      assert.ok(
        dashboardTableHead?.includes('实付时间 (UTC+8)'),
        `Expected 实付时间 (UTC+8) in ${dashboardTableHead}`
      )
      assert.ok(
        !dashboardTableHead?.includes('实付时间 (上海)'),
        `Unexpected 实付时间 (上海) in ${dashboardTableHead}`
      )
      assert.equal(await page.locator('[data-testid="dashboard-today-gross"]').textContent(), '$3,059')
      assert.ok((await page.locator('[data-testid="dashboard-today-count"]').textContent())?.includes('22'))
      const breakdown = await page.locator('[data-testid="dashboard-today-breakdown"]').textContent()
      assert.ok(breakdown?.includes('7') && breakdown.includes('$750'), `Expected A 7/$750 in ${breakdown}`)
      assert.ok(breakdown?.includes('15') && breakdown.includes('$2,309'), `Expected B 15/$2,309 in ${breakdown}`)

      // P2-3: Dashboard "最近实付账单" MUST exclude unpaid bills (#200027) while keeping paid bills (#189760, #200025)
      assert.equal(await page.locator('[data-testid="dashboard-bill-row-woo_legacy:woo_189760_tx1"]').count(), 1)
      assert.equal(await page.locator('[data-testid="dashboard-bill-row-medusa_invoice:200025"]').count(), 1)
      assert.equal(await page.locator('[data-testid="dashboard-bill-row-medusa_invoice:200027"]').count(), 0)

      // Verify dashboard links point to /payment-bills (preserving Nginx /app/invoices for legacy page)
      assert.equal(
        await page.locator('[data-testid="dashboard-new-bill-btn"]').getAttribute('href'),
        '/payment-bills?action=new'
      )
      assert.equal(
        await page.locator('[data-testid="dashboard-all-bills-btn"]').getAttribute('href'),
        '/payment-bills'
      )
      assert.equal(
        await page.locator('[data-testid="header-new-payment-bill"]').getAttribute('href'),
        '/payment-bills?action=new'
      )

      await assertZeroBackdropBlur('Dashboard default mode')
      await page.screenshot({ path: SHOT_DASHBOARD, fullPage: true })
    })

    await t.test('3. Orders page hides custom tabs, separates Payment & Risk columns, and never flags settled clear invoice as review', async () => {
      await page.click('[data-testid="nav-orders-all"]')
      await page.waitForSelector('[data-testid="orders-table"]')
      assert.equal(await page.locator('[data-testid="tab-orders-custom"]').count(), 0)
      assert.equal(await page.locator('[data-testid="tab-orders-custom-ready"]').count(), 0)

      const settledInvRow = await page.locator('[data-testid="order-row-INV-200025"]').textContent()
      assert.ok(settledInvRow?.includes('已结清'), `Expected 已结清 on settled invoice row, got ${settledInvRow}`)
      assert.ok(settledInvRow?.includes('正常'), `Expected 正常 risk status on settled clear invoice, got ${settledInvRow}`)
      assert.ok(!settledInvRow?.includes('待人工复核'), `Settled clear invoice must NOT show 待人工复核: ${settledInvRow}`)

      const reviewStdRow = await page.locator('[data-testid="order-row-#501"]').textContent()
      assert.ok(reviewStdRow?.includes('需复核'), `Review order should show 需复核 in Risk column: ${reviewStdRow}`)
    })

    await t.test('4. Primary /payment-bills workbench: KPIs, search, filters, Path A full lifecycle, Path B read-only, mixed PDF export & 2x shots', async () => {
      await page.click('[data-testid="nav-payment-bills"]')
      await page.waitForURL(u => u.pathname === '/payment-bills')
      await page.waitForSelector('[data-testid="payment-bills-table"]')

      // Verify Today Paid KPI: 22 bills / $3,059 (A 7/$750 + B 15/$2,309) + Beijing Time (UTC+8) copy
      assert.equal(
        await page.locator('[data-testid="bills-shanghai-date"]').textContent(),
        '2026-12-20 · 北京时间 (UTC+8)'
      )
      const billsKpiText = await page.locator('[data-testid="bills-kpi-today"]').textContent()
      assert.ok(billsKpiText?.includes('今日实付'), `Expected 今日实付 in ${billsKpiText}`)
      assert.ok(!billsKpiText?.includes('上海今日实付'), `Unexpected 上海今日实付 in ${billsKpiText}`)
      const billsTableHead = await page
        .locator('[data-testid="payment-bills-table"] thead')
        .textContent()
      assert.ok(
        billsTableHead?.includes('实付时间 (UTC+8)'),
        `Expected 实付时间 (UTC+8) in ${billsTableHead}`
      )
      assert.ok(
        !billsTableHead?.includes('实付时间 (上海)'),
        `Unexpected 实付时间 (上海) in ${billsTableHead}`
      )
      assert.equal(await page.locator('[data-testid="bills-today-gross"]').textContent(), '$3,059')
      assert.ok((await page.locator('[data-testid="bills-today-count"]').textContent())?.includes('22'))
      const kpiBreak = await page.locator('[data-testid="bills-today-breakdown"]').textContent()
      assert.ok(kpiBreak?.includes('7') && kpiBreak.includes('$750'))
      assert.ok(kpiBreak?.includes('15') && kpiBreak.includes('$2,309'))

      await assertZeroBackdropBlur('Payment Bills workbench')
      const tableOverflow = await page.evaluate(() => {
        const table = document.querySelector('[data-testid="payment-bills-table"]')
        const container = table?.parentElement
        if (!table || !container) return { ok: false, diff: -1 }
        return {
          ok: container.scrollWidth <= container.clientWidth + 1,
          diff: container.scrollWidth - container.clientWidth,
        }
      })
      assert.equal(
        tableOverflow.ok,
        true,
        `Payment Bills table should fit within 1440px desktop without horizontal clipping (overflow=${tableOverflow.diff}px)`
      )
      await page.screenshot({ path: SHOT_INVOICES, fullPage: true })

      // Full-field search (#189760) & clear
      await page.fill('[data-testid="bills-search-input"]', '#189760')
      await page.click('[data-testid="bills-search-submit"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="bill-row-"]').length === 1
      )
      assert.equal(await page.locator('[data-testid="bill-row-woo_legacy:woo_189760_tx1"]').count(), 1)
      await page.click('[data-testid="bills-search-clear"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="bill-row-"]').length === 3
      )

      // Path B (woo_legacy) strict read-only inspection
      await page.click('[data-testid="bill-row-woo_legacy:woo_189760_tx1"]')
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      await page.waitForSelector('[data-testid="detail-woo-readonly-badge"]')
      await page.waitForSelector('[data-testid="detail-woo-receipt-events"]')
      const wooSheetText = await page.locator('[data-testid="payment-bill-detail-sheet"]').textContent()
      assert.ok(wooSheetText?.includes('OCN-DECLINED-001'), 'Expected declined receipt event')
      assert.ok(wooSheetText?.includes('WOO-PP-189760-CAP'), 'Expected captured receipt event')
      assert.ok(wooSheetText?.includes('UNKNOWN_GATEWAY_FLAG'), 'Expected unknown risk reason preserved verbatim')
      assert.ok(wooSheetText?.includes('—'), 'Expected null legacy item price rendered as dash')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-resend-email"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-ocean-limit-switch"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-export-pdf"]').count(), 1)
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )

      // Path A (medusa_invoice #200027) full detail + screenshot + audit pagination + Ocean limit + 409 contact edit + resend + void
      await page.click('[data-testid="bill-row-medusa_invoice:200027"]')
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      await page.waitForSelector('[data-testid="detail-copy-payment-url"]')
      await page.waitForSelector('[data-testid="detail-ocean-limit-switch"]')

      await assertZeroBackdropBlur('Payment Bill Detail Sheet')
      await page.screenshot({ path: SHOT_DETAIL, fullPage: false })

      // Audit cursor pagination ("加载更早记录")
      assert.equal(await page.locator('[data-testid="audit-event-aud_200027_2"]').count(), 1)
      assert.equal(await page.locator('[data-testid="audit-event-aud_200027_1"]').count(), 0)
      await page.click('[data-testid="detail-load-earlier-audit"]')
      await page.waitForSelector('[data-testid="audit-event-aud_200027_1"]')
      assert.deepEqual(state.capturedAuditCursors, ['cur_200027_page2'])

      // Single-bill Oceanpayment limit exemption switch
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="detail-ocean-limit-switch"]')
            ?.getAttribute('aria-checked') === 'true'
      )
      assert.deepEqual(state.capturedPolicies, [{ number: '200027', noOceanLimit: true }])

      // Contact update: first save returns 409 conflict -> auto-refreshes contact_version=3 -> second save succeeds
      await page.fill('[data-testid="detail-edit-email"]', 'alex.new@example.com')
      await page.fill('[data-testid="detail-edit-note"]', 'Updated engraving')
      await page.click('[data-testid="detail-save-contact"]')
      await page.waitForSelector('[data-testid="detail-contact-error"]')
      // Wait for post-409 auto-refresh to complete & unlock inputs
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="detail-edit-email"]') as HTMLInputElement | null
        return Boolean(el && !el.disabled && el.value === 'alex.chen@example.com')
      })
      await page.fill('[data-testid="detail-edit-email"]', 'alex.new@example.com')
      await page.fill('[data-testid="detail-edit-note"]', 'Updated engraving')
      await page.click('[data-testid="detail-save-contact"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="detail-contact-error"]').length === 0
      )
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="detail-edit-email"]') as HTMLInputElement | null
        return Boolean(el && !el.disabled && el.value === 'alex.new@example.com')
      })
      assert.equal(state.capturedContactSaves.length, 2)
      assert.equal(state.capturedContactSaves[1].body.contact_version, 3)

      // Resend email (UUID Idempotency-Key)
      await page.click('[data-testid="detail-resend-email"]')
      await page.waitForFunction(() => true)
      await page.waitForTimeout(250)
      assert.equal(state.capturedResends.length, 1)
      assert.match(
        state.capturedResends[0].idempotencyKey || '',
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
      )

      // Void bill with confirmation dialog
      await page.click('[data-testid="detail-void-btn"]')
      await page.waitForSelector('[data-testid="void-bill-dialog"]')
      await page.click('[data-testid="void-bill-confirm"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="detail-void-btn"]').length === 0
      )
      assert.deepEqual(state.capturedVoids, ['200027'])
      await page.keyboard.press('Escape')

      // Create new payment bill (expand multi-line + Idempotency-Key + receipt card)
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      assert.equal(await page.inputValue('[data-testid="create-bill-title"]'), 'Custom Piece')
      await page.fill('[data-testid="create-bill-amount"]', '200')
      await page.click('[data-testid="create-bill-add-line"]')
      await page.waitForSelector('[data-testid="create-bill-multiline"]')
      await page.fill('[data-testid="create-bill-line-title-1"]', 'Express DHL Upgrade')
      await page.fill('[data-testid="create-bill-line-price-1"]', '35')
      await page.fill('[data-testid="create-bill-email"]', 'vip@example.com')
      assert.equal(await page.locator('[data-testid="create-bill-live-total"]').textContent(), '$235.00')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="created-bill-receipt"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      const createdUrl = await page.inputValue('[data-testid="created-bill-payment-url"]')
      assert.equal(createdUrl.includes('/payit/200030/'), true, 'Expected authoritative share payment URL')
      // P2-4: Receipt email note MUST NOT claim "已排队" without queue confirmation
      const receiptEmailText = await page.locator('[data-testid="created-bill-email-info"]').textContent()
      assert.ok(receiptEmailText?.includes('vip@example.com'), 'Expected recipient email on receipt')
      assert.ok(!receiptEmailText?.includes('已排队'), `Must not claim email queued without confirmation: ${receiptEmailText}`)
      assert.equal(state.capturedCreates.length, 1)
      assert.match(
        state.capturedCreates[0].idempotencyKey || '',
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
      )
      await page.keyboard.press('Escape')

      // Mixed A + B selection & batch PDF export
      await page.click('[data-testid="bill-checkbox-medusa_invoice:200025"]')
      await page.click('[data-testid="bill-checkbox-woo_legacy:woo_189760_tx1"]')
      await page.waitForSelector('[data-testid="bills-bulk-bar"]')
      assert.ok((await page.locator('[data-testid="bills-selected-count"]').textContent())?.includes('2 / 20'))

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('[data-testid="bills-export-pdf-btn"]'),
      ])
      assert.equal(download.suggestedFilename(), '365d4u-payment-bills.pdf')
      assert.equal(state.capturedPdfRequests.length, 1)
      assert.equal(state.capturedPdfRequests[0].accept, 'application/pdf')
      assert.deepEqual(state.capturedPdfRequests[0].items, [
        { source: 'medusa_invoice', ref: '200025' },
        { source: 'woo_legacy', ref: 'woo_189760_tx1' },
      ])
    })

    await t.test('5. Staff permissions page displays updated Payment Bills labels in ZH & EN', async () => {
      await page.goto(`${defaultOrigin}/settings/staff`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="staff-main-tab-employees"]')
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.waitForSelector('[data-testid="employee-manage-btn-0"]')
      await page.click('[data-testid="employee-manage-btn-0"]')
      await page.waitForSelector('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-tab-direct"]')
      await page.waitForSelector('[data-testid="employee-direct-perm-checkbox-invoices"]')

      const zhMatrixText = (await page.locator('[data-testid="employee-direct-perm"]').textContent()) || ''
      assert.ok(zhMatrixText.includes('账单与发票'), `Expected 账单与发票 in ZH matrix, got ${zhMatrixText}`)
      assert.ok(zhMatrixText.includes('开具发票'), `Expected 开具发票 in ZH matrix, got ${zhMatrixText}`)
      assert.ok(!zhMatrixText.includes('历史发票归档'), 'Must not show old 历史发票归档 label')
      assert.ok(!zhMatrixText.includes('允许创建历史发票'), 'Must not show old 允许创建历史发票 label')

      // Switch to EN and verify English permission labels too
      await page.keyboard.press('Escape')
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.click('[data-testid="employee-manage-btn-0"]')
      await page.waitForSelector('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-tab-direct"]')
      await page.waitForSelector('[data-testid="employee-direct-perm-checkbox-invoices"]')
      const enMatrixText = (await page.locator('[data-testid="employee-direct-perm"]').textContent()) || ''
      assert.ok(enMatrixText.includes('Invoices & Billing'), `Expected Invoices & Billing in EN matrix, got ${enMatrixText}`)
      assert.ok(enMatrixText.includes('Create Invoices'), `Expected Create Invoices in EN matrix, got ${enMatrixText}`)

      // Restore ZH locale for subsequent regression subtests
      await page.keyboard.press('Escape')
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-zh"]')
    })

    await t.test('5b. Codex P1-1..P1-6 & P2-1..P2-5 Regressions: cross-bill delayed write, void+503, create idempotency/replay, single-source scope, refreshTick, URL back/forward, custom dates & anomalies', async () => {
      // Navigate to /payment-bills?action=new to test P1-3, P1-4, P2-1, P2-4
      await page.goto(`${defaultOrigin}/payment-bills?action=new`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')

      // P1-3: First create returns 503 -> close sheet -> reopen -> draft & Idempotency-Key MUST be preserved!
      state.failNextCreateWith503 = true
      const createsBefore503 = state.capturedCreates.length
      await page.fill('[data-testid="create-bill-title"]', 'Idempotent Ring')
      await page.fill('[data-testid="create-bill-amount"]', '180')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="create-bill-error"]')
      const firstKey = state.capturedCreates[createsBefore503].idempotencyKey

      // Close sheet and reopen: pending recovery banner & draft restored
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-bill-pending-recovery"]')
      assert.equal(await page.inputValue('[data-testid="create-bill-title"]'), 'Idempotent Ring')
      assert.equal(await page.inputValue('[data-testid="create-bill-amount"]'), '180')

      // Retry unchanged while holding POST in flight -> verify Esc CANNOT close while submitting (P1-3)
      state.armHoldNextCreate()
      await page.click('[data-testid="create-bill-submit"]')
      await state.createStartedPromise
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
      assert.equal(await page.locator('[data-testid="create-payment-bill-sheet"]').count(), 1, 'Esc must not close create sheet while submitting')

      // Release held create POST -> verify EXACT SAME Idempotency-Key reused!
      state.releaseHeldCreate?.()
      await page.waitForSelector('[data-testid="created-bill-receipt"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      const secondKey = state.capturedCreates[createsBefore503 + 1].idempotencyKey
      assert.equal(secondKey, firstKey, 'Retry after close/reopen on unconfirmed 503 MUST reuse exact same Idempotency-Key')

      // P2-1: Click "查看账单详情" from ?action=new -> atomically removes action=new and sets bill=...
      await page.click('[data-testid="created-bill-view-detail"]')
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      await page.waitForURL(
        u => !u.searchParams.has('action') && u.searchParams.get('bill') === 'medusa_invoice:200031'
      )
      const urlAfterView = new URL(page.url())
      assert.equal(urlAfterView.searchParams.has('action'), false, 'action=new MUST be removed when navigating to bill detail')
      assert.equal(urlAfterView.searchParams.get('bill'), 'medusa_invoice:200031')

      // Reload page -> ONLY detail sheet opens, NOT create sheet!
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      assert.equal(await page.locator('[data-testid="create-payment-bill-sheet"]').count(), 0)

      // P1-1 & P1-6: Hold Ocean limit POST on #200031 -> Esc -> open Woo #189760 -> search #189760 -> release POST!
      state.armHoldNextPolicy()
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await state.policyStartedPromise
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // Search #189760 so list has 1 row, then open Woo #189760
      await page.fill('[data-testid="bills-search-input"]', '#189760')
      await page.click('[data-testid="bills-search-submit"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="bill-row-"]').length === 1)
      await page.click('[data-testid="bill-row-woo_legacy:woo_189760_tx1"]')
      await page.waitForSelector('[data-testid="detail-woo-readonly-badge"]')

      const detailGetsBeforeRelease = state.capturedDetailGets.length
      state.releaseHeldPolicy?.()
      await page.waitForTimeout(350)

      // P1-1: Woo #189760 drawer MUST NOT be overwritten by #200031, and NO GET fired for #200031!
      assert.equal(await page.locator('[data-testid="detail-woo-readonly-badge"]').count(), 1)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      const postReleaseDetailGets = state.capturedDetailGets.slice(detailGetsBeforeRelease)
      assert.equal(postReleaseDetailGets.includes('medusa_invoice:200031'), false, 'Delayed write on closed bill MUST NOT re-GET old bill')

      // P1-6: Active search #189760 MUST NOT be overwritten by delayed write refresh!
      assert.equal(await page.locator('[data-testid^="bill-row-"]').count(), 1, 'Delayed write refresh MUST preserve active search #189760')
      assert.equal(await page.locator('[data-testid="bill-row-woo_legacy:woo_189760_tx1"]').count(), 1)

      // P2-1: Browser Back removes ?bill= and closes detail drawer; Forward reopens it!
      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.goForward()
      await page.waitForSelector('[data-testid="detail-woo-readonly-badge"]')
      await page.keyboard.press('Escape')
      await page.click('[data-testid="bills-search-clear"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="bill-row-"]').length >= 4)

      // P1-1 (A -> another A & same-bill close/reopen):
      // Hold Ocean limit POST on #200031 -> Esc -> open another A (#200025) -> release -> stays #200025 with 0 GETs for #200031
      await page.click('[data-testid="bill-row-medusa_invoice:200031"]')
      await page.waitForSelector('[data-testid="detail-ocean-limit-switch"]')
      state.armHoldNextPolicy()
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await state.policyStartedPromise
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.click('[data-testid="bill-row-medusa_invoice:200025"]')
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      const getsBeforeOtherA = state.capturedDetailGets.length
      state.releaseHeldPolicy?.()
      await page.waitForTimeout(300)
      const otherASheetText = await page.locator('[data-testid="payment-bill-detail-sheet"]').textContent()
      assert.ok(otherASheetText?.includes('INV-200025'), `Expected sheet to remain on INV-200025, got ${otherASheetText}`)
      assert.equal(state.capturedDetailGets.slice(getsBeforeOtherA).includes('medusa_invoice:200031'), false)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // R2 P1-1: Same-bill close/reopen while Ocean POST is in flight MUST sync the reopened sheet to the new authoritative state!
      await page.click('[data-testid="bill-row-medusa_invoice:200031"]')
      await page.waitForSelector('[data-testid="detail-ocean-limit-switch"]')
      const checkedBeforeSameReopen = await page
        .locator('[data-testid="detail-ocean-limit-switch"]')
        .getAttribute('aria-checked')
      const expectedAfterToggle = checkedBeforeSameReopen === 'true' ? 'false' : 'true'
      state.armHoldNextPolicy()
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await state.policyStartedPromise
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.click('[data-testid="bill-row-medusa_invoice:200031"]')
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      state.releaseHeldPolicy?.()
      await page.waitForFunction(
        expected =>
          document
            .querySelector('[data-testid="detail-ocean-limit-switch"]')
            ?.getAttribute('aria-checked') === expected &&
          !document
            .querySelector('[data-testid="detail-ocean-limit-switch"]')
            ?.hasAttribute('disabled'),
        expectedAfterToggle
      )
      // Clicking again after sync MUST send the opposite boolean (proving no stale no_ocean_limit!)
      const policiesBeforeSecondClick = state.capturedPolicies.length
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await page.waitForFunction(
        expected =>
          document
            .querySelector('[data-testid="detail-ocean-limit-switch"]')
            ?.getAttribute('aria-checked') === expected,
        checkedBeforeSameReopen
      )
      assert.equal(
        state.capturedPolicies[policiesBeforeSecondClick].noOceanLimit,
        checkedBeforeSameReopen === 'true',
        'Subsequent toggle after same-bill reopen MUST flip from synced authoritative state'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // P1-2: Void #200031 while next detail GET returns 503 -> links/writes removed IMMEDIATELY + refresh error & reload button visible!
      await page.click('[data-testid="bill-row-medusa_invoice:200031"]')
      await page.waitForSelector('[data-testid="detail-copy-payment-url"]')
      state.failNextDetailGetFor = 'medusa_invoice:200031'
      await page.click('[data-testid="detail-void-btn"]')
      await page.waitForSelector('[data-testid="void-bill-dialog"]')
      await page.click('[data-testid="void-bill-confirm"]')
      await page.waitForSelector('[data-testid="detail-refresh-error"]')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0, 'Voided bill MUST immediately hide payment link even if refresh GET 503s')
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0)
      await page.click('[data-testid="detail-reload-btn"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-refresh-error"]').length === 0)
      await page.keyboard.press('Escape')

      // P1-2 (409 status change) & P1-3 (fresh Idempotency-Key after confirmed create):
      const createsBeforeStatus409 = state.capturedCreates.length
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.fill('[data-testid="create-bill-title"]', 'Status 409 Bill')
      await page.fill('[data-testid="create-bill-amount"]', '99')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      assert.notEqual(
        state.capturedCreates[createsBeforeStatus409].idempotencyKey,
        secondKey,
        'Independent creation after confirmed success MUST use a brand-new Idempotency-Key'
      )
      await page.click('[data-testid="created-bill-view-detail"]')
      await page.waitForSelector('[data-testid="detail-edit-email"]')
      state.returnStatusConflictPaidOnceFor = '200032'
      await page.fill('[data-testid="detail-edit-email"]', 'late@example.com')
      await page.click('[data-testid="detail-save-contact"]')
      await page.waitForSelector('[data-testid="detail-status-conflict-notice"]')
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0, 'Paid bill must hide edit form after 409 refresh')
      await page.keyboard.press('Escape')

      // P1-4: Authoritative detail 503 after create hides payment URL / copy / open & shows error + retry!
      state.failNextDetailGetFor = 'medusa_invoice:200033'
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.fill('[data-testid="create-bill-title"]', 'Detail 503 Piece')
      await page.fill('[data-testid="create-bill-amount"]', '75')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="created-bill-detail-error"]')
      assert.equal(await page.locator('[data-testid="created-bill-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="created-bill-copy-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="created-bill-open-url"]').count(), 0)
      await page.click('[data-testid="created-bill-retry-detail"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      await page.keyboard.press('Escape')

      // P1-4: Idempotent replay returns paid bill with legacy URL -> authoritative detail forbids copy & displays 已实付!
      state.replayPaidNextCreate = true
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.fill('[data-testid="create-bill-title"]', 'Replay Paid Piece')
      await page.fill('[data-testid="create-bill-amount"]', '150')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="created-bill-no-link-notice"]')
      const replayText = await page.locator('[data-testid="created-bill-receipt"]').textContent()
      assert.ok(replayText?.includes('已实付'), `Expected 已实付 on paid replay receipt, got ${replayText}`)
      assert.equal(await page.locator('[data-testid="created-bill-copy-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="created-bill-open-url"]').count(), 0)
      await page.keyboard.press('Escape')

      // P2-2: Clicking "自定义" does NOT fire empty custom request; inverted range hides stale table!
      const queriesBeforeCustom = state.capturedQueries.length
      await page.click('[data-testid="bills-date-custom"]')
      await page.waitForSelector('[data-testid="bills-custom-date-hint"]')
      await page.waitForTimeout(200)
      assert.equal(state.capturedQueries.length, queriesBeforeCustom, 'Clicking Custom with empty dates MUST NOT fire 400 GET')

      await page.fill('[data-testid="bills-paid-from"]', '2026-12-20')
      await page.fill('[data-testid="bills-paid-to"]', '2026-12-10')
      await page.waitForSelector('[data-testid="bills-custom-date-error"]')
      assert.equal(await page.locator('[data-testid="payment-bills-table"]').count(), 0, 'Stale table must be hidden on invalid date range')
      assert.equal(state.capturedQueries.filter(q => q.paid_from === '2026-12-20' && q.paid_to === '2026-12-10').length, 0)

      await page.fill('[data-testid="bills-paid-from"]', '2026-12-19')
      await page.fill('[data-testid="bills-paid-to"]', '2026-12-20')
      await page.waitForSelector('[data-testid="payment-bills-table"]')
      assert.ok(state.capturedQueries.some(q => q.date_preset === 'custom' && q.paid_from === '2026-12-19' && q.paid_to === '2026-12-20'))

      // P2-5: Dashboard anomalies >= 50 shows "至少有 50 笔", and 503 shows explicit error banner!
      state.anomaliesMode = 'full_page_50'
      await page.goto(`${defaultOrigin}/`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="dashboard-alerts-banner"]')
      const anom50Text = await page.locator('[data-testid="dashboard-alerts-banner"]').textContent()
      assert.ok(anom50Text?.includes('至少有 50 笔'), `Expected 至少有 50 笔 for full 50-item page, got ${anom50Text}`)

      state.anomaliesMode = 'error_503'
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="dashboard-anomalies-error-banner"]')
      state.anomaliesMode = 'empty'

      // P1-5: Single-source invoices_only staff: hides Woo subtotal, hides source dropdown, hides standard orders KPI, blocks Woo deep link with 0 GETs!
      state.actorRole = 'invoices_only'
      await page.goto(`${defaultOrigin}/`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="dashboard-today-breakdown"]')
      assert.equal(await page.locator('[data-testid="kpi-standard-orders"]').count(), 0, 'invoices-only staff must not see empty standard orders KPI card')
      const invOnlyDashBreak = await page.locator('[data-testid="dashboard-today-breakdown"]').textContent()
      assert.ok(invOnlyDashBreak?.includes('人工账单') && !invOnlyDashBreak.includes('历史账单'), `Expected only 人工账单 subtotal, got ${invOnlyDashBreak}`)

      state.capturedDetailGets.length = 0
      await page.goto(`${defaultOrigin}/payment-bills?bill=woo_legacy:woo_189760_tx1`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="bill-deeplink-forbidden"]')
      assert.equal(await page.locator('[data-testid="bills-filter-source"]').count(), 0, 'Single-source staff must not see multi-source dropdown')
      const invOnlyBreak = await page.locator('[data-testid="bills-today-breakdown"]').textContent()
      assert.ok(invOnlyBreak?.includes('人工账单') && !invOnlyBreak.includes('历史账单'), `Expected only 人工账单 on /payment-bills, got ${invOnlyBreak}`)
      assert.equal(
        state.capturedDetailGets.filter(k => k.startsWith('woo_legacy:')).length,
        0,
        'Unauthorized Woo deep link MUST NOT fire detail GET'
      )

      // P1-5: Single-source orders_only staff: hides Manual Bills subtotal & blocks medusa_invoice deep link with 0 GETs!
      state.actorRole = 'orders_only'
      state.capturedDetailGets.length = 0
      await page.goto(`${defaultOrigin}/payment-bills?bill=medusa_invoice:200025`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="bill-deeplink-forbidden"]')
      const ordOnlyBreak = await page.locator('[data-testid="bills-today-breakdown"]').textContent()
      assert.ok(ordOnlyBreak?.includes('历史账单') && !ordOnlyBreak.includes('人工账单'), `Expected only 历史账单 on /payment-bills, got ${ordOnlyBreak}`)
      assert.equal(
        state.capturedDetailGets.filter(k => k.startsWith('medusa_invoice:')).length,
        0,
        'Unauthorized medusa_invoice deep link MUST NOT fire detail GET'
      )

      state.actorRole = 'superadmin'
    })

    await t.test('5c. Codex R2 Regressions: P1-1 same-bill reopen (void/contact), P1-2 all 4 write 409s + reload preserves notice, P1-3 Back+Forward create transitions to receipt, P2-1 dual-param close, P2-2 empty custom date suspends page 2', async () => {
      await page.goto(`${defaultOrigin}/payment-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="payment-bills-table"]')

      // Helper: create a fresh unpaid bill with email and return its display_id
      const createFreshUnpaidBill = async (title: string, amount: string, email: string): Promise<string> => {
        await page.click('[data-testid="payment-bills-new-btn"]')
        await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
        await page.fill('[data-testid="create-bill-title"]', title)
        await page.fill('[data-testid="create-bill-amount"]', amount)
        await page.fill('[data-testid="create-bill-email"]', email)
        await page.click('[data-testid="create-bill-submit"]')
        await page.waitForSelector('[data-testid="created-bill-payment-url"]')
        const receiptText = (await page.locator('[data-testid="created-bill-receipt"]').textContent()) || ''
        const m = /INV-(\d+)/.exec(receiptText)
        assert.ok(m, `Expected created bill number in receipt, got ${receiptText}`)
        const num = m[1]
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
        return num
      }

      // 1) P1-1 (Void same-bill close + reopen): Void held -> close -> reopen -> Copy Link hidden while voiding -> release -> immediately canceled & locked even on 503 reload!
      const voidReopenNum = await createFreshUnpaidBill('R2 Void Reopen Bill', '110', 'void-reopen@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${voidReopenNum}"]`)
      await page.waitForSelector('[data-testid="detail-copy-payment-url"]')
      state.armHoldNextVoid()
      await page.click('[data-testid="detail-void-btn"]')
      await page.waitForSelector('[data-testid="void-bill-dialog"]')
      await page.click('[data-testid="void-bill-confirm"]')
      await state.voidStartedPromise

      // Close sheet via Browser Back (or Esc) & reopen SAME bill while Void POST is still in flight
      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.click(`[data-testid="bill-row-medusa_invoice:${voidReopenNum}"]`)
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      // Wait for initial reopen GET to settle, verify Copy Link is ALREADY hidden while voiding!
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-loading"]').length === 0)
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0, 'Reopened bill with in-flight void MUST NOT show copy link')

      // Make post-void reload fail with 503 -> verify Copy Link stays revoked and refresh error + reload appear!
      state.failNextDetailGetFor = `medusa_invoice:${voidReopenNum}`
      state.releaseHeldVoid?.()
      await page.waitForSelector('[data-testid="detail-refresh-error"]')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0)
      await page.click('[data-testid="detail-reload-btn"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-refresh-error"]').length === 0)
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 2) P1-1 (Contact 409 version conflict same-bill close + reopen): Contact POST held -> close -> reopen -> release 409 -> reopened sheet reloads contact_version=2!
      const contactReopenNum = await createFreshUnpaidBill('R2 Contact Reopen Bill', '120', 'contact-reopen@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${contactReopenNum}"]`)
      await page.waitForSelector('[data-testid="detail-edit-email"]')
      state.armHoldNextContact()
      state.returnVersionConflictOnceFor = contactReopenNum
      await page.fill('[data-testid="detail-edit-email"]', 'updated-reopen@example.com')
      await page.click('[data-testid="detail-save-contact"]')
      await state.contactStartedPromise

      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.click(`[data-testid="bill-row-medusa_invoice:${contactReopenNum}"]`)
      await page.waitForSelector('[data-testid="detail-edit-email"]')

      state.releaseHeldContact?.()
      await page.waitForSelector('[data-testid="detail-contact-error"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="detail-edit-email"]') as HTMLInputElement | null
        return Boolean(el && !el.disabled && el.value === 'contact-reopen@example.com')
      })
      const savesBeforeRetry = state.capturedContactSaves.length
      await page.fill('[data-testid="detail-edit-email"]', 'updated-reopen@example.com')
      await page.click('[data-testid="detail-save-contact"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-contact-error"]').length === 0)
      assert.equal(
        state.capturedContactSaves[savesBeforeRetry].body.contact_version,
        2,
        'Reopened sheet after late 409 version conflict MUST sync contact_version to 2'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 3) P1-2 (All 4 write entries status-change 409 + immediate revoke BEFORE slow/503 GET + Reload preserves notice):
      // 3a) Edit Contact 409 with held GET -> immediate revoke BEFORE GET returns -> 503 -> Reload -> notice preserved!
      const contact409Num = await createFreshUnpaidBill('R2 Contact 409 Bill', '130', 'c409@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${contact409Num}"]`)
      await page.waitForSelector('[data-testid="detail-copy-payment-url"]')
      state.returnStatusConflictPaidOnceFor = contact409Num
      state.armHoldNextDetailGetFor(`medusa_invoice:${contact409Num}`)
      state.failNextDetailGetFor = `medusa_invoice:${contact409Num}`
      await page.fill('[data-testid="detail-edit-email"]', 'c409-new@example.com')
      await page.click('[data-testid="detail-save-contact"]')
      await state.detailGetStartedPromise
      // While follow-up GET is still PAUSED, copy link and write controls MUST ALREADY be revoked and notice visible!
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0, 'Copy link must vanish IMMEDIATELY on 409 before reload completes')
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)
      // Release held GET -> returns 503 -> refresh error appears, notice preserved, copy link still gone
      state.releaseHeldDetailGet?.()
      await page.waitForSelector('[data-testid="detail-refresh-error"]')
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      // Click Reload -> GET succeeds -> refresh error clears, 409 notice STILL preserved!
      await page.click('[data-testid="detail-reload-btn"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-refresh-error"]').length === 0)
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1, 'Reload after 409 MUST preserve status conflict notice')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 3b) Resend 409 INVOICE_PAID
      const resend409Num = await createFreshUnpaidBill('R2 Resend 409 Bill', '131', 'r409@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${resend409Num}"]`)
      await page.waitForSelector('[data-testid="detail-resend-email"]')
      state.return409PaidOnResendOnceFor = resend409Num
      await page.click('[data-testid="detail-resend-email"]')
      await page.waitForSelector('[data-testid="detail-status-conflict-notice"]')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-resend-email"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 3c) Void 409 INVOICE_PAID
      const void409Num = await createFreshUnpaidBill('R2 Void 409 Bill', '132', 'v409@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${void409Num}"]`)
      await page.waitForSelector('[data-testid="detail-void-btn"]')
      state.return409PaidOnVoidOnceFor = void409Num
      await page.click('[data-testid="detail-void-btn"]')
      await page.waitForSelector('[data-testid="void-bill-dialog"]')
      await page.click('[data-testid="void-bill-confirm"]')
      await page.waitForSelector('[data-testid="detail-status-conflict-notice"]')
      assert.equal(await page.locator('[data-testid="void-bill-dialog"]').count(), 0, 'Void dialog must close on 409')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 3d) Ocean Limit 409 INVOICE_PAID
      const policy409Num = await createFreshUnpaidBill('R2 Policy 409 Bill', '133', 'p409@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${policy409Num}"]`)
      await page.waitForSelector('[data-testid="detail-ocean-limit-switch"]')
      state.return409PaidOnPolicyOnceFor = policy409Num
      await page.click('[data-testid="detail-ocean-limit-switch"]')
      await page.waitForSelector('[data-testid="detail-status-conflict-notice"]')
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-ocean-limit-switch"]').count(), 0)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)

      // 4) P1-3 (Create in-flight + Browser Back + Browser Forward -> late 201 transitions straight into Receipt, NEVER unlocks duplicate new-key submit!):
      const createsBeforeBF = state.capturedCreates.length
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      await page.fill('[data-testid="create-bill-title"]', 'R2 BackForward Piece')
      await page.fill('[data-testid="create-bill-amount"]', '245')
      state.armHoldNextCreate()
      await page.click('[data-testid="create-bill-submit"]')
      await state.createStartedPromise

      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
      await page.goForward()
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      await page.waitForSelector('[data-testid="create-bill-pending-recovery"]')
      assert.equal(await page.locator('[data-testid="create-bill-start-fresh"]').count(), 0, 'Start fresh must be hidden while intent is in flight')

      state.releaseHeldCreate?.()
      await page.waitForSelector('[data-testid="created-bill-receipt"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      assert.equal(await page.locator('[data-testid="create-bill-amount"]').count(), 0, 'Completed Back+Forward intent MUST NOT unlock form for duplicate submit')
      assert.equal(state.capturedCreates.length, createsBeforeBF + 1)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)

      // 5) P2-1 (Legacy dual-param URL ?action=new&bill=medusa_invoice:200025&q=200025 normalizes & single Esc closes both!):
      await page.goto(`${defaultOrigin}/payment-bills?action=new&bill=medusa_invoice:200025&q=200025`, {
        waitUntil: 'networkidle',
      })
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      await page.waitForURL(
        u =>
          !u.searchParams.has('action') &&
          u.searchParams.get('bill') === 'medusa_invoice:200025' &&
          u.searchParams.get('q') === '200025'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
      await page.waitForTimeout(150)
      assert.equal(await page.locator('[data-testid="create-payment-bill-sheet"]').count(), 0, 'Closing dual-param detail must NEVER pop open create sheet')

      // 6) P2-2 (Empty custom date on Page 2 suspends old table, pagination, bulk bar, and filtered summary — 0 invalid GETs!):
      state.extraSyntheticBillsCount = 60
      await page.goto(`${defaultOrigin}/payment-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="payment-bills-table"]')
      await page.click('[data-testid="bills-next-page"]')
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="bills-pagination-summary"]')?.textContent || '').includes('51–')
      )
      const queriesBeforeEmptyCustom = state.capturedQueries.length
      await page.click('[data-testid="bills-date-custom"]')
      await page.waitForSelector('[data-testid="bills-custom-date-pending"]')
      await page.waitForTimeout(200)
      assert.equal(await page.locator('[data-testid="payment-bills-table"]').count(), 0, 'Old page-2 table MUST be hidden when custom date is empty')
      assert.equal(await page.locator('[data-testid="bills-pagination-summary"]').count(), 0, 'Pagination MUST be hidden when custom date is empty')
      assert.equal(await page.locator('[data-testid="bills-bulk-bar"]').count(), 0)
      assert.equal(await page.locator('[data-testid="bills-filtered-count"]').count(), 0, 'Stale filtered totals MUST be suspended when custom date is empty')
      assert.equal(state.capturedQueries.length, queriesBeforeEmptyCustom, 'Empty custom date MUST fire 0 GETs')

      // Enter single start date -> cleanly loads fresh page 1!
      await page.fill('[data-testid="bills-paid-from"]', '2026-12-20')
      await page.waitForSelector('[data-testid="payment-bills-table"]')
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="bills-pagination-summary"]')?.textContent || '').includes('1–')
      )
      state.extraSyntheticBillsCount = 0
      await page.click('[data-testid="bills-date-all"]')
      await page.waitForSelector('[data-testid="payment-bills-table"]')

      // 7) R3 P1: Closed-sheet 201 completion MUST clear pendingRecovery so next New Bill shows NO stale draft/in-flight banner!
      // 7a) 503 -> retry held -> Back closes sheet -> 201 resolves while closed -> click New Bill -> clean blank form, fresh key!
      const createsBeforeR3A = state.capturedCreates.length
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      await page.fill('[data-testid="create-bill-amount"]', '180')
      state.failNextCreateWith503 = true
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="create-bill-error"]')
      const r3Key1 = state.capturedCreates[createsBeforeR3A].idempotencyKey
      assert.ok(r3Key1, 'Expected initial key on 503 attempt')

      state.armHoldNextCreate()
      await page.click('[data-testid="create-bill-submit"]')
      await state.createStartedPromise
      assert.equal(
        state.capturedCreates[createsBeforeR3A + 1].idempotencyKey,
        r3Key1,
        'Retry after 503 must reuse same key'
      )
      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
      const rowsBeforeR3ARelease = await page.locator('[data-testid^="bill-row-"]').count()
      state.releaseHeldCreate?.()
      await page.waitForFunction(
        prevCount => document.querySelectorAll('[data-testid^="bill-row-"]').length > prevCount,
        rowsBeforeR3ARelease
      )

      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      assert.equal(
        await page.locator('[data-testid="create-bill-pending-recovery"]').count(),
        0,
        'Reopening New Bill after closed-sheet 201 MUST NOT show stale 503 recovery banner'
      )
      assert.equal(await page.inputValue('[data-testid="create-bill-amount"]'), '')
      await page.fill('[data-testid="create-bill-amount"]', '185')
      await page.click('[data-testid="create-bill-submit"]')
      await page.waitForSelector('[data-testid="created-bill-payment-url"]')
      assert.notEqual(
        state.capturedCreates[createsBeforeR3A + 2].idempotencyKey,
        r3Key1,
        'Independent create after closed-sheet 201 MUST allocate a fresh Idempotency-Key'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)

      // 7b) Held create -> Back -> Forward (shows in-flight banner) -> Back again -> 201 resolves while closed -> click New Bill -> NO stale in-flight banner!
      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      await page.fill('[data-testid="create-bill-amount"]', '195')
      state.armHoldNextCreate()
      await page.click('[data-testid="create-bill-submit"]')
      await state.createStartedPromise

      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
      await page.goForward()
      await page.waitForSelector('[data-testid="create-bill-pending-recovery"]')
      await page.goBack()
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)

      const rowsBeforeR3BRelease = await page.locator('[data-testid^="bill-row-"]').count()
      state.releaseHeldCreate?.()
      await page.waitForFunction(
        prevCount => document.querySelectorAll('[data-testid^="bill-row-"]').length > prevCount,
        rowsBeforeR3BRelease
      )

      await page.click('[data-testid="payment-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-payment-bill-sheet"]')
      await page.waitForURL(u => u.searchParams.get('action') === 'new')
      assert.equal(
        await page.locator('[data-testid="create-bill-pending-recovery"]').count(),
        0,
        'Reopening New Bill after Back->Forward->Back closed-sheet 201 MUST NOT show stale in-flight banner'
      )
      assert.equal(await page.inputValue('[data-testid="create-bill-amount"]'), '')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="create-payment-bill-sheet"]').length === 0)
      await page.waitForURL(u => !u.searchParams.has('action'))

      // 8) R3 P2: Header refresh button is disabled during slow 409 reload AND preserves status conflict notice across 200 / 503 / retry!
      const headerRefresh409Num = await createFreshUnpaidBill('R3 Header Refresh 409 Bill', '140', 'hr409@example.com')
      await page.click(`[data-testid="bill-row-medusa_invoice:${headerRefresh409Num}"]`)
      await page.waitForSelector('[data-testid="detail-resend-email"]')
      state.return409PaidOnResendOnceFor = headerRefresh409Num
      state.armHoldNextDetailGetFor(`medusa_invoice:${headerRefresh409Num}`)
      await page.click('[data-testid="detail-resend-email"]')
      await state.detailGetStartedPromise

      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(
        await page.locator('[data-testid="detail-header-refresh-btn"]').isDisabled(),
        true,
        'Header refresh button MUST be disabled while slow post-409 reload is in flight'
      )

      state.releaseHeldDetailGet?.()
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="detail-header-refresh-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)

      // Manual header refresh returning 200 MUST keep status conflict notice
      await page.click('[data-testid="detail-header-refresh-btn"]')
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="detail-header-refresh-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })
      assert.equal(
        await page.locator('[data-testid="detail-status-conflict-notice"]').count(),
        1,
        'Manual header refresh after 409 MUST preserve status conflict notice'
      )

      // Manual header refresh returning 503 + Reload button MUST still preserve status conflict notice
      state.failNextDetailGetFor = `medusa_invoice:${headerRefresh409Num}`
      await page.click('[data-testid="detail-header-refresh-btn"]')
      await page.waitForSelector('[data-testid="detail-refresh-error"]')
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)
      await page.click('[data-testid="detail-reload-btn"]')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="detail-refresh-error"]').length === 0)
      assert.equal(await page.locator('[data-testid="detail-status-conflict-notice"]').count(), 1)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0)
    })

    await context.close()

    await t.test('6. NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH=true restores hidden nav & dashboard cards', async () => {
      const flagOnOrigin = `http://127.0.0.1:${flagOnPort}`
      flagOnProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(flagOnPort)], {
        cwd: ADMIN_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
          NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
          STAFF_CONSOLE_ORIGIN: flagOnOrigin,
          NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH: 'true',
        },
        stdio: 'pipe',
      })
      await waitForHttp(`${flagOnOrigin}/login`)

      const flagContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const flagPage = await flagContext.newPage()
      flagPage.setDefaultTimeout(10_000)
      await flagPage.goto(`${flagOnOrigin}/login`, { waitUntil: 'networkidle' })
      await flagPage.fill('#login-email', 'wilson@365d4u.com')
      await flagPage.fill('#login-password', 'secret123')
      await flagPage.click('[data-testid="login-submit"]')
      await flagPage.waitForURL(`${flagOnOrigin}/`)
      await flagPage.waitForSelector('[data-testid="kpi-custom-orders"]')

      assert.equal(await flagPage.locator('[data-testid="nav-payment-bills"]').count(), 1)
      assert.equal(await flagPage.locator('[data-testid="nav-orders-custom"]').count(), 1)
      assert.equal(await flagPage.locator('[data-testid="nav-orders-payment-cards"]').count(), 1)
      assert.equal(await flagPage.locator('[data-testid="header-new-payment-card"]').count(), 1)
      assert.equal(await flagPage.locator('[data-testid="kpi-payment-cards"]').count(), 1)
      await flagContext.close()
    })
  } finally {
    await browser.close()
    const procA = defaultProc as ChildProcess | null
    const procB = flagOnProc as ChildProcess | null
    if (procA && !procA.killed) procA.kill('SIGTERM')
    if (procB && !procB.killed) procB.kill('SIGTERM')
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
