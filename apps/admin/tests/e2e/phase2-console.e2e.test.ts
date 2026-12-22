import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const VALID_VIDEO_RECEIPT = `eyJmaWxlbmFtZSI6InZpZGVvLTEubXA0In0.${'V'.repeat(43)}`
const R2_E2E_ORIGIN = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com'
const R2_E2E_PREFIX = '/d4u-media/c365/medusa/pending-video/'

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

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
      // Wait for bind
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

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

/**
 * Strict Medusa 2.23.2 + 365D Staff IAM contract mock server.
 * Enforces real backend contracts:
 * - `status[]` array query param on GET /admin/products (rejects bare `status=`)
 * - non-empty `options` on POST /admin/products
 * - explicit `fields` projection on GET /admin/orders (omits `currency_code` unless requested!)
 * - strict `revision` optimistic lock on POST /admin/store-management/{reviews|product-reviews}
 * - 365D Staff IAM Cookie + BFF secret verification on /admin/uploads (no Bearer in IAM mode!)
 */
function createStrictContractMockMedusa(mockPortRef: { port: number }) {
  const state = {
    failNextProductsList503: false,
    failNextBatchSpecs503: false,
    delayNextBatchSpecs: false,
    releaseDelayedBatchSpecs: null as (() => void) | null,
    failNextCategoriesLoadMore503: false,
    delayNextCategoriesPage2: false,
    releaseDelayedCategoriesPage2: null as (() => void) | null,
    delayNextTagsPage2: false,
    releaseDelayedTagsPage2: null as (() => void) | null,
    failNextPendingLoadMore503: false,
    overrideNextPendingPage2Offset: null as number | null,
    delayNextPendingPage1: false,
    releaseDelayedPendingPage1: null as (() => void) | null,
    delayPolicyGetSection: null as 'reviews' | 'product-reviews' | null,
    releaseDelayedPolicyGet: null as (() => void) | null,
    failSinglePricingSpec503ForId: null as string | null,
    failSingleAttrs503ForId: null as string | null,
    failCustomerCards503ForId: null as string | null,
    delayPricingPutProductId: null as string | null,
    releaseDelayedPricingPut: null as (() => void) | null,
    delayVariantPostKey: null as string | null,
    releaseDelayedVariantPost: null as (() => void) | null,
    delayCustomerPostId: null as string | null,
    releaseDelayedCustomerPost: null as (() => void) | null,
    paginateCategories: true,
    paginateTags: true,
    paginatePendingStore: true,
    capturedVariantPuts: [] as Array<{ productId: string; variantId: string; body: Record<string, unknown> }>,
    capturedProductCreates: [] as Array<Record<string, unknown>>,
    capturedProductUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPricingPuts: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedAttrPosts: [] as Array<Record<string, unknown>>,
    capturedUploadHeaders: [] as Array<Record<string, string | undefined>>,
    capturedR2PrepareHeaders: [] as Array<Record<string, string | undefined>>,
    capturedR2PrepareBodies: [] as Array<Record<string, unknown>>,
    capturedR2CompleteBodies: [] as Array<Record<string, unknown>>,
    capturedR2VideoCalls: [] as Array<{ method: string; bytes: number; body: Record<string, unknown> }>,
    failNextR2Prepare429: false,
    failNextR2Prepare503RawR2: false,
    failNextR2VideoComplete502RawR2: false,
    delayNextR2Complete: false,
    releaseDelayedR2Complete: null as (() => void) | null,
    delayNextMediaSave: false,
    releaseDelayedMediaSave: null as (() => void) | null,
    capturedReviewPosts: [] as Array<{ section: string; body: Record<string, unknown> }>,
    capturedSettingsPosts: [] as Array<{ section: string; body: Record<string, unknown> }>,
    r2PutReceived: 0,
  }

  const categories: Array<Record<string, unknown>> = [
    {
      id: 'pcat_pendants',
      name: 'Custom Pendants',
      handle: 'custom-pendants',
      description: 'Bespoke pendants',
      is_active: true,
      is_internal: false,
      rank: 0,
      parent_category_id: null,
      products: [{ id: 'prod_01' }],
    },
    {
      id: 'pcat_chains',
      name: 'Cuban & Tennis Chains',
      handle: 'cuban-tennis-chains',
      description: 'Moissanite chains',
      is_active: true,
      is_internal: false,
      rank: 1,
      parent_category_id: null,
      products: [{ id: 'prod_02' }],
    },
  ]

  const extraPage2Category: Record<string, unknown> = {
    id: 'pcat_page2_charms',
    name: 'Page 2 Custom Charms',
    handle: 'page-2-custom-charms',
    description: 'Second page category',
    is_active: true,
    is_internal: false,
    rank: 2,
    parent_category_id: null,
    products: [],
  }

  const tags = [
    { id: 'ptag_best', value: 'best-seller' },
    { id: 'ptag_custom', value: 'bespoke' },
  ]
  const extraPage2Tag = { id: 'ptag_205', value: 'vip-205-tag' }

  const products: Array<Record<string, unknown>> = [
    {
      id: 'prod_01',
      title: '14K Iced Brush Name Pendant',
      subtitle: 'Handcrafted VVS Moissanite',
      handle: '14k-iced-brush-name-pendant',
      status: 'published',
      description: 'Signature bespoke pendant.',
      thumbnail: 'https://img.3654u.top/existing-cover.png',
      images: [
        { id: 'img_existing_1', url: 'https://img.3654u.top/existing-cover.png' },
      ],
      categories: [{ id: 'pcat_pendants', name: 'Custom Pendants', handle: 'custom-pendants' }],
      tags: [{ id: 'ptag_best', value: 'best-seller' }],
      variants: [
        {
          id: 'var_01',
          title: '14K Yellow Gold',
          sku: 'PEND-14K-YG',
          prices: [{ id: 'pr_01_usd', currency_code: 'usd', amount: 1280 }],
        },
      ],
      metadata: {
        seo_preserved: 'ok',
        legacy: {
          specifications: '14K Gold',
          short_description: 'Custom pendant',
          personal_summary: '2D+3D',
          checkout_summary: '14 days',
          cd_no: 'CD-01',
          is_semi: false,
          is_ready_to_ship: false,
          semi_deposit: false,
          full_payment_only: false,
          semi_full_payment_only: false,
          show_on_checkout: true,
          sort: 10,
          video: '',
        },
      },
    },
    {
      id: 'prod_02',
      title: 'S925 Moissanite Tennis Bracelet',
      subtitle: 'Multi-Currency Retail Piece',
      handle: 's925-moissanite-tennis-bracelet',
      status: 'published',
      description: 'Ready-to-ship bracelet with EUR + Regional + Tiered + JPY variants.',
      thumbnail: 'https://img.3654u.top/bracelet-orig.png',
      images: [
        { id: 'img_bracelet_orig', url: 'https://img.3654u.top/bracelet-orig.png' },
      ],
      categories: [{ id: 'pcat_chains', name: 'Cuban & Tennis Chains', handle: 'cuban-tennis-chains' }],
      tags: [],
      variants: [
        {
          id: 'var_02_multi',
          title: '7 inch Multi-Currency',
          sku: 'TB-S925-7',
          prices: [
            { id: 'pr_usd_base', currency_code: 'usd', amount: 249, rules: {} },
            { id: 'pr_eur_base', currency_code: 'eur', amount: 225 },
            { id: 'pr_usd_reg', currency_code: 'usd', amount: 240, rules: { region_id: 'reg_us' } },
            { id: 'pr_usd_subtotal', currency_code: 'usd', amount: 215, rules: { item_subtotal: '200' } },
          ],
        },
        {
          id: 'var_02_jpy',
          title: '8 inch Japan Exclusive',
          sku: 'TB-S925-JP',
          prices: [{ id: 'pr_jpy_only', currency_code: 'jpy', amount: 42000 }],
        },
      ],
      metadata: {
        legacy: {
          specifications: 'S925 Silver',
          short_description: 'In stock',
          personal_summary: '',
          checkout_summary: '',
          cd_no: '',
          is_semi: false,
          is_ready_to_ship: true,
          semi_deposit: false,
          full_payment_only: true,
          semi_full_payment_only: true,
          show_on_checkout: false,
          sort: 15,
          video: 'https://img.3654u.top/existing-video.mp4',
        },
      },
    },
    {
      id: 'prod_03_proposed',
      title: 'Pending Approval Ring',
      subtitle: 'Proposed Status Test',
      handle: 'pending-approval-ring',
      status: 'proposed',
      description: 'Must retain proposed status when only title is edited.',
      thumbnail: null,
      images: [],
      categories: [],
      tags: [],
      variants: [{ id: 'var_03', title: 'Default', sku: 'RING-PROP', prices: [] }],
      metadata: { requires_quote: true, legacy: {} },
    },
    {
      id: 'prod_04_highcustom',
      title: 'Legacy High Custom Pendant',
      subtitle: 'Unconfigured High-Custom Category Piece',
      handle: 'legacy-high-custom-pendant',
      status: 'published',
      description: 'Identified via metadata.legacy.category_slugs high-custom without explicit spec.',
      thumbnail: null,
      images: [],
      categories: [],
      tags: [],
      variants: [{ id: 'var_04', title: 'Default', sku: 'HC-LEG', prices: [{ id: 'pr_04', currency_code: 'usd', amount: 500 }] }],
      metadata: { legacy: { category_slugs: ['high-custom'], is_ready_to_ship: false } },
    },
    {
      id: 'prod_05_semi_rts',
      title: 'Semi Ready To Ship Ring',
      subtitle: 'Semi Ready-To-Ship Standard Piece',
      handle: 'semi-ready-to-ship-ring',
      status: 'published',
      description: 'legacy.is_semi=true + is_ready_to_ship=true MUST classify as standard once categories complete.',
      thumbnail: null,
      images: [],
      categories: [],
      tags: [],
      variants: [{ id: 'var_05', title: 'Default', sku: 'SEMI-RTS', prices: [{ id: 'pr_05', currency_code: 'usd', amount: 310 }] }],
      metadata: { legacy: { is_semi: true, is_ready_to_ship: true } },
    },
  ]

  const pricingSpecs: Record<string, Record<string, unknown>> = {
    prod_01: {
      product_id: 'prod_01',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: 'Original note',
      self_serve_deposit_enabled: false,
      updated_at: '2026-12-15T12:00:00.000Z',
    },
  }

  const customers: Array<Record<string, unknown>> = [
    {
      id: 'cus_marcus',
      email: 'marcus.j@gmail.com',
      first_name: 'Marcus',
      last_name: 'Johnson',
      phone: '+1 305-555-0198',
      has_account: true,
      created_at: '2026-11-05T14:20:00.000Z',
      addresses: [
        {
          id: 'addr_1',
          first_name: 'Marcus',
          last_name: 'Johnson',
          address_1: '880 Brickell Ave',
          city: 'Miami',
          province: 'FL',
          postal_code: '33131',
          country_code: 'us',
          is_default_shipping: true,
        },
      ],
    },
  ]

  const customOrders = [
    {
      id: 'co_marcus_01',
      order_no: 'CO-20261216-018',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: '14K Name Pendant',
      status: 'active',
      current_stage: 2,
      stage_started: true,
      currency_code: 'usd',
      product_total_cents: 30000,
      shipping_fee_cents: 1420,
      paid_total_cents: 26000,
      refunded_total_cents: 1250,
      created_at: '2026-12-12T10:00:00.000Z',
    },
  ]

  const nativeOrders = [
    { id: 'ord_jpy', display_id: 601, status: 'pending', currency_code: 'jpy', total: 42000, created_at: '2026-12-10T10:00:00.000Z' },
    { id: 'ord_kwd', display_id: 602, status: 'requires_action', currency_code: 'kwd', total: 12.5, created_at: '2026-12-11T10:00:00.000Z' },
    { id: 'ord_usd', display_id: 603, status: 'completed', currency_code: 'usd', total: 249.5, created_at: '2026-12-12T10:00:00.000Z' },
    { id: 'ord_nocur', display_id: 604, status: 'archived', currency_code: '', total: 8800, created_at: '2026-12-13T10:00:00.000Z' },
  ]

  const paymentCards = [
    {
      id: 'pc_1',
      card_no: 'PC-20261216-101',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      status: 'open',
      effective_status: 'open',
      currency_code: 'usd',
      total_amount_cents: 34000,
      created_at: '2026-12-16T08:00:00.000Z',
    },
  ]

  const storeReviewStore = {
    revision: 3,
    settings: { revision: 1, require_approval: false, blocked_words: ['scam'] },
    reviews: [
      {
        id: 'rev_p1',
        reviewer_name: 'Devon K.',
        email: 'devon@example.com',
        title: 'Great ring',
        content: 'Original text before external edit.',
        rating: 5,
        status: 'pending',
        review_kind: 'store-reviews',
        review_date: '2026-12-16T11:20:00.000Z',
        media: [],
        helpful_count: 0,
      },
      {
        id: 'rev_p2',
        reviewer_name: 'Spam Bot',
        email: 'bot@spam.invalid',
        title: 'Spam link',
        content: 'Spam content',
        rating: 1,
        status: 'pending',
        review_kind: 'store-reviews',
        review_date: '2026-12-16T10:15:00.000Z',
        media: [],
        helpful_count: 0,
      },
    ] as Array<Record<string, unknown>>,
    page2PendingItem: {
      id: 'rev_p3_page2',
      reviewer_name: 'Page Two Buyer',
      email: 'p2@example.com',
      title: 'Second page pending',
      content: 'Pending item on page 2',
      rating: 4,
      status: 'pending',
      review_kind: 'store-reviews',
      review_date: '2026-12-16T08:00:00.000Z',
      media: [],
      helpful_count: 0,
    } as Record<string, unknown>,
  }

  const productReviewStore = {
    revision: 5,
    settings: { revision: 2, require_approval: true, blocked_words: ['fake'] },
    reviews: [
      {
        id: 'qa_root_1',
        reviewer_name: 'Marcus J.',
        title: '',
        content: 'Lead time for 14K custom piece?',
        rating: null,
        status: 'approved',
        review_kind: 'product-comments',
        product_id: 'prod_01',
        parent_id: '',
        review_date: '2026-12-15T10:00:00.000Z',
        media: [],
      },
      {
        id: 'wp-comment-77',
        reviewer_name: '365D4U',
        title: '',
        content: 'Legacy verified WP reply.',
        rating: null,
        status: 'approved',
        review_kind: 'product-comments',
        product_id: 'prod_01',
        parent_id: 'qa_root_1',
        review_date: '2026-12-15T11:00:00.000Z',
        media: [],
      },
      {
        id: 'qa_crosspage_reply',
        reviewer_name: 'Buyer Followup',
        title: '',
        content: 'Cross-page reply whose parent is missing.',
        rating: null,
        status: 'approved',
        review_kind: 'product-comments',
        product_id: 'prod_01',
        parent_id: 'qa_parent_on_other_page',
        review_date: '2026-12-16T09:00:00.000Z',
        media: [],
      },
    ] as Array<Record<string, unknown>>,
  }

  let nextProdSeq = 100
  let nextReplySeq = 200

  function resolveActor(req: http.IncomingMessage): {
    role: 'superadmin' | 'staff_pages'
    mode: 'staff_iam' | 'bearer'
    email: string
    name: string
  } | null {
    const cookie = req.headers.cookie || ''
    const auth = req.headers.authorization || ''
    if (cookie.includes('d4u_staff_iam_sid=iam_sid_superadmin')) {
      // Strictly enforce IAM invariant: NO Authorization header allowed in staff_iam mode!
      if (auth) return null
      if (req.headers['x-d4u-console-bff-secret'] !== 'test-bff-secret-phase2') return null
      return { role: 'superadmin', mode: 'staff_iam', email: 'wilson@365d4u.com', name: 'Wilson' }
    }
    if (auth === 'Bearer tok_superadmin') {
      return { role: 'superadmin', mode: 'bearer', email: 'wilson@365d4u.com', name: 'Wilson' }
    }
    if (auth === 'Bearer tok_staff_pages') {
      return { role: 'staff_pages', mode: 'bearer', email: 'ada@365d4u.com', name: 'Ada' }
    }
    return null
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, data: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...(extraHeaders || {}) })
      res.end(JSON.stringify(data))
    }

    if (pathname === '/mock-r2-put') {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'PUT, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      if (method === 'OPTIONS') {
        res.writeHead(204)
        return res.end()
      }
      if (method === 'PUT') {
        const raw = await readRawBody(req)
        state.r2PutReceived += raw.byteLength
        res.writeHead(200)
        return res.end('OK')
      }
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
      if (body.email === 'wilson@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_superadmin' })
      }
      if (body.email === 'ada@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_staff_pages' })
      }
      return sendJson(401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' })
    }

    const actor = resolveActor(req)
    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    const iamRefreshHeaders =
      actor.mode === 'staff_iam' ? { 'x-d4u-staff-iam-max-age-ms': '43200000' } : undefined

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      const isSuper = actor.role === 'superadmin'
      return sendJson(
        200,
        {
          grant: {
            enabled: true,
            super_admin: isSuper,
            pages: [
              'orders',
              'custom-orders',
              'products',
              'customers',
              'reviews',
              'product-reviews',
            ],
            create_invoices: isSuper,
            manage_payment_limit: isSuper,
            custom_order_role: isSuper ? 'admin' : 'staff',
          },
          auth_provider: actor.mode === 'staff_iam' ? 'staff_iam' : 'emailpass',
          iam_profile: { subject: `sub_${actor.name}`, display_name: actor.name, email: actor.email, avatar_url: null },
          pages: [],
        },
        iamRefreshHeaders
      )
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(
        200,
        { user: { id: 'usr_1', email: actor.email, first_name: actor.name, last_name: '' } },
        iamRefreshHeaders
      )
    }

    // Uploads (P1-10 IAM + CSRF + magic bytes)
    if (pathname === '/admin/uploads' && method === 'POST') {
      const raw = await readRawBody(req)
      assert.ok(raw.byteLength > 0)
      state.capturedUploadHeaders.push({
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
        bffSecret: req.headers['x-d4u-console-bff-secret'] as string | undefined,
        origin: req.headers.origin,
      })
      return sendJson(
        200,
        { files: [{ id: 'file_new_1', url: 'https://img.3654u.top/new-uploaded.png' }] },
        iamRefreshHeaders
      )
    }

    // Direct R2 image upload control plane (prepare & complete — JSON only!)
    if (pathname === '/admin/r2-media-upload/prepare' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedR2PrepareHeaders.push({
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
        bffSecret: req.headers['x-d4u-console-bff-secret'] as string | undefined,
        origin: req.headers.origin,
        contentType: req.headers['content-type'] as string | undefined,
      })
      state.capturedR2PrepareBodies.push(body)
      if (state.failNextR2Prepare429) {
        state.failNextR2Prepare429 = false
        return sendJson(
          429,
          { code: 'RATE_LIMITED', message: 'Too many image upload requests.' },
          { ...iamRefreshHeaders, 'Retry-After': '45' }
        )
      }
      if (state.failNextR2Prepare503RawR2) {
        state.failNextR2Prepare503RawR2 = false
        return sendJson(
          503,
          { code: 'MEDIA_UPLOAD_UNAVAILABLE', message: 'R2 uploads are currently unavailable.' },
          iamRefreshHeaders
        )
      }
      const mime = String(body.content_type || 'image/webp')
      const extMap: Record<string, string> = {
        'image/webp': 'webp',
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/gif': 'gif',
      }
      const ext = extMap[mime] || 'webp'
      return sendJson(
        200,
        {
          upload_url: `https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.${ext}?X-Amz-Signature=phase2mock`,
          method: 'PUT',
          headers: { 'Content-Type': mime },
          upload_ticket: `eyJzY29wZSI6ImFkbWluLXByb2R1Y3QifQ.${'B'.repeat(43)}`,
          expires_in_seconds: 300,
        },
        iamRefreshHeaders
      )
    }

    if (pathname === '/admin/r2-media-upload/complete' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedR2CompleteBodies.push(body)
      if (state.delayNextR2Complete) {
        state.delayNextR2Complete = false
        await new Promise<void>(resolve => {
          state.releaseDelayedR2Complete = resolve
        })
      }
      return sendJson(
        200,
        {
          url: 'https://img.3654u.top/c365/medusa/extra-01J00000000000000000000000.webp',
          key: 'c365/medusa/extra-01J00000000000000000000000.webp',
          content_type: 'image/webp',
          size_bytes: 100,
        },
        iamRefreshHeaders
      )
    }

    // R2 video upload
    if (pathname === '/admin/r2-video-upload' && method === 'POST') {
      const raw = await readRawBody(req)
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      } catch {
        // non-JSON
      }
      state.capturedR2VideoCalls.push({ method, bytes: raw.byteLength, body })
      if (body.action === 'prepare') {
        return sendJson(200, {
          url: `${R2_E2E_ORIGIN}/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4?X-Amz-Signature=phase2vid`,
          headers: { 'content-type': 'video/mp4' },
          receipt: VALID_VIDEO_RECEIPT,
        })
      }
      if (body.action === 'complete') {
        if (state.failNextR2VideoComplete502RawR2) {
          state.failNextR2VideoComplete502RawR2 = false
          return sendJson(502, {
            code: 'VIDEO_CONFIRM_FAILED',
            message: 'R2 video upload could not be confirmed. Please try again.',
          })
        }
        return sendJson(200, {
          url: 'https://img.3654u.top/c365/medusa/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4',
          type: 'video',
        })
      }
      return sendJson(400, { message: 'Invalid R2 action' })
    }

    // Minimal Medusa 2.23.2 store/channel/location stubs for Phase 4B catalog integration
    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [
          {
            id: 'store_365d',
            name: '365D4U Store',
            default_sales_channel_id: 'sc_storefront',
            default_location_id: 'sloc_warehouse',
          },
        ],
        count: 1,
      })
    }
    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, {
        sales_channels: [
          { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: false },
          { id: 'sc_storefront', name: '365D4U Storefront', is_disabled: false },
        ],
        count: 2,
      })
    }
    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, {
        stock_locations: [{ id: 'sloc_warehouse', name: '365D4U Warehouse' }],
        count: 1,
      })
    }

    // Categories & Tags (P2-1 pagination error + P2-2 >200 Load More & server search + delay hooks)
    if (pathname === '/admin/product-categories' && method === 'GET') {
      const offsetParam = Number(url.searchParams.get('offset') || '0')
      if (state.paginateCategories) {
        if (offsetParam > 0) {
          if (state.delayNextCategoriesPage2) {
            state.delayNextCategoriesPage2 = false
            await new Promise<void>(resolve => {
              state.releaseDelayedCategoriesPage2 = resolve
            })
          }
          if (state.failNextCategoriesLoadMore503) {
            state.failNextCategoriesLoadMore503 = false
            return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Categories page 2 503' })
          }
          return sendJson(200, {
            product_categories: [extraPage2Category],
            count: categories.length + 1,
          })
        }
        return sendJson(200, {
          product_categories: categories,
          count: categories.length + 1,
        })
      }
      return sendJson(200, { product_categories: categories, count: categories.length })
    }
    if (pathname === '/admin/product-tags' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const offsetParam = Number(url.searchParams.get('offset') || '0')
      const allTags = [...tags, extraPage2Tag]
      if (q) {
        const matched = allTags.filter(tg => tg.value.toLowerCase().includes(q))
        return sendJson(200, { product_tags: matched, count: matched.length })
      }
      if (state.paginateTags) {
        if (offsetParam > 0) {
          if (state.delayNextTagsPage2) {
            state.delayNextTagsPage2 = false
            await new Promise<void>(resolve => {
              state.releaseDelayedTagsPage2 = resolve
            })
          }
          return sendJson(200, { product_tags: [extraPage2Tag], count: allTags.length })
        }
        return sendJson(200, { product_tags: tags, count: allTags.length })
      }
      return sendJson(200, { product_tags: allTags, count: allTags.length })
    }

    // Products GET (STRICT Medusa 2.23.2 status[] array enforcement!)
    if (pathname === '/admin/products' && method === 'GET') {
      if (state.failNextProductsList503) {
        state.failNextProductsList503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Products 503' })
      }
      // P1-2: Medusa 2.23.2 REJECTS bare `status=published`! Must be `status[]=published`!
      if (url.searchParams.has('status')) {
        return sendJson(400, {
          type: 'invalid_data',
          message: "Invalid request: Field 'status' Expected type: 'array'",
        })
      }
      const statuses = url.searchParams.getAll('status[]')
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const filtered = products.filter(p => {
        if (statuses.length > 0 && !statuses.includes(String(p.status || ''))) return false
        if (q && !`${p.title} ${p.handle}`.toLowerCase().includes(q)) return false
        return true
      })
      return sendJson(200, { products: filtered, count: filtered.length, limit: 20, offset: 0 })
    }

    // Products POST create (STRICT Medusa 2.23.2 required options!)
    if (pathname === '/admin/products' && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      const options = body.options
      if (!Array.isArray(options) || options.length === 0) {
        return sendJson(400, {
          type: 'invalid_data',
          message: `Product options are not provided for: [${String(body.title || '')}].`,
        })
      }
      state.capturedProductCreates.push(body)
      const created = {
        id: `prod_created_${nextProdSeq++}`,
        title: String(body.title || ''),
        subtitle: body.subtitle ?? null,
        handle: String(body.handle || 'created-item'),
        status: String(body.status || 'draft'),
        description: body.description ?? null,
        thumbnail: null,
        images: [],
        categories: [],
        tags: [],
        variants: [{ id: 'var_created_1', title: 'Default', sku: 'NEW-SKU', prices: [] }],
        metadata: { legacy: {} },
      }
      products.unshift(created)
      return sendJson(200, { product: created })
    }

    const prodMatch = /^\/admin\/products\/([^/]+)$/.exec(pathname)
    if (prodMatch && method === 'GET') {
      const found = products.find(p => p.id === prodMatch[1])
      if (!found) return sendJson(404, { message: 'Not found' })
      return sendJson(200, { product: found })
    }
    if (prodMatch && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      if (state.delayNextMediaSave && Array.isArray(body.images)) {
        state.delayNextMediaSave = false
        await new Promise<void>(resolve => {
          state.releaseDelayedMediaSave = resolve
        })
      }
      state.capturedProductUpdates.push({ id: prodMatch[1], body })
      const idx = products.findIndex(p => p.id === prodMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Not found' })
      products[idx] = { ...products[idx], ...body }
      return sendJson(200, { product: products[idx] })
    }

    // Variant update (P0-1 + P0-5 realistic stripped Medusa projection + P1-6 delay hook)
    const variantMatch = /^\/admin\/products\/([^/]+)\/variants\/([^/]+)$/.exec(pathname)
    if (variantMatch && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      const key = `${variantMatch[1]}:${variantMatch[2]}`
      if (state.delayVariantPostKey === key) {
        await new Promise<void>(resolve => {
          state.releaseDelayedVariantPost = resolve
        })
      }
      state.capturedVariantPuts.push({ productId: variantMatch[1], variantId: variantMatch[2], body })
      const idx = products.findIndex(p => p.id === variantMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const variants = (prod.variants as Array<Record<string, unknown>>).map(v => {
        if (v.id !== variantMatch[2]) return v
        // Realistic Medusa pricing-module semantics: when an existing price by `id` omits `rules`,
        // Medusa preserves its existing multi-condition rules in DB instead of wiping them!
        const prevPrices = (v.prices as Array<Record<string, unknown>>) || []
        const prevById = new Map(prevPrices.filter(p => p.id).map(p => [String(p.id), p]))
        const incomingPrices = Array.isArray(body.prices)
          ? (body.prices as Array<Record<string, unknown>>)
          : []
        const mergedPrices = incomingPrices.map(p => {
          const existing = p.id ? prevById.get(String(p.id)) : undefined
          if (existing && !('rules' in p) && existing.rules !== undefined) {
            return { ...p, rules: existing.rules }
          }
          return p
        })
        return { ...v, prices: mergedPrices }
      })
      products[idx] = { ...prod, variants }
      // P0-5 STRICT MEDUSA CONTRACT: POST /admin/products/:id/variants/:vid returns product WITHOUT categories/tags!
      const strippedProduct = { ...products[idx] }
      delete strippedProduct.categories
      delete strippedProduct.tags
      return sendJson(200, { product: strippedProduct })
    }

    // Batch product-specs (P1-9 with stale snapshot delay hook)
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      if (state.failNextBatchSpecs503) {
        state.failNextBatchSpecs503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Batch pricing 503' })
      }
      const ids = (url.searchParams.get('product_ids') || '').split(',').filter(Boolean)
      const specsSnapshot: Record<string, unknown> = {}
      for (const id of ids) {
        if (pricingSpecs[id]) specsSnapshot[id] = { ...pricingSpecs[id] }
      }
      if (state.delayNextBatchSpecs) {
        state.delayNextBatchSpecs = false
        await new Promise<void>(resolve => {
          state.releaseDelayedBatchSpecs = resolve
        })
      }
      return sendJson(200, { specs: specsSnapshot })
    }

    const specMatch = /^\/admin\/custom-orders\/product-specs\/([^/]+)$/.exec(pathname)
    if (specMatch && method === 'GET') {
      const pid = specMatch[1]
      if (state.failSinglePricingSpec503ForId === pid) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Single pricing spec 503' })
      }
      const existing = pricingSpecs[pid] || null
      const resolved = existing || {
        pricing_mode: 'standard',
        currency_code: 'usd',
        deposit_cents: null,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      }
      return sendJson(200, {
        product_id: pid,
        spec: existing,
        resolved_pricing: resolved,
        source: existing ? 'spec' : 'default_standard',
      })
    }
    if (specMatch && method === 'PUT') {
      const pid = specMatch[1]
      const body = await readJsonBody(req)
      if (state.delayPricingPutProductId === pid) {
        await new Promise<void>(resolve => {
          state.releaseDelayedPricingPut = resolve
        })
      }
      state.capturedPricingPuts.push({ productId: pid, body })
      const depositCents =
        body.pricing_mode === 'custom_quote' &&
        typeof body.deposit_cents === 'number' &&
        Number.isSafeInteger(body.deposit_cents) &&
        body.deposit_cents > 0
          ? body.deposit_cents
          : null
      // Mirror real Wave 1 backend default-on semantics: omitted flag defaults to true when deposit > 0
      const selfServeEnabled =
        body.pricing_mode === 'custom_quote' && depositCents !== null
          ? typeof body.self_serve_deposit_enabled === 'boolean'
            ? body.self_serve_deposit_enabled
            : true
          : false
      const saved = {
        ...body,
        deposit_cents: depositCents,
        self_serve_deposit_enabled: selfServeEnabled,
        product_id: pid,
        updated_at: '2026-12-16T15:00:00.000Z',
      }
      pricingSpecs[pid] = saved
      return sendJson(200, { product_id: pid, spec: saved })
    }

    // Product attributes (P0-3)
    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      const pid = url.searchParams.get('id') || ''
      if (state.failSingleAttrs503ForId === pid) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Attributes 503' })
      }
      const found = products.find(p => p.id === pid)
      if (!found) return sendJson(404, { message: 'Not found' })
      return sendJson(200, { product: found, attributes: (found.metadata as Record<string, unknown>)?.legacy || {} })
    }
    if (pathname === '/admin/store-management/product-attributes' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedAttrPosts.push(body)
      return sendJson(200, { product: products[0] })
    }

    // Customers & orders & cards
    if (pathname === '/admin/customer-tools/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = q
        ? customers.filter(c =>
            [c.email, c.first_name, c.last_name, c.phone]
              .filter(Boolean)
              .some(v => String(v).toLowerCase().includes(q))
          )
        : customers
      const authorizedKinds =
        actor.role === 'superadmin' ? ['standard', 'custom', 'invoice'] : []
      return sendJson(200, {
        customers: filtered.map(c => ({
          id: c.id,
          email: c.email ?? null,
          first_name: c.first_name ?? null,
          last_name: c.last_name ?? null,
          company_name: c.company_name ?? null,
          phone: c.phone ?? null,
          has_account: Boolean(c.has_account),
          created_at: c.created_at ?? new Date().toISOString(),
          updated_at: c.updated_at ?? c.created_at ?? new Date().toISOString(),
          order_count: authorizedKinds.length > 0 ? nativeOrders.length + customOrders.length : null,
        })),
        count: filtered.length,
        limit: 20,
        offset: 0,
        can_preview_orders: authorizedKinds.length > 0,
        authorized_order_kinds: authorizedKinds,
      })
    }
    if (pathname === '/admin/customers' && method === 'GET') {
      return sendJson(200, { customers, count: customers.length, limit: 20, offset: 0 })
    }
    const cusMatch = /^\/admin\/customers\/([^/]+)$/.exec(pathname)
    if (cusMatch && method === 'GET') {
      const found = customers.find(c => c.id === cusMatch[1])
      if (!found) return sendJson(404, { message: 'Not found' })
      return sendJson(200, { customer: found })
    }
    if (cusMatch && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const cid = cusMatch[1]
      const body = await readJsonBody(req)
      if (state.delayCustomerPostId === cid) {
        await new Promise<void>(resolve => {
          state.releaseDelayedCustomerPost = resolve
        })
      }
      const idx = customers.findIndex(c => c.id === cid)
      customers[idx] = { ...customers[idx], ...body }
      return sendJson(200, { customer: customers[idx] })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      return sendJson(200, { orders: customOrders, count: customOrders.length, limit: 50, offset: 0 })
    }
    // P1-4: STRICT Medusa default projection — omit currency_code unless explicitly requested in `fields`!
    if (pathname === '/admin/orders' && method === 'GET') {
      const fields = url.searchParams.get('fields') || ''
      const includeCurrency = fields.split(',').map(s => s.trim()).includes('currency_code')
      const projected = nativeOrders.map(o =>
        includeCurrency ? o : { id: o.id, display_id: o.display_id, status: o.status, total: o.total, created_at: o.created_at }
      )
      return sendJson(200, { orders: projected, count: projected.length, limit: 50, offset: 0 })
    }
    if (pathname === '/admin/payment-cards' && method === 'GET') {
      const cid = url.searchParams.get('customer_id') || ''
      if (state.failCustomerCards503ForId === cid) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Payment cards 503' })
      }
      return sendJson(200, { payment_cards: paymentCards, count: paymentCards.length, limit: 50, offset: 0 })
    }

    // Reviews & Product Q&A (STRICT revision check!)
    const revMatch = /^\/admin\/store-management\/(reviews|product-reviews)$/.exec(pathname)
    if (revMatch) {
      const sec = revMatch[1]
      const store = sec === 'reviews' ? storeReviewStore : productReviewStore
      const kind = sec === 'product-reviews' ? 'product-comments' : 'store-reviews'

      if (method === 'GET') {
        if (url.searchParams.get('settings') === 'true') {
          const settingsSnapshot = {
            ...store.settings,
            blocked_words: [...store.settings.blocked_words],
          }
          if (state.delayPolicyGetSection === sec) {
            state.delayPolicyGetSection = null
            await new Promise<void>(resolve => {
              state.releaseDelayedPolicyGet = resolve
            })
          }
          return sendJson(200, { settings: settingsSnapshot })
        }
        const statusF = url.searchParams.get('status') || ''
        const offsetParam = Number(url.searchParams.get('offset') || '0')
        const filtered = store.reviews.filter(r => !statusF || (r.status || 'approved') === statusF)
        // P0-4 + P2-1: Simulate multi-page pending store reviews for Load More 503, offset mismatch, and paused reload
        if (sec === 'reviews' && statusF === 'pending' && state.paginatePendingStore) {
          if (offsetParam > 0) {
            if (state.failNextPendingLoadMore503) {
              state.failNextPendingLoadMore503 = false
              return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Pending page 2 503' })
            }
            const returnedOffset =
              state.overrideNextPendingPage2Offset !== null
                ? state.overrideNextPendingPage2Offset
                : offsetParam
            state.overrideNextPendingPage2Offset = null
            return sendJson(200, {
              kind,
              reviews: [storeReviewStore.page2PendingItem],
              count: filtered.length + 1,
              revision: store.revision,
              limit: 100,
              offset: returnedOffset,
            })
          }
          if (state.delayNextPendingPage1) {
            state.delayNextPendingPage1 = false
            await new Promise<void>(resolve => {
              state.releaseDelayedPendingPage1 = resolve
            })
          }
          const latestFiltered = store.reviews.filter(r => !statusF || (r.status || 'approved') === statusF)
          return sendJson(200, {
            kind,
            reviews: latestFiltered,
            count: latestFiltered.length + 1,
            revision: store.revision,
            limit: 100,
            offset: 0,
          })
        }
        return sendJson(200, {
          kind,
          reviews: filtered,
          count: filtered.length,
          revision: store.revision,
          limit: 25,
          offset: 0,
        })
      }

      if (method === 'POST') {
        if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
        const body = await readJsonBody(req)
        if (body.action === 'settings') {
          const incoming = body.settings as Record<string, unknown>
          if (Number(incoming.revision) !== store.settings.revision) {
            return sendJson(409, { message: 'Settings changed. Reload first.' })
          }
          state.capturedSettingsPosts.push({ section: sec, body })
          store.settings = {
            revision: store.settings.revision + 1,
            require_approval: Boolean(incoming.require_approval),
            blocked_words: Array.isArray(incoming.blocked_words)
              ? (incoming.blocked_words as string[])
              : [],
          }
          return sendJson(200, { settings: store.settings })
        }

        // STRICT optimistic revision check matching apps/backend/src/api/admin/store-management/[section]/route.ts:80
        if (Number(body.revision) !== store.revision) {
          return sendJson(409, { message: 'Reviews changed. Refresh before saving.' })
        }
        state.capturedReviewPosts.push({ section: sec, body })
        const incoming = body.review as Record<string, unknown>
        const revId = String(incoming.id || `reply_${nextReplySeq++}`)
        const idx = store.reviews.findIndex(r => r.id === revId)
        const nextRow = { ...incoming, id: revId, review_date: String(incoming.review_date || new Date().toISOString()) }
        if (idx >= 0) store.reviews[idx] = { ...store.reviews[idx], ...nextRow }
        else store.reviews.unshift(nextRow)
        store.revision += 1
        return sendJson(200, { success: true, revision: store.revision })
      }
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` })
  })

  return { server, state, storeReviewStore, productReviewStore, products, pricingSpecs }
}

test('Admin Console Phase 2 R2 Strict-Contract E2E Suite (All P0/P1/P2 + IAM Upload)', async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, storeReviewStore, productReviewStore, products } = createStrictContractMockMedusa({ port: mockPort })

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  let nextProc: ChildProcess | null = null
  let buildWorkspace: string | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    // Build isolated production instance with explicit P1-1 R2 origin & staging prefix pins
    buildWorkspace = await mkdtemp(path.join(ADMIN_ROOT, '.phase2-e2e-'))
    const isolatedCwd = path.join(buildWorkspace, 'apps/admin')
    await mkdir(isolatedCwd, { recursive: true })
    await symlink(path.resolve(ADMIN_ROOT, '../../packages'), path.join(buildWorkspace, 'packages'), 'dir')
    await symlink(path.join(ADMIN_ROOT, 'node_modules'), path.join(isolatedCwd, 'node_modules'), 'dir')
    for (const file of ['src', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
      await cp(path.join(ADMIN_ROOT, file), path.join(isolatedCwd, file), { recursive: true })
    }
    const e2eEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
      STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
      STAFF_CONSOLE_BFF_SECRET: 'test-bff-secret-phase2',
      NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
      NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      R2_UPLOAD_ORIGIN: R2_E2E_ORIGIN,
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: R2_E2E_ORIGIN,
      R2_UPLOAD_PATH_PREFIX: R2_E2E_PREFIX,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: R2_E2E_PREFIX,
    }
    delete e2eEnv.NEXT_PUBLIC_BASE_PATH
    await promisify(execFile)(nextBin, ['build'], { cwd: isolatedCwd, env: e2eEnv })

    nextProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: isolatedCwd,
      env: e2eEnv,
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    // 1. Direct R2 image & video upload BFF security + /api/admin-upload 410 retirement
    await t.test('1. /api/admin-upload returns 410 DIRECT_UPLOAD_REQUIRED; /api/admin/r2-media-upload/* & /api/admin/r2-video-upload enforce CSRF, IAM, JSON-only, 4 KiB cap & schema', async () => {
      // Retired multipart relay returns 410 immediately without reading multipart or forwarding to /admin/uploads
      const retiredForm = new FormData()
      retiredForm.append('files', new File([VALID_PNG_BYTES], 'legacy.png', { type: 'image/png' }))
      const retiredRes = await fetch(`${baseUrl}/api/admin-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: retiredForm,
      })
      assert.equal(retiredRes.status, 410)
      assert.equal(retiredRes.headers.get('cache-control'), 'private, no-store')
      assert.equal(((await retiredRes.json()) as { code?: string }).code, 'DIRECT_UPLOAD_REQUIRED')
      assert.equal(state.capturedUploadHeaders.length, 0, 'Retired /api/admin-upload must NEVER forward to /admin/uploads')

      // Cross-origin CSRF blocked on r2-media-upload/prepare -> 403
      const csrfRes = await fetch(`${baseUrl}/api/admin/r2-media-upload/prepare`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
      })
      assert.equal(csrfRes.status, 403)

      // Non-JSON content-type rejected -> 415
      const nonJsonRes = await fetch(`${baseUrl}/api/admin/r2-media-upload/prepare`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/octet-stream',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: VALID_PNG_BYTES,
      })
      assert.equal(nonJsonRes.status, 415)

      // > 4 KiB JSON rejected -> 413
      const bigJsonRes = await fetch(`${baseUrl}/api/admin/r2-media-upload/prepare`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ filename: 'x'.repeat(4500) + '.webp', content_type: 'image/webp', content_length: 128 }),
      })
      assert.equal(bigJsonRes.status, 413)

      // Valid IAM cookie + same-origin + valid JSON -> 200 + IAM TTL Set-Cookie + NO Bearer leaked upstream!
      const okRes = await fetch(`${baseUrl}/api/admin/r2-media-upload/prepare`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ filename: 'real.webp', content_type: 'image/webp', content_length: 128 }),
      })
      assert.equal(okRes.status, 200)
      assert.equal(okRes.headers.get('cache-control'), 'private, no-store')
      const setCookie = okRes.headers.get('set-cookie') || ''
      assert.ok(setCookie.includes('d4u_console_iam_sid=iam_sid_superadmin'), `Expected IAM TTL refresh cookie, got ${setCookie}`)
      assert.equal(state.capturedR2PrepareHeaders.length, 1)
      assert.equal(state.capturedR2PrepareHeaders[0].authorization, undefined, 'Must NEVER send Authorization in staff_iam mode')
      assert.equal(state.capturedR2PrepareHeaders[0].bffSecret, 'test-bff-secret-phase2')
      assert.ok(state.capturedR2PrepareHeaders[0].cookie?.includes('d4u_staff_iam_sid=iam_sid_superadmin'))

      // Direct bypass via /api/admin/uploads MUST remain blocked (403 PROXY_PREFIX_FORBIDDEN)
      const bypassRes = await fetch(`${baseUrl}/api/admin/uploads`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: 'd4u_console_iam_sid=iam_sid_superadmin' },
        body: '{}',
      })
      assert.equal(bypassRes.status, 403)

      // P0-1: /api/admin/r2-video-upload rejects video/mp4 binary (415), >4 KiB JSON (413), empty {} (400), and subpaths (403) with 0 upstream calls!
      const vidMp4Res = await fetch(`${baseUrl}/api/admin/r2-video-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'video/mp4',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: new Uint8Array(8192),
      })
      assert.equal(vidMp4Res.status, 415)

      const vidOver4kRes = await fetch(`${baseUrl}/api/admin/r2-video-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ action: 'complete', receipt: 'x'.repeat(4100) }),
      })
      assert.equal(vidOver4kRes.status, 413)

      const vidEmptyRes = await fetch(`${baseUrl}/api/admin/r2-video-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: '{}',
      })
      assert.equal(vidEmptyRes.status, 400)

      const vidSubpathRes = await fetch(`${baseUrl}/api/admin/r2-video-upload/extra`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ action: 'prepare', bytes: 1024 }),
      })
      assert.equal(vidSubpathRes.status, 403)
      assert.equal(state.capturedR2VideoCalls.length, 0, 'Invalid r2-video-upload requests MUST never reach upstream')

      // Valid r2-video-upload prepare passes BFF pinned URL check
      const vidOkRes = await fetch(`${baseUrl}/api/admin/r2-video-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          'Content-Type': 'application/json',
          Cookie: 'd4u_console_iam_sid=iam_sid_superadmin',
        },
        body: JSON.stringify({ action: 'prepare', bytes: 2048 }),
      })
      assert.equal(vidOkRes.status, 200)
      assert.equal(state.capturedR2VideoCalls.length, 1)
    })

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const capturedDirectR2Puts: Array<{ url: string; method: string; contentType: string | null; forbiddenHeaders: string[] }> = []
    await page.route('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/**', async route => {
      const req = route.request()
      const hdrs = req.headers()
      const forbidden = Object.keys(hdrs).filter(k =>
        ['authorization', 'cache-control', 'content-md5', 'cookie'].includes(k.toLowerCase()) ||
        k.toLowerCase().startsWith('x-amz-')
      )
      capturedDirectR2Puts.push({
        url: req.url(),
        method: req.method(),
        contentType: hdrs['content-type'] ?? null,
        forbiddenHeaders: forbidden,
      })
      await route.fulfill({ status: 200, body: '' })
    })

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text()
        if (/status of (409|429|502|503)/.test(txt)) return
        consoleErrors.push(txt)
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const expandEmergencyPassword = async (targetPage: typeof page) => {
      await targetPage.waitForSelector(
        '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
      )
      const toggle = targetPage.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await targetPage.locator('#login-email').count()) === 0) {
        await toggle.click()
        await targetPage.waitForSelector('#login-email')
      }
    }

    // Sign in as superadmin
    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await expandEmergencyPassword(page)
    await page.fill('#login-email', 'wilson@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForURL(u => !u.pathname.includes('/login'))

    // 2. Module 1 (/products): P0-1, P0-2, P0-3, P0-5, P1-1, P1-2, P1-5, P1-6, P1-9, P2-1, P2-2
    await t.test('2. Products: P0-1 omit rules, P0-2 image IDs, P0-3 503 hard-lock, P0-5 preserve categories after variant save, P1-1..6/9, P2-1/2', async () => {
      // P1-9: Batch specs 503 -> honest "报价未知"; saving prod_02 alone MUST NOT flip prod_01 out of unknown!
      state.failNextBatchSpecs503 = true
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="products-specs-batch-error"]')
      await page.waitForSelector('[data-testid="pricing-unknown-prod_01"]')
      await page.waitForSelector('[data-testid="pricing-unknown-prod_02"]')

      // Save ONLY prod_02's pricing spec while prod_01 is still unknown -> prod_02 resolves, prod_01 STAYS unknown!
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="save-product-pricing-btn"]')
      await page.click('[data-testid="save-product-pricing-btn"]')
      await page.waitForTimeout(250)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      assert.equal(
        await page.locator('[data-testid="pricing-unknown-prod_02"]').count(),
        0,
        'Saved prod_02 should now show known pricing'
      )
      assert.equal(
        await page.locator('[data-testid="pricing-unknown-prod_01"]').count(),
        1,
        'Unsaved prod_01 MUST remain unknown after saving prod_02 (never falsely marked default standard!)'
      )

      // P1-9: Delayed batch retry MUST NOT overwrite a newer single-product save ($100 -> $235)!
      state.delayNextBatchSpecs = true
      await page.click('[data-testid="products-specs-retry-btn"]')
      await page.waitForTimeout(80)
      // While batch GET (holding stale $100 for prod_01) is still paused in-flight, update prod_01 deposit to $235!
      await page.click('[data-testid="edit-product-btn-prod_01"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-deposit-input"]')
      await page.fill('[data-testid="pricing-deposit-input"]', '235')
      await page.click('[data-testid="save-product-pricing-btn"]')
      await page.waitForTimeout(250)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      // Release delayed batch response carrying stale $100 -> MUST NOT revert prod_01 back from $235!
      state.releaseDelayedBatchSpecs?.()
      state.releaseDelayedBatchSpecs = null
      await page.waitForSelector('[data-testid="pricing-unknown-prod_03_proposed"]', { state: 'detached' })
      await page.waitForTimeout(150)
      const prod01RowText = await page.locator('[data-testid="product-row-prod_01"]').innerText()
      assert.ok(
        prod01RowText.includes('$235') && !prod01RowText.includes('$100'),
        `Delayed batch retry must NOT overwrite newer $235 save, got: ${prod01RowText}`
      )

      // P1-9: Unconfigured products with requires_quote=true OR legacy.category_slugs=['high-custom'] show heuristic warning hint
      await page.waitForSelector('[data-testid="pricing-heuristic-hint-prod_03_proposed"]')
      await page.waitForSelector('[data-testid="pricing-heuristic-hint-prod_04_highcustom"]')
      // P1-9: While categories are incomplete (2/3 loaded), prod_05_semi_rts MUST NOT prematurely claim "Default Standard"!
      await page.waitForSelector('[data-testid="pricing-incomplete-cats-prod_05_semi_rts"]')

      // P2-1 + P2-2: Categories Load More 503 retains loaded rows, then delayed category page-2 interleaved
      // with tag search NEVER locks category pagination!
      await page.click('[data-testid="tab-categories"]')
      await page.waitForSelector('[data-testid="categories-load-more-btn"]')
      state.failNextCategoriesLoadMore503 = true
      await page.click('[data-testid="categories-load-more-btn"]')
      await page.waitForSelector('[data-testid="categories-load-more-error"]')
      await page.waitForSelector('[data-testid="category-row-pcat_pendants"]')
      state.delayNextCategoriesPage2 = true
      await page.click('[data-testid="categories-load-more-retry-btn"]')
      await page.waitForTimeout(80)
      // Switch to Products tab & search tags while category page-2 is in-flight!
      await page.click('[data-testid="tab-products"]')
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-tags-search-input"]')
      await page.fill('[data-testid="product-tags-search-input"]', 'vip-205')
      await page.click('[data-testid="product-tags-search-btn"]')
      await page.waitForSelector('[data-testid="product-tag-vip-205-tag"]')
      await page.fill('[data-testid="product-tags-search-input"]', '')
      await page.click('[data-testid="product-tags-search-btn"]')
      await page.waitForSelector('[data-testid="load-more-tags-btn"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      // Release delayed category page-2 -> completes cleanly (decoupled from tag search!)
      state.releaseDelayedCategoriesPage2?.()
      state.releaseDelayedCategoriesPage2 = null
      await page.click('[data-testid="tab-categories"]')
      await page.waitForSelector('[data-testid="category-row-pcat_page2_charms"]')
      await page.click('[data-testid="tab-products"]')
      await page.waitForSelector('[data-testid="product-row-prod_01"]')
      // P1-9: Now that all categories are loaded, legacy.is_semi=true + is_ready_to_ship=true MUST classify as Default Standard (no custom hint!)
      assert.equal(await page.locator('[data-testid="pricing-incomplete-cats-prod_05_semi_rts"]').count(), 0)
      assert.equal(await page.locator('[data-testid="pricing-heuristic-hint-prod_05_semi_rts"]').count(), 0)

      // P1-2: Filter by published uses status[]=published (strict mock rejects bare status=!)
      await page.click('[data-testid="products-status-filter"]')
      await page.getByRole('option', { name: '已上架' }).click()
      await page.waitForSelector('[data-testid="product-row-prod_03_proposed"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="product-row-prod_01"]')
      assert.equal(await page.locator('[data-testid="product-row-prod_03_proposed"]').count(), 0)
      await page.click('[data-testid="products-status-filter"]')
      await page.getByRole('option', { name: '全部状态' }).click()
      await page.waitForSelector('[data-testid="product-row-prod_03_proposed"]')

      // P1-2: Editing title of `proposed` product does NOT downgrade status to `draft`
      await page.click('[data-testid="edit-product-btn-prod_03_proposed"]')
      await page.waitForSelector('[data-testid="product-title-input"]')
      await page.fill('[data-testid="product-title-input"]', 'Pending Approval Ring Edited')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(200)
      const lastUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.equal(lastUpd.id, 'prod_03_proposed')
      assert.equal(lastUpd.body.status, undefined, 'Unchanged proposed status must not be downgraded')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // P1-1: Create product sends valid non-empty options
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="product-create-options-box"]')
      await page.fill('[data-testid="product-title-input"]', 'Bespoke Cuban Link')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedProductCreates.length, 1)
      assert.ok(Array.isArray(state.capturedProductCreates[0].options))
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // P0-1 + P0-2 + P0-3 on prod_02
      state.failSinglePricingSpec503ForId = 'prod_02'
      state.failSingleAttrs503ForId = 'prod_02'
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')

      // P0-3: Pricing GET 503 MUST hard-lock write (no save button rendered, only error + retry!)
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-load-error"]')
      assert.equal(await page.locator('[data-testid="save-product-pricing-btn"]').count(), 0)

      // P0-3: Attributes GET 503 MUST hard-lock write too!
      await page.click('[data-testid="product-sheet-tab-media"]')
      await page.waitForSelector('[data-testid="attrs-load-error"]')
      assert.equal(await page.locator('[data-testid="save-product-attrs-btn"]').count(), 0)

      // P0-2 + P1-3 + Direct R2 image upload:
      // 1) While upload complete is in-flight, Save Media button MUST be disabled (prevents stale save clobbering new image!)
      // 2) After complete resolves, Save Media saves both images preserving `{ id: 'img_bracelet_orig', url }`; while Save is in-flight, Upload Image button MUST be disabled!
      // 3) Zero Cloudflare R2 / 直传 R2 technical jargon visible on Media tab!
      const putsBefore = capturedDirectR2Puts.length
      state.delayNextR2Complete = true
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'extra.png',
        mimeType: 'image/png',
        buffer: VALID_PNG_BYTES,
      })
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="save-product-media-btn"]')
        return Boolean(btn && btn.disabled)
      })
      const completeWaitDeadline = Date.now() + 8_000
      while (!state.releaseDelayedR2Complete && Date.now() < completeWaitDeadline) {
        await page.waitForTimeout(25)
      }
      assert.ok(state.releaseDelayedR2Complete, 'Expected R2 complete to be paused in mock backend')
      assert.equal(
        await page.locator('[data-testid="save-product-media-btn"]').isDisabled(),
        true,
        'P1-3: Save Media MUST be disabled while image upload is in flight'
      )
      state.releaseDelayedR2Complete()
      state.releaseDelayedR2Complete = null
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="save-product-media-btn"]')
        return Boolean(btn && !btn.disabled)
      })
      assert.equal(capturedDirectR2Puts.length, putsBefore + 1, 'Expected browser to PUT image directly to R2')
      const lastPut = capturedDirectR2Puts[capturedDirectR2Puts.length - 1]
      assert.equal(lastPut.method, 'PUT')
      assert.ok(lastPut.contentType && /^image\/(webp|png|jpeg|gif)$/.test(lastPut.contentType))
      assert.deepEqual(lastPut.forbiddenHeaders, [], 'Direct R2 PUT must NOT send forbidden CORS headers')
      assert.equal(state.capturedUploadHeaders.length, 0, 'Must NEVER relay image bytes to /admin/uploads')

      // Failure path: prepare 429 MUST NOT fall back to /api/admin-upload or /admin/uploads!
      state.failNextR2Prepare429 = true
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'rate-limited.png',
        mimeType: 'image/png',
        buffer: VALID_PNG_BYTES,
      })
      await page.waitForTimeout(250)
      assert.equal(state.capturedUploadHeaders.length, 0, 'Prepare failure must NEVER fall back to server relay')

      // P2-5: Raw backend 503 "R2 uploads are currently unavailable." MUST NOT leak "R2" in toast!
      state.failNextR2Prepare503RawR2 = true
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'unavailable.png',
        mimeType: 'image/png',
        buffer: VALID_PNG_BYTES,
      })
      await page.waitForFunction(() => {
        const toasts = Array.from(document.querySelectorAll('[data-sonner-toast]'))
        return toasts.some(t => (t.textContent || '').includes('暂时不可用'))
      })
      const allToastTextAfterImg503 = await page.locator('[data-sonner-toast]').allInnerTexts()
      assert.equal(
        allToastTextAfterImg503.some(txt => /\bR2\b|cloudflare/i.test(txt)),
        false,
        `P2-5: Image upload error toast leaked R2 jargon: ${allToastTextAfterImg503.join(' | ')}`
      )

      // P1-3 reverse order: while Save Media is in flight, Upload Image button MUST be disabled!
      state.delayNextMediaSave = true
      await page.click('[data-testid="save-product-media-btn"]')
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="upload-product-image-btn"]')
        return Boolean(btn && btn.disabled)
      })
      const saveWaitDeadline = Date.now() + 8_000
      while (!state.releaseDelayedMediaSave && Date.now() < saveWaitDeadline) {
        await page.waitForTimeout(25)
      }
      assert.ok(state.releaseDelayedMediaSave, 'Expected Save Media POST to be paused in mock backend')
      assert.equal(
        await page.locator('[data-testid="upload-product-image-btn"]').isDisabled(),
        true,
        'P1-3: Upload Image MUST be disabled while Save Media is in flight'
      )
      state.releaseDelayedMediaSave()
      state.releaseDelayedMediaSave = null
      await page.waitForFunction(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="upload-product-image-btn"]')
        return Boolean(btn && !btn.disabled)
      })
      const mediaUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      const sentImages = mediaUpd.body.images as Array<{ id?: string; url: string }>
      assert.equal(sentImages.length, 2)
      assert.equal(sentImages[0].id, 'img_bracelet_orig', 'Existing image ID must be preserved!')
      assert.equal(sentImages[1].id, undefined, 'New image must omit ID')

      // Recover P0-3 via local retry & verify clean business copy (zero Cloudflare R2 / 直传 R2 jargon!)
      state.failSinglePricingSpec503ForId = null
      state.failSingleAttrs503ForId = null
      await page.click('[data-testid="attrs-retry-btn"]')
      await page.waitForSelector('[data-testid="save-product-attrs-btn"]')
      const mediaTabText = await page.locator('[data-testid="product-editor-sheet"]').innerText()
      assert.equal(mediaTabText.includes('Cloudflare R2'), false)
      assert.equal(mediaTabText.includes('直传 R2'), false)
      assert.equal(mediaTabText.includes('R2 视频'), false)

      // P2-5: Raw backend 502 "R2 video upload could not be confirmed." MUST NOT leak "R2" in inline alert OR toast!
      state.failNextR2VideoComplete502RawR2 = true
      await page.setInputFiles('[data-testid="r2-video-file-input"]', {
        name: 'showcase.mp4',
        mimeType: 'video/mp4',
        buffer: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]),
      })
      await page.waitForSelector('[data-testid="product-editor-sheet"] [role="alert"]')
      const inlineVideoAlertText = await page
        .locator('[data-testid="product-editor-sheet"] [role="alert"]')
        .innerText()
      assert.ok(inlineVideoAlertText.includes('视频上传确认失败'), `Unexpected video alert: ${inlineVideoAlertText}`)
      assert.equal(
        /\bR2\b|cloudflare/i.test(inlineVideoAlertText),
        false,
        `P2-5: Inline video error leaked R2 jargon: ${inlineVideoAlertText}`
      )
      const allToastTextAfterVid502 = await page.locator('[data-sonner-toast]').allInnerTexts()
      assert.equal(
        allToastTextAfterVid502.some(txt => /\bR2\b|cloudflare/i.test(txt)),
        false,
        `P2-5: Video error toast leaked R2 jargon: ${allToastTextAfterVid502.join(' | ')}`
      )

      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.click('[data-testid="pricing-retry-btn"]')
      await page.waitForSelector('[data-testid="save-product-pricing-btn"]')

      // P0-1: Variant price edit preserves EUR 225, regional USD 240, subtotal-rule USD 215, and base USD ID
      // AND strictly OMITS `rules` on every existing price with `id` so Medusa retains complex multi-condition rules!
      await page.waitForSelector('[data-testid="variant-no-usd-var_02_jpy"]')
      assert.equal(await page.locator('[data-testid="variant-usd-input-var_02_jpy"]').count(), 0)
      await page.fill('[data-testid="variant-usd-input-var_02_multi"]', '299')
      await page.click('[data-testid="variant-save-btn-var_02_multi"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedVariantPuts.length, 1)
      const sentPrices = state.capturedVariantPuts[0].body.prices as Array<Record<string, unknown>>
      assert.equal(sentPrices.length, 4, 'All 4 prices (USD base, EUR, regional USD, subtotal USD) must be preserved')
      for (const sp of sentPrices) {
        assert.equal('rules' in sp, false, `Existing price ${String(sp.id)} MUST omit rules`)
      }
      assert.equal(sentPrices[0].id, 'pr_usd_base')
      assert.equal(sentPrices[0].amount, 299)
      assert.equal(sentPrices[1].id, 'pr_eur_base')
      assert.equal(sentPrices[2].id, 'pr_usd_reg')
      assert.equal(sentPrices[3].id, 'pr_usd_subtotal')

      // P0-5: Mock variant POST returned stripped Medusa product WITHOUT `categories`!
      // Stay in the SAME sheet, switch to Basic tab, edit ONLY title & save -> MUST NOT clear pcat_chains!
      // Also verify P2-2: Delayed tag page-2 interleaved with search + clear MUST NOT leave Load More stuck disabled!
      await page.click('[data-testid="product-sheet-tab-basic"]')
      await page.waitForSelector('[data-testid="product-title-input"]')
      await page.waitForSelector('[data-testid="load-more-tags-btn"]')
      state.delayNextTagsPage2 = true
      await page.click('[data-testid="load-more-tags-btn"]')
      await page.waitForTimeout(80)
      // Interleave search + clear while tag page-2 is still in-flight!
      await page.fill('[data-testid="product-tags-search-input"]', 'vip-205')
      await page.click('[data-testid="product-tags-search-btn"]')
      await page.waitForSelector('[data-testid="product-tag-vip-205-tag"]')
      await page.fill('[data-testid="product-tags-search-input"]', '')
      await page.click('[data-testid="product-tags-search-btn"]')
      await page.waitForSelector('[data-testid="load-more-tags-btn"]')
      // Release old superseded tag page-2 -> Load More MUST stay enabled and work on click!
      state.releaseDelayedTagsPage2?.()
      state.releaseDelayedTagsPage2 = null
      await page.waitForTimeout(100)
      assert.equal(
        await page.locator('[data-testid="load-more-tags-btn"]').isDisabled(),
        false,
        'Load More Tags button MUST NOT remain stuck disabled after interleaved search/clear!'
      )
      await page.click('[data-testid="load-more-tags-btn"]')
      await page.waitForSelector('[data-testid="product-tag-vip-205-tag"]')

      await page.fill('[data-testid="product-title-input"]', 'S925 Moissanite Tennis Bracelet Updated')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)
      const basicAfterVariantUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.equal(basicAfterVariantUpd.id, 'prod_02')
      assert.equal(
        basicAfterVariantUpd.body.categories,
        undefined,
        'Unmodified categories MUST be omitted (never sent as [] after variant save!)'
      )
      assert.equal(
        basicAfterVariantUpd.body.tags,
        undefined,
        'Unmodified tags MUST be omitted'
      )
      const serverProd02 = products.find(p => p.id === 'prod_02')
      const serverCats = (serverProd02?.categories as Array<{ id: string }>) || []
      assert.equal(serverCats.length, 1)
      assert.equal(serverCats[0].id, 'pcat_chains', 'Server product categories must remain intact!')

      // P1-6: Cross-instance in-flight variant price save lock (close & reopen while variant POST is in-flight)
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="variant-usd-input-var_02_multi"]')
      await page.fill('[data-testid="variant-usd-input-var_02_multi"]', '377')
      state.delayVariantPostKey = 'prod_02:var_02_multi'
      await page.click('[data-testid="variant-save-btn-var_02_multi"]')
      await page.waitForTimeout(100)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      state.delayVariantPostKey = null
      state.releaseDelayedVariantPost?.()
      state.releaseDelayedVariantPost = null
      await page.waitForFunction(() => {
        const inp = document.querySelector<HTMLInputElement>('[data-testid="variant-usd-input-var_02_multi"]')
        return Boolean(inp && inp.value === '377')
      })
      assert.equal(await page.locator('[data-testid="variant-save-btn-var_02_multi"]').isDisabled(), false)

      // P1-5 & P1-6: Reject malformed comma `12,34`, then test close & reopen during in-flight pricing PUT
      await page.click('[data-testid="pricing-mode-custom_quote"]')
      await page.fill('[data-testid="pricing-deposit-input"]', '12,34')
      await page.waitForSelector('[data-testid="pricing-deposit-error"]')

      await page.fill('[data-testid="pricing-deposit-input"]', '230')
      await page.fill('[data-testid="pricing-min-input"]', '1,200')
      await page.fill('[data-testid="pricing-max-input"]', '1,800')
      state.delayPricingPutProductId = 'prod_02'
      await page.click('[data-testid="save-product-pricing-btn"]')
      await page.waitForTimeout(100)
      // Close and immediately reopen SAME product while PUT is in-flight
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      state.delayPricingPutProductId = null
      state.releaseDelayedPricingPut?.()
      state.releaseDelayedPricingPut = null
      await page.waitForSelector('[data-testid="pricing-deposit-input"]')
      assert.equal(await page.locator('[data-testid="pricing-deposit-input"]').inputValue(), '230')
      assert.equal(await page.locator('[data-testid="save-product-pricing-btn"]').isDisabled(), false)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 2b. Item 297: Self-serve deposit toggle (default-on, explicit opt-out across reload, empty deposit disables switch)
    await t.test('2b. Products: Self-serve deposit toggle default-on, explicit opt-out persistence across reload, and empty deposit disable', async () => {
      // prod_01 started with explicit self_serve_deposit_enabled: false and had its deposit updated from 100 -> 235;
      // editing deposit MUST preserve explicit opt-out false!
      const prod01Put = [...state.capturedPricingPuts].reverse().find(p => p.productId === 'prod_01')
      assert.ok(prod01Put, 'Expected pricing PUT for prod_01')
      assert.equal(
        prod01Put.body.self_serve_deposit_enabled,
        false,
        'Editing deposit on an opted-out spec MUST send explicit self_serve_deposit_enabled: false'
      )
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-badge-prod_01"]').innerText()).includes('自助定金已关')
      )

      // prod_02 started as standard and gained a new $230 deposit -> MUST have defaulted self_serve_deposit_enabled to true!
      const prod02FirstCustomPut = [...state.capturedPricingPuts]
        .reverse()
        .find(p => p.productId === 'prod_02' && p.body.pricing_mode === 'custom_quote')
      assert.ok(prod02FirstCustomPut, 'Expected custom_quote pricing PUT for prod_02')
      assert.equal(
        prod02FirstCustomPut.body.self_serve_deposit_enabled,
        true,
        'Newly configured custom_quote deposit MUST default self_serve_deposit_enabled to true'
      )
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-badge-prod_02"]').innerText()).includes('自助定金')
      )

      // Open prod_02 -> Pricing tab: switch is enabled & checked, zero obsolete disabled-feature copy
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-self-serve-switch"]')

      const selfServeCardText = await page.locator('[data-testid="pricing-self-serve-card"]').innerText()
      assert.ok(selfServeCardText.includes('允许客户自助支付启动定金'), `Unexpected card text: ${selfServeCardText}`)
      assert.ok(selfServeCardText.includes('已开启'), `Expected enabled status badge, got: ${selfServeCardText}`)
      assert.equal(selfServeCardText.includes('暂未开放'), false, 'Obsolete disabled-feature copy must be removed')

      const switchLoc = page.locator('[data-testid="pricing-self-serve-switch"]')
      assert.equal(await switchLoc.isDisabled(), false, 'Switch must be enabled when deposit is positive')
      assert.equal(await switchLoc.getAttribute('aria-checked'), 'true', 'Switch must be checked by default')

      // Toggle OFF -> save -> sends explicit self_serve_deposit_enabled: false -> persists across full page reload
      await switchLoc.click()
      assert.equal(await switchLoc.getAttribute('aria-checked'), 'false')
      assert.ok((await page.locator('[data-testid="pricing-self-serve-status"]').innerText()).includes('已关闭'))
      await Promise.all([
        page.waitForResponse(
          res => res.url().includes('/product-specs/prod_02') && res.request().method() === 'PUT' && res.status() === 200
        ),
        page.click('[data-testid="save-product-pricing-btn"]'),
      ])

      const optOutPut = state.capturedPricingPuts[state.capturedPricingPuts.length - 1]
      assert.equal(optOutPut.productId, 'prod_02')
      assert.equal(optOutPut.body.deposit_cents, 23000)
      assert.equal(
        optOutPut.body.self_serve_deposit_enabled,
        false,
        'Toggling off MUST send explicit self_serve_deposit_enabled: false'
      )

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Reload /products and verify opt-out persisted in both list badge and editor switch
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="pricing-self-serve-badge-prod_02"]')
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-badge-prod_02"]').innerText()).includes('自助定金已关')
      )

      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-self-serve-switch"]')
      assert.equal(await switchLoc.isDisabled(), false)
      assert.equal(await switchLoc.getAttribute('aria-checked'), 'false', 'Opt-out MUST persist across reload')

      // Clearing deposit disables the switch, shows concise hint, and saves self_serve_deposit_enabled: false
      await page.fill('[data-testid="pricing-deposit-input"]', '')
      assert.equal(await switchLoc.isDisabled(), true, 'Clearing deposit MUST disable the switch')
      assert.equal(await switchLoc.getAttribute('aria-checked'), 'false', 'Clearing deposit MUST uncheck the switch')
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-hint"]').innerText()).includes('需先设置启动定金')
      )
      await Promise.all([
        page.waitForResponse(
          res => res.url().includes('/product-specs/prod_02') && res.request().method() === 'PUT' && res.status() === 200
        ),
        page.click('[data-testid="save-product-pricing-btn"]'),
      ])

      const clearedPut = state.capturedPricingPuts[state.capturedPricingPuts.length - 1]
      assert.equal(clearedPut.productId, 'prod_02')
      assert.equal(clearedPut.body.deposit_cents, null)
      assert.equal(clearedPut.body.self_serve_deposit_enabled, false)

      // Entering a fresh positive deposit on a product with no saved deposit defaults self-serve back to ON
      await page.fill('[data-testid="pricing-deposit-input"]', '180')
      assert.equal(await switchLoc.isDisabled(), false)
      assert.equal(await switchLoc.getAttribute('aria-checked'), 'true', 'Fresh deposit MUST auto-enable switch')
      await Promise.all([
        page.waitForResponse(
          res => res.url().includes('/product-specs/prod_02') && res.request().method() === 'PUT' && res.status() === 200
        ),
        page.click('[data-testid="save-product-pricing-btn"]'),
      ])

      const reEnabledPut = state.capturedPricingPuts[state.capturedPricingPuts.length - 1]
      assert.equal(reEnabledPut.productId, 'prod_02')
      assert.equal(reEnabledPut.body.deposit_cents, 18000)
      assert.equal(reEnabledPut.body.self_serve_deposit_enabled, true)

      // Well-formed non-positive deposits (`0` and `-1`) MUST save deposit_cents: null & self_serve_deposit_enabled: false via PUT and persist across reload
      for (const nonPosVal of ['0', '-1']) {
        await page.fill('[data-testid="pricing-deposit-input"]', nonPosVal)
        assert.equal(await switchLoc.isDisabled(), true, `Deposit ${nonPosVal} MUST disable switch`)
        assert.equal(await switchLoc.getAttribute('aria-checked'), 'false', `Deposit ${nonPosVal} MUST uncheck switch`)
        assert.equal(
          await page.locator('[data-testid="pricing-deposit-error"]').count(),
          0,
          `Deposit ${nonPosVal} MUST NOT show invalid-amount error`
        )
        await Promise.all([
          page.waitForResponse(
            res => res.url().includes('/product-specs/prod_02') && res.request().method() === 'PUT' && res.status() === 200
          ),
          page.click('[data-testid="save-product-pricing-btn"]'),
        ])

        const nonPosPut = state.capturedPricingPuts[state.capturedPricingPuts.length - 1]
        assert.equal(nonPosPut.productId, 'prod_02')
        assert.equal(nonPosPut.body.deposit_cents, null, `Deposit ${nonPosVal} MUST normalize deposit_cents to null`)
        assert.equal(
          nonPosPut.body.self_serve_deposit_enabled,
          false,
          `Deposit ${nonPosVal} MUST explicitly send self_serve_deposit_enabled: false`
        )

        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
        await page.reload({ waitUntil: 'networkidle' })
        await page.waitForSelector('[data-testid="edit-product-btn-prod_02"]')
        assert.equal(
          await page.locator('[data-testid="pricing-self-serve-badge-prod_02"]').count(),
          0,
          `Cleared deposit (${nonPosVal}) MUST NOT render self-serve deposit badge after reload`
        )

        await page.click('[data-testid="edit-product-btn-prod_02"]')
        await page.waitForSelector('[data-testid="product-editor-sheet"]')
        await page.click('[data-testid="product-sheet-tab-pricing"]')
        await page.waitForSelector('[data-testid="pricing-deposit-input"]')
        assert.equal(
          await page.locator('[data-testid="pricing-deposit-input"]').inputValue(),
          '',
          `Deposit ${nonPosVal} MUST persist as empty after reload`
        )
        assert.equal(await switchLoc.isDisabled(), true)
        assert.equal(await switchLoc.getAttribute('aria-checked'), 'false')

        // Restore $180 deposit + default-on self-serve before next check / later tests
        await page.fill('[data-testid="pricing-deposit-input"]', '180')
        assert.equal(await switchLoc.isDisabled(), false)
        assert.equal(await switchLoc.getAttribute('aria-checked'), 'true')
        await Promise.all([
          page.waitForResponse(
            res => res.url().includes('/product-specs/prod_02') && res.request().method() === 'PUT' && res.status() === 200
          ),
          page.click('[data-testid="save-product-pricing-btn"]'),
        ])
      }

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="pricing-self-serve-badge-prod_02"]')
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-badge-prod_02"]').innerText()).includes('自助定金')
      )
    })

    // 3. Module 2 (/customers): P1-4 currency_code & missing currency, P1-6 reopen, P2-1 503 retry, P2-3 statuses
    await t.test('3. Customers: P1-4 explicit currency_code (JPY/KWD/USD/missing), P1-6 reopen, P2-1 cards 503 retry', async () => {
      state.failCustomerCards503ForId = 'cus_marcus'
      await page.goto(`${baseUrl}/customers`, { waitUntil: 'networkidle' })
      await page.click('[data-testid="open-customer-360-cus_marcus"]')
      await page.waitForSelector('[data-testid="customer-standard-order-ord_jpy"]')

      const ordersText = await page.locator('[data-testid="customer-standard-orders-section"]').innerText()
      assert.ok(ordersText.includes('JPY 42,000'), `Expected JPY 42,000, got ${ordersText}`)
      assert.ok(ordersText.includes('KWD 12.500'), `Expected KWD 12.500, got ${ordersText}`)
      assert.ok(ordersText.includes('$249.50'), `Expected $249.50, got ${ordersText}`)
      assert.ok(ordersText.includes('8,800（缺失币种）'), `Expected missing currency marker, got ${ordersText}`)
      assert.ok(ordersText.includes('待处理'), `Expected translated pending status, got ${ordersText}`)
      assert.ok(ordersText.includes('需人工处理'), `Expected translated requires_action status, got ${ordersText}`)
      assert.ok(ordersText.includes('已归档'), `Expected translated archived status, got ${ordersText}`)

      // P2-1: Cards 503 shows error + Retry (NOT 0 badge!)
      await page.waitForSelector('[data-testid="customer-payment-cards-error"]')
      state.failCustomerCards503ForId = null
      await page.click('[data-testid="customer-payment-cards-retry"]')
      await page.waitForSelector('[data-testid="customer-payment-card-pc_1"]')

      // P1-6: Close & immediately reopen same customer during in-flight phone update
      await page.fill('[data-testid="customer-phone-input"]', '+1 305-777-8888')
      state.delayCustomerPostId = 'cus_marcus'
      await page.click('[data-testid="save-customer-profile-btn"]')
      await page.waitForTimeout(100)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="customer-360-sheet"]', { state: 'detached' })
      await page.click('[data-testid="open-customer-360-cus_marcus"]')
      state.delayCustomerPostId = null
      state.releaseDelayedCustomerPost?.()
      state.releaseDelayedCustomerPost = null
      await page.waitForSelector('[data-testid="customer-phone-input"]')
      assert.equal(await page.locator('[data-testid="customer-phone-input"]').inputValue(), '+1 305-777-8888')
      assert.equal(await page.locator('[data-testid="save-customer-profile-btn"]').isDisabled(), false)

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="customer-360-sheet"]', { state: 'detached' })
    })

    // 4. Module 3 (/reviews): P0-4 cross-view & Load More revision guard, P1-7 sequential & field-level merge, P1-8, P2-1/2/3/4
    await t.test('4. Reviews: P0-4 Load More revision check & stale guard, P1-7 sequential writes & policy field-level merge, P1-8/P2-1..4', async () => {
      await page.goto(`${baseUrl}/reviews`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]')

      // P2-1 + P0-4: Pending Load More page 2 returns 503 -> retains page-1 rows, shows inline error + Retry, ZERO unhandled rejection!
      await page.waitForSelector('[data-testid="pending-load-more-btn"]')
      state.failNextPendingLoadMore503 = true
      await page.click('[data-testid="pending-load-more-btn"]')
      await page.waitForSelector('[data-testid="pending-load-more-error"]')
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]')
      assert.equal(pageErrors.length, 0, 'Pending Load More 503 must not throw unhandled rejection')

      // P0-4: Mismatched response offset (requested 2, server returned 200) MUST be blocked and NOT appended!
      state.overrideNextPendingPage2Offset = 200
      await page.click('[data-testid="pending-load-more-retry-btn"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="pending-load-more-error"]')
        return Boolean(el && el.textContent?.includes('200'))
      })
      assert.equal(
        await page.locator('[data-testid="pending-item-rev_p3_page2"]').count(),
        0,
        'Wrong-offset page 2 response MUST NOT be appended'
      )

      // P0-4: Server advances revision 3 -> 4 and edits rev_p1 BEFORE clicking Load More retry; PAUSE offset=0 reload!
      // Old v3 rows MUST immediately disable Approve/Hide/Delete while offset=0 reload is paused!
      storeReviewStore.reviews[0].content = 'Edited on server v4 during pagination'
      storeReviewStore.revision = 4
      state.delayNextPendingPage1 = true
      const postsBeforeStale = state.capturedReviewPosts.length
      await page.click('[data-testid="pending-load-more-retry-btn"]')
      await page.waitForSelector('[data-testid="review-conflict-alert"]')
      assert.equal(
        await page.locator('[data-testid="pending-approve-rev_p1"]').isDisabled(),
        true,
        'Stale v3 row Approve button MUST be disabled immediately during offset=0 reload'
      )
      assert.equal(
        await page.locator('[data-testid="pending-hide-rev_p1"]').isDisabled(),
        true,
        'Stale v3 row Hide button MUST be disabled immediately during offset=0 reload'
      )
      assert.equal(
        await page.locator('[data-testid="pending-delete-rev_p1"]').isDisabled(),
        true,
        'Stale v3 row Delete button MUST be disabled immediately during offset=0 reload'
      )
      assert.equal(state.capturedReviewPosts.length, postsBeforeStale, 'Zero stale POSTs may fire')

      // Release paused offset=0 reload -> fresh v4 content loads and buttons unlock!
      state.releaseDelayedPendingPage1?.()
      state.releaseDelayedPendingPage1 = null
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="pending-item-rev_p1"]')
        return Boolean(el && el.textContent?.includes('Edited on server v4 during pagination'))
      })
      assert.equal(await page.locator('[data-testid="pending-approve-rev_p1"]').isDisabled(), false)
      // Also confirm loadingMorePending is NOT stuck disabled after revision-mismatch reload
      assert.equal(await page.locator('[data-testid="pending-load-more-btn"]').isDisabled(), false)
      state.paginatePendingStore = false

      // P0-4 cross-view invalidation: Server advances 4 -> 5; opening Store tab invalidates Pending tab!
      storeReviewStore.reviews[0].content = 'Edited elsewhere by another editor'
      storeReviewStore.revision = 5

      // Open Store tab -> observes revision 5 -> marks Pending tab stale -> switch back to Pending -> MUST show updated text!
      await page.click('[data-testid="tab-store-reviews"]')
      await page.waitForSelector('[data-testid="store-review-rev_p1"]')
      await page.click('[data-testid="tab-pending-queue"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="pending-item-rev_p1"]')
        return Boolean(el && el.textContent?.includes('Edited elsewhere by another editor'))
      })

      // P1-7: Rapidly click Approve on rev_p1 AND Hide on rev_p2 in same section -> serializes cleanly (5->6->7, zero 409!)
      await page.evaluate(() => {
        const b1 = document.querySelector<HTMLButtonElement>('[data-testid="pending-approve-rev_p1"]')
        const b2 = document.querySelector<HTMLButtonElement>('[data-testid="pending-hide-rev_p2"]')
        b1?.click()
        b2?.click()
      })
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="pending-item-rev_p2"]', { state: 'detached' })
      assert.equal(storeReviewStore.reviews[0].content, 'Edited elsewhere by another editor')
      assert.equal(storeReviewStore.reviews[0].status, 'approved')
      assert.equal(storeReviewStore.reviews[1].status, 'spam')

      // P1-8 & P2-2: Product Q&A tab -> legacy wp-comment-77 HAS official badge, new store reply does NOT, cross-page reply has parent ref + hide action
      await page.click('[data-testid="tab-product-qa"]')
      await page.waitForSelector('[data-testid="official-badge-wp-comment-77"]')
      await page.waitForSelector('[data-testid="cross-page-parent-ref-qa_crosspage_reply"]')
      await page.waitForSelector('[data-testid="qa-reply-hide-wp-comment-77"]')

      await page.click('[data-testid="open-reply-btn-qa_root_1"]')
      await page.fill('[data-testid="concierge-reply-input-qa_root_1"]', 'Standard 14 days production.')
      await page.click('[data-testid="concierge-reply-submit-qa_root_1"]')
      await page.waitForSelector('[data-testid="product-reply-reply_200"]')
      assert.equal(
        await page.locator('[data-testid="official-badge-reply_200"]').count(),
        0,
        'Unmarked reply must NOT show false official badge'
      )

      // P2-4 & P1-7: Multiline blocked words + 409 conflict FIELD-LEVEL MERGE!
      // Baseline: require_approval=false, blocked_words=['scam']. User edits ONLY blocked_words -> 'alpha\nbeta'.
      await page.click('[data-testid="store-policy-btn"]')
      await page.waitForSelector('[data-testid="settings-blocked-words-input"]')
      assert.equal(
        await page.locator('[data-testid="settings-require-approval-switch"]').getAttribute('aria-checked'),
        'false'
      )
      await page.fill('[data-testid="settings-blocked-words-input"]', '')
      await page.locator('[data-testid="settings-blocked-words-input"]').pressSequentially('alpha')
      await page.keyboard.press('Enter')
      await page.locator('[data-testid="settings-blocked-words-input"]').pressSequentially('beta')
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'alpha\nbeta'
      )

      // Concurrent edit on server changes UNTOUCHED field require_approval: false -> true, rev 1 -> 2!
      storeReviewStore.settings.require_approval = true
      storeReviewStore.settings.revision = 2
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]')
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'alpha\nbeta'
      )
      // Sync revision keeping draft -> MUST adopt server require_approval=true while keeping 'alpha\nbeta'!
      await page.click('[data-testid="reload-review-settings-keep-draft-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]', { state: 'detached' })
      assert.equal(
        await page.locator('[data-testid="settings-require-approval-switch"]').getAttribute('aria-checked'),
        'true',
        'Untouched require_approval field MUST adopt latest server value (true) on conflict sync!'
      )
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'alpha\nbeta'
      )
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-dialog"]', { state: 'detached' })
      assert.equal(storeReviewStore.settings.require_approval, true, 'Saved policy must NOT overwrite server require_approval=true back to false!')
      assert.deepEqual(storeReviewStore.settings.blocked_words, ['alpha', 'beta'])

      // P1-7 CRITICAL REGRESSION #1: Comma-vs-array blocked words diff!
      // Baseline is ['alpha', 'beta']; draft edits to 1 item ['x, y'] while server edits to 2 items ['x', 'y'].
      // MUST detect conflict via element-by-element array comparison (NEVER equal via join(', ')!)
      await page.click('[data-testid="store-policy-btn"]')
      await page.waitForSelector('[data-testid="settings-blocked-words-input"]')
      await page.fill('[data-testid="settings-blocked-words-input"]', 'x, y')
      storeReviewStore.settings.blocked_words = ['x', 'y']
      storeReviewStore.settings.revision += 1
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]')
      await page.click('[data-testid="reload-review-settings-keep-draft-btn"]')
      await page.waitForSelector('[data-testid="review-settings-field-diff-alert"]')
      const commaDiffText = await page.locator('[data-testid="review-settings-field-diff-alert"]').innerText()
      assert.ok(
        commaDiffText.includes('2') && commaDiffText.includes('x, y'),
        `Expected array-level diff between ['x','y'] (2) and ['x, y'] (1), got: ${commaDiffText}`
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="review-settings-dialog"]', { state: 'detached' })

      // P1-7 CRITICAL REGRESSION #2: Delayed Store policy GET MUST NOT bleed into Product Q&A policy dialog!
      // Store has require_approval=false; Q&A has require_approval=true (both rev aligned!).
      storeReviewStore.settings.require_approval = false
      await page.click('[data-testid="store-policy-btn"]')
      await page.waitForSelector('[data-testid="settings-blocked-words-input"]')
      await page.fill('[data-testid="settings-blocked-words-input"]', 'store-draft')
      storeReviewStore.settings.revision += 1
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]')
      // Trigger delayed Store policy GET, then immediately close Store dialog and open Q&A policy dialog!
      state.delayPolicyGetSection = 'reviews'
      await page.click('[data-testid="reload-review-settings-keep-draft-btn"]')
      await page.waitForTimeout(80)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="review-settings-dialog"]', { state: 'detached' })

      await page.click('[data-testid="product-policy-btn"]')
      await page.waitForSelector('[data-testid="settings-require-approval-switch"]')
      assert.equal(
        await page.locator('[data-testid="settings-require-approval-switch"]').getAttribute('aria-checked'),
        'true'
      )
      await page.fill('[data-testid="settings-blocked-words-input"]', 'qa-only-word')
      // Release delayed Store GET (require_approval=false) -> MUST BE IGNORED by Q&A dialog!
      state.releaseDelayedPolicyGet?.()
      state.releaseDelayedPolicyGet = null
      await page.waitForTimeout(150)
      assert.equal(
        await page.locator('[data-testid="settings-require-approval-switch"]').getAttribute('aria-checked'),
        'true',
        'Late Store policy GET MUST NOT flip Q&A require_approval switch to false!'
      )
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'qa-only-word'
      )
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-dialog"]', { state: 'detached' })
      assert.equal(
        productReviewStore.settings.require_approval,
        true,
        'Saved Q&A policy MUST preserve require_approval=true!'
      )
      assert.deepEqual(productReviewStore.settings.blocked_words, ['qa-only-word'])
    })

    // 5. P2-3: Real sidebar user avatar menu zh-CN <-> en switch, clean English reply hint (no author_role), zero backdrop-blur & zero overflow
    await t.test('5. P2-3 Real sidebar user avatar menu locale switch + clean English reply hint + zero backdrop-blur & zero horizontal overflow', async () => {
      assert.equal(await page.locator('[data-testid="topbar-preferences-menu"]').count(), 0)
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForFunction(() =>
        document.querySelector('main')?.textContent?.includes('Reviews & Q&A Moderation')
      )
      // P2-3: Verify English Q&A reply hint uses clean copy without leaking internal `author_role`
      await page.click('[data-testid="tab-product-qa"]')
      await page.click('[data-testid="open-reply-btn-qa_root_1"]')
      const mainEnText = await page.locator('main').innerText()
      assert.ok(
        mainEnText.includes('Official badge requires a verified staff identity'),
        `Expected clean English reply hint, got: ${mainEnText}`
      )
      assert.equal(mainEnText.includes('author_role'), false, 'English UI MUST NOT leak internal field name author_role')

      // Item 297: Verify concise English self-serve deposit toggle copy without jargon or obsolete text
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="pricing-self-serve-badge-prod_02"]')
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-badge-prod_02"]').innerText()).includes('Self-Serve')
      )
      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-self-serve-card"]')
      const enCardText = await page.locator('[data-testid="pricing-self-serve-card"]').innerText()
      assert.ok(enCardText.includes('Allow self-serve deposit checkout'), `Unexpected EN toggle copy: ${enCardText}`)
      assert.ok(enCardText.includes('Enabled'), `Expected EN Enabled badge, got: ${enCardText}`)
      assert.equal(enCardText.includes('not enabled yet'), false, 'Obsolete EN disabled-feature copy must be removed')
      assert.equal(enCardText.includes('self_serve_deposit_enabled'), false, 'Internal key must not appear in UI')
      await page.fill('[data-testid="pricing-deposit-input"]', '')
      assert.ok(
        (await page.locator('[data-testid="pricing-self-serve-hint"]').innerText()).includes('Requires a deposit amount')
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-zh"]')
      await page.waitForFunction(() =>
        document.querySelector('main')?.textContent?.includes('商品')
      )

      for (const route of ['/products', '/customers', '/reviews']) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' })
        for (const vp of [
          { width: 1440, height: 900 },
          { width: 1280, height: 800 },
        ]) {
          await page.setViewportSize(vp)
          await page.waitForTimeout(80)
          const check = await page.evaluate(() => {
            let blurCount = 0
            for (const el of document.querySelectorAll('*')) {
              const st = getComputedStyle(el)
              const bf = st.backdropFilter || (st as unknown as Record<string, string>).webkitBackdropFilter
              if (bf && bf !== 'none') blurCount++
            }
            return {
              overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
              blurCount,
            }
          })
          assert.equal(check.blurCount, 0, `[${route} ${vp.width}x${vp.height}] Forbidden backdrop-blur`)
          assert.equal(check.overflow, false, `[${route} ${vp.width}x${vp.height}] Horizontal overflow`)
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    })

    // 6. P1-3: Non-superadmin staff read-only enforcement across all 3 modules
    await t.test('6. P1-3 Non-superadmin staff sees read-only native writes while keeping pricing/attributes write access', async () => {
      const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const staffPage = await staffCtx.newPage()
      staffPage.setDefaultTimeout(12_000)

      await staffPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await expandEmergencyPassword(staffPage)
      await staffPage.fill('#login-email', 'ada@365d4u.com')
      await staffPage.fill('#login-password', 'secret123')
      await staffPage.click('[data-testid="login-submit"]')
      await staffPage.waitForURL(u => !u.pathname.includes('/login'))

      // /products: no New Product button; basic info read-only; pricing & attrs CAN still save!
      await staffPage.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await staffPage.waitForSelector('[data-testid="products-readonly-badge"]')
      assert.equal(await staffPage.locator('[data-testid="new-product-btn"]').count(), 0)
      await staffPage.click('[data-testid="edit-product-btn-prod_01"]')
      await staffPage.waitForSelector('[data-testid="product-basic-readonly-alert"]')
      assert.equal(await staffPage.locator('[data-testid="save-product-basic-btn"]').count(), 0)
      await staffPage.click('[data-testid="product-sheet-tab-pricing"]')
      await staffPage.waitForSelector('[data-testid="save-product-pricing-btn"]')
      await staffPage.click('[data-testid="product-sheet-tab-media"]')
      await staffPage.waitForSelector('[data-testid="save-product-attrs-btn"]')

      // /customers: profile read-only
      await staffPage.goto(`${baseUrl}/customers`, { waitUntil: 'networkidle' })
      await staffPage.click('[data-testid="open-customer-360-cus_marcus"]')
      await staffPage.waitForSelector('[data-testid="customer-readonly-alert"]')
      assert.equal(await staffPage.locator('[data-testid="save-customer-profile-btn"]').count(), 0)

      // /reviews: moderation read-only
      await staffPage.goto(`${baseUrl}/reviews`, { waitUntil: 'networkidle' })
      await staffPage.waitForSelector('[data-testid="reviews-readonly-alert"]')
      assert.equal(await staffPage.locator('[data-testid="pending-approve-rev_p1"]').count(), 0)

      await staffCtx.close()
    })

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
    if (buildWorkspace) {
      await rm(buildWorkspace, { recursive: true, force: true })
    }
  }
})
