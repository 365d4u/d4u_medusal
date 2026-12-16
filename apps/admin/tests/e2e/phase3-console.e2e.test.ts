import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const SCREENSHOT_DIR =
  process.env.PHASE3_SCREENSHOT_DIR || path.join(os.tmpdir(), 'item264-phase3-e2e-shots')
const STAFF_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase3-staff.png')
const TRACKING_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase3-tracking.png')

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

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex')
}

function createPhase3MockMedusa() {
  const tokens: Record<
    string,
    {
      role: 'superadmin' | 'staff_readonly' | 'email_only'
      userId: string
      email: string
      name: string
    }
  > = {
    tok_superadmin: {
      role: 'superadmin',
      userId: 'usr_wilson',
      email: 'wilson@365d4u.com',
      name: 'Wilson',
    },
    tok_staff_readonly: {
      role: 'staff_readonly',
      userId: 'usr_ada',
      email: 'ada@365d4u.com',
      name: 'Ada',
    },
    tok_email_only: {
      role: 'email_only',
      userId: 'usr_maya',
      email: 'maya@365d4u.com',
      name: 'Maya',
    },
  }

  const state = {
    failNextOverview503: true,
    trackingMode: 'production' as 'dry_run' | 'test' | 'production',
    capturedStaffPosts: [] as Array<Record<string, unknown>>,
    capturedWebsitePosts: [] as Array<Record<string, unknown>>,
    capturedDispatchPosts: [] as Array<Record<string, unknown>>,
    capturedReplayIds: [] as string[],
    capturedTrackingQueryKeys: [] as string[][],
  }

  const staffPages = [
    { id: 'tracking', label: 'Tracking reports' },
    { id: 'email-log', label: 'Email log' },
    { id: 'reviews', label: 'Store reviews' },
    { id: 'product-reviews', label: 'Product comments' },
    { id: 'store-settings', label: 'Store settings' },
    { id: 'invoices', label: 'Invoices' },
    { id: 'custom-orders', label: 'Custom orders' },
    { id: 'orders', label: 'Orders' },
    { id: 'products', label: 'Products' },
    { id: 'customers', label: 'Customers' },
    { id: 'inventory', label: 'Inventory' },
  ]

  const staffUsers: Array<{
    id: string
    email: string
    first_name: string
    last_name: string
    grant: {
      enabled: boolean
      super_admin: boolean
      pages: string[]
      create_invoices: boolean
      manage_payment_limit: boolean
      custom_order_role: 'staff' | 'supervisor' | 'finance' | 'admin'
      updated_at: string
    }
  }> = [
    {
      id: 'usr_wilson',
      email: 'wilson@365d4u.com',
      first_name: 'Wilson',
      last_name: 'Chen',
      grant: {
        enabled: true,
        super_admin: true,
        pages: staffPages.map(p => p.id),
        create_invoices: true,
        manage_payment_limit: true,
        custom_order_role: 'admin',
        updated_at: '2026-12-16T08:00:00.000Z',
      },
    },
    {
      id: 'usr_ada',
      email: 'ada@365d4u.com',
      first_name: 'Ada',
      last_name: 'Lin',
      grant: {
        enabled: true,
        super_admin: false,
        pages: ['orders', 'custom-orders', 'tracking'],
        create_invoices: false,
        manage_payment_limit: false,
        custom_order_role: 'staff',
        updated_at: '2026-12-15T09:30:00.000Z',
      },
    },
  ]

  const iamIdentities: Array<{
    id: string
    issuer: string
    subject: string
    display_name: string
    email: string | null
    avatar_url: string | null
    upstream_provider: string | null
    upstream_subject: string | null
    user_id: string | null
    last_login_at: string
    grant: (typeof staffUsers)[number]['grant'] | null
  }> = [
    {
      id: 'iam_pending_luna',
      issuer: 'https://iam.365d4u.com',
      subject: 'iam_sub_luna_01',
      display_name: 'Luna Zhou',
      email: 'luna.zhou@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_luna_8821',
      user_id: null,
      last_login_at: '2026-12-16T11:20:00.000Z',
      grant: null,
    },
    {
      id: 'iam_pending_kevin',
      issuer: 'https://iam.365d4u.com',
      subject: 'iam_sub_kevin_02',
      display_name: 'Kevin Wu',
      email: 'kevin.wu@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_kevin_4419',
      user_id: null,
      last_login_at: '2026-12-16T10:05:00.000Z',
      grant: null,
    },
    {
      id: 'iam_bound_wilson',
      issuer: 'https://iam.365d4u.com',
      subject: 'iam_sub_wilson_00',
      display_name: 'Wilson Chen',
      email: 'wilson@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_wilson_0001',
      user_id: 'usr_wilson',
      last_login_at: '2026-12-16T12:00:00.000Z',
      grant: staffUsers[0].grant,
    },
    {
      id: 'iam_bound_ada',
      issuer: 'https://iam.365d4u.com',
      subject: 'iam_sub_ada_03',
      display_name: 'Ada Lin',
      email: 'ada@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_ada_2091',
      user_id: 'usr_ada',
      last_login_at: '2026-12-16T09:15:00.000Z',
      grant: staffUsers[1].grant,
    },
  ]

  const trackingEvents = [
    {
      id: 'tev_01',
      event_id: 'cst_pay_co_01_dep_01',
      event_name: 'custom_payment_received',
      source: 'server',
      order_type: 'custom',
      payment_stage: 'custom_deposit',
      currency: 'usd',
      value_cents: 38000,
      entity_type: 'custom_order',
      entity_id: 'co_01',
      customer_id: 'cus_marcus',
      payload_json: {
        event_id: 'cst_pay_co_01_dep_01',
        event_name: 'custom_payment_received',
        event_time: '2026-12-16T11:30:00.000Z',
        source: 'server',
        order_type: 'custom',
        payment_stage: 'custom_deposit',
        currency: 'usd',
        value_cents: 38000,
        items: [{ item_id: 'prod_generic', sku: 'CUSTOM-JEWELRY-GENERIC', quantity: 1, price_cents: 38000 }],
        attribution: {
          anonymous_id: 'anon_marcus_88',
          crm_contact_id: 'crm_4901',
          first_touch: { utm_source: 'facebook', utm_campaign: 'custom_pendant_q4', ad_id: 'ad_99001' },
          last_touch: { utm_source: 'facebook', utm_medium: 'paid_social', ad_id: 'ad_99001' },
        },
        metadata: { payment_card_no: 'PC-20261216-008' },
      },
      status: 'failed',
      retry_count: 2,
      max_retries: 5,
      next_retry_at: '2026-12-16T12:15:00.000Z',
      last_error: 'Meta CAPI HTTP 502: Upstream gateway timeout',
      dispatched_at: '2026-12-16T11:31:00.000Z',
      created_at: '2026-12-16T11:30:00.000Z',
      updated_at: '2026-12-16T11:31:00.000Z',
    },
    {
      id: 'tev_02',
      event_id: 'std_pay_order_9188',
      event_name: 'purchase',
      source: 'server',
      order_type: 'standard',
      payment_stage: 'standard_full',
      currency: 'usd',
      value_cents: 62000,
      entity_type: 'order',
      entity_id: 'order_9188',
      customer_id: 'cus_devon',
      payload_json: {
        event_id: 'std_pay_order_9188',
        event_name: 'purchase',
        event_time: '2026-12-16T10:12:00.000Z',
        source: 'server',
        order_type: 'standard',
        payment_stage: 'standard_full',
        currency: 'usd',
        value_cents: 62000,
        items: [{ item_id: 'prod_chain_1', sku: 'TC-18-VVS', quantity: 1, price_cents: 62000 }],
        attribution: {
          anonymous_id: 'anon_devon_19',
          first_touch: { utm_source: 'google', utm_campaign: 'brand_search' },
        },
        metadata: {},
      },
      status: 'sent',
      retry_count: 0,
      max_retries: 5,
      next_retry_at: null,
      last_error: null,
      dispatched_at: '2026-12-16T10:12:05.000Z',
      created_at: '2026-12-16T10:12:00.000Z',
      updated_at: '2026-12-16T10:12:05.000Z',
    },
    {
      id: 'tev_03',
      event_id: 'web_chk_cart_771',
      event_name: 'begin_checkout',
      source: 'web',
      order_type: null,
      payment_stage: null,
      currency: 'usd',
      value_cents: 24000,
      entity_type: 'cart',
      entity_id: 'cart_771',
      customer_id: null,
      payload_json: {
        event_id: 'web_chk_cart_771',
        event_name: 'begin_checkout',
        event_time: '2026-12-16T09:40:00.000Z',
        source: 'web',
        order_type: null,
        payment_stage: null,
        currency: 'usd',
        value_cents: 24000,
        items: [],
        attribution: { anonymous_id: 'anon_guest_771' },
        metadata: { page_type: 'checkout' },
      },
      status: 'partial_failed',
      retry_count: 1,
      max_retries: 5,
      next_retry_at: '2026-12-16T12:30:00.000Z',
      last_error: 'Zernio partial reject: missing external_id',
      dispatched_at: '2026-12-16T09:41:00.000Z',
      created_at: '2026-12-16T09:40:00.000Z',
      updated_at: '2026-12-16T09:41:00.000Z',
    },
  ]

  const trackingDeliveries: Record<string, Array<Record<string, unknown>>> = {
    tev_01: [
      {
        id: 'tdel_01',
        outbox_event_id: 'tev_01',
        event_id: 'cst_pay_co_01_dep_01',
        adapter: 'meta_capi',
        mode: 'production',
        status: 'failed',
        http_status: 502,
        request_summary_json: { pixel_id: 'px_365d', event_name: 'Purchase', value: 380 },
        response_summary_json: { error: 'Bad Gateway' },
        error_message: 'Meta CAPI HTTP 502: Upstream gateway timeout',
        duration_ms: 1420,
        created_at: '2026-12-16T11:31:00.000Z',
      },
      {
        id: 'tdel_02',
        outbox_event_id: 'tev_01',
        event_id: 'cst_pay_co_01_dep_01',
        adapter: 'zernio',
        mode: 'production',
        status: 'sent',
        http_status: 200,
        request_summary_json: { destination: 'meta+google', event_id: 'cst_pay_co_01_dep_01' },
        response_summary_json: { accepted: true },
        error_message: null,
        duration_ms: 218,
        created_at: '2026-12-16T11:30:58.000Z',
      },
    ],
    tev_02: [
      {
        id: 'tdel_03',
        outbox_event_id: 'tev_02',
        event_id: 'std_pay_order_9188',
        adapter: 'google_ads',
        mode: 'production',
        status: 'sent',
        http_status: 200,
        request_summary_json: { conversion_action: 'purchase_usd', value: 620 },
        response_summary_json: { results: 1 },
        error_message: null,
        duration_ms: 190,
        created_at: '2026-12-16T10:12:05.000Z',
      },
    ],
  }

  const trackingAttributions = [
    {
      id: 'tattr_01',
      entity_type: 'custom_order',
      entity_id: 'co_01',
      source_locked: true,
      customer_id: 'cus_marcus',
      anonymous_id: 'anon_marcus_88',
      crm_contact_id: 'crm_4901',
      zernio_visitor_id: 'zv_91820',
      first_utm_source: 'facebook',
      first_utm_campaign: 'custom_pendant_q4',
      first_ad_id: 'ad_99001',
      last_utm_source: 'facebook',
      last_utm_medium: 'paid_social',
      last_utm_campaign: 'custom_pendant_q4',
      last_ad_id: 'ad_99001',
      last_adset_id: 'adset_771',
      last_campaign_id: 'camp_q4_vip',
      fbclid: 'IwAR2x9kL0_demo_fbclid',
      gclid: null,
      ttclid: null,
      fbp: 'fb.1.1734001.9910',
      fbc: 'fb.1.1734001.IwAR2x9kL0',
      first_touch_json: {
        utm_source: 'facebook',
        utm_campaign: 'custom_pendant_q4',
        ad_id: 'ad_99001',
        landing_page: '/collections/custom-pendants',
      },
      last_touch_json: {
        utm_source: 'facebook',
        utm_medium: 'paid_social',
        utm_campaign: 'custom_pendant_q4',
        ad_id: 'ad_99001',
      },
      created_at: '2026-12-16T08:30:00.000Z',
      updated_at: '2026-12-16T11:30:00.000Z',
    },
    {
      id: 'tattr_02',
      entity_type: 'order',
      entity_id: 'order_9188',
      source_locked: true,
      customer_id: 'cus_devon',
      anonymous_id: 'anon_devon_19',
      crm_contact_id: null,
      zernio_visitor_id: 'zv_55201',
      first_utm_source: 'google',
      first_utm_campaign: 'brand_search',
      first_ad_id: 'gad_4410',
      last_utm_source: 'google',
      last_utm_medium: 'cpc',
      last_utm_campaign: 'brand_search',
      last_ad_id: 'gad_4410',
      last_adset_id: null,
      last_campaign_id: 'gcamp_2026',
      fbclid: null,
      gclid: 'Cj0KCQiA_demo_gclid',
      ttclid: null,
      fbp: null,
      fbc: null,
      first_touch_json: { utm_source: 'google', utm_campaign: 'brand_search' },
      last_touch_json: { utm_source: 'google', utm_medium: 'cpc', gclid: 'Cj0KCQiA_demo_gclid' },
      created_at: '2026-12-16T09:00:00.000Z',
      updated_at: '2026-12-16T10:12:00.000Z',
    },
  ]

  let websiteStore: Record<string, Record<string, unknown>> = {
    homepage_settings: {
      data: {
        top_ads: [
          {
            text: 'Free Insured Express Shipping on Custom Orders Over $300',
            link_url: '/collections/custom',
            enabled: true,
          },
          {
            text: '3D CAD Preview Delivered Within 48 Hours',
            link_url: '/custom-process',
            enabled: true,
          },
        ],
        contact_email: 'service@365d4u.com',
        whatsapp: '+1-212-555-0199',
      },
    },
    waterfall_ads: { items: [] },
  }

  let paymentSettings = {
    revision: 1,
    methods: [
      { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'ApplePay Payment', enabled: true },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
      { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
    ],
    ocean: { enabled: true, threshold: 1000, currency: 'usd' },
  }

  let reviewPolicy = {
    revision: 1,
    require_approval: true,
    blocked_words: ['fake', 'scam', 'spam'],
  }

  const emailLogs = [
    {
      id: 'eml_01',
      created_at: '2026-12-16T11:05:00.000Z',
      type: 'Payment received - customer',
      recipient: 'marcus.j@gmail.com',
      order_number: '200188',
      order_id: 'order_9188',
      channel: 'customer_email',
      state: 'sent',
      attempts: 1,
      sent_at: '2026-12-16T11:05:04.000Z',
      last_error: null,
      message_id: '<msg-200188@mail.365d4u.com>',
      mail: {
        subject: 'Your 365D4U order #200188 has been received!',
        html: '<h2>Thank you for your order #200188</h2><p>Amount paid: USD 620.00</p>',
      },
    },
    {
      id: 'eml_02',
      created_at: '2026-12-16T10:42:00.000Z',
      type: 'Invoice',
      recipient: 'vip.bounce@invalid.test',
      order_number: 'INV-90042',
      order_id: null,
      channel: 'email',
      state: 'failed',
      attempts: 3,
      sent_at: null,
      last_error: '550 5.1.1 Mailbox does not exist',
      message_id: '<msg-inv-90042@mail.365d4u.com>',
      mail: {
        subject: 'Invoice #INV-90042 — Custom Pendant Deposit',
        html: '<h2>Invoice #INV-90042</h2><p>Please complete your custom deposit payment.</p>',
      },
    },
  ]

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = req.method || 'GET'

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: true,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      const email = String(body.email || '').toLowerCase()
      if (email === 'wilson@365d4u.com') return sendJson(200, { token: 'tok_superadmin' })
      if (email === 'ada@365d4u.com') return sendJson(200, { token: 'tok_staff_readonly' })
      if (email === 'maya@365d4u.com') return sendJson(200, { token: 'tok_email_only' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    if (pathname === '/auth/session' && method === 'DELETE') {
      return sendJson(200, { ok: true })
    }

    const authHeader = req.headers.authorization || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    const actor = tokens[token]
    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Not authenticated' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      if (actor.role === 'staff_readonly') {
        return sendJson(200, {
          grant: staffUsers[1].grant,
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_ada_03', display_name: 'Ada Lin', email: actor.email, avatar_url: null },
          pages: staffPages,
        })
      }
      if (actor.role === 'email_only') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['email-log'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'staff',
          },
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_maya', display_name: 'Maya', email: actor.email, avatar_url: null },
          pages: staffPages,
        })
      }
      return sendJson(200, {
        grant: staffUsers[0].grant,
        auth_provider: 'feishu',
        iam_profile: { subject: 'iam_sub_wilson_00', display_name: 'Wilson Chen', email: actor.email, avatar_url: null },
        pages: staffPages,
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, { user: { id: actor.userId, email: actor.email, first_name: actor.name, last_name: '' } })
    }

    // ---- Tracking Endpoints ----
    if (pathname === '/admin/tracking/overview' && method === 'GET') {
      if (state.failNextOverview503) {
        state.failNextOverview503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Tracking analytics store temporarily unavailable' })
      }
      const counts = { pending: 4, sent: 128, partial_failed: 1, failed: 2, skipped_dry_run: 5 }
      return sendJson(200, {
        mode: state.trackingMode,
        enabled_adapters: ['zernio', 'meta_capi', 'google_ads'],
        test_code_configured: true,
        success_rate_24h: 0.968,
        counts,
        warnings: ['Production mode can send real conversions.'],
      })
    }

    if (pathname === '/admin/tracking/events' && method === 'GET') {
      const keys = [...url.searchParams.keys()]
      state.capturedTrackingQueryKeys.push(keys)
      // Enforce real backend trackingObject whitelist!
      const allowed = new Set(['limit', 'offset', 'event_name', 'status', 'order_type', 'q'])
      if (keys.some(k => !allowed.has(k))) {
        return sendJson(400, { code: 'INVALID_TRACKING_INPUT' })
      }
      const status = url.searchParams.get('status') || ''
      const q = (url.searchParams.get('q') || '').toLowerCase()
      let list = [...trackingEvents]
      if (status) list = list.filter(e => e.status === status)
      if (q) list = list.filter(e => e.event_id.toLowerCase().includes(q) || e.entity_id.toLowerCase().includes(q))
      return sendJson(200, { events: list, count: list.length, limit: 25, offset: 0 })
    }

    const detailMatch = /^\/admin\/tracking\/events\/([^/]+)$/.exec(pathname)
    if (detailMatch && method === 'GET') {
      const ev = trackingEvents.find(e => e.id === detailMatch[1])
      if (!ev) return sendJson(404, { code: 'EVENT_NOT_FOUND' })
      return sendJson(200, { event: ev, deliveries: trackingDeliveries[ev.id] || [] })
    }

    const replayMatch = /^\/admin\/tracking\/events\/([^/]+)\/replay$/.exec(pathname)
    if (replayMatch && method === 'POST') {
      const ev = trackingEvents.find(e => e.id === replayMatch[1])
      if (!ev) return sendJson(404, { code: 'EVENT_NOT_FOUND' })
      state.capturedReplayIds.push(ev.id)
      ev.status = 'sent'
      ev.last_error = null
      return sendJson(200, { processed: 1, event_id: ev.event_id })
    }

    if (pathname === '/admin/tracking/dispatch' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedDispatchPosts.push(body)
      return sendJson(200, { processed: 3 })
    }

    if (pathname === '/admin/tracking/attributions' && method === 'GET') {
      const utm = (url.searchParams.get('utm_source') || '').toLowerCase()
      let list = [...trackingAttributions]
      if (utm) {
        list = list.filter(
          a =>
            (a.first_utm_source || '').toLowerCase() === utm ||
            (a.last_utm_source || '').toLowerCase() === utm
        )
      }
      return sendJson(200, { attributions: list, count: list.length, limit: 25, offset: 0 })
    }

    // ---- Staff Access Endpoints ----
    if (pathname === '/admin/staff-access' && method === 'GET') {
      if (actor.role !== 'superadmin') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Only a super administrator can allocate staff access' })
      }
      return sendJson(200, {
        iam_enabled: true,
        iam_identities: iamIdentities,
        automatic: false,
        users: staffUsers,
        identities: [],
        pages: staffPages,
        self: actor.userId,
      })
    }

    if (pathname === '/admin/staff-access' && method === 'POST') {
      if (actor.role !== 'superadmin') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Only a super administrator can allocate staff access' })
      }
      const body = await readJsonBody(req)
      state.capturedStaffPosts.push(body)
      const bindingId = typeof body.iam_binding_id === 'string' ? body.iam_binding_id : ''
      const nextGrant = {
        enabled: body.enabled === true,
        super_admin: body.super_admin === true,
        pages: Array.isArray(body.pages) ? (body.pages as string[]) : [],
        create_invoices: body.create_invoices === true,
        manage_payment_limit: body.manage_payment_limit === true,
        custom_order_role: (body.custom_order_role || 'staff') as 'staff' | 'supervisor' | 'finance' | 'admin',
        updated_at: new Date().toISOString(),
      }
      const binding = iamIdentities.find(i => i.id === bindingId)
      if (binding) {
        const assignedUserId = (typeof body.user_id === 'string' && body.user_id) || binding.user_id || `usr_${binding.id}`
        binding.user_id = assignedUserId
        binding.grant = nextGrant
        const existingUser = staffUsers.find(u => u.id === assignedUserId)
        if (existingUser) {
          existingUser.grant = nextGrant
        } else {
          staffUsers.push({
            id: assignedUserId,
            email: binding.email || `${assignedUserId}@staff.invalid`,
            first_name: binding.display_name,
            last_name: '',
            grant: nextGrant,
          })
        }
        return sendJson(200, { user_id: assignedUserId, grant: nextGrant })
      }
      const targetUserId = String(body.user_id || '')
      const user = staffUsers.find(u => u.id === targetUserId)
      if (user) {
        user.grant = nextGrant
        return sendJson(200, { user_id: user.id, grant: nextGrant })
      }
      return sendJson(400, { message: 'Administrator account not found' })
    }

    // ---- Store Management Endpoints ----
    if (pathname === '/admin/store-management/website' && method === 'GET') {
      return sendJson(200, {
        records: Object.entries(websiteStore).map(([key, value]) => ({
          key,
          value,
          version: sha256Hex(value),
        })),
      })
    }

    if (pathname === '/admin/store-management/website' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedWebsitePosts.push(body)
      const key = String(body.key || '')
      const current = websiteStore[key] || {}
      if (body.revision !== sha256Hex(current)) {
        return sendJson(400, { message: 'This section changed. Reload it first.' })
      }
      websiteStore[key] = (body.value as Record<string, unknown>) || {}
      return sendJson(200, { value: websiteStore[key] })
    }

    if (pathname === '/admin/store-management/payments' && method === 'GET') {
      return sendJson(200, { settings: paymentSettings, environment: 'staging' })
    }

    if (pathname === '/admin/store-management/payments' && method === 'POST') {
      const body = await readJsonBody(req)
      paymentSettings = {
        ...paymentSettings,
        methods: (body.methods as typeof paymentSettings.methods) || paymentSettings.methods,
        ocean: (body.ocean as typeof paymentSettings.ocean) || paymentSettings.ocean,
        revision: paymentSettings.revision + 1,
      }
      return sendJson(200, { settings: paymentSettings })
    }

    if (pathname === '/admin/store-management/reviews' && method === 'GET') {
      return sendJson(200, { settings: reviewPolicy })
    }

    if (pathname === '/admin/store-management/reviews' && method === 'POST') {
      const body = await readJsonBody(req)
      const next = (body.settings as typeof reviewPolicy) || reviewPolicy
      reviewPolicy = { ...next, revision: reviewPolicy.revision + 1 }
      return sendJson(200, { settings: reviewPolicy })
    }

    if (pathname === '/admin/store-management/product-reviews' && method === 'GET') {
      return sendJson(200, { settings: reviewPolicy })
    }

    // ---- Email Management Endpoints ----
    if (pathname === '/admin/email-management' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const st = url.searchParams.get('state') || ''
      let list = [...emailLogs]
      if (st) list = list.filter(e => e.state === st)
      if (q) {
        list = list.filter(
          e =>
            e.recipient.toLowerCase().includes(q) ||
            String(e.order_number || '').toLowerCase().includes(q) ||
            (e.mail?.subject || '').toLowerCase().includes(q)
        )
      }
      return sendJson(200, { emails: list, count: list.length, limit: 25, offset: 0 })
    }

    return sendJson(200, { ok: true })
  })

  return { server, state }
}

