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
    capturedQueries: [] as Array<Record<string, string>>,
    capturedCreates: [] as Array<{ idempotencyKey: string | null; body: Record<string, unknown> }>,
    capturedContactSaves: [] as Array<{ number: string; body: Record<string, unknown> }>,
    capturedResends: [] as Array<{ number: string; idempotencyKey: string | null }>,
    capturedVoids: [] as string[],
    capturedPolicies: [] as Array<{ number: string; noOceanLimit: unknown }>,
    capturedPdfRequests: [] as Array<{ accept: string; items: unknown }>,
    capturedAuditCursors: [] as string[],
  }

  const billAUnpaid: PaymentBillDetail = {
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
      return sendJson(200, {
        grant: superGrant,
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
      const limit = Number(qParams.limit || 50)
      const offset = Number(qParams.offset || 0)

      let filtered = bills.filter(b => {
        if (source && b.source !== source) return false
        if (status && b.payment_status !== status) return false
        if (risk && b.risk_status !== risk) return false
        if (datePreset === 'today_shanghai' && !b.paid_at) return false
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
      return sendJson(200, {
        items: filtered.slice(offset, offset + limit).map(toListItem),
        total: filtered.length,
        limit,
        offset,
        visible_sources: ['medusa_invoice', 'woo_legacy'],
        summary: {
          shanghai_date: '2026-12-20',
          today_paid_count: 22,
          today_paid_gross_cents: 305900,
          today_by_source: {
            medusa_invoice: { count: 7, gross_cents: 75000 },
            woo_legacy: { count: 15, gross_cents: 230900 },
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
      const createdDetail: PaymentBillDetail = {
        source: 'medusa_invoice',
        ref: String(num),
        bill_key: `medusa_invoice:${num}`,
        origin: 'manual',
        display_number: String(num),
        title: rawItems.map(x => x.title).join(', '),
        currency_code: 'usd',
        gross_cents: grossCents,
        captured_cents: 0,
        refunded_cents: 0,
        net_cents: 0,
        payment_status: 'unpaid',
        risk_status: 'clear',
        risk_reasons: [],
        gateway: null,
        transaction_id: null,
        paypal_order_id: null,
        recipient_email: email || null,
        payer_email: null,
        customer_name: null,
        created_at: '2026-12-20T04:00:00.000Z',
        paid_at: null,
        time_basis: 'unpaid',
        created_by: 'usr_super',
        medusa_order_id: `order_inv_${num}`,
        woo_order_number: null,
        capabilities: {
          can_copy_payment_url: true,
          can_edit_contact: true,
          can_resend: true,
          can_void: true,
          can_manage_payment_limit: true,
          can_export_pdf: true,
        },
        note: note || null,
        creator_name: 'Wilson',
        order_status: 'pending',
        items: rawItems.map(x => ({
          title: x.title,
          quantity: x.quantity,
          unit_price_cents: Math.round(Number(x.unit_price) * 100),
          total_cents: Math.round(Number(x.unit_price) * 100) * x.quantity,
        })),
        billing_address: null,
        shipping_address: null,
        payment_url: `https://365d4u.com/payit/${num}/share_${num}`,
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
          status: 'unpaid',
          email,
          invoice_email: email,
          note,
          contact_version: 1,
          payment_url: createdDetail.payment_url,
        },
      })
    }

    const policyMatch = /^\/admin\/invoices\/(\d+)\/payment-policy$/.exec(pathname)
    if (policyMatch && method === 'POST') {
      const num = policyMatch[1]
      const body = await readJsonBody(req)
      state.capturedPolicies.push({ number: num, noOceanLimit: body.no_ocean_limit })
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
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
      return sendJson(202, {
        invoice: { id: target.medusa_order_id, display_id: Number(num), invoice_email: target.recipient_email },
        queued: true,
      })
    }

    const voidMatch = /^\/admin\/invoices\/(\d+)\/void$/.exec(pathname)
    if (voidMatch && method === 'POST') {
      const num = voidMatch[1]
      state.capturedVoids.push(num)
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      target.payment_status = 'canceled'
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
      const target = bills.find(b => b.source === 'medusa_invoice' && b.ref === num)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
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

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  let defaultProc: ChildProcess | null = null
  let flagOnProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    const defaultOrigin = `http://127.0.0.1:${defaultPort}`
    defaultProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(defaultPort)], {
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
      assert.equal(await page.locator('[data-testid="dashboard-shanghai-date"]').textContent(), '2026-12-20')
      assert.equal(await page.locator('[data-testid="dashboard-today-gross"]').textContent(), '$3,059')
      assert.ok((await page.locator('[data-testid="dashboard-today-count"]').textContent())?.includes('22'))
      const breakdown = await page.locator('[data-testid="dashboard-today-breakdown"]').textContent()
      assert.ok(breakdown?.includes('7') && breakdown.includes('$750'), `Expected A 7/$750 in ${breakdown}`)
      assert.ok(breakdown?.includes('15') && breakdown.includes('$2,309'), `Expected B 15/$2,309 in ${breakdown}`)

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

    await t.test('4. Primary /invoices workbench: KPIs, search, filters, Path A full lifecycle, Path B read-only, mixed PDF export & 2x shots', async () => {
      await page.click('[data-testid="nav-payment-bills"]')
      await page.waitForSelector('[data-testid="payment-bills-table"]')

      // Verify Shanghai Today KPI: 22 bills / $3,059 (A 7/$750 + B 15/$2,309)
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
      await page.fill('[data-testid="detail-edit-email"]', 'alex.new@example.com')
      await page.fill('[data-testid="detail-edit-note"]', 'Updated engraving')
      await page.click('[data-testid="detail-save-contact"]')
      await page.waitForFunction(() => {
        const input = document.querySelector('[data-testid="detail-edit-email"]') as HTMLInputElement | null
        return input?.value === 'alex.new@example.com'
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
      const createdUrl = await page.inputValue('[data-testid="created-bill-payment-url"]')
      assert.ok(createdUrl.includes('/payit/200030/'), `Expected share payment URL, got ${createdUrl}`)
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
      await page.waitForSelector('[data-testid="staff-tab-users"]')
      await page.click('[data-testid="staff-tab-users"]')
      await page.click('[data-testid="staff-user-edit-btn-usr_ops"]')
      await page.waitForSelector('[data-testid="staff-page-checkbox-label-invoices"]')

      const zhPageLabel = await page.locator('[data-testid="staff-page-checkbox-label-invoices"]').textContent()
      assert.ok(zhPageLabel?.includes('支付账单'), `Expected 支付账单, got ${zhPageLabel}`)
      assert.ok(!zhPageLabel?.includes('历史发票归档'), `Must not show old 历史发票归档 label`)
      const sheetZh = await page.locator('[data-testid="staff-toggle-create-invoices"]').locator('..').textContent()
      assert.ok(sheetZh?.includes('创建与管理支付账单'), `Expected 创建与管理支付账单, got ${sheetZh}`)
      assert.ok(!sheetZh?.includes('允许创建历史发票'), `Must not show old 允许创建历史发票 label`)

      // Switch to EN and verify English permission labels too
      await page.keyboard.press('Escape')
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.click('[data-testid="staff-user-edit-btn-usr_ops"]')
      await page.waitForSelector('[data-testid="staff-page-checkbox-label-invoices"]')
      const enPageLabel = await page.locator('[data-testid="staff-page-checkbox-label-invoices"]').textContent()
      assert.ok(enPageLabel?.includes('Payment Bills'), `Expected Payment Bills, got ${enPageLabel}`)
      const sheetEn = await page.locator('[data-testid="staff-toggle-create-invoices"]').locator('..').textContent()
      assert.ok(sheetEn?.includes('Create & Manage Payment Bills'), `Expected Create & Manage Payment Bills, got ${sheetEn}`)
    })

    await context.close()

    await t.test('6. NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH=true restores hidden nav & dashboard cards', async () => {
      const flagOnOrigin = `http://127.0.0.1:${flagOnPort}`
      flagOnProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(flagOnPort)], {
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
