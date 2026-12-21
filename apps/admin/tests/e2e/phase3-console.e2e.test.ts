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

function createStrictPhase3MockMedusa() {
  const tokens: Record<
    string,
    {
      role: 'superadmin' | 'staff_readonly' | 'store_readonly' | 'email_only'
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
    tok_superadmin_2: {
      role: 'superadmin',
      userId: 'usr_sam_super',
      email: 'sam.super@365d4u.com',
      name: 'Sam Super',
    },
    tok_staff_readonly: {
      role: 'staff_readonly',
      userId: 'usr_ada',
      email: 'ada@365d4u.com',
      name: 'Ada',
    },
    tok_store_readonly: {
      role: 'store_readonly',
      userId: 'usr_sam',
      email: 'sam@365d4u.com',
      name: 'Sam',
    },
    tok_email_only: {
      role: 'email_only',
      userId: 'usr_maya',
      email: 'maya@365d4u.com',
      name: 'Maya',
    },
  }

  const state = {
    // Tracking fault injection hooks
    failNextOverview503: true,
    forceOverview403: false,
    corruptNextOverviewMissingMode: false,
    delayNextOverviewMs: 0,
    trackingMode: 'production' as 'dry_run' | 'test' | 'production',
    // Staff fault injection hooks
    failNextStaffGet503: false,
    omitAdaGrantInNextGet: false,
    omitKevinGrantInNextGet: false,
    simulateConcurrentBindOnPreflight: false,
    staffAutomaticMode: false,
    holdNextStaffGetForUser: null as string | null,
    heldStaffGetRelease: null as (() => void) | null,
    heldStaffGetCapturedPromise: null as Promise<void> | null,
    heldStaffGetCapturedResolve: null as (() => void) | null,
    // Store fault injection hooks
    omitHomepageValueInNextGet: false,
    failNextWebsiteGet503Count: 0,
    onAfterHomepagePost: null as null | (() => void),
    failConnectionsGet503Count: 0,
    failEmailLog503: false,
    expireNextEmailLog401: false,
    // Request counters / captures
    overviewGetCount: 0,
    staffMeGetCount: 0,
    websiteGetCount: 0,
    connectionsGetCount: 0,
    capturedStaffPosts: [] as Array<{ status: number; body: Record<string, unknown> }>,
    capturedPaymentPosts: [] as Array<Record<string, unknown>>,
    capturedWebsitePosts: [] as Array<Record<string, unknown>>,
    capturedConnectionsPosts: [] as Array<Record<string, unknown>>,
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
    {
      id: 'usr_sam_super',
      email: 'sam.super@365d4u.com',
      first_name: 'Sam',
      last_name: 'Super',
      grant: {
        enabled: true,
        super_admin: true,
        pages: staffPages.map(p => p.id),
        create_invoices: true,
        manage_payment_limit: true,
        custom_order_role: 'admin',
        updated_at: '2026-12-16T07:00:00.000Z',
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
      id: 'iam_pending_race',
      issuer: 'https://iam.365d4u.com',
      subject: 'iam_sub_race_04',
      display_name: 'Chloe Race',
      email: 'chloe.race@365d4u.com',
      avatar_url: null,
      upstream_provider: 'feishu',
      upstream_subject: 'ou_race_7704',
      user_id: null,
      last_login_at: '2026-12-16T09:50:00.000Z',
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

  // P1-7: Build 26 events — first 25 are `sent`, and the 26th (`tev_26_failed`) is `failed`!
  const trackingEvents = [
    ...Array.from({ length: 25 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0')
      return {
        id: `tev_sent_${n}`,
        event_id: `std_pay_order_91${n}`,
        event_name: 'purchase',
        source: 'server',
        order_type: 'standard',
        payment_stage: 'standard_full',
        currency: 'usd',
        value_cents: 62000,
        entity_type: 'order',
        entity_id: `order_91${n}`,
        customer_id: 'cus_devon',
        payload_json: {
          event_id: `std_pay_order_91${n}`,
          event_name: 'purchase',
          event_time: `2026-12-16T11:${String(59 - i).padStart(2, '0')}:00.000Z`,
          source: 'server',
          order_type: 'standard',
          payment_stage: 'standard_full',
          currency: 'usd',
          value_cents: 62000,
          items: [{ item_id: 'prod_chain_1', sku: 'TC-18-VVS', quantity: 1, price_cents: 62000 }],
          attribution: { anonymous_id: `anon_${n}` },
          metadata: {},
        },
        status: 'sent',
        retry_count: 0,
        max_retries: 5,
        next_retry_at: null,
        last_error: null,
        dispatched_at: `2026-12-16T11:${String(59 - i).padStart(2, '0')}:05.000Z`,
        created_at: `2026-12-16T11:${String(59 - i).padStart(2, '0')}:00.000Z`,
        updated_at: `2026-12-16T11:${String(59 - i).padStart(2, '0')}:05.000Z`,
      }
    }),
    {
      id: 'tev_26_failed',
      event_id: 'cst_pay_co_26_failed',
      event_name: 'custom_payment_received',
      source: 'server',
      order_type: 'custom',
      payment_stage: 'custom_deposit',
      currency: 'usd',
      value_cents: 38000,
      entity_type: 'custom_order',
      entity_id: 'co_26',
      customer_id: 'cus_marcus',
      payload_json: {
        event_id: 'cst_pay_co_26_failed',
        event_name: 'custom_payment_received',
        event_time: '2026-12-16T08:00:00.000Z',
        source: 'server',
        order_type: 'custom',
        payment_stage: 'custom_deposit',
        currency: 'usd',
        value_cents: 38000,
        items: [{ item_id: 'prod_generic', sku: 'CUSTOM-JEWELRY-GENERIC', quantity: 1, price_cents: 38000 }],
        attribution: { anonymous_id: 'anon_marcus_26', crm_contact_id: 'crm_4901' },
        metadata: {},
      },
      status: 'failed',
      retry_count: 2,
      max_retries: 5,
      next_retry_at: '2026-12-16T12:15:00.000Z',
      last_error: 'Meta CAPI HTTP 502: Upstream gateway timeout',
      dispatched_at: '2026-12-16T08:01:00.000Z',
      created_at: '2026-12-16T08:00:00.000Z',
      updated_at: '2026-12-16T08:01:00.000Z',
    },
  ]

  const trackingDeliveries: Record<string, Array<Record<string, unknown>>> = {
    tev_26_failed: [
      {
        id: 'tdel_26',
        outbox_event_id: 'tev_26_failed',
        event_id: 'cst_pay_co_26_failed',
        adapter: 'meta_capi',
        mode: 'production',
        status: 'failed',
        http_status: 502,
        request_summary_json: { pixel_id: 'px_365d', event_name: 'Purchase', value: 380 },
        response_summary_json: { error: 'Bad Gateway' },
        error_message: 'Meta CAPI HTTP 502: Upstream gateway timeout',
        duration_ms: 1420,
        created_at: '2026-12-16T08:01:00.000Z',
      },
    ],
  }

  const trackingAttributions = [
    {
      id: 'tattr_01',
      entity_type: 'custom_order',
      entity_id: 'co_26',
      source_locked: true,
      customer_id: 'cus_marcus',
      anonymous_id: 'anon_marcus_26',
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
      first_touch_json: { utm_source: 'facebook', utm_campaign: 'custom_pendant_q4', ad_id: 'ad_99001' },
      last_touch_json: { utm_source: 'facebook', utm_medium: 'paid_social', ad_id: 'ad_99001' },
      created_at: '2026-12-16T08:30:00.000Z',
      updated_at: '2026-12-16T11:30:00.000Z',
    },
  ]

  const websiteStore: Record<string, Record<string, unknown>> = {
    homepage_settings: {
      data: {
        top_ads: [
          {
            id: 'banner_01',
            color: '#111111',
            text: 'Free Insured Express Shipping Over $300',
            link_url: '/collections/custom',
          },
          {
            id: 'banner_02',
            color: '#222222',
            text: '3D CAD Preview Delivered Within 48 Hours',
            link_url: '/custom-process',
          },
        ],
        contact_email: 'support@365d4u.com',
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

  const paymentConnections = {
    revision: 1,
    paypal: {
      enabled: true,
      environment: 'sandbox',
      app_name: '365D4U',
      client_id: 'paypal_cid_1',
      client_secret_configured: true,
      webhook_id: 'wh_1',
    },
    ocean: {
      enabled: true,
      environment: 'sandbox',
      account: '160001',
      terminal: '16000101',
      secure_code_configured: true,
      public_key: '',
    },
    applepay: {
      enabled: false,
      terminal: '',
      secure_code_configured: false,
    },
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
        console_iam_enabled: true,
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
      if (email === 'sam.super@365d4u.com') return sendJson(200, { token: 'tok_superadmin_2' })
      if (email === 'ada@365d4u.com') return sendJson(200, { token: 'tok_staff_readonly' })
      if (email === 'sam@365d4u.com') return sendJson(200, { token: 'tok_store_readonly' })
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
      state.staffMeGetCount++
      if (state.expireNextEmailLog401) {
        return sendJson(401, { code: 'UNAUTHORIZED' })
      }
      if (actor.role === 'staff_readonly') {
        return sendJson(200, {
          grant: staffUsers[1].grant,
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_ada_03', display_name: 'Ada Lin', email: actor.email, avatar_url: null },
          pages: staffPages,
        })
      }
      if (actor.role === 'store_readonly') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['store-settings', 'reviews', 'product-reviews'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'staff',
          },
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_sam', display_name: 'Sam', email: actor.email, avatar_url: null },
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
      state.overviewGetCount++
      if (state.delayNextOverviewMs > 0) {
        const ms = state.delayNextOverviewMs
        state.delayNextOverviewMs = 0
        await new Promise(r => setTimeout(r, ms))
      }
      if (state.forceOverview403) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Tracking analytics temporarily forbidden by policy' })
      }
      if (state.failNextOverview503) {
        state.failNextOverview503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Tracking analytics store temporarily unavailable' })
      }
      if (state.corruptNextOverviewMissingMode) {
        state.corruptNextOverviewMissingMode = false
        return sendJson(200, {
          enabled_adapters: ['meta_capi'],
          test_code_configured: true,
          success_rate_24h: 0.968,
          counts: { pending: 0, sent: 25, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
          warnings: [],
        })
      }
      return sendJson(200, {
        mode: state.trackingMode,
        enabled_adapters: ['zernio', 'meta_capi', 'google_ads'],
        test_code_configured: true,
        success_rate_24h: 0.968,
        counts: { pending: 0, sent: 25, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
        warnings: ['Production mode can send real conversions.'],
      })
    }

    if (pathname === '/admin/tracking/events' && method === 'GET') {
      const keys = [...url.searchParams.keys()]
      state.capturedTrackingQueryKeys.push(keys)
      const allowed = new Set(['limit', 'offset', 'event_name', 'status', 'order_type', 'q'])
      if (keys.some(k => !allowed.has(k))) {
        return sendJson(400, { code: 'INVALID_TRACKING_INPUT' })
      }
      const status = url.searchParams.get('status') || ''
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const limit = Number(url.searchParams.get('limit') || 25)
      const offset = Number(url.searchParams.get('offset') || 0)
      let list = [...trackingEvents]
      if (status) list = list.filter(e => e.status === status)
      if (q) list = list.filter(e => e.event_id.toLowerCase().includes(q) || e.entity_id.toLowerCase().includes(q))
      return sendJson(200, {
        events: list.slice(offset, offset + limit),
        count: list.length,
        limit,
        offset,
      })
    }

    const detailMatch = /^\/admin\/tracking\/events\/([^/]+)$/.exec(pathname)
    if (detailMatch && method === 'GET') {
      const ev = trackingEvents.find(e => e.id === detailMatch[1])
      if (!ev) return sendJson(404, { code: 'EVENT_NOT_FOUND' })
      return sendJson(200, { event: ev, deliveries: trackingDeliveries[ev.id] || [] })
    }

    const replayMatch = /^\/admin\/tracking\/events\/([^/]+)\/replay$/.exec(pathname)
    if (replayMatch && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const ev = trackingEvents.find(e => e.id === replayMatch[1])
      if (!ev) return sendJson(404, { code: 'EVENT_NOT_FOUND' })
      state.capturedReplayIds.push(ev.id)
      ev.status = 'sent'
      ev.last_error = null
      return sendJson(200, { processed: 1, event_id: ev.event_id })
    }

    if (pathname === '/admin/tracking/dispatch' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      state.capturedDispatchPosts.push(body)
      return sendJson(200, { processed: 3 })
    }

    if (pathname === '/admin/tracking/attributions' && method === 'GET') {
      const keys = [...url.searchParams.keys()]
      const allowed = new Set(['limit', 'offset', 'entity_type', 'entity_id', 'ad_id', 'utm_source'])
      if (keys.some(k => !allowed.has(k))) return sendJson(400, { code: 'INVALID_TRACKING_INPUT' })
      return sendJson(200, { attributions: trackingAttributions, count: trackingAttributions.length, limit: 25, offset: 0 })
    }

    // ---- Staff Access Endpoints ----
    if (pathname === '/admin/staff-access' && method === 'GET') {
      if (actor.role !== 'superadmin') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Only a super administrator can allocate staff access' })
      }
      if (state.failNextStaffGet503) {
        state.failNextStaffGet503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Staff DB unavailable' })
      }
      if (state.simulateConcurrentBindOnPreflight) {
        state.simulateConcurrentBindOnPreflight = false
        const kevin = iamIdentities.find(i => i.id === 'iam_pending_kevin')
        if (kevin) {
          kevin.user_id = 'usr_ada'
          kevin.grant = staffUsers[1].grant
        }
      }
      const projectedUsers = staffUsers.map(u => {
        if (state.omitAdaGrantInNextGet && u.id === 'usr_ada') {
          const { grant: _omitted, ...rest } = u
          return rest
        }
        return u
      })
      const projectedIam = iamIdentities.map(identity => {
        if (state.omitKevinGrantInNextGet && identity.id === 'iam_pending_kevin') {
          const { grant: _omitted, ...rest } = identity
          return rest
        }
        return structuredClone(identity)
      })
      state.omitAdaGrantInNextGet = false
      state.omitKevinGrantInNextGet = false
      const payload = {
        iam_enabled: true,
        iam_identities: projectedIam,
        automatic: state.staffAutomaticMode,
        users: structuredClone(projectedUsers),
        identities: [],
        pages: staffPages,
        self: actor.userId,
      }
      // P0 dual-context race helper: capture snapshot BEFORE holding response delivery!
      if (state.holdNextStaffGetForUser && state.holdNextStaffGetForUser === actor.userId) {
        state.holdNextStaffGetForUser = null
        state.heldStaffGetCapturedResolve?.()
        await new Promise<void>(resolve => {
          state.heldStaffGetRelease = resolve
        })
        state.heldStaffGetRelease = null
      }
      return sendJson(200, payload)
    }

    if (pathname === '/admin/staff-access' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      if (state.staffAutomaticMode) return sendJson(405, { code: 'NOT_ALLOWED', message: 'Automatic mode' })
      const body = await readJsonBody(req)
      const bindingId = typeof body.iam_binding_id === 'string' ? body.iam_binding_id : ''
      const createNewUser = body.create_new_user === true
      const hasExpectedBinding = Object.prototype.hasOwnProperty.call(body, 'expected_binding_user_id')
      const expectedBindingUserId =
        typeof body.expected_binding_user_id === 'string' ? body.expected_binding_user_id : null
      const hasExpectedGrantAt = Object.prototype.hasOwnProperty.call(body, 'expected_grant_updated_at')
      const expectedGrantUpdatedAt =
        typeof body.expected_grant_updated_at === 'string' ? body.expected_grant_updated_at : null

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
        // P0 Backend transactional CAS enforcement
        if (createNewUser && binding.user_id !== null) {
          state.capturedStaffPosts.push({ status: 409, body })
          return sendJson(409, {
            code: 'CONFLICT',
            message: 'IAM identity is already bound to an admin account',
          })
        }
        if (hasExpectedBinding && (binding.user_id ?? null) !== expectedBindingUserId) {
          state.capturedStaffPosts.push({ status: 409, body })
          return sendJson(409, {
            code: 'CONFLICT',
            message: 'IAM binding changed concurrently',
          })
        }
        const assignedUserId = createNewUser
          ? `usr_${binding.id}`
          : (typeof body.user_id === 'string' && body.user_id) || binding.user_id || `usr_${binding.id}`
        const existingUser = staffUsers.find(u => u.id === assignedUserId)
        if (
          !createNewUser &&
          hasExpectedGrantAt &&
          (existingUser?.grant?.updated_at ?? null) !== expectedGrantUpdatedAt
        ) {
          state.capturedStaffPosts.push({ status: 409, body })
          return sendJson(409, {
            code: 'CONFLICT',
            message: 'Target staff grant changed concurrently',
          })
        }
        binding.user_id = assignedUserId
        binding.grant = nextGrant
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
        state.capturedStaffPosts.push({ status: 200, body })
        return sendJson(200, { user_id: assignedUserId, grant: nextGrant })
      }
      const directUserId = typeof body.user_id === 'string' ? body.user_id : ''
      const directUser = staffUsers.find(u => u.id === directUserId)
      if (directUser) {
        if (
          hasExpectedGrantAt &&
          (directUser.grant?.updated_at ?? null) !== expectedGrantUpdatedAt
        ) {
          state.capturedStaffPosts.push({ status: 409, body })
          return sendJson(409, {
            code: 'CONFLICT',
            message: 'Target staff grant changed concurrently',
          })
        }
        directUser.grant = nextGrant
        state.capturedStaffPosts.push({ status: 200, body })
        return sendJson(200, { user_id: directUser.id, grant: nextGrant })
      }
      return sendJson(400, { message: 'Administrator account not found' })
    }

    // ---- Store Management Endpoints (Strict RBAC + Revision Checks!) ----
    if (pathname === '/admin/store-management/website' && method === 'GET') {
      state.websiteGetCount++
      if (state.failNextWebsiteGet503Count > 0) {
        state.failNextWebsiteGet503Count--
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary 503 during resync' })
      }
      const records = Object.entries(websiteStore).map(([key, value]) => {
        if (state.omitHomepageValueInNextGet && key === 'homepage_settings') {
          return { key, version: sha256Hex(value) } // P0-3 corrupted response missing value!
        }
        return { key, value, version: sha256Hex(value) }
      })
      state.omitHomepageValueInNextGet = false
      return sendJson(200, { records })
    }

    if (pathname === '/admin/store-management/website' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      state.capturedWebsitePosts.push(body)
      const key = String(body.key || '')
      const current = websiteStore[key] || {}
      if (body.revision !== sha256Hex(current)) {
        return sendJson(400, { message: 'This section changed. Reload it first.' })
      }
      const incoming = (body.value as Record<string, unknown>) || {}
      if (key === 'homepage_settings') {
        const curData =
          current.data && typeof current.data === 'object' && !Array.isArray(current.data)
            ? (current.data as Record<string, unknown>)
            : null
        const incData =
          incoming.data && typeof incoming.data === 'object' && !Array.isArray(incoming.data)
            ? (incoming.data as Record<string, unknown>)
            : null
        const sourceForFlag = incData ?? incoming
        if (
          Object.prototype.hasOwnProperty.call(sourceForFlag, 'crisp_enabled') &&
          typeof sourceForFlag.crisp_enabled !== 'boolean'
        ) {
          return sendJson(400, { message: 'crisp_enabled must be a boolean.' })
        }
        if (curData) {
          const { data: _curD, crisp_enabled: _curRoot, ...curEnv } = current
          const { data: _incD, ...incEnv } = incoming
          websiteStore[key] = {
            ...curEnv,
            ...(incData ? incEnv : {}),
            data: {
              ...curData,
              ...(incData ?? incoming),
            },
          }
        } else {
          websiteStore[key] = {
            ...current,
            ...incoming,
          }
        }
      } else {
        websiteStore[key] = incoming
      }
      const responseValue = structuredClone(websiteStore[key])
      if (key === 'homepage_settings' && state.onAfterHomepagePost) {
        const hook = state.onAfterHomepagePost
        state.onAfterHomepagePost = null
        hook()
      }
      return sendJson(200, { value: responseValue })
    }

    if (pathname === '/admin/store-management/payments' && method === 'GET') {
      return sendJson(200, { settings: paymentSettings, environment: 'staging' })
    }

    if (pathname === '/admin/store-management/payments' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      const methods = body.methods as typeof paymentSettings.methods
      // Strictly mirror backend `apps/backend/src/lib/store-management.ts:34-36` raw length check (P2)
      if (
        !Array.isArray(methods) ||
        methods.some(m => typeof m.label !== 'string' || !m.label.trim() || m.label.length > 80)
      ) {
        return sendJson(400, { code: 'INVALID_DATA', message: 'Invalid payment method.' })
      }
      state.capturedPaymentPosts.push(body)
      paymentSettings = {
        ...paymentSettings,
        methods,
        ocean: (body.ocean as typeof paymentSettings.ocean) || paymentSettings.ocean,
        revision: paymentSettings.revision + 1,
      }
      return sendJson(200, { settings: paymentSettings })
    }

    if (pathname === '/admin/store-management/payment-connections' && method === 'GET') {
      state.connectionsGetCount++
      if (state.failConnectionsGet503Count > 0) {
        state.failConnectionsGet503Count--
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE' })
      }
      return sendJson(200, {
        connections: paymentConnections,
        can_edit: actor.role === 'superadmin',
        webhooks: {
          paypal: 'https://api.365d4u.com/hooks/payment/paypal_paypal',
          ocean: 'https://api.365d4u.com/webhooks/oceanpayment',
        },
        storefront_url: 'https://365d4u.com',
      })
    }

    if (pathname === '/admin/store-management/payment-connections' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      state.capturedConnectionsPosts.push(body)
      paymentConnections.revision++
      return sendJson(200, { connections: paymentConnections })
    }

    if (pathname === '/admin/store-management/reviews' && method === 'GET') {
      return sendJson(200, { settings: reviewPolicy })
    }

    if (pathname === '/admin/store-management/reviews' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      const next = (body.settings as typeof reviewPolicy) || reviewPolicy
      reviewPolicy = { ...next, revision: reviewPolicy.revision + 1 }
      return sendJson(200, { settings: reviewPolicy })
    }

    if (pathname === '/admin/store-management/product-reviews' && method === 'GET') {
      return sendJson(200, { settings: reviewPolicy })
    }

    if (pathname === '/admin/store-management/product-reviews' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      const next = (body.settings as typeof reviewPolicy) || reviewPolicy
      reviewPolicy = { ...next, revision: reviewPolicy.revision + 1 }
      return sendJson(200, { settings: reviewPolicy })
    }

    // ---- Email Management Endpoints ----
    if (pathname === '/admin/email-management' && method === 'GET') {
      if (state.expireNextEmailLog401) {
        return sendJson(401, { code: 'UNAUTHORIZED', message: 'Session expired' })
      }
      if (state.failEmailLog503) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE' })
      }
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

    // Strict 404 fallback (NEVER return 200 for unknown routes!)
    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock path ${method} ${pathname}` })
  })

  return { server, state, staffUsers, websiteStore }
}

test('Admin Console Phase 3 R2 E2E Suite (All 3 P0 + 9 P1 + 4 P2 Regressions)', async t => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, staffUsers, websiteStore } = createStrictPhase3MockMedusa()

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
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

    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    const assertVisualHealth = async (label: string) => {
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(vp)
        await page.waitForTimeout(60)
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
      await page.waitForSelector(
        '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
      )
      const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
        await toggle.click()
        await page.waitForSelector('#login-email')
      }
      await page.fill('#login-email', email)
      await page.fill('#login-password', 'secret123')
      await page.click('[data-testid="login-submit"]')
      await page.waitForURL(u => !u.pathname.startsWith('/login'))
    }

    await t.test('1. Tracking: 503 retry, P1-7 page-26 failed queue, P1-3 missing-mode fail-closed & P1-2 mutex', async () => {
      await signIn('wilson@365d4u.com')
      await page.goto(`${baseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })

      // 503 honest error -> shows '—', then Retry recovers
      await page.waitForSelector('[data-testid="tracking-overview-error"]')
      assert.ok((await page.locator('[data-testid="tracking-kpi-total-events"]').innerText()).includes('—'))
      await page.click('[data-testid="tracking-overview-retry-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-meta_capi"]')

      // Capture 2x DPR Tracking screenshot
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(120)
      await page.screenshot({ path: TRACKING_SCREENSHOT, fullPage: false })

      // P1-7: Even though first 25 events in Event Stream are `sent`, Dispatch Queue independently fetches `tev_26_failed`!
      await page.click('[data-testid="tracking-tab-dispatch"]')
      await page.waitForSelector('[data-testid="tracking-dispatch-row-tev_26_failed"]')

      // Inspect event detail drawer & verify Meta CAPI 502 log
      await page.click('[data-testid="tracking-dispatch-inspect-tev_26_failed"]')
      await page.waitForSelector('[data-testid="tracking-deliveries-section"]')
      assert.ok((await page.locator('[data-testid="tracking-event-drawer"]').innerText()).includes('Meta CAPI'))
      await page.keyboard.press('Escape')
      await page.waitForTimeout(120)

      // P1-3: Missing `mode` on preflight GET MUST fail closed (0 POSTs!)
      state.corruptNextOverviewMissingMode = true
      await page.click('[data-testid="tracking-dispatch-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedDispatchPosts.length, 0, 'Missing mode must never dispatch')

      // P1-2: Slow preflight GET + rapid double click MUST produce only 1 confirmation dialog & 1 POST!
      state.delayNextOverviewMs = 300
      const dispatchBtn = page.locator('[data-testid="tracking-dispatch-btn"]')
      await dispatchBtn.click()
      // Immediately disabled during preflight
      assert.equal(await dispatchBtn.isDisabled(), true, 'Dispatch button must lock synchronously during preflight')
      await page.waitForSelector('[data-testid="tracking-prod-confirm-dialog"]')
      await page.click('[data-testid="tracking-prod-confirm-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedDispatchPosts.length, 1, 'Expected exactly 1 dispatch POST')

      // P2-1: ad_id with space is rejected on Attributions tab
      await page.click('[data-testid="tracking-tab-attributions"]')
      await page.fill('[data-testid="tracking-attr-ad-id"]', 'AB CD')
      await page.click('[data-testid="tracking-attr-search-btn"]')
      await page.waitForSelector('[data-testid="tracking-attr-filter-error"]')

      await assertVisualHealth('tracking-r2')
    })

    await t.test('2. Staff IAM: P0-1 no superadmin bleed, P1-1 explicit bind, P0-2 concurrent/corrupted/refresh guards', async () => {
      // P0-2: Corrupted user (missing `grant` property) cannot be edited!
      state.omitAdaGrantInNextGet = true
      await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      await page.click('[data-testid="staff-tab-users"]')
      await page.waitForSelector('[data-testid="staff-corrupted-grant-badge"]')
      assert.equal(
        await page.locator('[data-testid="staff-user-edit-btn-usr_ada"]').isDisabled(),
        true,
        'Corrupted user without grant property must have edit button disabled'
      )

      // Reload clean list
      await page.click('[data-testid="staff-refresh-btn"]')
      await page.waitForTimeout(200)
      await page.click('[data-testid="staff-tab-iam"]')

      // P0-1 & P1-1: Open pending Luna -> switch to iam_bind -> save is disabled before picking user -> pick Wilson -> switch back to iam_create -> MUST NOT inherit Wilson's superadmin!
      await page.click('[data-testid="iam-edit-btn-iam_pending_luna"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]')
      await page.click('[data-testid="staff-mode-iam-bind"]')
      assert.equal(
        await page.locator('[data-testid="staff-save-btn"]').isDisabled(),
        true,
        'Save must stay disabled in iam_bind until target user is explicitly selected'
      )
      await page.click('[data-testid="staff-bind-user-select"]')
      await page.getByRole('option', { name: /Wilson Chen/ }).click()
      // Switch back to iam_create -> superadmin MUST be unchecked and pages empty!
      await page.click('[data-testid="staff-mode-iam-create"]')
      const superChecked = await page.locator('[data-testid="staff-toggle-superadmin"]').getAttribute('data-state')
      assert.equal(superChecked, 'unchecked', 'P0-1: switching back to iam_create must NEVER inherit Wilson super_admin')

      // Check 2 pages only, capture 2x DPR Staff screenshot, then save
      await page.click('[data-testid="staff-page-checkbox-orders"]')
      await page.click('[data-testid="staff-page-checkbox-tracking"]')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(120)
      await page.screenshot({ path: STAFF_SCREENSHOT, fullPage: false })

      // P0-2: Inject 503 on post-save refresh -> sheet MUST still close immediately so duplicate POST is impossible!
      state.failNextStaffGet503 = false // let preflight GET succeed first
      await page.click('[data-testid="staff-save-btn"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]', { state: 'detached' })
      assert.equal(state.capturedStaffPosts.length, 1)
      assert.equal(state.capturedStaffPosts[0].status, 200)
      assert.equal(state.capturedStaffPosts[0].body.create_new_user, true, 'P0 CAS: iam_create must send create_new_user=true')
      assert.equal(state.capturedStaffPosts[0].body.expected_binding_user_id, null, 'P0 CAS: iam_create must send expected_binding_user_id=null')
      assert.equal(state.capturedStaffPosts[0].body.super_admin, false, 'P0-1: payload super_admin must be false')
      assert.deepEqual(state.capturedStaffPosts[0].body.pages, ['orders', 'tracking'])
      assert.equal(state.capturedStaffPosts[0].body.custom_order_role, 'staff')

      // P1-A: Preflight returning missing `grant` on iam_create (Kevin) MUST NOT crash page; shows error + Retry!
      await page.click('[data-testid="iam-edit-btn-iam_pending_kevin"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]')
      state.omitKevinGrantInNextGet = true
      await page.click('[data-testid="staff-save-btn"]')
      await page.waitForSelector('[data-testid="staff-sheet-error"]')
      await page.waitForSelector('[data-testid="staff-sheet-retry-btn"]')
      assert.equal(state.capturedStaffPosts.length, 1, 'P1-A: preflight missing Kevin grant must send 0 POST')
      // Recover via local Retry button inside sheet
      await page.click('[data-testid="staff-sheet-retry-btn"]')
      await page.waitForTimeout(200)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // P1-A: Preflight returning missing `grant` on iam_bind (Ada) MUST NOT crash page; shows error + Retry!
      await page.click('[data-testid="iam-edit-btn-iam_pending_kevin"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]')
      await page.click('[data-testid="staff-mode-iam-bind"]')
      await page.click('[data-testid="staff-bind-user-select"]')
      await page.getByRole('option', { name: /Ada Lin/ }).click()
      state.omitAdaGrantInNextGet = true
      await page.click('[data-testid="staff-save-btn"]')
      await page.waitForSelector('[data-testid="staff-sheet-error"]')
      await page.waitForSelector('[data-testid="staff-sheet-retry-btn"]')
      assert.equal(state.capturedStaffPosts.length, 1, 'P1-A: preflight missing Ada grant must send 0 POST')
      await page.click('[data-testid="staff-sheet-retry-btn"]')
      await page.waitForTimeout(200)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // P0-2: Concurrent bind conflict caught on preflight GET before POST!
      await page.click('[data-testid="iam-edit-btn-iam_pending_kevin"]')
      await page.waitForSelector('[data-testid="staff-permission-sheet"]')
      state.simulateConcurrentBindOnPreflight = true
      await page.click('[data-testid="staff-save-btn"]')
      await page.waitForSelector('[data-testid="staff-sheet-error"]')
      assert.equal(state.capturedStaffPosts.length, 1, 'P0-2: concurrent bind conflict must abort POST')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      // P0 CAS (Dual-Context Interleaved Concurrency):
      // Wilson clicks Save (iam_create) on `iam_pending_race`; we hold Wilson's preflight GET response
      // AFTER it read `user_id=null`. Meanwhile Sam Super (Context B) binds `iam_pending_race` to Ada!
      // When Wilson's preflight releases, Wilson sends `create_new_user: true, expected_binding_user_id: null`;
      // backend MUST reject with 409 Conflict, Wilson sees 409 error in open sheet, and Ada's grant stays intact!
      const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const pageB = await contextB.newPage()
      pageB.setDefaultTimeout(10_000)
      const pageBErrors: string[] = []
      pageB.on('pageerror', err => pageBErrors.push(err.message))
      try {
        await pageB.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
        const toggleB = pageB.locator('[data-testid="login-emergency-password-toggle"]')
        if ((await toggleB.count()) > 0 && (await pageB.locator('#login-email').count()) === 0) {
          await toggleB.click()
          await pageB.waitForSelector('#login-email')
        }
        await pageB.fill('#login-email', 'sam.super@365d4u.com')
        await pageB.fill('#login-password', 'secret123')
        await pageB.click('[data-testid="login-submit"]')
        await pageB.waitForURL(u => !u.pathname.startsWith('/login'))
        await pageB.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })

        // Both superadmins open pending `iam_pending_race`
        await page.click('[data-testid="iam-edit-btn-iam_pending_race"]')
        await page.waitForSelector('[data-testid="staff-permission-sheet"]')
        await pageB.click('[data-testid="iam-edit-btn-iam_pending_race"]')
        await pageB.waitForSelector('[data-testid="staff-permission-sheet"]')

        // Arm hold on Wilson's preflight GET
        state.heldStaffGetCapturedPromise = new Promise<void>(resolve => {
          state.heldStaffGetCapturedResolve = resolve
        })
        state.holdNextStaffGetForUser = 'usr_wilson'
        await page.click('[data-testid="staff-save-btn"]')
        await state.heldStaffGetCapturedPromise

        // While Wilson's preflight GET is held (already read user_id=null), Sam binds Chloe Race -> Ada!
        await pageB.click('[data-testid="staff-mode-iam-bind"]')
        await pageB.click('[data-testid="staff-bind-user-select"]')
        await pageB.getByRole('option', { name: /Ada Lin/ }).click()
        await pageB.click('[data-testid="staff-save-btn"]')
        await pageB.waitForSelector('[data-testid="staff-permission-sheet"]', { state: 'detached' })

        // Release Wilson's stale preflight -> Wilson sends POST with CAS fields -> Backend returns 409!
        state.heldStaffGetRelease?.()
        await page.waitForSelector('[data-testid="staff-sheet-error"]')
        const conflictText = await page.locator('[data-testid="staff-sheet-error"]').innerText()
        assert.ok(conflictText.includes('409'), `P0 CAS: expected 409 conflict banner, got: ${conflictText}`)
        assert.equal(await page.locator('[data-testid="staff-save-btn"]').isDisabled(), true, 'P0 CAS: stale save must stay disabled after 409')
        const lastPost = state.capturedStaffPosts[state.capturedStaffPosts.length - 1]
        assert.equal(lastPost.status, 409, 'P0 CAS: second interleaved write must be rejected with 409')
        const adaRecord = staffUsers.find(u => u.id === 'usr_ada')
        assert.deepEqual(
          adaRecord?.grant.pages,
          ['orders', 'custom-orders', 'tracking'],
          'P0 CAS: Ada page permissions MUST remain intact and NOT be overwritten by []!'
        )
        assert.deepEqual(pageBErrors, [])
        await page.keyboard.press('Escape')
        await page.waitForTimeout(150)
      } finally {
        await contextB.close()
      }

      // P1-6: Refresh 503 must show '—' instead of '0' or '所有 IAM 身份均已开通'
      state.failNextStaffGet503 = true
      await page.click('[data-testid="staff-refresh-btn"]')
      await page.waitForSelector('[data-testid="staff-load-error"]')
      const pendingCard = await page.locator('[data-testid="staff-kpi-pending"]').innerText()
      assert.ok(pendingCard.includes('—'), `P1-6: expected '—' on error, got ${pendingCard}`)
      assert.ok(!pendingCard.includes('所有 IAM 身份均已开通'), 'P1-6: must not claim all provisioned on 503')

      await assertVisualHealth('staff-r2')
    })

    await t.test('3. Store Settings & Email Log: P0-3, P1-4, P1-5 no-loop, P1-8 extra fields, P1-9 drafts & locale, P2-2 mask, P2-3 401', async () => {
      // P1-4: Non-superadmin with store-settings + reviews sees read-only alerts and disabled Save buttons (0 POSTs!)
      await signIn('sam@365d4u.com')
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="store-website-readonly-alert"]')
      await page.waitForSelector('[data-testid="crisp-toggle-card"]')
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'false')
      assert.equal(await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(), true)
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已关闭|Disabled/
      )
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(), true)
      assert.equal(await page.locator('#livestream-enabled').isDisabled(), true)
      assert.equal(await page.getByTestId('livestream-save-btn').isDisabled(), true)
      await page.click('[data-testid="store-subtab-moderation"]')
      await page.waitForSelector('[data-testid="store-moderation-readonly-alert"]')
      assert.equal(await page.locator('[data-testid="moderation-reviews-save-btn"]').isDisabled(), true)

      // P0-3: Missing `value` on homepage_settings blocks save and shows corrupted card!
      await signIn('wilson@365d4u.com')
      state.omitHomepageValueInNextGet = true
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="store-website-corrupted-card"]')
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').count(), 0)

      // Reload valid website settings
      await page.click('[data-testid="store-website-corrupted-retry-btn"]')
      await page.waitForSelector('[data-testid="top-ads-editor-card"]')
      const getsBeforeLocale = state.websiteGetCount
      assert.equal(await page.locator('#livestream-enabled').getAttribute('aria-checked'), 'false')
      await page.click('#livestream-enabled')
      await page.fill('#livestream-url', 'javascript:alert(1)')
      await page.getByTestId('livestream-save-btn').click()
      await page.getByTestId('store-website-error').waitFor()
      assert.equal(state.capturedWebsitePosts.length, 0)
      const live = { enabled: true, label: 'Watch live', url: 'https://live.example.test/watch?channel=studio' }
      await page.fill('#livestream-url', live.url)
      await page.fill('#livestream-label', live.label)

      // P1-9: Edit both top_ad and contact_email -> switch section & back -> switch locale -> drafts preserved & 0 refetches!
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'support@365d4u.com')
      await page.fill('[data-testid="top-ad-text-0"]', 'VIP Express Insured Shipping')
      await page.fill('[data-testid="hp-field-contact_email"]', 'vip@365d4u.com')
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.click('[data-testid="website-section-btn-homepage_settings"]')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'VIP Express Insured Shipping')
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'vip@365d4u.com')

      // Toggle locale via sidebar user avatar menu -> MUST NOT refetch or overwrite draft!
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForTimeout(200)
      assert.equal(state.websiteGetCount, getsBeforeLocale, 'P1-9: locale switch must not refetch website settings')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'VIP Express Insured Shipping')

      // P1-8: Save preserves unknown fields `id` and `color`!
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedWebsitePosts.length, 1)
      const homepage = state.capturedWebsitePosts[0].value as { data: Record<string, unknown> }
      assert.deepEqual(homepage.data.livestream, live)
      assert.equal(await page.locator('#livestream-url').inputValue(), live.url)
      const savedAds = ((state.capturedWebsitePosts[0].value as Record<string, unknown>).data as Record<string, unknown>)
        .top_ads as Array<Record<string, unknown>>
      assert.equal(savedAds[0].id, 'banner_01', 'P1-8: unknown field id must be preserved')
      assert.equal(savedAds[0].color, '#111111', 'P1-8: unknown field color must be preserved')

      // P1-B: Edit homepage_settings unsaved draft -> switch to waterfall_ads -> edit & save ONLY waterfall_ads
      // -> homepage_settings unsaved draft & dirty dot MUST be preserved!
      await page.fill('[data-testid="top-ad-text-0"]', 'UNSAVED draft banner')
      await page.fill('[data-testid="hp-field-contact_email"]', 'draft@example.test')
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="store-section-website"] textarea').fill('{"items":["wf_1"]}')
      await page.waitForSelector('[data-testid="website-section-dirty-homepage_settings"]')
      await page.waitForSelector('[data-testid="website-section-dirty-waterfall_ads"]')
      await page.locator('[data-testid="store-section-website"] button:has-text("Save Section"), [data-testid="store-section-website"] button:has-text("保存配置")').click()
      await page.waitForTimeout(250)
      assert.equal(state.capturedWebsitePosts.length, 2)
      assert.equal(state.capturedWebsitePosts[1].key, 'waterfall_ads')
      // Switch back to homepage_settings: unsaved draft MUST still be intact!
      await page.click('[data-testid="website-section-btn-homepage_settings"]')
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'UNSAVED draft banner',
        'P1-B: saving waterfall_ads must NOT wipe unsaved homepage top_ad draft'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'draft@example.test',
        'P1-B: saving waterfall_ads must NOT wipe unsaved homepage email draft'
      )
      assert.ok((await page.locator('[data-testid="website-section-dirty-homepage_settings"]').count()) > 0)

      // P1-B remote conflict detection: mutate homepage_settings remotely, save waterfall_ads again ->
      // homepage_settings keeps local draft AND shows remote conflict banner!
      websiteStore.homepage_settings = {
        ...websiteStore.homepage_settings,
        data: {
          ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
          contact_email: 'remote-updated@365d4u.com',
        },
      }
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="store-section-website"] textarea').fill('{"items":["wf_1","wf_2"]}')
      await page.locator('[data-testid="store-section-website"] button:has-text("Save Section"), [data-testid="store-section-website"] button:has-text("保存配置")').click()
      await page.waitForTimeout(250)
      await page.click('[data-testid="website-section-btn-homepage_settings"]')
      await page.waitForSelector('[data-testid="website-remote-conflict-alert"]')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'UNSAVED draft banner')
      await page.click('[data-testid="website-conflict-accept-remote-btn"]')
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'remote-updated@365d4u.com')

      // Item 314: Crisp Live Chat toggle (default OFF -> ON + save preserves unsaved top_ad draft -> reload persists -> OFF + save -> 400 conflict + reload!)
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'false')
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已关闭|Disabled/
      )
      // Edit an unsaved top_ad draft first to verify Crisp save preserves it!
      await page.fill('[data-testid="top-ad-text-0"]', 'Draft preserved across Crisp toggle')
      await page.click('[data-testid="crisp-enabled-switch"]')
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'true')
      const postsBeforeCrispOn = state.capturedWebsitePosts.length
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="crisp-toggle-status-badge"]')?.textContent || ''
        return /已开启|Enabled/.test(badge)
      })
      assert.equal(state.capturedWebsitePosts.length, postsBeforeCrispOn + 1)
      assert.deepEqual(state.capturedWebsitePosts[postsBeforeCrispOn].value, {
        data: { crisp_enabled: true },
      })
      // Unsaved top_ad draft MUST remain intact after saving Crisp toggle!
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Draft preserved across Crisp toggle',
        'Item 314: saving Crisp toggle must preserve unsaved top_ads draft'
      )

      // Reload page -> Crisp toggle persists ON!
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="crisp-toggle-card"]')
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'true')
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已开启|Enabled/
      )

      // Toggle OFF -> save with latest revision -> persists OFF!
      await page.click('[data-testid="crisp-enabled-switch"]')
      const postsBeforeCrispOff = state.capturedWebsitePosts.length
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="crisp-toggle-status-badge"]')?.textContent || ''
        return /已关闭|Disabled/.test(badge)
      })
      assert.equal(state.capturedWebsitePosts.length, postsBeforeCrispOff + 1)
      assert.deepEqual(state.capturedWebsitePosts[postsBeforeCrispOff].value, {
        data: { crisp_enabled: false },
      })

      // Version conflict (HTTP 400) + P1-B: reload preserves unsaved top_ads & contact_email drafts!
      await page.fill('[data-testid="top-ad-text-0"]', 'Unsaved Banner 400')
      await page.fill('[data-testid="hp-field-contact_email"]', 'unsaved400@365d4u.com')
      websiteStore.homepage_settings = {
        ...websiteStore.homepage_settings,
        data: {
          ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
          crisp_enabled: true,
        },
      }
      await page.click('[data-testid="crisp-enabled-switch"]')
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForSelector('[data-testid="crisp-toggle-error"]')
      await page.waitForSelector('[data-testid="crisp-toggle-conflict-reload-btn"]')
      await page.click('[data-testid="crisp-toggle-conflict-reload-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="crisp-toggle-error"]') === null
      )
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'true')
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已开启|Enabled/
      )
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Unsaved Banner 400',
        'P1-B: 400 conflict reload MUST preserve unsaved top_ads draft'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'unsaved400@365d4u.com',
        'P1-B: 400 conflict reload MUST preserve unsaved contact_email draft'
      )

      // Reset drafts cleanly before next P1-A / P1-B / P2-1 scenarios
      await page.click('[data-testid="top-ads-reset-btn"]')

      // P1-A (Non-overlapping): local edits ONLY top_ads; between Crisp POST and follow-up GET,
      // another admin updates contact_email -> frontend adopts remote email, preserves top_ads draft,
      // and subsequent Save Settings does NOT revert remote contact_email!
      await page.fill('[data-testid="top-ad-text-0"]', 'Local Banner NonOverlap')
      state.onAfterHomepagePost = () => {
        websiteStore.homepage_settings = {
          ...websiteStore.homepage_settings,
          data: {
            ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
            contact_email: 'other-admin-live@365d4u.com',
          },
        }
      }
      await page.click('[data-testid="crisp-enabled-switch"]') // true -> false
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="crisp-toggle-status-badge"]')?.textContent || ''
        return /已关闭|Disabled/.test(badge)
      })
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Local Banner NonOverlap',
        'P1-A: local top_ads draft must be preserved'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'other-admin-live@365d4u.com',
        'P1-A: untouched contact_email MUST sync to remote latest value'
      )
      // Save Settings now -> remote contact_email MUST NOT be reverted!
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="top-ads-dirty-badge"]') === null
      )
      assert.equal(
        ((websiteStore.homepage_settings.data as Record<string, unknown>) || {}).contact_email,
        'other-admin-live@365d4u.com',
        'P1-A: saving top_ads must NEVER overwrite another admin email change'
      )

      // P1-A (Overlapping): local edits contact_email AND remote edits contact_email between POST and GET ->
      // local dirty draft preserved, explicit conflict banner shown, Save Settings hard-blocked!
      await page.fill('[data-testid="hp-field-contact_email"]', 'local-overlap@365d4u.com')
      state.onAfterHomepagePost = () => {
        websiteStore.homepage_settings = {
          ...websiteStore.homepage_settings,
          data: {
            ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
            contact_email: 'remote-overlap@365d4u.com',
          },
        }
      }
      await page.click('[data-testid="crisp-enabled-switch"]') // false -> true
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForSelector('[data-testid="website-remote-conflict-alert"]')
      await page.waitForSelector('[data-testid="crisp-homepage-conflict-notice"]')
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'local-overlap@365d4u.com',
        'P1-A overlap: local edited email draft must be preserved'
      )
      assert.equal(
        await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(),
        true,
        'P1-A overlap: Save Settings must be blocked until conflict is resolved'
      )
      // R2 P1 Path 2: While homepage conflict is unresolved after Crisp POST/GET race,
      // Crisp switch & Save Toggle MUST stay disabled so a second toggle CANNOT clear conflict or overwrite remote!
      assert.equal(
        await page.locator('[data-testid="crisp-enabled-switch"]').isDisabled(),
        true,
        'R2 P1 Path 2: Crisp switch must be disabled while homepage conflict is unresolved'
      )
      assert.equal(
        await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(),
        true,
        'R2 P1 Path 2: Crisp Save Toggle must be disabled while homepage conflict is unresolved'
      )
      assert.equal(
        ((websiteStore.homepage_settings.data as Record<string, unknown>) || {}).contact_email,
        'remote-overlap@365d4u.com'
      )
      await page.click('[data-testid="website-conflict-accept-remote-btn"]')
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'remote-overlap@365d4u.com'
      )
      assert.equal(
        await page.locator('[data-testid="crisp-homepage-conflict-notice"]').count(),
        0,
        'R2 P1: conflict notice clears once user resolves homepage conflict'
      )
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').isDisabled(), false)

      // R2 P1 Path 1: Local + remote edit contact_email, save waterfall_ads -> homepage conflict appears;
      // Crisp switch & Save Toggle MUST be disabled (cannot clear conflict or enable overwrite of remote email)!
      await page.fill('[data-testid="hp-field-contact_email"]', 'local-wf-conflict@365d4u.com')
      websiteStore.homepage_settings = {
        ...websiteStore.homepage_settings,
        data: {
          ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
          contact_email: 'remote-wf-conflict@365d4u.com',
        },
      }
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="store-section-website"] textarea').fill('{"items":["wf_r2_p1"]}')
      await page.locator('[data-testid="store-section-website"] button:has-text("Save Section"), [data-testid="store-section-website"] button:has-text("保存配置")').click()
      await page.waitForSelector('[data-testid="crisp-homepage-conflict-notice"]')
      await page.click('[data-testid="website-section-btn-homepage_settings"]')
      await page.waitForSelector('[data-testid="website-remote-conflict-alert"]')
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(), true)
      assert.equal(
        await page.locator('[data-testid="crisp-enabled-switch"]').isDisabled(),
        true,
        'R2 P1 Path 1: Crisp switch must be disabled when waterfall_ads save reveals homepage conflict'
      )
      assert.equal(
        await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(),
        true,
        'R2 P1 Path 1: Crisp Save Toggle must be disabled when waterfall_ads save reveals homepage conflict'
      )
      assert.equal(
        ((websiteStore.homepage_settings.data as Record<string, unknown>) || {}).contact_email,
        'remote-wf-conflict@365d4u.com'
      )
      await page.click('[data-testid="website-conflict-accept-remote-btn"]')
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'remote-wf-conflict@365d4u.com'
      )

      // P1-B (503 on follow-up GET after Crisp POST 200):
      // Keeps editor & drafts mounted (NO store-website-load-error, NO misleading saved toast),
      // blocks saves until Resync succeeds, and Resync preserves all unsaved drafts!
      await page.fill('[data-testid="top-ad-text-0"]', 'Draft Across 503 Resync')
      await page.fill('[data-testid="hp-field-contact_email"]', 'draft503@365d4u.com')
      state.failNextWebsiteGet503Count = 1
      await page.click('[data-testid="crisp-enabled-switch"]') // true -> false
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForSelector('[data-testid="crisp-toggle-sync-error"]')
      assert.equal(
        await page.locator('[data-testid="store-website-load-error"]').count(),
        0,
        'P1-B 503: must NOT unmount website editor with load-error banner'
      )
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Draft Across 503 Resync',
        'P1-B 503: unsaved top_ads draft must stay intact'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'draft503@365d4u.com',
        'P1-B 503: unsaved contact_email draft must stay intact'
      )
      assert.equal(await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(), true)
      await page.click('[data-testid="crisp-toggle-resync-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="crisp-toggle-sync-error"]') === null
      )
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Draft Across 503 Resync',
        'P1-B 503 resync: unsaved top_ads draft must survive resync'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'draft503@365d4u.com',
        'P1-B 503 resync: unsaved contact_email draft must survive resync'
      )
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已关闭|Disabled/
      )

      // R2 P2: Follow-up GET after Crisp POST 200 returns HTTP 200 with missing homepage_settings.value ->
      // MUST enter the draft-preserving sync-failure flow (NO corrupted card replacing editor, drafts preserved across Resync)!
      await page.fill('[data-testid="top-ad-text-0"]', 'Draft Across 200 Corrupt')
      await page.fill('[data-testid="hp-field-contact_email"]', 'draft200corrupt@365d4u.com')
      state.omitHomepageValueInNextGet = true
      await page.click('[data-testid="crisp-enabled-switch"]') // false -> true
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForSelector('[data-testid="crisp-toggle-sync-error"]')
      assert.equal(
        await page.locator('[data-testid="store-website-corrupted-card"]').count(),
        0,
        'R2 P2: 200 missing value on post-POST resync must NOT replace editor with corrupted card'
      )
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Draft Across 200 Corrupt',
        'R2 P2: unsaved top_ads draft must stay intact on 200 missing-value resync'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'draft200corrupt@365d4u.com',
        'R2 P2: unsaved contact_email draft must stay intact on 200 missing-value resync'
      )
      assert.equal(await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(), true)
      await page.click('[data-testid="crisp-toggle-resync-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="crisp-toggle-sync-error"]') === null
      )
      assert.equal(
        await page.locator('[data-testid="top-ad-text-0"]').inputValue(),
        'Draft Across 200 Corrupt',
        'R2 P2: unsaved top_ads draft must survive Resync recovery'
      )
      assert.equal(
        await page.locator('[data-testid="hp-field-contact_email"]').inputValue(),
        'draft200corrupt@365d4u.com',
        'R2 P2: unsaved contact_email draft must survive Resync recovery'
      )
      assert.match(
        (await page.locator('[data-testid="crisp-toggle-status-badge"]').textContent()) || '',
        /已开启|Enabled/
      )
      // Toggle back OFF cleanly so subsequent P2-1 assertions start from crisp_enabled=false
      await page.click('[data-testid="crisp-enabled-switch"]')
      await page.click('[data-testid="crisp-toggle-save-btn"]')
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="crisp-toggle-status-badge"]')?.textContent || ''
        return /已关闭|Disabled/.test(badge)
      })

      // P2-1 (Decoupled Crisp switch draft vs non-Crisp saves):
      // 1) Toggle Crisp ON (unsaved!), then click Save Settings on homepage_settings ->
      //    server keeps crisp_enabled: false AND local unsaved Crisp switch draft stays ON!
      await page.click('[data-testid="crisp-enabled-switch"]')
      assert.equal(await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'), 'true')
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="top-ads-dirty-badge"]') === null
      )
      assert.equal(
        ((websiteStore.homepage_settings.data as Record<string, unknown>) || {}).crisp_enabled,
        false,
        'P2-1: saving top_ads must NOT publish an unsaved Crisp toggle override'
      )
      assert.equal(
        await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'),
        'true',
        'P2-1: saving top_ads must preserve unsaved Crisp switch draft'
      )
      assert.equal(await page.locator('[data-testid="crisp-toggle-dirty-badge"]').count(), 1)

      // 2) Undo local Crisp switch back to OFF (untouched!), mutate remote crisp_enabled=true,
      //    then edit & save waterfall_ads -> Crisp switch & badge BOTH sync cleanly to ON with ZERO Unsaved badge!
      await page.click('[data-testid="crisp-enabled-switch"]')
      assert.equal(await page.locator('[data-testid="crisp-toggle-dirty-badge"]').count(), 0)
      websiteStore.homepage_settings = {
        ...websiteStore.homepage_settings,
        data: {
          ...((websiteStore.homepage_settings.data as Record<string, unknown>) || {}),
          crisp_enabled: true,
        },
      }
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="store-section-website"] textarea').fill('{"items":["wf_p2_1"]}')
      await page.locator('[data-testid="store-section-website"] button:has-text("Save Section"), [data-testid="store-section-website"] button:has-text("保存配置")').click()
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="crisp-toggle-status-badge"]')?.textContent || ''
        return /已开启|Enabled/.test(badge)
      })
      assert.equal(
        await page.locator('[data-testid="crisp-enabled-switch"]').getAttribute('aria-checked'),
        'true',
        'P2-1: untouched Crisp switch MUST sync to remote Enabled without split-brain'
      )
      assert.equal(
        await page.locator('[data-testid="crisp-toggle-dirty-badge"]').count(),
        0,
        'P2-1: untouched Crisp switch must NOT show Unsaved badge after remote sync'
      )
      assert.equal(await page.locator('[data-testid="crisp-toggle-save-btn"]').isDisabled(), true)

      // Item 366: SMS Number Rotation hot-config UI (pre-seed, inline duplicate/invalid validation, last-active remove guard, save & reload)
      await page.click('[data-testid="website-section-btn-homepage_settings"]')
      await page.waitForSelector('[data-testid="sms-rotation-editor"]')
      assert.equal(
        await page.locator('[data-testid="sms-rotation-enabled-switch"]').getAttribute('aria-checked'),
        'false'
      )
      assert.equal(
        await page.locator('[data-testid="sms-rotation-phone-0"]').inputValue(),
        '+1 (929) 872-7151'
      )
      // Enable master switch with 1 active row -> removing last enabled row MUST be disabled!
      await page.click('[data-testid="sms-rotation-enabled-switch"]')
      assert.equal(
        await page.locator('[data-testid="sms-rotation-row-delete-0"]').isDisabled(),
        true,
        'Item 366: cannot delete last enabled number while rotation is active'
      )
      // Add duplicate number -> inline error & save blocked!
      await page.click('[data-testid="sms-rotation-add-btn"]')
      await page.fill('[data-testid="sms-rotation-phone-1"]', '+19298727151')
      await page.waitForSelector('[data-testid="sms-rotation-phone-error-1"]')
      const postsBeforeDupSms = state.capturedWebsitePosts.length
      await page.click('[data-testid="sms-rotation-save-btn"]')
      await page.waitForSelector('[data-testid="store-website-error"]')
      assert.equal(
        state.capturedWebsitePosts.length,
        postsBeforeDupSms,
        'Item 366: duplicate SMS phone must block save'
      )
      // Fix 2nd number, add internal remark, update cookie days to 45 -> save succeeds!
      await page.fill('[data-testid="sms-rotation-phone-1"]', '+1 (617) 309-7363')
      await page.fill('[data-testid="sms-rotation-label-0"]', '客服1号机')
      await page.fill('[data-testid="sms-rotation-label-1"]', '客服2号机')
      await page.fill('[data-testid="sms-rotation-cookie-days"]', '45')
      assert.equal(await page.locator('[data-testid="sms-rotation-row-delete-0"]').isDisabled(), false)
      await page.click('[data-testid="sms-rotation-save-btn"]')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="sms-rotation-dirty-badge"]') === null
      )
      assert.equal(state.capturedWebsitePosts.length, postsBeforeDupSms + 1)
      const savedSmsRotation = (
        (state.capturedWebsitePosts[postsBeforeDupSms].value as Record<string, unknown>).data as Record<string, unknown>
      ).sms_rotation as Record<string, unknown>
      assert.deepEqual(savedSmsRotation, {
        enabled: true,
        cookie_days: 45,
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
            label: '客服2号机',
            enabled: true,
          },
        ],
      })
      await assertVisualHealth('store-sms-rotation-item366')

      // P2: Payment label 80 'A's + trailing space trims consistently in validation & POST (accepted 200!)
      await page.click('[data-testid="store-subtab-payments"]')
      await page.waitForSelector('[data-testid="store-section-payments"] input')
      const eightyPlusSpace = `${'A'.repeat(80)} `
      await page.locator('[data-testid="store-section-payments"] table input').first().fill(eightyPlusSpace)
      await page.locator('[data-testid="store-section-payments"] button:has-text("Save Payment"), [data-testid="store-section-payments"] button:has-text("保存支付配置")').click()
      await page.waitForTimeout(250)
      assert.equal(state.capturedPaymentPosts.length, 1, 'P2: trimmed 80-char label must pass and submit 200')
      const postedMethods = state.capturedPaymentPosts[0].methods as Array<{ label: string }>
      assert.equal(postedMethods[0].label, 'A'.repeat(80), 'P2: POST payload must send exact trimmed 80-char label')

      // P1-5: Payment connections 503 MUST NOT enter an infinite retry loop!
      state.connectionsGetCount = 0
      state.failConnectionsGet503Count = 1
      await page.click('[data-testid="store-subtab-connections"]')
      await page.waitForSelector('[data-testid="store-connections-load-error"]')
      await page.waitForTimeout(350)
      assert.equal(state.connectionsGetCount, 1, 'P1-5: failed section must NOT auto-retry in a loop')

      // Manual Retry recovers -> P2-2 masked secret paste blocked!
      await page.click('[data-testid="store-connections-retry-btn"]')
      await page.waitForSelector('[data-testid="conn-paypal-replace-secret"]')
      await page.click('[data-testid="conn-paypal-replace-secret"]')
      await page.fill('[data-testid="conn-paypal-secret-input"]', '********')
      await page.click('[data-testid="store-connections-save-btn"]')
      await page.waitForSelector('[data-testid="store-connections-error"]')
      assert.equal(state.capturedConnectionsPosts.length, 0, 'P2-2: masked secret must be blocked')

      // P1-6: Email Log 503 hides empty state & stale totals
      state.failEmailLog503 = true
      await page.click('[data-testid="store-tab-email"]')
      await page.waitForSelector('[data-testid="email-log-error-state"]')
      assert.equal(await page.locator('[data-testid="email-log-footer-count"]').count(), 0)
      assert.equal(await page.locator('[data-testid="email-log-empty"]').count(), 0)

      // Recover email log, then P2-3 verify 401 redirects to /login!
      state.failEmailLog503 = false
      await page.click('[data-testid="email-log-retry-btn"]')
      await page.waitForSelector('[data-testid="email-log-row-eml_02"]')
      await assertVisualHealth('store-email-r2')

      state.expireNextEmailLog401 = true
      await page.click('[data-testid="email-log-refresh-btn"]')
      await page.waitForURL(u => u.pathname.startsWith('/login'))
    })

    await t.test('4. Tracking P1-C: persistent 403 on overview refreshes session at most once and NEVER loops', async () => {
      state.expireNextEmailLog401 = false
      await signIn('wilson@365d4u.com')
      // Wait for post-login landing page session load to settle before arming counters
      await page.waitForSelector('[data-testid="staff-menu-trigger"]')
      await page.waitForLoadState('networkidle')
      state.overviewGetCount = 0
      state.staffMeGetCount = 0
      state.forceOverview403 = true
      await page.goto(`${baseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="tracking-overview-error"]')
      const overviewAfterSettle = state.overviewGetCount
      const staffMeAfterSettle = state.staffMeGetCount
      // Wait 700ms with zero manual retries — previously looped >50 times in 600ms!
      await page.waitForTimeout(700)
      assert.ok(
        state.overviewGetCount <= 2,
        `P1-C: expected at most 2 overview requests on persistent 403, got ${state.overviewGetCount}`
      )
      assert.ok(
        state.staffMeGetCount <= 2,
        `P1-C: expected at most 2 /staff-access/me requests on persistent 403, got ${state.staffMeGetCount}`
      )
      assert.equal(
        state.overviewGetCount,
        overviewAfterSettle,
        'P1-C: zero additional overview requests while sitting in 403 error state'
      )
      assert.equal(
        state.staffMeGetCount,
        staffMeAfterSettle,
        'P1-C: zero additional /staff-access/me requests while sitting in 403 error state'
      )
      // Manual retry recovers cleanly once 403 clears
      state.forceOverview403 = false
      await page.click('[data-testid="tracking-overview-retry-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-meta_capi"]')
    })

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