test('Admin Console Phase 3 E2E Suite (Tracking, Staff IAM, Store Settings & Email Log)', async t => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state } = createPhase3MockMedusa()

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    nextProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const assertVisualHealth = async (label: string) => {
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(vp)
        await page.waitForTimeout(80)
        const metrics = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth > window.innerWidth + 1
          let blurCount = 0
          for (const el of document.querySelectorAll('*')) {
            const style = getComputedStyle(el)
            const bf =
              style.backdropFilter || (style as unknown as Record<string, string>).webkitBackdropFilter
            if (bf && bf !== 'none') blurCount++
          }
          return {
            overflow,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            blurCount,
          }
        })
        assert.equal(metrics.blurCount, 0, `[${label} ${vp.width}x${vp.height}] backdrop-filter detected`)
        assert.equal(
          metrics.overflow,
          false,
          `[${label} ${vp.width}x${vp.height}] horizontal overflow: ${metrics.scrollWidth} > ${metrics.innerWidth}`
        )
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }

    const signIn = async (email: string) => {
      await context.clearCookies()
      await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await page.fill('#login-email', email)
      await page.fill('#login-password', 'secret123')
      await page.click('[data-testid="login-submit"]')
      await page.waitForURL(u => !u.pathname.startsWith('/login'))
    }

    await t.test('1. Tracking & Attribution: honest 503 retry, 4 tabs, drawers, dispatch confirm & screenshot', async () => {
      await signIn('wilson@365d4u.com')
      await page.goto(`${baseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })

      // First overview request returns 503 -> honest error banner shown, KPI shows '—' (NOT 0!)
      await page.waitForSelector('[data-testid="tracking-overview-error"]')
      const totalCardText = await page.locator('[data-testid="tracking-kpi-total-events"]').innerText()
      assert.ok(totalCardText.includes('—'), `Expected '—' on 503, got: ${totalCardText}`)

      // Click Retry -> succeeds and renders real KPI numbers + adapters
      await page.click('[data-testid="tracking-overview-retry-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-meta_capi"]')
      const recoveredRate = await page.locator('[data-testid="tracking-kpi-success-rate"]').innerText()
      assert.ok(recoveredRate.includes('96.8%'), `Expected 96.8% success rate, got: ${recoveredRate}`)

      // Capture 2x DPR Tracking screenshot on Overview tab
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(150)
      await page.screenshot({ path: TRACKING_SCREENSHOT, fullPage: false })
      await assertVisualHealth('tracking-overview')

      // Tab 2: Event Stream + Event Detail Drawer
      await page.click('[data-testid="tracking-tab-events"]')
      await page.waitForSelector('[data-testid="tracking-event-row-tev_01"]')
      await page.click('[data-testid="tracking-event-inspect-tev_01"]')
      await page.waitForSelector('[data-testid="tracking-deliveries-section"]')
      const drawerText = await page.locator('[data-testid="tracking-event-drawer"]').innerText()
      assert.ok(drawerText.includes('Meta CAPI'), 'Expected Meta CAPI delivery log in drawer')
      assert.ok(drawerText.includes('502'), 'Expected HTTP 502 error detail in drawer')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // Tab 3: Attributions + Attribution Detail Drawer
      await page.click('[data-testid="tracking-tab-attributions"]')
      await page.waitForSelector('[data-testid="tracking-attr-row-tattr_01"]')
      await page.click('[data-testid="tracking-attr-inspect-tattr_01"]')
      await page.waitForSelector('[data-testid="tracking-attribution-drawer"]')
      const attrText = await page.locator('[data-testid="tracking-attribution-drawer"]').innerText()
      assert.ok(attrText.includes('crm_4901'), 'Expected CRM contact ID in attribution drawer')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // Tab 4: Ad Dispatch Queue + Production Dispatch Confirm Dialog
      await page.click('[data-testid="tracking-tab-dispatch"]')
      await page.waitForSelector('[data-testid="tracking-dispatch-table"]')
      await page.click('[data-testid="dispatch-filter-issues"]')
      await page.waitForSelector('[data-testid="tracking-dispatch-row-tev_01"]')
      await page.click('[data-testid="tracking-dispatch-btn"]')
      await page.waitForSelector('[data-testid="tracking-prod-confirm-dialog"]')
      await page.click('[data-testid="tracking-prod-confirm-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedDispatchPosts.length, 1)

      // Verify backend strict query key whitelist was respected
      for (const keys of state.capturedTrackingQueryKeys) {
        assert.ok(
          !keys.includes('window') && !keys.includes('range'),
          `Disallowed query keys sent to backend: ${keys.join(',')}`
        )
      }
      await assertVisualHealth('tracking-dispatch')
    })

    await t.test('2. Staff & 365D IAM: pending provisioning, self-lockout protection, screenshot & non-superadmin guard', async () => {
      await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="staff-pending-banner"]')
      await page.waitForSelector('[data-testid="iam-pending-pill-iam_pending_luna"]')

      // Verify self-lockout guard on Wilson's own account
      await page.click('[data-testid="iam-edit-btn-iam_bound_wilson"]')
      await page.waitForSelector('[data-testid="staff-self-lockout-warning"]')
      const selfEnabledDisabled = await page.locator('[data-testid="staff-toggle-enabled"]').isDisabled()
      const selfSuperDisabled = await page.locator('[data-testid="staff-toggle-superadmin"]').isDisabled()
      assert.equal(selfEnabledDisabled, true, 'Self enabled toggle must be disabled')
      assert.equal(selfSuperDisabled, true, 'Self superadmin toggle must be disabled')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // Open Sheet on pending IAM staff Luna, configure page matrix + supervisor role + invoice permission
      await page.click('[data-testid="iam-edit-btn-iam_pending_luna"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]')
      await page.click('[data-testid="staff-page-checkbox-orders"]')
      await page.click('[data-testid="staff-page-checkbox-custom-orders"]')
      await page.click('[data-testid="staff-page-checkbox-tracking"]')
      await page.click('[data-testid="staff-toggle-create-invoices"]')

      // Capture 2x DPR Staff screenshot with Permission Sheet open!
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(150)
      await page.screenshot({ path: STAFF_SCREENSHOT, fullPage: false })
      await assertVisualHealth('staff-sheet-open')

      // Save pending IAM provisioning -> POST /admin/staff-access
      await page.click('[data-testid="staff-save-btn"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]', { state: 'detached' })
      assert.equal(state.capturedStaffPosts.length, 1)
      assert.equal(state.capturedStaffPosts[0].iam_binding_id, 'iam_pending_luna')
      assert.deepEqual(state.capturedStaffPosts[0].pages, ['orders', 'custom-orders', 'tracking'])
      assert.equal(state.capturedStaffPosts[0].create_invoices, true)

      // Pending count dropped from 2 to 1
      const pendingBadgeText = await page.locator('[data-testid="staff-pending-badge"]').innerText()
      assert.ok(pendingBadgeText.includes('1'), `Expected 1 pending left, got: ${pendingBadgeText}`)

      // Non-superadmin guard check
      await signIn('ada@365d4u.com')
      await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="staff-forbidden-card"]')
      await assertVisualHealth('staff-forbidden')
    })

    await t.test('3. Store Settings & Email Log: top_ads save, email detail drawer, tab gating & bilingual switch', async () => {
      // Tab gating: email-only staff sees config tab disabled and email tab active automatically
      await signIn('maya@365d4u.com')
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="email-log-panel"]')
      const configDisabled = await page.locator('[data-testid="store-tab-config"]').isDisabled()
      assert.equal(configDisabled, true, 'Store config tab must be disabled for email-only staff')

      // Superadmin full Store Settings + Email Log flow
      await signIn('wilson@365d4u.com')
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="top-ads-editor-card"]')

      // Add a new top_ads announcement banner and save
      await page.click('[data-testid="top-ads-add-btn"]')
      await page.fill('[data-testid="top-ad-text-2"]', 'Holiday VIP Concierge Open 24/7')
      await page.fill('[data-testid="top-ad-link-2"]', '/contact')
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedWebsitePosts.length, 1)
      assert.equal(state.capturedWebsitePosts[0].key, 'homepage_settings')

      // Switch to Email Delivery Log tab, filter by failed, open detail drawer
      await page.click('[data-testid="store-tab-email"]')
      await page.waitForSelector('[data-testid="email-log-row-eml_02"]')
      await page.click('[data-testid="email-log-view-eml_02"]')
      await page.waitForSelector('[data-testid="email-detail-sheet"]')
      await page.waitForSelector('[data-testid="email-detail-error-alert"]')
      const emailDrawerText = await page.locator('[data-testid="email-detail-sheet"]').innerText()
      assert.ok(emailDrawerText.includes('550 5.1.1 Mailbox does not exist'))
      await page.waitForSelector('[data-testid="email-detail-iframe"]')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // Toggle EN language and verify clean English labels without raw key leaks
      await page.click('[data-testid="sidebar-locale-toggle"]')
      await page.waitForTimeout(150)
      const enStoreText = await page.locator('[data-testid="store-settings-page"]').innerText()
      assert.ok(enStoreText.includes('Store Settings & Email Log'), 'Expected English page title')
      assert.ok(!enStoreText.includes('d4u.'), 'No raw i18n keys should appear')
      assert.ok(!enStoreText.includes('skipped_dry_run'), 'No raw tracking enum should appear')

      await assertVisualHealth('store-email-en')
    })

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
    // Filter out expected 503 network log from test 1's intentional 503 simulation
    const unexpectedConsoleErrors = consoleErrors.filter(
      e => !e.includes('503') && !e.includes('Service Unavailable')
    )
    assert.deepEqual(
      unexpectedConsoleErrors,
      [],
      `Unexpected console errors: ${unexpectedConsoleErrors.join('; ')}`
    )
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
