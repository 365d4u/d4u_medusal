import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import {
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  validateContactChannelsSettings,
  type ContactChannelsPrivateSettings,
} from '@d4u/contracts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')
const BASE_PATH = process.env.TEST_BASE_PATH || process.env.ADMIN_E2E_BASE_PATH || '/test-admin'
const EXPECTED_BFF_SECRET = 'e2e-basepath-bff-secret-264'
const MEDUSA_ADMIN_EXTERNAL_URL = 'https://testmedusa.365d4u.com/app'

// Minimal valid 1x1 PNG bytes (passes Magic Bytes validation in /api/admin-upload)
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf0000000300010018dd8db40000000049454e44ae426082',
  'hex'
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

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex')
}

const R2_BP_ORIGIN = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com'
const R2_BP_PREFIX = '/d4u-media/c365/medusa/pending-video/'

function ensureSubpathProductionBuild(): void {
  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  const build = spawnSync(nextBin, ['build'], {
    cwd: ADMIN_ROOT,
    env: {
      ...process.env,
      NEXT_PUBLIC_BASE_PATH: BASE_PATH,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: 'http://127.0.0.1:19000',
      NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      NEXT_PUBLIC_MEDUSA_ADMIN_URL: MEDUSA_ADMIN_EXTERNAL_URL,
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: R2_BP_ORIGIN,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: R2_BP_PREFIX,
    },
    stdio: 'inherit',
  })
  assert.equal(build.status, 0, `Expected next build with NEXT_PUBLIC_BASE_PATH=${BASE_PATH} to succeed`)
}

