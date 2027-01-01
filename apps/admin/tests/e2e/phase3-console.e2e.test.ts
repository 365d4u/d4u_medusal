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
import {
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  STAFF_PERMISSION_CODES,
  validateContactChannelsSettings,
  type ContactChannelsPrivateSettings,
} from '@d4u/contracts'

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
      role: 'superadmin' | 'staff_readonly' | 'store_readonly' | 'email_only' | 'contact_editor' | 'finance_only'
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
    tok_contact_editor: {
      role: 'contact_editor',
      userId: 'usr_chloe',
      email: 'chloe@365d4u.com',
      name: 'Chloe',
    },
    tok_finance_only: {
      role: 'finance_only',
      userId: 'usr_frank',
      email: 'frank@365d4u.com',
      name: 'Frank',
    },
  }

  const state = {
    // Tracking fault injection hooks
    failNextOverview503: true,
    forceOverview403: false,
    corruptNextOverviewMissingMode: false,
    delayNextOverviewMs: 0,
    trackingMode: 'production' as 'dry_run' | 'test' | 'production',
    trackingOverviewVariant: 'full_active' as
      | 'full_active'
      | 'ga4_unconfigured'
      | 'ga4_dry_run'
      | 'ga4_test'
      | 'legacy_no_cards',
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
    // Contact channels hooks & captures
    contactAdoptionWarning: null as string | null,
    contactChannelsGetCount: 0,
    capturedContactChannelPosts: [] as Array<{ status: number; body: Record<string, unknown> }>,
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
    { id: 'contact-channels-edit', label: 'Edit contact channels' },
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
        adapter: 'zernio',
        mode: 'production',
        status: 'failed',
        http_status: 502,
        request_summary_json: { eventName: 'Purchase', value: 380 },
        response_summary_json: { error: 'Bad Gateway' },
        error_message: 'Zernio Meta CAPI HTTP 502: Upstream gateway timeout',
        duration_ms: 1420,
        created_at: '2026-12-16T08:01:00.000Z',
      },
      {
        id: 'tdel_26_ga4',
        outbox_event_id: 'tev_26_failed',
        event_id: 'cst_pay_co_26_failed',
        adapter: 'ga4_mp',
        mode: 'test',
        status: 'sent',
        http_status: 200,
        request_summary_json: {
          method: 'POST',
          path: '/debug/mp/collect',
          body: { client_id: '[redacted]', events: [{ name: 'purchase', params: { value: 380 } }] },
        },
        response_summary_json: { validationMessages: 0 },
        error_message: null,
        duration_ms: 215,
        created_at: '2026-12-16T08:01:01.000Z',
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
      { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
      { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
      { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Pay with Klarna', enabled: true },
      { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
    ],
    ocean: { enabled: false, threshold: 1000, currency: 'usd' },
  }
  const paymentAvailability = {
    pp_paypal_paypal: { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' },
    pp_oceanpayment_oceanpayment: { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' },
    'pp_oceanpayment-applepay_oceanpayment': { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' },
    'pp_oceanpayment-klarna_oceanpayment': { gateway_ready: false, status: 'env_disabled', reason_zh: '需开启环境变量与分期终端', reason_en: 'Enable env flag & installment terminal' },
    'pp_oceanpayment-afterpay_oceanpayment': { gateway_ready: false, status: 'env_disabled', reason_zh: '需开启环境变量与分期终端', reason_en: 'Enable env flag & installment terminal' },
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

  let contactChannelsState: {
    value: ContactChannelsPrivateSettings
    source: 'inherited_homepage' | 'contact_channels'
    updated_at: string | null
    versionSeq: number
  } = (() => {
    const initial = structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS)
    initial.sms.pool = {
      enabled: true,
      cookie_days: 30,
      numbers: [
        {
          id: 'sms_1',
          phone: '+19298727151',
          display: 'VIP Line +1 929-872-7151',
          label: 'NYC Primary',
          enabled: true,
        },
        {
          id: 'sms_2',
          phone: '+16173097363',
          display: '+1 (617) 309-7363',
          label: 'Boston Desk',
          enabled: true,
        },
      ],
    }
    return {
      value: initial,
      source: 'inherited_homepage',
      updated_at: null,
      versionSeq: 1,
    }
  })()

  const contactChannelsVersion = () =>
    sha256Hex({
      source: contactChannelsState.source,
      seq: contactChannelsState.versionSeq,
      value: contactChannelsState.value,
    })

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
      if (email === 'chloe@365d4u.com') return sendJson(200, { token: 'tok_contact_editor' })
      if (email === 'frank@365d4u.com') return sendJson(200, { token: 'tok_finance_only' })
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
      if (actor.role === 'contact_editor') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['contact-channels-edit'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'staff',
          },
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_chloe', display_name: 'Chloe', email: actor.email, avatar_url: null },
          pages: staffPages,
        })
      }
      if (actor.role === 'finance_only') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['orders'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'finance',
          },
          auth_provider: 'feishu',
          iam_profile: { subject: 'iam_sub_frank', display_name: 'Frank', email: actor.email, avatar_url: null },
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
      if (state.trackingOverviewVariant === 'legacy_no_cards') {
        return sendJson(200, {
          mode: state.trackingMode,
          enabled_adapters: ['zernio'],
          test_code_configured: true,
          success_rate_24h: 0.968,
          counts: { pending: 0, sent: 25, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
          warnings: ['Production mode can send real conversions.'],
        })
      }
      const ga4Card =
        state.trackingOverviewVariant === 'ga4_unconfigured'
          ? {
              key: 'ga4_mp',
              status: 'unconfigured',
              mode: 'dry_run',
              enabled: false,
              implemented: true,
              supported_events: ['purchase'],
              missing_env: [
                'ANALYTICS_GA4_MEASUREMENT_ID',
                'ANALYTICS_GA4_API_SECRET',
                'ANALYTICS_GA4_MP_ENABLED',
              ],
            }
          : state.trackingOverviewVariant === 'ga4_dry_run'
            ? {
                key: 'ga4_mp',
                status: 'dry_run',
                mode: 'dry_run',
                enabled: true,
                implemented: true,
                supported_events: ['purchase'],
                missing_env: ['ANALYTICS_GA4_MEASUREMENT_ID', 'ANALYTICS_GA4_API_SECRET'],
              }
            : state.trackingOverviewVariant === 'ga4_test'
              ? {
                  key: 'ga4_mp',
                  status: 'test',
                  mode: 'test',
                  enabled: true,
                  implemented: true,
                  measurement_id: 'G-5XQ68B4WML',
                  supported_events: ['purchase'],
                  missing_env: [],
                }
              : {
                  key: 'ga4_mp',
                  status: 'active',
                  mode: 'production',
                  enabled: true,
                  implemented: true,
                  measurement_id: 'G-5XQ68B4WML',
                  supported_events: ['purchase'],
                  missing_env: [],
                }
      const enabledAdapters =
        state.trackingOverviewVariant === 'ga4_unconfigured' ? ['zernio'] : ['zernio', 'ga4_mp']
      return sendJson(200, {
        mode: state.trackingMode,
        enabled_adapters: enabledAdapters,
        test_code_configured: true,
        success_rate_24h: 0.968,
        counts: { pending: 0, sent: 25, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
        warnings: ['Production mode can send real conversions.'],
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
          },
          ga4Card,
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

    // ---- Staff Directory & RBAC Endpoints (Wave 1 + contact-channels-edit) ----
    if (pathname === '/admin/staff-access/directory' && method === 'GET') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      if (state.failNextStaffGet503) {
        state.failNextStaffGet503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Staff DB unavailable' })
      }
      return sendJson(200, {
        revision: 'rev_p3_staff_1',
        sync: {
          upstreamProvider: 'feishu',
          upstreamAppId: 'cli_p3_test',
          directoryFresh: true,
          departmentAccessEnabled: true,
          snapshotAt: '2026-12-20T09:00:00.000Z',
          lastSyncedAt: '2026-12-20T09:00:00.000Z',
          lastTrustedAt: '2026-12-20T09:00:00.000Z',
          nextSyncAt: '2026-12-20T10:00:00.000Z',
          manualSyncAfter: null,
          consecutiveFailures: 0,
          lastError: null,
          maxAgeSeconds: 86400,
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
            openId: 'ou_wilson',
            name: 'Wilson Chen',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: [],
          },
          {
            openId: 'ou_chloe',
            name: 'Chloe Contact',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: [],
          },
        ],
      })
    }

    if (pathname === '/admin/staff-access/roles' && method === 'GET') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      return sendJson(200, {
        revision: 'rev_p3_staff_1',
        roles: [
          {
            id: 'role_contact_ops',
            name: '联系渠道运营',
            description: '管理官网联系渠道与号码池',
            permissions: ['contact-channels-edit'],
            subjects: [{ type: 'person', id: 'ou_chloe' }],
          },
        ],
        permissionCodes: STAFF_PERMISSION_CODES,
      })
    }

    if (pathname === '/admin/staff-access/employees' && method === 'GET') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      return sendJson(200, {
        revision: 'rev_p3_staff_1',
        self: actor.userId,
        employees: [
          {
            openId: 'ou_wilson',
            name: 'Wilson Chen',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: [],
            roleIds: [],
            directGrant: { isSuperAdmin: true, permissions: [] },
            userId: 'usr_wilson',
            lastLoginAt: '2026-12-20T08:50:00.000Z',
            permissionVersion: 1,
            status: 'active',
            effective: {
              enabled: true,
              isSuperAdmin: true,
              permissions: [...STAFF_PERMISSION_CODES],
              sources: {
                'contact-channels-edit': [{ type: 'super_admin' }],
              },
            },
          },
          {
            openId: 'ou_chloe',
            name: 'Chloe Contact',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: [],
            roleIds: ['role_contact_ops'],
            directGrant: { isSuperAdmin: false, permissions: [] },
            userId: 'usr_chloe',
            lastLoginAt: '2026-12-20T08:40:00.000Z',
            permissionVersion: 1,
            status: 'active',
            effective: {
              enabled: true,
              isSuperAdmin: false,
              permissions: ['contact-channels-edit'],
              sources: {
                'contact-channels-edit': [{ type: 'person', roleId: 'role_contact_ops' }],
              },
            },
          },
        ],
      })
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

    // ---- Contact Channels Endpoints (Item 372 Frozen Wave 1 Contract) ----
    if (pathname === '/admin/store-management/contact-channels' && method === 'GET') {
      state.contactChannelsGetCount++
      if (
        actor.role !== 'superadmin' &&
        actor.role !== 'store_readonly' &&
        actor.role !== 'contact_editor'
      ) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Forbidden' })
      }
      return sendJson(200, {
        value: structuredClone(contactChannelsState.value),
        version: contactChannelsVersion(),
        source: contactChannelsState.source,
        updated_at: contactChannelsState.updated_at,
        adoption_warning: state.contactAdoptionWarning,
      })
    }

    if (pathname === '/admin/store-management/contact-channels' && method === 'POST') {
      if (actor.role !== 'superadmin' && actor.role !== 'contact_editor') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Forbidden' })
      }
      const body = await readJsonBody(req)
      const currentVer = contactChannelsVersion()
      if (typeof body.revision !== 'string' || !('value' in body) || Object.keys(body).length !== 2) {
        state.capturedContactChannelPosts.push({ status: 400, body })
        return sendJson(400, { message: 'Provide revision and value for contact settings.' })
      }
      if (body.revision !== currentVer) {
        state.capturedContactChannelPosts.push({ status: 409, body })
        return sendJson(409, {
          code: 'CONFIG_CHANGED',
          message: 'Contact settings changed. Reload before saving.',
          revision: currentVer,
        })
      }
      if (state.contactAdoptionWarning) {
        state.capturedContactChannelPosts.push({ status: 409, body })
        return sendJson(409, {
          code: 'ADOPTION_BLOCKED',
          message: state.contactAdoptionWarning,
          revision: currentVer,
        })
      }
      let normalized: ContactChannelsPrivateSettings
      try {
        normalized = validateContactChannelsSettings(body.value)
      } catch (err) {
        state.capturedContactChannelPosts.push({ status: 400, body })
        return sendJson(400, { message: err instanceof Error ? err.message : 'Invalid contact settings.' })
      }
      for (const poolKey of ['sms', 'whatsapp'] as const) {
        const oldNums = contactChannelsState.value[poolKey].pool.numbers
        for (const nextRow of normalized[poolKey].pool.numbers) {
          const prevRow = oldNums.find(n => n.id === nextRow.id)
          if (prevRow && prevRow.phone !== nextRow.phone) {
            state.capturedContactChannelPosts.push({ status: 400, body })
            return sendJson(400, { message: `Use a new ${poolKey} ID when changing a phone number.` })
          }
        }
      }
      contactChannelsState = {
        value: normalized,
        source: 'contact_channels',
        updated_at: new Date().toISOString(),
        versionSeq: contactChannelsState.versionSeq + 1,
      }
      state.capturedContactChannelPosts.push({ status: 200, body })
      return sendJson(200, {
        value: structuredClone(contactChannelsState.value),
        version: contactChannelsVersion(),
        source: contactChannelsState.source,
        updated_at: contactChannelsState.updated_at,
        adoption_warning: null,
      })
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
      return sendJson(200, { settings: paymentSettings, environment: 'staging', availability: paymentAvailability })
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
      return sendJson(200, { settings: paymentSettings, availability: paymentAvailability })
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

  return {
    server,
    state,
    staffUsers,
    websiteStore,
    mutateContactChannelsRemotely(updater: (val: ContactChannelsPrivateSettings) => void) {
      updater(contactChannelsState.value)
      contactChannelsState.versionSeq += 1
      contactChannelsState.source = 'contact_channels'
      contactChannelsState.updated_at = new Date().toISOString()
    },
  }
}

test('Admin Console Phase 3 R2 E2E Suite (All 3 P0 + 9 P1 + 4 P2 Regressions)', async t => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const {
    server: mockServer,
    state,
    staffUsers,
    websiteStore,
    mutateContactChannelsRemotely,
  } = createStrictPhase3MockMedusa()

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
      await page.waitForSelector('[data-testid="tracking-adapter-card-zernio"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-ga4_mp"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-meta_capi"]')
      await page.waitForSelector('[data-testid="tracking-browser-note"]')

      // Item 402 Wave 2: Honest multi-adapter cards in ZH
      const zernioCardZh = await page.locator('[data-testid="tracking-adapter-card-zernio"]').innerText()
      assert.match(zernioCardZh, /meta_capi_relay/)
      assert.match(zernioCardZh, /Meta CAPI/)
      const ga4ActiveZh = await page.locator('[data-testid="tracking-adapter-card-ga4_mp"]').innerText()
      assert.match(ga4ActiveZh, /GA4 服务端 · Measurement Protocol \(Purchase\)/)
      assert.match(ga4ActiveZh, /purchase/)
      assert.equal(
        (await page.locator('[data-testid="tracking-adapter-ga4-measurement-id"]').innerText()).trim(),
        'G-5XQ68B4WML'
      )
      const metaCardZh = await page.locator('[data-testid="tracking-adapter-card-meta_capi"]').innerText()
      assert.match(metaCardZh, /由 Zernio 统一转发/)
      assert.doesNotMatch(metaCardZh, /未启用|\bOff\b/)
      assert.match(
        await page.locator('[data-testid="tracking-browser-note"]').innerText(),
        /apps\/web/
      )

      // Capture 2x DPR Tracking screenshot
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(120)
      await page.screenshot({ path: TRACKING_SCREENSHOT, fullPage: false })

      // Item 402 Wave 2: Switch to EN and verify GA4 unconfigured (missing_env chips), dry_run, test, and legacy fallback
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForTimeout(100)
      assert.match(
        await page.locator('[data-testid="tracking-adapter-status-meta_capi"]').innerText(),
        /Relayed via Zernio/
      )
      assert.match(
        await page.locator('[data-testid="tracking-browser-note"]').innerText(),
        /Storefront Browser Tags & Server Scope/
      )

      state.trackingOverviewVariant = 'ga4_unconfigured'
      await page.click('[data-testid="tracking-refresh-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-missing-env-ga4_mp"]')
      assert.match(
        await page.locator('[data-testid="tracking-adapter-status-ga4_mp"]').innerText(),
        /Unconfigured/
      )
      const missingEnvText = await page
        .locator('[data-testid="tracking-adapter-missing-env-ga4_mp"]')
        .innerText()
      assert.match(missingEnvText, /ANALYTICS_GA4_MEASUREMENT_ID/)
      assert.match(missingEnvText, /ANALYTICS_GA4_API_SECRET/)
      assert.match(missingEnvText, /ANALYTICS_GA4_MP_ENABLED/)

      state.trackingOverviewVariant = 'ga4_dry_run'
      await page.click('[data-testid="tracking-refresh-btn"]')
      await page.waitForFunction(() =>
        /Dry Run/.test(
          document.querySelector('[data-testid="tracking-adapter-status-ga4_mp"]')?.textContent || ''
        )
      )

      state.trackingOverviewVariant = 'ga4_test'
      await page.click('[data-testid="tracking-refresh-btn"]')
      await page.waitForFunction(() =>
        /^Test$/.test(
          (document.querySelector('[data-testid="tracking-adapter-status-ga4_mp"]')?.textContent || '').trim()
        )
      )
      assert.equal(
        (await page.locator('[data-testid="tracking-adapter-ga4-measurement-id"]').innerText()).trim(),
        'G-5XQ68B4WML'
      )

      // Staggered rollout: legacy backend omitting adapter_cards shows clean unavailable state (NEVER fake Off!)
      state.trackingOverviewVariant = 'legacy_no_cards'
      await page.click('[data-testid="tracking-refresh-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-cards-unavailable"]')
      assert.equal(await page.locator('[data-testid="tracking-adapter-card-ga4_mp"]').count(), 0)
      assert.equal(await page.locator('[data-testid="tracking-browser-note"]').count(), 0)
      assert.match(
        await page.locator('[data-testid="tracking-adapter-cards-unavailable"]').innerText(),
        /Channel details unavailable/
      )

      // Restore full_active & ZH locale for subsequent tests
      state.trackingOverviewVariant = 'full_active'
      await page.click('[data-testid="tracking-refresh-btn"]')
      await page.waitForSelector('[data-testid="tracking-adapter-card-meta_capi"]')
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-zh"]')
      await page.waitForTimeout(100)

      // P1-7: Even though first 25 events in Event Stream are `sent`, Dispatch Queue independently fetches `tev_26_failed`!
      await page.click('[data-testid="tracking-tab-dispatch"]')
      await page.waitForSelector('[data-testid="tracking-dispatch-row-tev_26_failed"]')

      // Inspect event detail drawer & verify BOTH Zernio (production) and GA4 MP (test) delivery logs with zero secret exposure
      await page.click('[data-testid="tracking-dispatch-inspect-tev_26_failed"]')
      await page.waitForSelector('[data-testid="tracking-deliveries-section"]')
      const drawerText = await page.locator('[data-testid="tracking-event-drawer"]').innerText()
      assert.match(drawerText, /Zernio/)
      assert.match(drawerText, /GA4 服务端|GA4 MP/)
      assert.match(drawerText, /测试模式|Test Mode/)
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

    await t.test('2. Staff Directory & RBAC: 503 recovery & contact-channels-edit permission catalog in /settings/staff', async () => {
      // 503 error state recovers cleanly on retry
      state.failNextStaffGet503 = true
      await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="staff-load-error"]')
      await page.click('[data-testid="staff-error-retry-btn"]')
      await page.waitForSelector('[data-testid="directory-sync-bar"]')

      // Verify the new `contact-channels-edit` permission is registered & checked on role_contact_ops
      await page.waitForSelector('[data-testid="role-perm-checkbox-contact-channels-edit"]')
      assert.equal(
        await page.locator('[data-testid="role-perm-checkbox-contact-channels-edit"]').getAttribute('data-state'),
        'checked'
      )

      await page.setViewportSize({ width: 1440, height: 900 })
      await page.waitForTimeout(120)
      await page.screenshot({ path: STAFF_SCREENSHOT, fullPage: false })
      await assertVisualHealth('staff-r2')
    })

    await t.test('3. Storefront, Payments, Gateways & Legacy Redirects: P0-3, P1-4, P1-5 no-loop, P1-8 extra fields, P1-9 drafts & locale, single save bar, P2-2 mask, P2-3 401', async () => {
      // P1-4: Non-superadmin with store-settings + reviews redirects /settings/store -> /settings/storefront in read-only mode
      await signIn('sam@365d4u.com')
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname === '/settings/storefront')
      await page.waitForSelector('[data-testid="store-website-readonly-alert"]')
      // Retired Crisp & SMS editors AND retired jump cards are completely removed from Storefront
      assert.equal(await page.locator('[data-testid="crisp-toggle-card"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sms-rotation-editor"]').count(), 0)
      assert.equal(await page.locator('[data-testid="store-contact-live-chat-jump-card"]').count(), 0)
      assert.equal(await page.locator('[data-testid="store-contact-sms-jump-card"]').count(), 0)
      await page.waitForSelector('[data-testid="settings-subnav-contact-channels"]')
      await page.click('[data-testid="storefront-tab-bars"]')
      await page.waitForSelector('[data-testid="top-ads-editor-card"]')
      assert.equal(await page.locator('[data-testid="livestream-save-btn"]').count(), 0)
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').isDisabled(), true)
      assert.equal(await page.locator('#livestream-enabled').isDisabled(), true)

      // Legacy ?tab=moderation redirects to /reviews (single authoritative moderation entry)
      await page.goto(`${baseUrl}/settings/store?tab=moderation`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname === '/reviews')

      // P0-3: Missing `value` on homepage_settings blocks save and shows corrupted card!
      await signIn('wilson@365d4u.com')
      state.omitHomepageValueInNextGet = true
      await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname === '/settings/storefront')
      await page.waitForSelector('[data-testid="store-website-corrupted-card"]')
      assert.equal(await page.locator('[data-testid="top-ads-save-btn"]').count(), 0)

      // Reload valid website settings, then switch to Top Bar & Livestream tab
      await page.click('[data-testid="store-website-corrupted-retry-btn"]')
      await page.waitForSelector('[data-testid="home-banners-section"]')
      await page.click('[data-testid="storefront-tab-bars"]')
      await page.waitForSelector('[data-testid="top-ads-editor-card"]')
      assert.equal(await page.locator('[data-testid="crisp-toggle-card"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sms-rotation-editor"]').count(), 0)
      const getsBeforeLocale = state.websiteGetCount
      assert.equal(await page.locator('#livestream-enabled').getAttribute('aria-checked'), 'false')
      await page.click('#livestream-enabled')
      await page.fill('#livestream-url', 'javascript:alert(1)')
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.getByTestId('store-website-error').waitFor()
      assert.equal(state.capturedWebsitePosts.length, 0)
      const live = { enabled: true, label: 'Watch live', url: 'https://live.example.test/watch?channel=studio' }
      await page.fill('#livestream-url', live.url)
      await page.fill('#livestream-label', live.label)

      // P1-9: Edit both top_ad and contact_email -> switch tab & back -> switch locale -> drafts preserved & 0 refetches!
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'support@365d4u.com')
      await page.fill('[data-testid="top-ad-text-0"]', 'VIP Express Insured Shipping')
      await page.fill('[data-testid="hp-field-contact_email"]', 'vip@365d4u.com')
      await page.click('[data-testid="storefront-tab-advanced"]')
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.click('[data-testid="storefront-tab-bars"]')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'VIP Express Insured Shipping')
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'vip@365d4u.com')

      // Toggle locale via sidebar user avatar menu -> MUST NOT refetch or overwrite draft!
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForTimeout(200)
      assert.equal(state.websiteGetCount, getsBeforeLocale, 'P1-9: locale switch must not refetch website settings')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'VIP Express Insured Shipping')

      // P1-8 + Item 372: Save preserves unknown fields `id` and `color` AND omits frozen crisp_enabled / sms_rotation!
      await page.click('[data-testid="top-ads-save-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedWebsitePosts.length, 1)
      const homepage = state.capturedWebsitePosts[0].value as { data: Record<string, unknown> }
      assert.equal(Object.prototype.hasOwnProperty.call(homepage, 'crisp_enabled'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(homepage, 'sms_rotation'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(homepage.data, 'crisp_enabled'), false)
      assert.equal(Object.prototype.hasOwnProperty.call(homepage.data, 'sms_rotation'), false)
      assert.deepEqual(homepage.data.livestream, live)
      assert.equal(await page.locator('#livestream-url').inputValue(), live.url)
      const savedAds = ((state.capturedWebsitePosts[0].value as Record<string, unknown>).data as Record<string, unknown>)
        .top_ads as Array<Record<string, unknown>>
      assert.equal(savedAds[0].id, 'banner_01', 'P1-8: unknown field id must be preserved')
      assert.equal(savedAds[0].color, '#111111', 'P1-8: unknown field color must be preserved')

      // P1-B: Edit homepage_settings unsaved draft -> switch to advanced waterfall_ads -> edit & save ONLY waterfall_ads
      // -> homepage_settings unsaved draft & dirty dot MUST be preserved!
      await page.fill('[data-testid="top-ad-text-0"]', 'UNSAVED draft banner')
      await page.fill('[data-testid="hp-field-contact_email"]', 'draft@example.test')
      await page.click('[data-testid="storefront-tab-advanced"]')
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="advanced-section-textarea"]').fill('{"items":["wf_1"]}')
      await page.waitForSelector('[data-testid="website-section-dirty-homepage_settings"]')
      await page.waitForSelector('[data-testid="website-section-dirty-waterfall_ads"]')
      await page.click('[data-testid="advanced-section-save-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedWebsitePosts.length, 2)
      assert.equal(state.capturedWebsitePosts[1].key, 'waterfall_ads')
      // Switch back to bars tab: unsaved draft MUST still be intact!
      await page.click('[data-testid="storefront-tab-bars"]')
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
      await page.click('[data-testid="storefront-tab-advanced"]')
      await page.click('[data-testid="website-section-btn-waterfall_ads"]')
      await page.locator('[data-testid="advanced-section-textarea"]').fill('{"items":["wf_1","wf_2"]}')
      await page.click('[data-testid="advanced-section-save-btn"]')
      await page.waitForTimeout(250)
      await page.click('[data-testid="storefront-tab-bars"]')
      await page.waitForSelector('[data-testid="website-remote-conflict-alert"]')
      assert.equal(await page.locator('[data-testid="top-ad-text-0"]').inputValue(), 'UNSAVED draft banner')
      await page.click('[data-testid="website-conflict-accept-remote-btn"]')
      assert.equal(await page.locator('[data-testid="hp-field-contact_email"]').inputValue(), 'remote-updated@365d4u.com')

      // P2: Legacy /settings/store?tab=payments redirects to /settings/payments & trims 80-char label consistently
      await page.goto(`${baseUrl}/settings/store?tab=payments`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname === '/settings/payments')
      await page.waitForSelector('[data-testid="store-section-payments"] input')
      const eightyPlusSpace = `${'A'.repeat(80)} `
      await page.locator('[data-testid="store-section-payments"] table input').first().fill(eightyPlusSpace)
      await page.click('[data-testid="store-payments-save-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedPaymentPosts.length, 1, 'P2: trimmed 80-char label must pass and submit 200')
      const postedMethods = state.capturedPaymentPosts[0].methods as Array<{ label: string }>
      assert.equal(postedMethods[0].label, 'A'.repeat(80), 'P2: POST payload must send exact trimmed 80-char label')

      // P1-5: Legacy /settings/store?tab=connections redirects to /settings/payment-gateways; 503 MUST NOT loop!
      state.connectionsGetCount = 0
      state.failConnectionsGet503Count = 1
      await page.goto(`${baseUrl}/settings/store?tab=connections`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname === '/settings/payment-gateways')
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

      // P1-6: Email Log 503 hides empty state & stale totals (now merged into /settings/comms?tab=logs -> legacy archive)
      state.failEmailLog503 = true
      await page.goto(`${baseUrl}/settings/store?tab=email-log`, { waitUntil: 'networkidle' })
      await page.waitForURL(u => u.pathname.endsWith('/settings/comms'))
      await page.click('[data-testid="comms-logs-view-legacy"]')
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

    await t.test('5. Item 372 Contact Channels Hub: narrow RBAC, jump links, ZH/EN, pool IDs, WhatsApp preview, 409 conflict, adoption warning, desktop & mobile, 0 backdrop-blur', async () => {
      const contactConsoleErrors: string[] = []
      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === 'error') contactConsoleErrors.push(msg.text())
      }
      page.on('console', onConsole)
      try {
        // 5a. Email-log only user sees unified Settings entry, MUST NOT see Contact Channels in settings subnav and is DENIED on direct route!
        await signIn('maya@365d4u.com')
        await page.waitForSelector('[data-testid="nav-section-settings"]')
        await page.waitForSelector('[data-testid="nav-settings"]')
        const getsBeforeDenied = state.contactChannelsGetCount
        await page.goto(`${baseUrl}/settings/contact-channels`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[data-testid="contact-channels-forbidden-card"]')
        await page.waitForSelector('[data-testid="settings-subnav-comms"]')
        assert.equal(await page.locator('[data-testid="settings-subnav-contact-channels"]').count(), 0)
        assert.equal(state.contactChannelsGetCount, getsBeforeDenied)

        // 5b. Finance-only user is also DENIED on direct route!
        await signIn('frank@365d4u.com')
        await page.goto(`${baseUrl}/settings/contact-channels`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[data-testid="contact-channels-forbidden-card"]')

        // 5c. store-settings-only user navigates via Settings subnav to Contact Channels in read-only mode with disabled controls!
        await signIn('sam@365d4u.com')
        await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
        await page.waitForURL(u => u.pathname === '/settings/storefront')
        await page.waitForSelector('[data-testid="settings-subnav-contact-channels"]')
        await page.click('[data-testid="settings-subnav-contact-channels"]')
        await page.waitForURL(u => u.pathname === '/settings/contact-channels')
        await page.waitForSelector('[data-testid="contact-channels-readonly-alert"]')
        assert.equal(await page.locator('[data-testid="live-chat-enabled-switch"]').isDisabled(), true)
        assert.equal(await page.locator('[data-testid="contact-channels-save-btn"]').isDisabled(), true)
        assert.equal(await page.locator('[data-testid="sms-display-0"]').inputValue(), 'VIP Line +1 929-872-7151')

        // 5d. Narrow `contact-channels-edit` user clicks unified Settings -> lands on Contact Channels (NOT Storefront) and can edit & publish!
        await signIn('chloe@365d4u.com')
        await page.waitForSelector('[data-testid="nav-settings"]')
        await page.click('[data-testid="nav-settings"]')
        await page.waitForURL(u => u.pathname === '/settings/contact-channels')
        await page.waitForSelector('[data-testid="contact-channels-panel"]')
        await page.waitForSelector('[data-testid="settings-subnav-contact-channels"]')
        assert.equal(await page.locator('[data-testid="settings-subnav-storefront"]').count(), 0)

        // Initial inherited state badges, propagation note, protected boundaries banner & preserved custom display
        assert.match(
          (await page.locator('[data-testid="contact-channels-source-badge"]').textContent()) || '',
          /继承自站点设置|Inherited from Store/
        )
        await page.waitForSelector('[data-testid="contact-channels-propagation-note"]')
        await page.waitForSelector('[data-testid="contact-channels-protected-boundary-banner"]')
        assert.equal(await page.locator('[data-testid="sms-display-0"]').inputValue(), 'VIP Line +1 929-872-7151')
        assert.equal(await page.locator('[data-testid="contact-channels-save-btn"]').isDisabled(), true)

        // Zero backdrop-blur / backdrop-filter anywhere in computed styles on desktop
        const backdropHits = await page.evaluate(() => {
          const hits: string[] = []
          for (const el of Array.from(document.querySelectorAll('*'))) {
            const style = window.getComputedStyle(el)
            const bf = style.backdropFilter || ''
            if (bf && bf !== 'none') hits.push(`${el.tagName}:${bf}`)
          }
          return hits
        })
        assert.deepEqual(backdropHits, [], `Found forbidden backdrop-filter styles: ${backdropHits.join(', ')}`)

        // Toggle ZH <-> EN without refetching or losing edits!
        const getsBeforeLocale = state.contactChannelsGetCount
        await page.click('[data-testid="live-chat-enabled-switch"]')
        await page.click('[data-testid="staff-menu-trigger"]')
        await page.click('[data-testid="pref-lang-en"]')
        await page.waitForTimeout(150)
        assert.equal(state.contactChannelsGetCount, getsBeforeLocale)
        assert.match(
          (await page.locator('[data-testid="contact-channels-draft-badge"]').textContent()) || '',
          /Unsaved Draft/
        )
        assert.equal(await page.locator('[data-testid="live-chat-enabled-switch"]').getAttribute('aria-checked'), 'true')

        // Reorder SMS rows -> exact opaque IDs preserved!
        assert.equal(await page.locator('[data-testid="sms-row-id-0"]').textContent(), 'sms_1')
        assert.equal(await page.locator('[data-testid="sms-row-id-1"]').textContent(), 'sms_2')
        await page.click('[data-testid="sms-row-down-0"]')
        assert.equal(await page.locator('[data-testid="sms-row-id-0"]').textContent(), 'sms_2')
        assert.equal(await page.locator('[data-testid="sms-row-id-1"]').textContent(), 'sms_1')
        assert.equal(await page.locator('[data-testid="sms-display-1"]').inputValue(), 'VIP Line +1 929-872-7151')

        // Change phone on persisted row sms_2 -> rotates immediately to fresh opaque ID!
        await page.fill('[data-testid="sms-phone-0"]', '+1 (212) 555-0199')
        await page.waitForSelector('[data-testid="sms-row-id-rotated-0"]')
        const rotatedSmsId = (await page.locator('[data-testid="sms-row-id-0"]').textContent()) || ''
        assert.notEqual(rotatedSmsId, 'sms_2')
        assert.match(rotatedSmsId, /^sms_[a-f0-9]{16}$/)

        // Duplicate phone validation blocks POST cleanly
        await page.click('[data-testid="sms-add-number-btn"]')
        await page.fill('[data-testid="sms-phone-2"]', '+19298727151')
        await page.waitForSelector('[data-testid="sms-phone-error-2"]')
        const postsBeforeInvalid = state.capturedContactChannelPosts.length
        await page.click('[data-testid="contact-channels-save-btn"]')
        await page.waitForSelector('[data-testid="contact-channels-validation-summary"]')
        assert.equal(state.capturedContactChannelPosts.length, postsBeforeInvalid)
        // Remove duplicate row
        await page.click('[data-testid="sms-row-delete-2"]')

        // WhatsApp greeting live wa.me preview + safe test link + 2nd active row switches mode to Sticky Rotation!
        await page.fill('[data-testid="whatsapp-greeting-input"]', 'Hello 365D4U Atelier!')
        assert.equal(
          await page.locator('[data-testid="whatsapp-link-preview"]').textContent(),
          'https://wa.me/16173097363?text=Hello%20365D4U%20Atelier!'
        )
        assert.equal(await page.locator('[data-testid="whatsapp-test-link"]').getAttribute('target'), '_blank')
        assert.equal(await page.locator('[data-testid="whatsapp-test-link"]').getAttribute('rel'), 'noopener noreferrer')
        assert.match((await page.locator('[data-testid="whatsapp-mode-badge"]').textContent()) || '', /Single Number/)
        await page.click('[data-testid="whatsapp-add-number-btn"]')
        await page.fill('[data-testid="whatsapp-phone-1"]', '+1 (310) 555-0188')
        await page.fill('[data-testid="whatsapp-label-1"]', 'LA VIP Desk')
        assert.match((await page.locator('[data-testid="whatsapp-mode-badge"]').textContent()) || '', /Sticky Rotation/)

        // Item 419: Verify unchecked defaults for surfaces.quick (4/5, email unchecked) & surfaces.header (3/4, whatsapp unchecked)
        assert.equal(
          (await page.locator('[data-testid="surface-quick-count"]').textContent())?.trim(),
          '4/5'
        )
        assert.equal(
          (await page.locator('[data-testid="surface-header-count"]').textContent())?.trim(),
          '3/4'
        )
        await page.waitForSelector('[data-testid="surface-quick-excluded-email"]')
        await page.waitForSelector('[data-testid="surface-header-excluded-whatsapp"]')
        assert.equal(
          await page.locator('[data-testid="surface-quick-toggle-email"]').getAttribute('data-state'),
          'unchecked'
        )
        assert.equal(
          await page.locator('[data-testid="surface-header-toggle-whatsapp"]').getAttribute('data-state'),
          'unchecked'
        )
        assert.match(
          (await page.locator('[data-testid="surface-quick-excluded-email"]').textContent()) || '',
          /客服邮箱|Support Email/
        )
        assert.match(
          (await page.locator('[data-testid="surface-header-excluded-whatsapp"]').textContent()) || '',
          /WhatsApp/
        )

        // Verify social canonical preview + surface reorder + opt-in quick email & header WhatsApp + global-off badges + support copy edit
        assert.equal(
          await page.locator('[data-testid="social-url-preview-facebook"]').textContent(),
          'https://www.facebook.com/p/Custom365d-100085503407078/'
        )
        await page.click('[data-testid="surface-quick-down-live_chat"]')
        // Check email in surfaces.quick (4/5 -> 5/5), move it up, verify global-off badge reacts to email.visible switch
        await page.click('[data-testid="surface-quick-toggle-email"]')
        assert.equal(
          (await page.locator('[data-testid="surface-quick-count"]').textContent())?.trim(),
          '5/5'
        )
        await page.click('[data-testid="surface-quick-up-email"]')
        assert.equal(await page.locator('[data-testid="surface-quick-off-globally-email"]').count(), 0)
        await page.click('[data-testid="email-visible-switch"]')
        await page.waitForSelector('[data-testid="surface-quick-off-globally-email"]')
        assert.match(
          (await page.locator('[data-testid="surface-quick-off-globally-email"]').textContent()) || '',
          /全局已关|Off globally/
        )
        await page.click('[data-testid="email-visible-switch"]')
        assert.equal(await page.locator('[data-testid="surface-quick-off-globally-email"]').count(), 0)

        // Check whatsapp in surfaces.header (3/4 -> 4/4), move it up, verify global-off badge reacts to whatsapp.visible switch
        await page.click('[data-testid="surface-header-toggle-whatsapp"]')
        assert.equal(
          (await page.locator('[data-testid="surface-header-count"]').textContent())?.trim(),
          '4/4'
        )
        await page.click('[data-testid="surface-header-up-whatsapp"]')
        assert.equal(await page.locator('[data-testid="surface-header-off-globally-whatsapp"]').count(), 0)
        await page.click('[data-testid="whatsapp-visible-switch"]')
        await page.waitForSelector('[data-testid="surface-header-off-globally-whatsapp"]')
        assert.match(
          (await page.locator('[data-testid="surface-header-off-globally-whatsapp"]').textContent()) || '',
          /全局已关|Off globally/
        )
        await page.click('[data-testid="whatsapp-visible-switch"]')
        assert.equal(await page.locator('[data-testid="surface-header-off-globally-whatsapp"]').count(), 0)

        await page.fill('[data-testid="support-concierge-title"]', '24/7 Bespoke Concierge')

        // Save & Publish -> exact { revision, value } POST -> transitions to Active Contact Hub!
        await page.click('[data-testid="contact-channels-save-btn"]')
        await page.waitForFunction(() => {
          const badge = document.querySelector('[data-testid="contact-channels-source-badge"]')?.textContent || ''
          return /Active Contact Hub|独立配置生效中/.test(badge)
        })
        assert.equal(state.capturedContactChannelPosts.length, postsBeforeInvalid + 1)
        const savedPost = state.capturedContactChannelPosts[postsBeforeInvalid]
        assert.equal(savedPost.status, 200)
        assert.deepEqual(Object.keys(savedPost.body).sort(), ['revision', 'value'])
        const savedValue = savedPost.body.value as ContactChannelsPrivateSettings
        assert.equal(savedValue.crisp.enabled, true)
        assert.equal(savedValue.sms.pool.numbers[0].id, rotatedSmsId)
        assert.equal(savedValue.sms.pool.numbers[1].id, 'sms_1')
        assert.equal(savedValue.sms.pool.numbers[1].display, 'VIP Line +1 929-872-7151')
        assert.equal(savedValue.whatsapp.greeting, 'Hello 365D4U Atelier!')
        assert.equal(savedValue.whatsapp.pool.numbers.length, 2)
        assert.deepEqual(savedValue.surfaces.quick, ['sms', 'live_chat', 'whatsapp', 'email', 'phone'])
        assert.deepEqual(savedValue.surfaces.header, ['email', 'sms', 'whatsapp', 'phone'])
        assert.equal(savedValue.support.concierge_title, '24/7 Bespoke Concierge')

        // Reload and verify opted-in quick email & header WhatsApp + order persist cleanly!
        await page.click('[data-testid="contact-channels-reload-btn"]')
        await page.waitForFunction(
          () => document.querySelector('[data-testid="surface-quick-count"]')?.textContent?.trim() === '5/5'
        )
        assert.equal(
          (await page.locator('[data-testid="surface-header-count"]').textContent())?.trim(),
          '4/4'
        )
        const reloadedQuickIds = await page
          .locator('[data-testid^="surface-quick-item-"]')
          .evaluateAll(els => els.map(el => el.getAttribute('data-testid')?.replace('surface-quick-item-', '')))
        const reloadedHeaderIds = await page
          .locator('[data-testid^="surface-header-item-"]')
          .evaluateAll(els => els.map(el => el.getAttribute('data-testid')?.replace('surface-header-item-', '')))
        assert.deepEqual(reloadedQuickIds, ['sms', 'live_chat', 'whatsapp', 'email', 'phone'])
        assert.deepEqual(reloadedHeaderIds, ['email', 'sms', 'whatsapp', 'phone'])

        // Toggle both back OFF -> Save & Publish -> Reload -> verify 4/5 & 3/4 return cleanly!
        await page.click('[data-testid="surface-quick-toggle-email"]')
        await page.click('[data-testid="surface-header-toggle-whatsapp"]')
        assert.equal(
          (await page.locator('[data-testid="surface-quick-count"]').textContent())?.trim(),
          '4/5'
        )
        assert.equal(
          (await page.locator('[data-testid="surface-header-count"]').textContent())?.trim(),
          '3/4'
        )
        await page.click('[data-testid="contact-channels-save-btn"]')
        await page.waitForFunction(() => {
          const badge = document.querySelector('[data-testid="contact-channels-draft-badge"]')?.textContent || ''
          return /Saved|已保存/.test(badge)
        })
        await page.click('[data-testid="contact-channels-reload-btn"]')
        await page.waitForSelector('[data-testid="surface-quick-excluded-email"]')
        await page.waitForSelector('[data-testid="surface-header-excluded-whatsapp"]')
        assert.equal(
          (await page.locator('[data-testid="surface-quick-count"]').textContent())?.trim(),
          '4/5'
        )
        assert.equal(
          (await page.locator('[data-testid="surface-header-count"]').textContent())?.trim(),
          '3/4'
        )

        // 5e. 409 CONFIG_CHANGED preserves user's draft & provides one-click Reload Latest!
        await page.fill('[data-testid="support-hours-label"]', 'Draft Kept Across 409')
        mutateContactChannelsRemotely(val => {
          val.support.hours_label = 'Remote Concurrent Update'
        })
        await page.click('[data-testid="contact-channels-save-btn"]')
        await page.waitForSelector('[data-testid="contact-channels-conflict-banner"]')
        assert.equal(
          await page.locator('[data-testid="support-hours-label"]').inputValue(),
          'Draft Kept Across 409',
          '409 CONFIG_CHANGED MUST preserve unsaved local draft'
        )
        assert.equal(await page.locator('[data-testid="contact-channels-save-btn"]').isDisabled(), true)
        await page.click('[data-testid="contact-channels-conflict-reload-btn"]')
        await page.waitForFunction(
          () => document.querySelector('[data-testid="contact-channels-conflict-banner"]') === null
        )
        assert.equal(
          await page.locator('[data-testid="support-hours-label"]').inputValue(),
          'Remote Concurrent Update'
        )

        // 5f. adoption_warning blocks saving safely!
        state.contactAdoptionWarning = 'Conflicting root and nested sms_rotation.'
        await page.click('[data-testid="contact-channels-reload-btn"]')
        await page.waitForSelector('[data-testid="contact-channels-adoption-warning"]')
        assert.equal(await page.locator('[data-testid="live-chat-enabled-switch"]').isDisabled(), true)
        assert.equal(await page.locator('[data-testid="contact-channels-save-btn"]').isDisabled(), true)
        state.contactAdoptionWarning = null
        await page.click('[data-testid="contact-channels-reload-btn"]')
        await page.waitForFunction(
          () => document.querySelector('[data-testid="contact-channels-adoption-warning"]') === null
        )

        // 5g. Desktop + Mobile (390px) visual health & zero horizontal overflow + 0 console/hydration errors!
        await assertVisualHealth('contact-channels-desktop')
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForTimeout(150)
        const mobileOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
        assert.ok(
          mobileOverflow <= 2,
          `Contact Channels mobile viewport overflowed horizontally by ${mobileOverflow}px`
        )
        await page.setViewportSize({ width: 1440, height: 900 })
        // Restore ZH locale cleanly
        await page.click('[data-testid="staff-menu-trigger"]')
        await page.click('[data-testid="pref-lang-zh"]')
        // Zero unexpected console/hydration errors (ignoring expected 409 network status logs if any)
        const nonConflictErrors = contactConsoleErrors.filter(msg => !/409|Conflict/i.test(msg))
        assert.deepEqual(
          nonConflictErrors,
          [],
          `Unexpected console errors on Contact Channels: ${nonConflictErrors.join('; ')}`
        )
      } finally {
        page.off('console', onConsole)
      }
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
