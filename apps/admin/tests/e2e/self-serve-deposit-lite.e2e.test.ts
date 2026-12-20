import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import {
  SELF_SERVE_PDF_ERROR,
  type PaymentBillDetail,
  type PaymentBillListItem,
  type PaymentBillSource,
} from '@d4u/contracts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const RAW_BASE_PATH = (process.env.TEST_BASE_PATH || '').trim()
const BASE_PATH = RAW_BASE_PATH === '/' ? '' : RAW_BASE_PATH.replace(/\/$/, '')
const SHOT_BILLS = '/tmp/item326-admin-bills.png'
const SHOT_DRAWER = '/tmp/item326-admin-drawer.png'

const FORBIDDEN_STAFF_JARGON = [
  'Cloudflare R2',
  'tranche',
  'Outbox',
  'Medusa',
  'woo_legacy',
  'self_serve_deposit',
  'openId',
  'BFF',
]

// Crisp warm rose-gold ring SVG served over HTTP for reference thumbnail preview
const MOCK_THUMB_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
    <rect width="160" height="160" fill="#F4EFE6"/>
    <circle cx="80" cy="92" r="36" fill="none" stroke="#B68B56" stroke-width="9"/>
    <polygon points="80,30 100,48 92,66 68,66 60,48" fill="#FFFFFF" stroke="#8C6A3F" stroke-width="2.5"/>
    <line x1="68" y1="48" x2="92" y2="48" stroke="#D5BC94" stroke-width="1.5"/>
  </svg>`,
  'utf8'
)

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
      const res = await fetch(url, { redirect: 'manual' })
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

type ActorRole = 'superadmin' | 'invoices_only' | 'orders_only' | 'custom_only'

function createWave2MockMedusa(mockPort: number) {
  const state = {
    actorRole: 'superadmin' as ActorRole,
    capturedListQueries: [] as Array<Record<string, string>>,
    capturedDetailGets: [] as string[],
    capturedPdfBodies: [] as unknown[],
    capturedCustomOrderGets: [] as string[],
    capturedOrderCenterGets: [] as string[],
  }

  const thumbUrl = `http://127.0.0.1:${mockPort}/mock-assets/ring-thumb.svg`

  const depositFull: PaymentBillDetail = {
    pdf_available: false,
    self_serve_deposit: {
      custom_order_id: 'co_ss_001',
      custom_order_no: 'CO_20261220_0001',
      reference_product_id: 'prod_ref_001',
      reference_product_title: '18K Rose Gold Emerald-Cut Diamond Ring',
      reference_product_sku: 'D4U-RG-EMR-18K',
      reference_product_handle: '18k-rose-gold-emerald-cut-ring',
      reference_product_thumbnail_url: thumbUrl,
      customer_email: 'sophia.chen@example.com',
      customer_phone: '+1 310-555-0188',
      customization_notes: '主石希望 2ct 祖母绿切割，戒圈内刻字 S & L 2026，请先出 3D 图确认。',
      preferred_contact: 'WhatsApp +1 310-555-0188',
      metal_preference: '18K 玫瑰金',
      size_note: 'US 6.5 · 戒臂 2.2mm',
      payment_method_label: '银行卡',
    },
    source: 'self_serve_deposit',
    ref: 'co_ss_001',
    bill_key: 'self_serve_deposit:co_ss_001',
    origin: 'self_serve_deposit',
    display_number: 'CO_20261220_0001',
    title: '18K Rose Gold Emerald-Cut Diamond Ring',
    currency_code: 'usd',
    gross_cents: 50000,
    captured_cents: 50000,
    refunded_cents: 0,
    net_cents: 50000,
    payment_status: 'paid',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'ocean_card',
    transaction_id: 'OCN-SS-20261220-01',
    paypal_order_id: null,
    recipient_email: 'sophia.chen@example.com',
    payer_email: null,
    customer_name: 'Sophia Chen',
    created_at: '2026-12-20T03:15:00.000Z',
    paid_at: '2026-12-20T03:18:00.000Z',
    time_basis: 'payment_captured_at',
    created_by: null,
    medusa_order_id: 'order_ss_001',
    woo_order_number: null,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: false,
    },
    note: '主石希望 2ct 祖母绿切割，戒圈内刻字 S & L 2026，请先出 3D 图确认。',
    creator_name: null,
    order_status: 'active',
    items: [
      {
        title: '18K Rose Gold Emerald-Cut Diamond Ring',
        quantity: 1,
        unit_price_cents: 50000,
        total_cents: 50000,
      },
    ],
    billing_address: null,
    shipping_address: null,
    payment_url: null,
    contact_version: null,
    no_ocean_limit: null,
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

  const depositMinimalXss: PaymentBillDetail = {
    pdf_available: false,
    self_serve_deposit: {
      custom_order_id: 'co_ss_002',
      custom_order_no: 'CO_20261220_0002',
      reference_product_id: 'prod_ref_002',
      reference_product_title: 'Platinum Cushion Halo Pendant',
      reference_product_sku: null,
      reference_product_handle: null,
      reference_product_thumbnail_url: 'javascript:alert(1)',
      customer_email: 'liam.wu@example.com',
      customer_phone: null,
      customization_notes: '<script>window.__xssFired=true</script><img src=x onerror="window.__xssFired=true">纯文本安全测试',
      preferred_contact: null,
      metal_preference: null,
      size_note: null,
      payment_method_label: 'PayPal',
    },
    source: 'self_serve_deposit',
    ref: 'co_ss_002',
    bill_key: 'self_serve_deposit:co_ss_002',
    origin: 'self_serve_deposit',
    display_number: 'CO_20261220_0002',
    title: 'Platinum Cushion Halo Pendant',
    currency_code: 'usd',
    gross_cents: 50000,
    captured_cents: 50000,
    refunded_cents: 10000,
    net_cents: 40000,
    payment_status: 'partially_refunded',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'paypal_ppcp',
    transaction_id: 'PP-SS-20261220-02',
    paypal_order_id: null,
    recipient_email: 'liam.wu@example.com',
    payer_email: null,
    customer_name: null,
    created_at: '2026-12-20T02:40:00.000Z',
    paid_at: '2026-12-20T02:45:00.000Z',
    time_basis: 'payment_captured_at',
    created_by: null,
    medusa_order_id: null,
    woo_order_number: null,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: false,
    },
    note: '<script>window.__xssFired=true</script><img src=x onerror="window.__xssFired=true">纯文本安全测试',
    creator_name: null,
    order_status: 'active',
    items: [
      {
        title: 'Platinum Cushion Halo Pendant',
        quantity: 1,
        unit_price_cents: 50000,
        total_cents: 50000,
      },
    ],
    billing_address: null,
    shipping_address: null,
    payment_url: null,
    contact_version: null,
    no_ocean_limit: null,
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

  const manualInvoiceBill: PaymentBillDetail = {
    pdf_available: true,
    self_serve_deposit: null,
    source: 'medusa_invoice',
    ref: '200025',
    bill_key: 'medusa_invoice:200025',
    origin: 'manual',
    display_number: '200025',
    title: 'Cuban Link Bracelet 14K White Gold',
    currency_code: 'usd',
    gross_cents: 125000,
    captured_cents: 125000,
    refunded_cents: 0,
    net_cents: 125000,
    payment_status: 'paid',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'pp_paypal_paypal',
    transaction_id: 'PP-CAP-88123456',
    paypal_order_id: '5O190127TN364715T',
    recipient_email: 'maya.lin@example.com',
    payer_email: 'maya.paypal@example.com',
    customer_name: 'Maya Lin',
    created_at: '2026-12-20T02:00:00.000Z',
    paid_at: '2026-12-20T02:15:00.000Z',
    time_basis: 'capture_settled_at',
    created_by: 'usr_super',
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
    note: null,
    creator_name: 'Wilson',
    order_status: 'completed',
    items: [
      {
        title: 'Cuban Link Bracelet 14K White Gold',
        quantity: 1,
        unit_price_cents: 125000,
        total_cents: 125000,
      },
    ],
    billing_address: null,
    shipping_address: null,
    payment_url: null,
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

  const legacyBill: PaymentBillDetail = {
    pdf_available: true,
    self_serve_deposit: null,
    source: 'woo_legacy',
    ref: '189760',
    bill_key: 'woo_legacy:189760',
    origin: 'woo_legacy',
    display_number: '189760',
    title: 'Iced Out Cross Pendant + Rope Chain',
    currency_code: 'usd',
    gross_cents: 38900,
    captured_cents: 38900,
    refunded_cents: 0,
    net_cents: 38900,
    payment_status: 'paid',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'ppcp-gateway',
    transaction_id: 'WOO-PP-189760',
    paypal_order_id: null,
    recipient_email: 'jordan.brooks@example.com',
    payer_email: 'jordan.brooks@example.com',
    customer_name: 'Jordan Brooks',
    created_at: '2026-12-20T01:30:00.000Z',
    paid_at: '2026-12-20T01:40:00.000Z',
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
    note: null,
    creator_name: null,
    order_status: 'completed',
    items: [
      {
        title: 'Iced Out Cross Pendant',
        quantity: 1,
        unit_price_cents: 38900,
        total_cents: 38900,
      },
    ],
    billing_address: null,
    shipping_address: null,
    payment_url: null,
    contact_version: null,
    no_ocean_limit: null,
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

  const allBills = [depositFull, depositMinimalXss, manualInvoiceBill, legacyBill]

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

  const visibleSourcesForRole = (role: ActorRole): PaymentBillSource[] => {
    if (role === 'invoices_only') return ['medusa_invoice', 'self_serve_deposit']
    if (role === 'orders_only') return ['woo_legacy']
    if (role === 'custom_only') return ['self_serve_deposit']
    return ['medusa_invoice', 'woo_legacy', 'self_serve_deposit']
  }

  const grantForRole = (role: ActorRole) => {
    if (role === 'invoices_only') {
      return {
        enabled: true,
        super_admin: false,
        pages: ['invoices'],
        create_invoices: true,
        manage_payment_limit: false,
        custom_order_role: 'staff',
      }
    }
    if (role === 'orders_only') {
      return {
        enabled: true,
        super_admin: false,
        pages: ['orders'],
        create_invoices: false,
        manage_payment_limit: false,
        custom_order_role: 'staff',
      }
    }
    if (role === 'custom_only') {
      return {
        enabled: true,
        super_admin: false,
        pages: ['custom-orders'],
        create_invoices: false,
        manage_payment_limit: false,
        custom_order_role: 'staff',
      }
    }
    return {
      enabled: true,
      super_admin: true,
      pages: ['orders', 'custom-orders', 'invoices', 'products', 'customers'],
      create_invoices: true,
      manage_payment_limit: true,
      custom_order_role: 'admin',
    }
  }

  const selfServeOrderCenterSummary = (role: ActorRole) => {
    const canManage = role === 'superadmin' || role === 'custom_only'
    return {
      order_id: 'order_ss_001',
      order_no: 'CO_20261220_0001',
      order_kind: 'custom' as const,
      source: 'storefront_self_serve',
      order_status: 'active',
      payment_status: 'partial',
      refund_status: 'none',
      fulfillment_status: 'unfulfilled',
      risk_status: 'clear',
      currency_code: 'usd',
      minor_digits: 2,
      amounts: {
        total_minor: 250000,
        captured_minor: 50000,
        refunded_minor: 0,
        net_minor: 50000,
        due_minor: 200000,
        overpaid_minor: 0,
      },
      custom_stage: 0 as const,
      allowed_actions: canManage ? ['propose_quote', 'cancel'] : [],
      blocked_actions: {},
      version: 'v1',
      created_at: '2026-12-20T03:18:00.000Z',
      updated_at: '2026-12-20T03:18:00.000Z',
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/mock-assets/ring-thumb.svg' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' })
      res.end(MOCK_THUMB_SVG)
      return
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
      return sendJson(200, { token: 'tok_wave2_e2e' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: grantForRole(state.actorRole),
        auth_provider: 'emailpass',
        iam_profile: null,
        pages: [
          { id: 'orders', label: 'Orders' },
          { id: 'custom-orders', label: 'Custom orders' },
          { id: 'invoices', label: 'Payment Bills' },
        ],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'usr_w2', email: 'ops@365d4u.com', first_name: 'Wilson', last_name: 'Ops' },
      })
    }

    if (pathname === '/admin/payment-reconciliation/anomalies' && method === 'GET') {
      return sendJson(200, { anomalies: [] })
    }

    // Payment bills list
    if (pathname === '/admin/payment-bills' && method === 'GET') {
      const qParams: Record<string, string> = {}
      for (const [k, v] of url.searchParams.entries()) qParams[k] = v
      state.capturedListQueries.push(qParams)

      const visibleSources = visibleSourcesForRole(state.actorRole)
      const q = (qParams.q || '').trim().toLowerCase()
      const source = qParams.source === 'woo_receipt' ? 'woo_legacy' : qParams.source || ''

      const filtered = allBills.filter(b => {
        if (!visibleSources.includes(b.source)) return false
        if (source && b.source !== source) return false
        if (q) {
          const hay = [
            b.display_number,
            b.ref,
            b.title,
            b.customer_name,
            b.recipient_email,
            b.self_serve_deposit?.customer_phone,
            b.self_serve_deposit?.preferred_contact,
            b.self_serve_deposit?.reference_product_sku,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })

      const mToday = visibleSources.includes('medusa_invoice')
        ? { count: 1, gross_cents: 125000 }
        : { count: 0, gross_cents: 0 }
      const wToday = visibleSources.includes('woo_legacy')
        ? { count: 1, gross_cents: 38900 }
        : { count: 0, gross_cents: 0 }
      const sToday = visibleSources.includes('self_serve_deposit')
        ? { count: 2, gross_cents: 100000 }
        : { count: 0, gross_cents: 0 }

      return sendJson(200, {
        items: filtered.map(toListItem),
        total: filtered.length,
        limit: 50,
        offset: 0,
        visible_sources: visibleSources,
        summary: {
          shanghai_date: '2026-12-20',
          today_paid_count: mToday.count + wToday.count + sToday.count,
          today_paid_gross_cents: mToday.gross_cents + wToday.gross_cents + sToday.gross_cents,
          today_by_source: {
            medusa_invoice: mToday,
            woo_legacy: wToday,
            self_serve_deposit: sToday,
          },
          filtered_count: filtered.length,
          filtered_paid_count: filtered.filter(b => Boolean(b.paid_at)).length,
          filtered_paid_gross_cents: filtered.reduce((s, x) => s + x.gross_cents, 0),
          filtered_refunded_cents: filtered.reduce((s, x) => s + x.refunded_cents, 0),
          filtered_review_count: filtered.filter(b => b.risk_status === 'review').length,
        },
      })
    }

    // Payment bills PDF export
    if (pathname === '/admin/payment-bills/pdf' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedPdfBodies.push(body.items)
      const items = Array.isArray(body.items) ? (body.items as Array<{ source?: string }>) : []
      if (items.some(i => i.source === 'self_serve_deposit')) {
        return sendJson(400, {
          code: SELF_SERVE_PDF_ERROR,
          message: '高定自助定金暂不提供发票 PDF，请在账单详情查看收款记录。',
        })
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="365d4u-payment-bills.pdf"',
      })
      res.end(Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8'))
      return
    }

    // Payment bill detail (two-segment)
    const detailMatch =
      /^\/admin\/payment-bills\/(medusa_invoice|woo_legacy|self_serve_deposit)\/([^/]+)$/.exec(
        pathname
      )
    if (detailMatch && method === 'GET') {
      const [, src, rawRef] = detailMatch
      const ref = decodeURIComponent(rawRef)
      state.capturedDetailGets.push(`${src}:${ref}`)
      const visible = visibleSourcesForRole(state.actorRole)
      if (!visible.includes(src as PaymentBillSource)) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Forbidden' })
      }
      const found = allBills.find(b => b.source === src && b.ref === ref)
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      return sendJson(200, found)
    }

    // Order Center list
    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const kind = url.searchParams.get('order_kind')
      if (kind === 'standard') {
        return sendJson(200, { orders: [], count: 0, limit: 20, offset: 0, totals: [], unpriced_count: 0 })
      }
      const ocRow = selfServeOrderCenterSummary(state.actorRole)
      return sendJson(200, {
        orders: [ocRow],
        count: 1,
        limit: 20,
        offset: 0,
        totals: [
          {
            currency_code: 'usd',
            minor_digits: 2,
            count: 1,
            total_minor: 250000,
            captured_minor: 50000,
            refunded_minor: 0,
            net_minor: 50000,
            due_minor: 200000,
            overpaid_minor: 0,
          },
        ],
        unpriced_count: 0,
      })
    }

    // Order Center detail
    const ocDetailMatch = /^\/admin\/order-center\/orders\/([^/]+)$/.exec(pathname)
    if (ocDetailMatch && method === 'GET') {
      const id = decodeURIComponent(ocDetailMatch[1])
      state.capturedOrderCenterGets.push(id)
      if (id !== 'order_ss_001') {
        return sendJson(404, { code: 'ORDER_NOT_FOUND', message: 'Order not found' })
      }
      const base = selfServeOrderCenterSummary(state.actorRole)
      return sendJson(200, {
        order: {
          ...base,
          custom: {
            custom_order_id: 'co_ss_001',
            version: 1,
            quote_revision: 0,
            product_minor: 250000,
            shipping_minor: 0,
            stages: [],
            artifacts: [],
          },
          aliases: [
            { source: 'custom_id', value: 'co_ss_001' },
            { source: 'custom_number', value: 'CO_20261220_0001' },
          ],
          review_reasons: [],
        },
      })
    }

    // Custom Orders detail (forbidden for orders_only and invoices_only!)
    const customMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customMatch && method === 'GET') {
      state.capturedCustomOrderGets.push(decodeURIComponent(customMatch[1]))
      if (state.actorRole === 'orders_only' || state.actorRole === 'invoices_only') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Custom orders access denied' })
      }
      return sendJson(200, {
        order: {
          id: 'co_ss_001',
          order_no: 'CO_20261220_0001',
          bundle_group_no: null,
          medusa_order_id: 'order_ss_001',
          customer_id: 'cus_01',
          customer_email: 'sophia.chen@example.com',
          title: '18K Rose Gold Emerald-Cut Diamond Ring',
          status: 'active',
          current_stage: 1,
          stage_started: false,
          product_id: 'prod_anchor',
          variant_id: 'var_anchor',
          sku: 'CUSTOM-JEWELRY-GENERIC',
          product_classification: 'physical_custom_jewelry',
          requires_shipping: true,
          is_billable_digital_good: false,
          currency_code: 'usd',
          product_total_cents: 250000,
          shipping_fee_cents: 0,
          paid_total_cents: 50000,
          refunded_total_cents: 0,
          threshold_policy_code: 'standard',
          spec_json: {
            metal_type: '18K 玫瑰金',
            ring_size_or_dimension: 'US 6.5 · 戒臂 2.2mm',
            note: '主石希望 2ct 祖母绿切割，戒圈内刻字 S & L 2026，请先出 3D 图确认。',
          },
          staff_id: 'self_serve',
          version: 1,
          promoted_at: '2026-12-20T03:18:00.000Z',
          cancelled_at: null,
          created_at: '2026-12-20T03:15:00.000Z',
          updated_at: '2026-12-20T03:18:00.000Z',
        },
        progress: {
          custom_order_id: 'co_ss_001',
          total_paid_cents: 50000,
          grand_total_cents: 250000,
          remaining_balance_cents: 200000,
          overpaid_cents: 0,
          paid_ratio_bps: 2000,
          paid_percentage: 20,
          is_fully_paid: false,
          is_promoted_from_draft: true,
          current_unlocked_stage: 0,
          next_stage_no: 1,
          next_stage_shortfall_cents: 0,
          can_auto_unlock_next_stage: true,
          highest_threshold_met_stage_no: 1,
          stages: [],
        },
        artifacts: [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [],
      })
    }

    // Native Medusa order detail (allowed for orders_only & superadmin; forbidden for invoices_only)
    const nativeMatch = /^\/admin\/orders\/([^/]+)$/.exec(pathname)
    if (nativeMatch && method === 'GET') {
      if (state.actorRole === 'invoices_only' || state.actorRole === 'custom_only') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Native orders access denied' })
      }
      return sendJson(200, {
        order: {
          id: 'order_ss_001',
          display_id: 9001,
          status: 'pending',
          fulfillment_status: 'not_fulfilled',
          payment_status: 'captured',
          currency_code: 'usd',
          email: 'sophia.chen@example.com',
          total: 2500,
          created_at: '2026-12-20T03:18:00.000Z',
          updated_at: '2026-12-20T03:18:00.000Z',
          customer: {
            id: 'cus_01',
            email: 'sophia.chen@example.com',
            first_name: 'Sophia',
            last_name: 'Chen',
          },
          items: [
            {
              id: 'item_ss_01',
              title: '18K Rose Gold Emerald-Cut Diamond Ring',
              quantity: 1,
              unit_price: 2500,
              variant_sku: 'CUSTOM-JEWELRY-GENERIC',
              thumbnail: thumbUrl,
            },
          ],
          shipping_address: {
            first_name: 'Sophia',
            last_name: 'Chen',
            phone: '+1 310-555-0188',
          },
          fulfillments: [],
          payment_collections: [],
        },
      })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return { server, state }
}