function createBasePathMockMedusa(options: { consoleOrigin: string; expectedBffSecret: string }) {
  const { consoleOrigin, expectedBffSecret } = options
  let handoffSeq = 1
  let sidSeq = 1

  const pendingHandoffs = new Map<string, { consoleTx: string; returnTo: string }>()
  const activeSids = new Set<string>()
  const revokedSids = new Set<string>()

  const state = {
    capturedIamStarts: [] as Array<{ client: string | null; returnTo: string | null; consoleTx: string | null }>,
    capturedExchanges: [] as Array<{ code: string; consoleTx: string; origin: string; bffSecret: string }>,
    capturedUpstreamAuthChecks: [] as Array<{
      path: string
      cookie: string
      authorization: string
      bffSecret: string
      origin: string
    }>,
    capturedUploads: [] as Array<{ contentType: string; cookie: string; bffSecret: string }>,
    capturedR2ImagePrepares: [] as Array<{ contentType: string; cookie: string; bffSecret: string }>,
    capturedR2ImageCompletes: [] as Array<{ cookie: string; bffSecret: string }>,
    capturedLogouts: [] as Array<{ cookie: string; bffSecret: string; origin: string }>,
  }

  const staffPages = [
    { id: 'orders', label: 'Orders' },
    { id: 'custom-orders', label: 'Custom orders' },
    { id: 'products', label: 'Products' },
    { id: 'customers', label: 'Customers' },
    { id: 'reviews', label: 'Store reviews' },
    { id: 'product-reviews', label: 'Product comments' },
    { id: 'invoices', label: 'Invoices' },
    { id: 'tracking', label: 'Tracking reports' },
    { id: 'store-settings', label: 'Store settings' },
    { id: 'contact-channels-edit', label: 'Edit contact channels' },
    { id: 'email-log', label: 'Email log' },
  ]

  const superadminGrant = {
    enabled: true,
    super_admin: true,
    pages: staffPages.map(p => p.id),
    create_invoices: true,
    manage_payment_limit: true,
    custom_order_role: 'admin',
  }

  const websiteStore: Record<string, Record<string, unknown>> = {
    homepage_settings: { hero_title: '365D4U Bespoke Jewelry' },
    announcement_bar: { enabled: true, text: 'Free express shipping over $300' },
  }

  let contactChannelsValue: ContactChannelsPrivateSettings = structuredClone(
    DEFAULT_CONTACT_CHANNELS_SETTINGS
  )
  let contactChannelsSource: 'inherited_homepage' | 'contact_channels' = 'inherited_homepage'
  let contactChannelsSeq = 1
  const contactChannelsVersion = () =>
    sha256Hex({ source: contactChannelsSource, seq: contactChannelsSeq, value: contactChannelsValue })

  const mockImageDataUri = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`

  const productRecord = {
    id: 'prod_bp_01',
    title: 'Subpath Verified Cuban Bracelet',
    subtitle: null,
    handle: 'subpath-cuban-bracelet',
    status: 'published',
    thumbnail: mockImageDataUri,
    description: 'Verified under /test-admin basePath',
    images: [{ id: 'img_bp_orig', url: mockImageDataUri }],
    categories: [{ id: 'pcat_bracelets', name: 'Bracelets', handle: 'bracelets' }],
    tags: [{ id: 'ptag_gold', value: '18K Gold' }],
    options: [{ id: 'opt_len', title: 'Length', values: [{ id: 'optv_7', value: '7 inch' }] }],
    variants: [
      {
        id: 'var_bp_01',
        title: '7 inch',
        sku: 'CUBAN-BP-7',
        prices: [{ id: 'pr_bp_usd', currency_code: 'usd', amount: 320 }],
        options: [{ id: 'optv_7', value: '7 inch', option: { title: 'Length' } }],
      },
    ],
    created_at: '2026-06-01T08:00:00.000Z',
    updated_at: '2026-06-01T08:00:00.000Z',
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    const sendJson = (status: number, body: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        ...(extraHeaders || {}),
      })
      res.end(JSON.stringify(body))
    }

    // ---- 365D Staff IAM public/handoff endpoints ----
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

    if (pathname === '/auth/staff/iam/start' && method === 'GET') {
      const client = url.searchParams.get('client')
      const returnTo = url.searchParams.get('returnTo') || '/'
      const consoleTx = url.searchParams.get('console_tx') || ''
      state.capturedIamStarts.push({ client, returnTo, consoleTx })

      const handoffCode = `hc_bp_${handoffSeq++}`
      pendingHandoffs.set(handoffCode, { consoleTx, returnTo })

      // Backend redirects to the subpath-mounted console callback
      const callbackUrl = new URL(`${BASE_PATH}/api/auth/iam/callback`, `${consoleOrigin}/`)
      callbackUrl.searchParams.set('code', handoffCode)
      res.writeHead(302, { Location: callbackUrl.toString() })
      res.end()
      return
    }

    if (pathname === '/auth/staff/iam/console/exchange' && method === 'POST') {
      const body = await readJsonBody(req)
      const code = typeof body.code === 'string' ? body.code : ''
      const consoleTx = typeof body.console_tx === 'string' ? body.console_tx : ''
      const bffSecret = String(req.headers['x-d4u-console-bff-secret'] || '')
      const origin = String(req.headers['origin'] || '')
      state.capturedExchanges.push({ code, consoleTx, origin, bffSecret })

      const pending = pendingHandoffs.get(code)
      if (!pending || pending.consoleTx !== consoleTx || bffSecret !== expectedBffSecret) {
        return sendJson(400, { code: 'INVALID_HANDOFF', message: 'Invalid or expired handoff code.' })
      }
      pendingHandoffs.delete(code)

      const sid = `iam_bp_sid_${sidSeq++}`
      activeSids.add(sid)
      return sendJson(200, {
        sid,
        return_to: pending.returnTo,
        max_age_ms: 3_600_000,
      })
    }

    if (pathname === '/auth/staff/iam/logout' && method === 'POST') {
      const cookie = String(req.headers['cookie'] || '')
      const bffSecret = String(req.headers['x-d4u-console-bff-secret'] || '')
      const origin = String(req.headers['origin'] || '')
      state.capturedLogouts.push({ cookie, bffSecret, origin })

      const match = /(?:^|;\s*)d4u_staff_iam_sid=([^;]+)/.exec(cookie)
      const sid = match ? decodeURIComponent(match[1]) : ''
      if (sid && activeSids.has(sid)) {
        activeSids.delete(sid)
        revokedSids.add(sid)
      }
      return sendJson(200, { ok: true, end_session_url: null })
    }

    // ---- Authenticated /admin/* endpoints ----
    const cookieHeader = String(req.headers['cookie'] || '')
    const authHeader = String(req.headers['authorization'] || '')
    const bffSecret = String(req.headers['x-d4u-console-bff-secret'] || '')
    const origin = String(req.headers['origin'] || '')

    // Enforce strict upstream contract: MUST receive d4u_staff_iam_sid (NEVER d4u_console_iam_sid or Bearer)
    const sidMatch = /(?:^|;\s*)d4u_staff_iam_sid=([^;]+)/.exec(cookieHeader)
    const sid = sidMatch ? decodeURIComponent(sidMatch[1]) : ''
    if (!sid || !activeSids.has(sid) || bffSecret !== expectedBffSecret || authHeader) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Valid upstream d4u_staff_iam_sid required' })
    }

    state.capturedUpstreamAuthChecks.push({
      path: pathname,
      cookie: cookieHeader,
      authorization: authHeader,
      bffSecret,
      origin,
    })

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: superadminGrant,
        auth_provider: 'staff_iam',
        iam_profile: {
          subject: 'iam_sub_wilson_bp',
          email: 'wilson.iam@365d4u.com',
          display_name: 'Wilson Subpath',
          avatar_url: null,
        },
        pages: staffPages,
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: {
          id: 'usr_wilson_bp',
          email: 'wilson.iam@365d4u.com',
          first_name: 'Wilson',
          last_name: 'Subpath',
        },
      })
    }

    // Orders & dashboard endpoints
    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      return sendJson(200, {
        orders: [
          {
            order_id: 'ord_bp_1001',
            order_no: '#BP1001',
            order_kind: 'standard',
            customer_email: 'buyer@365d4u.com',
            currency_code: 'usd',
            total_minor: 32000,
            minor_digits: 2,
            paid_minor: 32000,
            payment_status: 'captured',
            fulfillment_status: 'not_fulfilled',
            status: 'pending',
            created_at: '2026-06-15T10:00:00.000Z',
          },
        ],
        count: 1,
        limit: 20,
        offset: 0,
      })
    }

    if (pathname === '/admin/custom-orders/context' && method === 'GET') {
      return sendJson(200, {
        policy: { code: 'POLICY_B', label: 'Policy B' },
        custom_product: { id: 'prod_custom', variant_id: 'var_custom', sku: 'CUSTOM-JEWELRY-GENERIC' },
      })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      return sendJson(200, { custom_orders: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/shipping-fee-bills' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      return sendJson(200, { bills: [], count: 0, limit, offset })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      return sendJson(200, { payment_cards: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/payment-reconciliation/anomalies' && method === 'GET') {
      return sendJson(200, { anomalies: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/payment-bills' && method === 'GET') {
      return sendJson(200, {
        items: [
          {
            source: 'medusa_invoice',
            ref: '200099',
            bill_key: 'medusa_invoice:200099',
            origin: 'manual',
            display_number: '200099',
            title: 'Subpath Verified Bill',
            currency_code: 'usd',
            gross_cents: 15000,
            captured_cents: 15000,
            refunded_cents: 0,
            net_cents: 15000,
            payment_status: 'paid',
            risk_status: 'clear',
            risk_reasons: [],
            gateway: 'pp_paypal_paypal',
            transaction_id: 'PP-BP-99',
            paypal_order_id: null,
            recipient_email: 'bp@example.com',
            payer_email: 'bp@example.com',
            customer_name: 'Subpath Buyer',
            created_at: '2026-12-20T01:00:00.000Z',
            paid_at: '2026-12-20T01:10:00.000Z',
            time_basis: 'capture_settled_at',
            created_by: 'usr_wilson_bp',
            medusa_order_id: 'order_bp_200099',
            woo_order_number: null,
            capabilities: {
              can_copy_payment_url: false,
              can_edit_contact: false,
              can_resend: false,
              can_void: false,
              can_manage_payment_limit: false,
              can_export_pdf: true,
            },
          },
        ],
        total: 1,
        limit: 50,
        offset: 0,
        visible_sources: ['medusa_invoice', 'woo_legacy'],
        summary: {
          shanghai_date: '2026-12-20',
          today_paid_count: 1,
          today_paid_gross_cents: 15000,
          today_by_source: {
            medusa_invoice: { count: 1, gross_cents: 15000 },
            woo_legacy: { count: 0, gross_cents: 0 },
          },
          filtered_count: 1,
          filtered_paid_count: 1,
          filtered_paid_gross_cents: 15000,
          filtered_refunded_cents: 0,
          filtered_review_count: 0,
        },
      })
    }

    if (pathname === '/admin/payment-bills/pdf' && method === 'POST') {
      const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8')
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="365d4u-payment-bills.pdf"',
      })
      res.end(pdfBytes)
      return
    }

    // Products & Upload endpoints
    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [{ id: 'store_bp', name: 'Subpath Store', default_sales_channel_id: 'sc_bp' }],
        count: 1,
      })
    }

    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, {
        sales_channels: [{ id: 'sc_bp', name: 'Subpath Storefront', is_disabled: false }],
        count: 1,
      })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products: [productRecord], count: 1, limit: 20, offset: 0 })
    }

    if (pathname === `/admin/products/${productRecord.id}` && method === 'GET') {
      return sendJson(200, { product: productRecord })
    }

    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, {
        product_categories: [
          {
            id: 'pcat_bracelets',
            name: 'Bracelets',
            handle: 'bracelets',
            is_active: true,
            is_internal: false,
            parent_category_id: null,
            rank: 0,
          },
        ],
        count: 1,
      })
    }

    if (pathname === '/admin/product-tags' && method === 'GET') {
      return sendJson(200, {
        product_tags: [{ id: 'ptag_gold', value: '18K Gold' }],
        count: 1,
      })
    }

    if (
      (pathname === '/admin/custom-orders/product-specs' ||
        pathname.startsWith('/admin/custom-orders/product-specs/')) &&
      method === 'GET'
    ) {
      return sendJson(200, { specs: [], spec: null })
    }

    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      return sendJson(200, {
        product: productRecord,
        attributes: { video: '', specifications: [], size_chart: [] },
      })
    }

    if (pathname === '/admin/r2-media-upload/prepare' && method === 'POST') {
      const body = await readJsonBody(req)
      const mime = String(body.content_type || 'image/webp')
      const extMap: Record<string, string> = {
        'image/webp': 'webp',
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/gif': 'gif',
      }
      const ext = extMap[mime] || 'webp'
      state.capturedR2ImagePrepares.push({
        contentType: String(req.headers['content-type'] || ''),
        cookie: cookieHeader,
        bffSecret,
      })
      return sendJson(200, {
        upload_url: `https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.${ext}?X-Amz-Signature=bpmock`,
        method: 'PUT',
        headers: { 'Content-Type': mime },
        upload_ticket: `eyJzY29wZSI6ImFkbWluLXByb2R1Y3QifQ.${'C'.repeat(43)}`,
        expires_in_seconds: 300,
      })
    }

    if (pathname === '/admin/r2-media-upload/complete' && method === 'POST') {
      await readJsonBody(req)
      state.capturedR2ImageCompletes.push({
        cookie: cookieHeader,
        bffSecret,
      })
      return sendJson(200, {
        url: 'https://img.3654u.top/c365/medusa/subpath-test-01J00000000000000000000000.webp',
        key: 'c365/medusa/subpath-test-01J00000000000000000000000.webp',
        content_type: 'image/webp',
        size_bytes: 100,
      })
    }

    if (pathname === '/admin/uploads' && method === 'POST') {
      const chunks: Buffer[] = []
      await new Promise<void>(resolve => {
        req.on('data', chunk => chunks.push(Buffer.from(chunk)))
        req.on('end', () => resolve())
      })
      state.capturedUploads.push({
        contentType: String(req.headers['content-type'] || ''),
        cookie: cookieHeader,
        bffSecret,
      })
      return sendJson(200, {
        files: [{ id: 'file_bp_01', url: mockImageDataUri }],
      })
    }

    // Tracking endpoints
    if (pathname === '/admin/tracking/overview' && method === 'GET') {
      return sendJson(200, {
        mode: 'production',
        enabled_adapters: ['zernio', 'meta_capi', 'google_ads'],
        test_code_configured: true,
        success_rate_24h: 0.992,
        counts: { pending: 0, sent: 42, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
        warnings: [],
      })
    }

    if (pathname === '/admin/tracking/events' && method === 'GET') {
      return sendJson(200, {
        events: [
          {
            id: 'trk_bp_01',
            event_id: 'evt_bp_1001',
            event_name: 'purchase',
            source: 'server',
            entity_type: 'order',
            entity_id: 'ord_bp_1001',
            order_type: 'standard',
            status: 'sent',
            attempt_count: 1,
            last_error: null,
            created_at: '2026-06-15T10:05:00.000Z',
            updated_at: '2026-06-15T10:05:01.000Z',
          },
        ],
        count: 1,
        limit: 25,
        offset: 0,
      })
    }

    if (pathname === '/admin/tracking/attributions' && method === 'GET') {
      return sendJson(200, { attributions: [], count: 0, limit: 25, offset: 0 })
    }

    // Staff Access endpoints (Wave 1 local directory RBAC)
    const staffDirectoryPayload = {
      revision: 'rev_bp_01',
      sync: {
        upstreamProvider: 'feishu',
        upstreamAppId: 'cli_bp_app',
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
          name: '365D 总部',
          parentId: null,
          directMemberCount: 1,
          totalMemberCount: 1,
          children: [],
        },
      ],
      people: [
        {
          openId: 'ou_wilson_bp',
          name: 'Wilson Subpath',
          avatarUrl: null,
          membershipsKnown: true,
          departmentIds: ['0'],
          ancestorDepartmentIds: [],
        },
      ],
    }

    if (pathname === '/admin/staff-access/directory' && method === 'GET') {
      return sendJson(200, staffDirectoryPayload)
    }

    if (pathname === '/admin/staff-access/roles' && method === 'GET') {
      return sendJson(200, {
        revision: 'rev_bp_01',
        roles: [
          {
            id: 'role_ops_bp',
            name: '运营专员',
            description: '订单与商品日常维护',
            permissions: ['orders', 'products'],
            subjects: [{ type: 'department', id: '0' }],
          },
        ],
        permissionCodes: [
          'tracking',
          'email-log',
          'reviews',
          'product-reviews',
          'store-settings',
          'invoices',
          'custom-orders',
          'orders',
          'products',
          'customers',
          'inventory',
          'create_invoices',
          'manage_payment_limit',
          'custom_order.supervisor',
          'custom_order.finance',
          'custom_order.admin',
          'contact-channels-edit',
        ],
      })
    }

    if (
      (pathname === '/admin/staff-access/employees' || pathname === '/admin/staff-access') &&
      method === 'GET'
    ) {
      return sendJson(200, {
        revision: 'rev_bp_01',
        self: 'usr_wilson_bp',
        employees: [
          {
            openId: 'ou_wilson_bp',
            name: 'Wilson Subpath',
            avatarUrl: null,
            membershipsKnown: true,
            departmentIds: ['0'],
            ancestorDepartmentIds: [],
            roleIds: [],
            directGrant: { isSuperAdmin: true, permissions: [] },
            userId: 'usr_wilson_bp',
            lastLoginAt: '2026-12-20T08:50:00.000Z',
            permissionVersion: 1,
            status: 'active',
            effective: {
              enabled: true,
              isSuperAdmin: true,
              permissions: ['orders', 'products', 'customers'],
              sources: {
                orders: [{ type: 'super_admin' }],
                products: [{ type: 'super_admin' }],
                customers: [{ type: 'super_admin' }],
              },
            },
          },
        ],
      })
    }

    if (pathname === '/admin/store-management/daily-sync' && method === 'GET') {
      return sendJson(200, { enabled: false, running: false, report: null })
    }

    // Contact Channels endpoints under basePath
    if (pathname === '/admin/store-management/contact-channels' && method === 'GET') {
      return sendJson(200, {
        value: structuredClone(contactChannelsValue),
        version: contactChannelsVersion(),
        source: contactChannelsSource,
        updated_at: contactChannelsSource === 'contact_channels' ? '2026-12-21T08:00:00.000Z' : null,
        adoption_warning: null,
      })
    }

    if (pathname === '/admin/store-management/contact-channels' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.revision !== contactChannelsVersion()) {
        return sendJson(409, {
          code: 'CONFIG_CHANGED',
          message: 'Contact settings changed. Reload before saving.',
          revision: contactChannelsVersion(),
        })
      }
      contactChannelsValue = validateContactChannelsSettings(body.value)
      contactChannelsSource = 'contact_channels'
      contactChannelsSeq += 1
      return sendJson(200, {
        value: structuredClone(contactChannelsValue),
        version: contactChannelsVersion(),
        source: contactChannelsSource,
        updated_at: '2026-12-21T08:05:00.000Z',
        adoption_warning: null,
      })
    }

    // Store Settings & Email Log endpoints
    if (pathname === '/admin/store-management/website' && method === 'GET') {
      const records = Object.entries(websiteStore).map(([key, value]) => ({
        key,
        value,
        version: sha256Hex(value),
      }))
      return sendJson(200, { records })
    }

    if (pathname === '/admin/store-management/website' && method === 'POST') {
      const body = await readJsonBody(req)
      const key = String(body.key || '')
      const current = websiteStore[key] || {}
      if (body.revision !== sha256Hex(current)) {
        return sendJson(400, { message: 'This section changed. Reload it first.' })
      }
      const incoming = (body.value as Record<string, unknown>) || {}
      websiteStore[key] =
        key === 'homepage_settings' ? { ...current, ...incoming } : incoming
      return sendJson(200, { value: websiteStore[key] })
    }

    if (pathname === '/admin/store-management/payments' && method === 'GET') {
      return sendJson(200, {
        settings: {
          methods: [{ id: 'paypal', label: 'PayPal', enabled: true, sort_order: 1 }],
          ocean: { enabled: false },
          revision: 1,
        },
        environment: 'staging',
      })
    }

    if (pathname === '/admin/store-management/payment-connections' && method === 'GET') {
      return sendJson(200, {
        connections: { paypal: { configured: true }, ocean: { configured: false }, revision: 1 },
        can_edit: true,
        webhooks: {
          paypal: 'https://testmedusa.365d4u.com/hooks/payment/paypal_paypal',
          ocean: 'https://testmedusa.365d4u.com/webhooks/oceanpayment',
        },
        storefront_url: 'https://testmedusa.365d4u.com',
      })
    }

    if (
      (pathname === '/admin/store-management/reviews' ||
        pathname === '/admin/store-management/product-reviews') &&
      method === 'GET'
    ) {
      return sendJson(200, {
        settings: { enabled: true, require_approval: true, revision: 1 },
      })
    }

    if (pathname === '/admin/email-management' && method === 'GET') {
      if (url.searchParams.get('templates') === 'true') {
        return sendJson(200, { templates: [], revision: 1 })
      }
      return sendJson(200, {
        logs: [
          {
            id: 'eml_bp_01',
            template: 'order_placed',
            recipient: 'buyer@365d4u.com',
            subject: 'Order #BP1001 confirmed',
            state: 'sent',
            order_id: 'ord_bp_1001',
            order_number: '#BP1001',
            created_at: '2026-06-15T10:02:00.000Z',
          },
        ],
        count: 1,
        limit: 20,
        offset: 0,
      })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock endpoint ${method} ${pathname}` })
  })

  return { server, state, activeSids, revokedSids }
}

test('Admin Console Subpath (NEXT_PUBLIC_BASE_PATH=/test-admin) E2E Suite & Same-Domain Cookie Isolation', async t => {
  ensureSubpathProductionBuild()

  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const consoleOrigin = `http://localhost:${adminPort}`
  const subpathBaseUrl = `${consoleOrigin}${BASE_PATH}`

  const { server: mockServer, state, revokedSids } = createBasePathMockMedusa({
    consoleOrigin,
    expectedBffSecret: EXPECTED_BFF_SECRET,
  })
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
        NEXT_PUBLIC_BASE_PATH: BASE_PATH,
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: MEDUSA_ADMIN_EXTERNAL_URL,
        NEXT_PUBLIC_STOREFRONT_URL: 'https://testmedusa.365d4u.com',
        STAFF_CONSOLE_ORIGIN: consoleOrigin,
        STAFF_CONSOLE_BFF_SECRET: EXPECTED_BFF_SECRET,
        R2_UPLOAD_ORIGIN: R2_BP_ORIGIN,
        NEXT_PUBLIC_R2_UPLOAD_ORIGIN: R2_BP_ORIGIN,
        R2_UPLOAD_PATH_PREFIX: R2_BP_PREFIX,
        NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: R2_BP_PREFIX,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    await waitForHttp(`${subpathBaseUrl}/login`)

    // 1. Unauthenticated 307 redirect checks & security headers under /test-admin
    await t.test('1. Unauthenticated /test-admin returns exact 307 to /test-admin/login without double prefix', async () => {
      const rootRes = await fetch(subpathBaseUrl, { redirect: 'manual' })
      assert.equal(rootRes.status, 307, `Expected 307 from ${subpathBaseUrl}, got ${rootRes.status}`)
      assert.equal(
        rootRes.headers.get('location'),
        `${consoleOrigin}${BASE_PATH}/login`,
        'Redirect Location must be exact /test-admin/login without double prefix'
      )

      const ordersRes = await fetch(`${subpathBaseUrl}/orders?q=BP1001`, { redirect: 'manual' })
      assert.equal(ordersRes.status, 307)
      assert.equal(
        ordersRes.headers.get('location'),
        `${consoleOrigin}${BASE_PATH}/login?returnTo=%2Forders%3Fq%3DBP1001`,
        'returnTo must be stripped of /test-admin so post-login redirect never double-prefixes'
      )

      // Security headers remain intact on subpath responses
      const loginPageRes = await fetch(`${subpathBaseUrl}/login`)
      assert.equal(loginPageRes.status, 200)
      assert.equal(loginPageRes.headers.get('x-frame-options'), 'DENY')
      assert.equal(loginPageRes.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(loginPageRes.headers.get('x-content-type-options'), 'nosniff')
      // A delayed or missing login chunk must not strand staff on a skeleton.
      const loginHtml = await loginPageRes.text()
      assert.match(loginHtml, /<a\b[^>]*data-testid="login-feishu-iam-link"/)
      assert.ok(loginHtml.includes(`href="${BASE_PATH}/api/auth/iam/start?returnTo=%2F"`))
      assert.ok(!loginHtml.includes('login-config-loading'))

      // Invalid IAM callback redirects to /test-admin/login?iam_error=invalid_state
      const badCbRes = await fetch(`${subpathBaseUrl}/api/auth/iam/callback?code=bad`, {
        redirect: 'manual',
      })
      assert.equal(badCbRes.status, 302)
      assert.equal(
        badCbRes.headers.get('location'),
        `${consoleOrigin}${BASE_PATH}/login?iam_error=invalid_state`
      )
      const badCbSetCookie = badCbRes.headers.get('set-cookie') || ''
      const escapedBasePath = BASE_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      assert.match(badCbSetCookie, new RegExp(`d4u_console_iam_tx=;.*Path=${escapedBasePath};.*Max-Age=0`))
    })

    // Create Playwright context with network telemetry for zero root /api/* leaks
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)

    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    const seenApiRequests: Array<{ method: string; pathname: string; status: number }> = []
    const leakedRootApiRequests: Array<{ method: string; url: string; status: number }> = []
    const capturedR2Puts: Array<{ method: string; contentType: string | null }> = []

    await page.route('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/**', async route => {
      const req = route.request()
      capturedR2Puts.push({
        method: req.method(),
        contentType: req.headers()['content-type'] ?? null,
      })
      await route.fulfill({ status: 200, body: '' })
    })

    page.on('pageerror', err => pageErrors.push(err.message))
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('response', res => {
      const reqUrl = new URL(res.url())
      if (reqUrl.origin !== consoleOrigin) return
      if (reqUrl.pathname.startsWith('/api/')) {
        leakedRootApiRequests.push({
          method: res.request().method(),
          url: res.url(),
          status: res.status(),
        })
      } else if (reqUrl.pathname.startsWith(`${BASE_PATH}/api/`)) {
        seenApiRequests.push({
          method: res.request().method(),
          pathname: reqUrl.pathname,
          status: res.status(),
        })
      }
    })

    let loggedInSid = ''

    // 2. Same-domain native /app cookie isolation + full 365D IAM login under /test-admin
    await t.test('2. Full 365D IAM login under /test-admin sets Path=/test-admin d4u_console_iam_sid and ignores native /app d4u_staff_iam_sid', async () => {
      // Simulate Medusa native /app leaving d4u_staff_iam_sid at Path=/ on the same domain!
      await context.addCookies([
        {
          name: 'd4u_staff_iam_sid',
          value: 'native_medusa_app_sid_root',
          url: `${consoleOrigin}/`,
          httpOnly: true,
          sameSite: 'Lax',
        },
      ])

      // Visiting /test-admin/orders MUST still redirect to /test-admin/login?returnTo=%2Forders
      await page.goto(`${subpathBaseUrl}/orders`, { waitUntil: 'networkidle' })
      const loginParsed = new URL(page.url())
      assert.equal(loginParsed.pathname, `${BASE_PATH}/login`)
      assert.equal(loginParsed.searchParams.get('returnTo'), '/orders')

      // Verify IAM start anchor href uses /test-admin/api/auth/iam/start?returnTo=%2Forders
      const iamLink = page.locator('[data-testid="login-feishu-iam-link"]')
      await iamLink.waitFor({ state: 'visible' })
      const iamHref = await iamLink.getAttribute('href')
      assert.equal(iamHref, `${BASE_PATH}/api/auth/iam/start?returnTo=%2Forders`)

      // Click IAM login -> /test-admin/api/auth/iam/start -> mock backend -> /test-admin/api/auth/iam/callback -> /test-admin/orders
      await iamLink.click()
      await page.waitForURL(u => u.pathname === `${BASE_PATH}/orders`)
      await page.waitForSelector('[data-testid="orders-table"]')

      // Backend received returnTo=/orders (without /test-admin prefix)
      assert.equal(state.capturedIamStarts.length, 1)
      assert.equal(state.capturedIamStarts[0].client, 'console')
      assert.equal(state.capturedIamStarts[0].returnTo, '/orders')

      // Verify browser cookie d4u_console_iam_sid is strictly scoped to Path=/test-admin
      const subpathCookies = await context.cookies(`${subpathBaseUrl}/orders`)
      const consoleSidCookie = subpathCookies.find(c => c.name === 'd4u_console_iam_sid')
      assert.ok(consoleSidCookie, 'Expected d4u_console_iam_sid cookie after IAM callback')
      assert.equal(consoleSidCookie.path, BASE_PATH, 'Console IAM cookie MUST be scoped to Path=/test-admin')
      assert.equal(consoleSidCookie.httpOnly, true)
      assert.equal(consoleSidCookie.sameSite, 'Lax')
      assert.equal(subpathCookies.find(c => c.name === 'd4u_console_iam_tx'), undefined)
      loggedInSid = consoleSidCookie.value

      // Verify cookie NEVER leaks to storefront root /store/products or /account or /pay/token on the same domain!
      for (const storefrontPath of ['/', '/store/products', '/account/orders', '/pay/tok_123']) {
        const leaked = (await context.cookies(`${consoleOrigin}${storefrontPath}`)).filter(c =>
          ['d4u_console_iam_sid', 'd4u_console_iam_tx', 'd4u_admin_token'].includes(c.name)
        )
        assert.equal(
          leaked.length,
          0,
          `Admin console cookies MUST NEVER leak to same-domain path ${storefrontPath}: ${JSON.stringify(leaked)}`
        )
      }

      // Verify upstream Medusa requests used d4u_staff_iam_sid=<loggedInSid> (NEVER d4u_console_iam_sid or native_medusa_app_sid_root!)
      assert.ok(state.capturedUpstreamAuthChecks.length >= 2)
      for (const check of state.capturedUpstreamAuthChecks) {
        assert.equal(check.authorization, '', 'Must never send Authorization header in staff_iam mode')
        assert.equal(check.cookie, `d4u_staff_iam_sid=${loggedInSid}`)
        assert.equal(check.bffSecret, EXPECTED_BFF_SECRET)
        assert.equal(check.origin, consoleOrigin)
      }

      // Retired sidebar links/badges & topbar preferences button MUST NOT render; sidebar avatar menu works under /test-admin
      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
      assert.equal(await page.locator('[data-testid="switch-365d-apps-link"]').count(), 0)
      assert.equal(await page.locator('[data-testid="staff-auth-badge"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sidebar-locale-toggle"]').count(), 0)
      assert.equal(await page.locator('[data-testid="topbar-preferences-menu"]').count(), 0)
      assert.equal(await page.locator('header [data-testid="topbar-preferences-menu"]').count(), 0)
      const sidebarText = await page.locator('[data-testid="admin-sidebar"]').innerText()
      assert.equal(sidebarText.includes('365D IAM 已认证'), false)
      assert.equal(sidebarText.includes('切换 365D 应用'), false)

      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      await page.click('[data-testid="pref-theme-dark"]')
      assert.equal(
        await page.evaluate(() => document.documentElement.classList.contains('dark')),
        true
      )
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-theme-light"]')
      assert.equal(
        await page.evaluate(() => document.documentElement.classList.contains('dark')),
        false
      )
    })

    // 3. Visit all core pages + direct R2 product image upload under /test-admin and verify 0 root /api/* leaks
    await t.test('3. Orders, Products (+ /test-admin/api/admin/r2-media-upload/*), Tracking, Staff, and Store Settings all hit /test-admin/api/* with 0 errors', async () => {
      // Verify retired /test-admin/api/admin-upload returns 410 DIRECT_UPLOAD_REQUIRED
      const retiredRes = await fetch(`${subpathBaseUrl}/api/admin-upload`, {
        method: 'POST',
        headers: { Origin: consoleOrigin, Cookie: `d4u_console_iam_sid=${loggedInSid}` },
      })
      assert.equal(retiredRes.status, 410)
      assert.equal(((await retiredRes.json()) as { code?: string }).code, 'DIRECT_UPLOAD_REQUIRED')

      // 3a. Products page + real PNG direct R2 upload through /test-admin/api/admin/r2-media-upload/{prepare,complete}
      await page.goto(`${subpathBaseUrl}/products`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/products`)
      await page.waitForSelector('[data-testid="edit-product-btn-prod_bp_01"]')
      await page.click('[data-testid="edit-product-btn-prod_bp_01"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.waitForSelector('[data-testid="sales-channel-single-locked"]')
      assert.equal(
        await page.locator('[data-testid="sales-channel-locked-name"]').textContent(),
        'Subpath Storefront'
      )
      assert.equal(
        await page.locator('[data-testid="product-sales-channels-section"] button[role="checkbox"]').count(),
        0
      )
      await page.click('[data-testid="product-sheet-tab-media"]')
      await page.waitForSelector('[data-testid="product-image-file-input"]')
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'subpath-test.png',
        mimeType: 'image/png',
        buffer: VALID_PNG_BYTES,
      })
      // Wait for complete call to reach mock Medusa backend
      const uploadDeadline = Date.now() + 8_000
      while (state.capturedR2ImageCompletes.length === 0 && Date.now() < uploadDeadline) {
        await new Promise(r => setTimeout(r, 100))
      }
      assert.equal(state.capturedR2ImagePrepares.length, 1, 'Expected /test-admin/api/admin/r2-media-upload/prepare')
      assert.equal(state.capturedR2ImageCompletes.length, 1, 'Expected /test-admin/api/admin/r2-media-upload/complete')
      assert.equal(capturedR2Puts.length, 1, 'Expected direct browser PUT to R2')
      assert.equal(capturedR2Puts[0].method, 'PUT')
      assert.equal(state.capturedUploads.length, 0, 'Must NEVER relay image binaries to /admin/uploads')
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/r2-media-upload/prepare` && r.status === 200),
        'Expected 200 response from /test-admin/api/admin/r2-media-upload/prepare'
      )
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/r2-media-upload/complete` && r.status === 200),
        'Expected 200 response from /test-admin/api/admin/r2-media-upload/complete'
      )

      // 3b. Tracking & Attribution page
      await page.goto(`${subpathBaseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/analytics/tracking`)
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/tracking/overview` && r.status === 200),
        'Expected /test-admin/api/admin/tracking/overview 200'
      )

      // 3c. Staff Access page (Wave 1 local directory RBAC)
      await page.goto(`${subpathBaseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/settings/staff`)
      await page.waitForSelector('[data-testid="directory-sync-bar"]')
      assert.ok(
        seenApiRequests.some(
          r => r.pathname === `${BASE_PATH}/api/admin/staff-access/directory` && r.status === 200
        ),
        'Expected /test-admin/api/admin/staff-access/directory 200'
      )
      assert.ok(
        seenApiRequests.some(
          r => r.pathname === `${BASE_PATH}/api/admin/staff-access/roles` && r.status === 200
        ),
        'Expected /test-admin/api/admin/staff-access/roles 200'
      )
      assert.ok(
        seenApiRequests.some(
          r => r.pathname === `${BASE_PATH}/api/admin/staff-access/employees` && r.status === 200
        ),
        'Expected /test-admin/api/admin/staff-access/employees 200'
      )

      // 3d. Store Settings jump links -> Contact Channels Hub under basePath (zero duplicate editors!)
      await page.goto(`${subpathBaseUrl}/settings/store`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/settings/store`)
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/store-management/website` && r.status === 200),
        `Expected ${BASE_PATH}/api/admin/store-management/website 200`
      )
      assert.equal(await page.locator('[data-testid="crisp-toggle-card"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sms-rotation-editor"]').count(), 0)
      await page.waitForSelector('[data-testid="store-jump-contact-live-chat"]')
      assert.equal(
        await page.locator('[data-testid="store-jump-contact-live-chat"]').getAttribute('href'),
        `${BASE_PATH}/settings/contact-channels#live-chat`
      )
      assert.equal(
        await page.locator('[data-testid="store-jump-contact-sms"]').getAttribute('href'),
        `${BASE_PATH}/settings/contact-channels#sms`
      )
      await page.click('[data-testid="store-jump-contact-live-chat"]')
      await page.waitForURL(u => u.pathname === `${BASE_PATH}/settings/contact-channels`)
      await page.waitForSelector('[data-testid="contact-channels-panel"]')
      assert.ok(
        seenApiRequests.some(
          r => r.method === 'GET' && r.pathname === `${BASE_PATH}/api/admin/store-management/contact-channels` && r.status === 200
        ),
        `Expected GET ${BASE_PATH}/api/admin/store-management/contact-channels 200`
      )
      await page.click('[data-testid="live-chat-enabled-switch"]')
      await page.click('[data-testid="contact-channels-save-btn"]')
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="contact-channels-source-badge"]')?.textContent || ''
        return /独立配置生效中|Active Contact Hub/.test(badge)
      })
      assert.ok(
        seenApiRequests.some(
          r => r.method === 'POST' && r.pathname === `${BASE_PATH}/api/admin/store-management/contact-channels` && r.status === 200
        ),
        `Expected POST ${BASE_PATH}/api/admin/store-management/contact-channels 200`
      )

      // 3e. Payment Bills workbench + PDF export under basePath (/payment-bills, leaving /invoices free for legacy Nginx)
      await page.goto(`${subpathBaseUrl}/payment-bills`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/payment-bills`)
      await page.waitForSelector('[data-testid="payment-bills-table"]')
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/payment-bills` && r.status === 200),
        `Expected ${BASE_PATH}/api/admin/payment-bills 200`
      )
      await page.click('[data-testid="bill-checkbox-medusa_invoice:200099"]')
      await page.waitForSelector('[data-testid="bills-export-pdf-btn"]')
      const [pdfDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.click('[data-testid="bills-export-pdf-btn"]'),
      ])
      assert.equal(pdfDownload.suggestedFilename(), '365d4u-payment-bills.pdf')
      assert.ok(
        seenApiRequests.some(r => r.pathname === `${BASE_PATH}/api/admin/payment-bills/pdf` && r.status === 200),
        `Expected ${BASE_PATH}/api/admin/payment-bills/pdf 200`
      )

      // Assert zero root /api/* leaks, zero API errors, zero pageerror, zero console.error
      assert.deepEqual(
        leakedRootApiRequests,
        [],
        `Found misrouted requests to root /api/*: ${JSON.stringify(leakedRootApiRequests)}`
      )
      const failedSubpathApis = seenApiRequests.filter(r => r.status >= 400)
      assert.deepEqual(
        failedSubpathApis,
        [],
        `Unexpected failing /test-admin/api/* requests: ${JSON.stringify(failedSubpathApis)}`
      )
      assert.deepEqual(pageErrors, [], `Unexpected pageerror(s): ${JSON.stringify(pageErrors)}`)
      assert.deepEqual(consoleErrors, [], `Unexpected console.error(s): ${JSON.stringify(consoleErrors)}`)
    })

    // 4. Logout clears Path=/test-admin cookie & native /app d4u_staff_iam_sid MUST NOT re-authenticate /test-admin
    await t.test('4. Logout clears Path=/test-admin cookie, returns to /test-admin/login, and native /app d4u_staff_iam_sid does not resurrect session', async () => {
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="staff-logout-btn"]')
      await page.waitForURL(u => u.pathname === `${BASE_PATH}/login`)

      assert.equal(state.capturedLogouts.length, 1)
      assert.equal(state.capturedLogouts[0].cookie, `d4u_staff_iam_sid=${loggedInSid}`)
      assert.ok(revokedSids.has(loggedInSid), 'Upstream IAM session sid must be revoked on logout')

      const cookiesAfterLogout = await context.cookies(`${subpathBaseUrl}/orders`)
      assert.equal(
        cookiesAfterLogout.find(c => c.name === 'd4u_console_iam_sid'),
        undefined,
        'd4u_console_iam_sid must be cleared on logout'
      )
      // Native /app cookie at Path=/ is still present in the browser!
      const nativeAppCookie = cookiesAfterLogout.find(c => c.name === 'd4u_staff_iam_sid')
      assert.ok(nativeAppCookie, 'Native /app d4u_staff_iam_sid cookie should remain untouched in browser')
      assert.equal(nativeAppCookie.value, 'native_medusa_app_sid_root')

      // Visiting /test-admin and /test-admin/orders MUST redirect back to /test-admin/login (no resurrection!)
      await page.goto(`${subpathBaseUrl}/orders`, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/login`)

      await page.goto(subpathBaseUrl, { waitUntil: 'networkidle' })
      assert.equal(new URL(page.url()).pathname, `${BASE_PATH}/login`)

      // Verify ?sso_error=1 alert renders under basePath login route
      await page.goto(`${subpathBaseUrl}/login?sso_error=1`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="login-sso-error"]')
      const ssoText = await page.locator('[data-testid="login-sso-error"]').textContent()
      assert.ok(ssoText?.includes('飞书账号尚未开通运营台访问权限'), `Expected SSO error text, got ${ssoText}`)

      assert.deepEqual(leakedRootApiRequests, [])
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    })

    await context.close()
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 300))
      if (!nextProc.killed) nextProc.kill('SIGKILL')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