async function assertVisualAndCopyGuardrails(page: import('playwright').Page, contextLabel: string) {
  const audit = await page.evaluate(forbidden => {
    const visibleText = document.body.innerText || ''
    const leakedTerms = forbidden.filter(term => visibleText.includes(term))
    let blurCount = 0
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const style = window.getComputedStyle(el)
      const bf = (style.backdropFilter || '').trim()
      const wbf = (style.getPropertyValue('-webkit-backdrop-filter') || '').trim()
      if ((bf && bf !== 'none') || (wbf && wbf !== 'none')) {
        blurCount += 1
      }
    }
    return { leakedTerms, blurCount }
  }, FORBIDDEN_STAFF_JARGON)

  assert.deepEqual(
    audit.leakedTerms,
    [],
    `[${contextLabel}] Forbidden technical jargon leaked in UI: ${audit.leakedTerms.join(', ')}`
  )
  assert.equal(audit.blurCount, 0, `[${contextLabel}] Found ${audit.blurCount} elements with backdrop-filter`)
}

test(`Item 326 Wave 2 E2E (basePath="${BASE_PATH || '/'}"): self-serve deposits in Payment Bills, Drawer, Dashboard KPI & Orders Read-Only`, async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state } = createWave2MockMedusa(mockPort)

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', resolve))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  const adminProc: ChildProcess = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(adminPort)], {
    cwd: ADMIN_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_BASE_PATH: BASE_PATH,
      NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH: 'false',
      MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
      NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const origin = `http://127.0.0.1:${adminPort}`
  const p = (sub: string) => (BASE_PATH ? `${BASE_PATH}${sub === '/' ? '' : sub}` : sub)

  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null

  try {
    await waitForHttp(`${origin}${p('/login')}`, 30_000)

    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    // Sign in
    await page.goto(`${origin}${p('/login')}`, { waitUntil: 'networkidle' })
    await page.fill('input[type="email"]', 'ops@365d4u.com')
    await page.fill('input[type="password"]', 'test-password')
    await page.click('button[type="submit"]')
    await page.waitForSelector('[data-testid="dashboard-payment-bills-focus"]')

    await t.test('1. Dashboard KPI displays self_serve_deposit breakdown for superadmin and hides it for orders_only', async () => {
      await page.waitForSelector('[data-testid="dashboard-today-breakdown"]')
      const grossText = await page.locator('[data-testid="dashboard-today-gross"]').textContent()
      const countText = await page.locator('[data-testid="dashboard-today-count"]').textContent()
      const breakdownText = await page.locator('[data-testid="dashboard-today-breakdown"]').textContent()

      assert.equal(grossText?.trim(), '$2,639')
      assert.ok(countText?.includes('4 笔'), `Expected 4 笔, got ${countText}`)
      assert.ok(breakdownText?.includes('人工账单'), `Expected 人工账单 in breakdown: ${breakdownText}`)
      assert.ok(breakdownText?.includes('历史账单'), `Expected 历史账单 in breakdown: ${breakdownText}`)
      assert.ok(breakdownText?.includes('高定自助定金'), `Expected 高定自助定金 in breakdown: ${breakdownText}`)
      assert.ok(breakdownText?.includes('$1,000'), `Expected $1,000 self-serve subtotal: ${breakdownText}`)
      await assertVisualAndCopyGuardrails(page, 'Dashboard Superadmin')

      // orders_only must NOT see self_serve_deposit breakdown
      state.actorRole = 'orders_only'
      await page.goto(`${origin}${p('/')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="dashboard-today-breakdown"]')
      const ordersBreakdown = await page.locator('[data-testid="dashboard-today-breakdown"]').textContent()
      assert.ok(ordersBreakdown?.includes('历史账单'), `Expected 历史账单 for orders_only: ${ordersBreakdown}`)
      assert.ok(!ordersBreakdown?.includes('高定自助定金'), `orders_only MUST NOT see 高定自助定金: ${ordersBreakdown}`)
      assert.ok(!ordersBreakdown?.includes('人工账单'), `orders_only MUST NOT see 人工账单: ${ordersBreakdown}`)

      state.actorRole = 'superadmin'
    })

    await t.test('2. URL deep link ?source=self_serve_deposit&q=... restores filters and survives bilingual toggle', async () => {
      state.capturedListQueries.length = 0
      await page.goto(`${origin}${p('/payment-bills')}?source=self_serve_deposit&q=CO_20261220_0001`, {
        waitUntil: 'networkidle',
      })
      await page.waitForSelector('[data-testid="bill-row-self_serve_deposit:co_ss_001"]')

      // Verify backend received exact restored query params
      assert.ok(
        state.capturedListQueries.some(
          q => q.source === 'self_serve_deposit' && q.q === 'CO_20261220_0001'
        ),
        `Expected restored deep-link query, got ${JSON.stringify(state.capturedListQueries)}`
      )
      assert.equal(await page.locator('[data-testid="bills-search-input"]').inputValue(), 'CO_20261220_0001')
      const sourceTriggerText = await page.locator('[data-testid="bills-filter-source"]').textContent()
      assert.ok(sourceTriggerText?.includes('高定自助定金'), `Expected 高定自助定金 selected, got ${sourceTriggerText}`)
      assert.equal(await page.locator('tbody tr').count(), 1)

      // Switch locale to English via staff preferences menu and verify filters DO NOT reset!
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      await page.locator('[data-testid="staff-menu-content"]').getByText('English').click()
      await page.waitForFunction(() => document.body.innerText.includes('Payment Bills'))

      assert.equal(await page.locator('[data-testid="bills-search-input"]').inputValue(), 'CO_20261220_0001')
      const enSourceText = await page.locator('[data-testid="bills-filter-source"]').textContent()
      assert.ok(enSourceText?.includes('Self-Serve Deposit'), `Expected Self-Serve Deposit in EN, got ${enSourceText}`)
      assert.equal(await page.locator('tbody tr').count(), 1)

      // Switch back to zh-CN
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      await page.locator('[data-testid="staff-menu-content"]').getByText('简体中文').click()
      await page.waitForFunction(() => document.body.innerText.includes('支付账单'))
    })

    await t.test('3. Payment Bills list shows mixed rows, disables deposit checkbox, auto-skips deposits on Select All, and captures bills screenshot', async () => {
      await page.goto(`${origin}${p('/payment-bills')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="bill-row-self_serve_deposit:co_ss_001"]')
      await page.waitForSelector('[data-testid="bill-row-medusa_invoice:200025"]')
      await page.waitForSelector('[data-testid="bill-row-woo_legacy:189760"]')

      // Verify deposit badge & disabled checkbox & zero invoice write buttons
      const depositBadge = await page
        .locator('[data-testid="bill-self-serve-badge-self_serve_deposit:co_ss_001"]')
        .textContent()
      assert.equal(depositBadge?.trim(), '高定自助定金')
      assert.equal(
        await page.locator('[data-testid="bill-checkbox-disabled-self_serve_deposit:co_ss_001"]').isDisabled(),
        true
      )
      assert.equal(
        await page.locator('[data-testid="bill-copy-link-self_serve_deposit:co_ss_001"]').count(),
        0
      )

      // Capture real bills screenshot (only on root run so /app run doesn't overwrite or both work identically)
      if (!BASE_PATH) {
        await page.screenshot({ path: SHOT_BILLS, fullPage: false })
      }
      await assertVisualAndCopyGuardrails(page, 'Payment Bills List')

      // Click Select All on page -> MUST skip both self_serve_deposit rows and select ONLY the 2 PDF-exportable bills!
      await page.click('[data-testid="bills-select-page"]')
      await page.waitForSelector('[data-testid="bills-bulk-bar"]')
      const selectedCountText = await page.locator('[data-testid="bills-selected-count"]').textContent()
      assert.ok(
        selectedCountText?.includes('已选 2 / 20'),
        `Expected Select All to skip 2 self-serve deposits and select 2 exportable bills, got: ${selectedCountText}`
      )

      // Export PDF -> backend payload MUST contain zero self_serve_deposit items
      state.capturedPdfBodies.length = 0
      await page.click('[data-testid="bills-export-pdf-btn"]')
      await page.waitForFunction(() => true)
      await page.waitForTimeout(300)
      assert.equal(state.capturedPdfBodies.length, 1)
      const exportedItems = state.capturedPdfBodies[0] as Array<{ source: string; ref: string }>
      assert.equal(exportedItems.length, 2)
      assert.equal(
        exportedItems.some(i => i.source === 'self_serve_deposit'),
        false,
        'PDF export MUST NEVER include self_serve_deposit'
      )

      // Clear selection before opening drawer
      await page.click('[data-testid="bills-clear-selection"]')
    })

    await t.test('4. Self-Serve Deposit Read-Only Drawer displays full brief, blocks XSS, shows 未填写 fallbacks, captures screenshot & navigates safely to /orders/[id]', async () => {
      state.capturedDetailGets.length = 0
      await page.click('[data-testid="bill-row-self_serve_deposit:co_ss_001"]')
      await page.waitForSelector('[data-testid="detail-self-serve-content"]')

      assert.ok(state.capturedDetailGets.includes('self_serve_deposit:co_ss_001'))
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-order-no"]').textContent())?.trim(),
        'CO_20261220_0001'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-gross"]').textContent())?.trim(),
        '$500.00'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-payment-method"]').textContent())?.trim(),
        '银行卡'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-ref-sku"]').textContent())?.trim(),
        'D4U-RG-EMR-18K'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-customer-name"]').textContent())?.trim(),
        'Sophia Chen'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-customer-phone"]').textContent())?.trim(),
        '+1 310-555-0188'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-metal-preference"]').textContent())?.trim(),
        '18K 玫瑰金'
      )

      // Real reference thumbnail image loaded cleanly
      await page.waitForSelector('[data-testid="detail-reference-thumb-img"]')
      const imgLoaded = await page.evaluate(() => {
        const img = document.querySelector('[data-testid="detail-reference-thumb-img"]') as HTMLImageElement | null
        return Boolean(img && img.complete && img.naturalWidth > 0)
      })
      assert.equal(imgLoaded, true, 'Reference product thumbnail should load cleanly')

      // Strictly NO write or PDF buttons or dead links to hidden workbenches
      assert.equal(await page.locator('[data-testid="detail-export-pdf"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-copy-payment-url"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-resend-email"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-void-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-edit-email"]').count(), 0)
      assert.equal(await page.locator('a[href*="/orders/payment-cards"], a[href*="/orders/custom"]').count(), 0)

      // Verify bottom "View Linked Order" href uses basePath correctly (never double-prefixed)
      const viewOrderHref = await page
        .locator('[data-testid="detail-view-linked-order-btn"]')
        .getAttribute('href')
      assert.equal(viewOrderHref, p('/orders/order_ss_001'))

      await assertVisualAndCopyGuardrails(page, 'Self-Serve Deposit Drawer')

      if (!BASE_PATH) {
        // Clear any transient toast from prior test step so the bottom CTA is unobstructed
        await page.evaluate(() => {
          for (const el of Array.from(document.querySelectorAll('[data-sonner-toast]'))) {
            el.remove()
          }
        })
        await page.screenshot({ path: SHOT_DRAWER, fullPage: false })
      }

      // Close and open second deposit (missing fields + javascript: thumb + XSS payload in notes + null medusa_order_id)
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )
      await page.click('[data-testid="bill-row-self_serve_deposit:co_ss_002"]')
      await page.waitForSelector('[data-testid="detail-self-serve-content"]')

      assert.equal(await page.locator('[data-testid="detail-reference-thumb-placeholder"]').count(), 1)
      assert.equal(await page.locator('[data-testid="detail-reference-thumb-img"]').count(), 0)
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-ref-sku"]').textContent())?.trim(),
        '未填写'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-customer-name"]').textContent())?.trim(),
        '未填写'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-customer-phone"]').textContent())?.trim(),
        '未填写'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-refunded"]').textContent())?.trim(),
        '$100.00'
      )
      assert.equal(
        (await page.locator('[data-testid="detail-self-serve-net"]').textContent())?.trim(),
        '$400.00'
      )
      assert.equal(await page.locator('[data-testid="detail-view-linked-order-btn"]').count(), 0)
      const xssFired = await page.evaluate(
        () => Boolean((window as unknown as { __xssFired?: boolean }).__xssFired)
      )
      assert.equal(xssFired, false, 'XSS payload in customization_notes MUST NOT execute')
      const notesRendered = await page.locator('[data-testid="detail-self-serve-notes"]').textContent()
      assert.ok(notesRendered?.includes('纯文本安全测试'))
    })

    await t.test('5. Clicking View Linked Order & Orders Center read-only verification for invoices_only and orders_only staff', async () => {
      // Test invoices_only staff: clicks "View Linked Order" from drawer -> /orders/order_ss_001
      state.actorRole = 'invoices_only'
      state.capturedCustomOrderGets.length = 0
      await page.goto(`${origin}${p('/payment-bills')}?bill=self_serve_deposit:co_ss_001`, {
        waitUntil: 'networkidle',
      })
      await page.waitForSelector('[data-testid="detail-view-linked-order-btn"]')
      await page.click('[data-testid="detail-view-linked-order-btn"]')
      await page.waitForSelector('[data-testid="order-detail-page"]')

      assert.equal(new URL(page.url()).pathname, p('/orders/order_ss_001'))
      await page.waitForSelector('[data-testid="order-self-serve-readonly-panel"]')
      assert.equal(await page.locator('[data-testid="order-detail-readonly-badge"]').count(), 1)
      assert.equal(
        (await page.locator('[data-testid="order-self-serve-ref-sku"]').textContent())?.trim(),
        'D4U-RG-EMR-18K'
      )
      assert.equal(
        (await page.locator('[data-testid="order-self-serve-metal-preference"]').textContent())?.trim(),
        '18K 玫瑰金'
      )
      assert.equal(
        state.capturedCustomOrderGets.length,
        0,
        'invoices_only MUST NOT call /admin/custom-orders/:id (would 403)'
      )
      assert.equal(
        await page.locator('a[href*="/orders/payment-cards"], a[href*="/orders/custom"]').count(),
        0,
        'Hidden workbench links MUST NOT appear when flag is false'
      )
      await assertVisualAndCopyGuardrails(page, 'Order Detail Page (invoices_only)')

      // Test orders_only staff opening self-serve custom order from /orders list sheet
      state.actorRole = 'orders_only'
      state.capturedCustomOrderGets.length = 0
      await page.goto(`${origin}${p('/orders')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="order-row-CO_20261220_0001"]')
      await page.click('[data-testid="order-row-CO_20261220_0001"]')
      await page.waitForSelector('[data-testid="order-self-serve-readonly-panel"]')

      assert.equal(
        (await page.locator('[data-testid="order-self-serve-ref-title"]').textContent())?.trim(),
        '18K Rose Gold Emerald-Cut Diamond Ring'
      )
      // Generic shipping anchor SKU CUSTOM-JEWELRY-GENERIC MUST NEVER be shown as reference SKU
      assert.equal(
        (await page.locator('[data-testid="order-self-serve-ref-sku"]').textContent())?.trim(),
        '未填写'
      )
      assert.equal(
        state.capturedCustomOrderGets.length,
        0,
        'orders_only MUST NOT call /admin/custom-orders/:id (would 403)'
      )
      assert.equal(
        await page.locator('a[href*="/orders/payment-cards"], a[href*="/orders/custom"]').count(),
        0,
        'Hidden workbench links MUST NOT appear in OrderDetailSheet when flag is false'
      )
      assert.equal(await page.locator('[data-testid="order-detail-error"]').count(), 0)
      await assertVisualAndCopyGuardrails(page, 'Orders Sheet (orders_only)')
    })
  } finally {
    if (browser) await browser.close()
    adminProc.kill('SIGTERM')
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
