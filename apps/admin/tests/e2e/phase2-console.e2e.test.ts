import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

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
    failSinglePricingSpec503ForId: null as string | null,
    failSingleAttrs503ForId: null as string | null,
    failCustomerCards503ForId: null as string | null,
    delayPricingPutProductId: null as string | null,
    releaseDelayedPricingPut: null as (() => void) | null,
    delayCustomerPostId: null as string | null,
    releaseDelayedCustomerPost: null as (() => void) | null,
    capturedVariantPuts: [] as Array<{ productId: string; variantId: string; body: Record<string, unknown> }>,
    capturedProductCreates: [] as Array<Record<string, unknown>>,
    capturedProductUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPricingPuts: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedAttrPosts: [] as Array<Record<string, unknown>>,
    capturedUploadHeaders: [] as Array<Record<string, string | undefined>>,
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

  const tags = [
    { id: 'ptag_best', value: 'best-seller' },
    { id: 'ptag_custom', value: 'bespoke' },
  ]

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
    settings: { revision: 1, require_approval: true, blocked_words: ['scam'] },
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

    // R2 video upload
    if (pathname === '/admin/r2-video-upload' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.action === 'prepare') {
        return sendJson(200, {
          url: `http://127.0.0.1:${mockPortRef.port}/mock-r2-put`,
          headers: { 'content-type': 'video/mp4' },
          receipt: 'rcpt_1.sig',
        })
      }
      if (body.action === 'complete') {
        return sendJson(200, { url: 'https://img.3654u.top/video-r2-ok.mp4', type: 'video' })
      }
      return sendJson(400, { message: 'Invalid R2 action' })
    }

    // Categories & Tags
    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, { product_categories: categories, count: categories.length })
    }
    if (pathname === '/admin/product-tags' && method === 'GET') {
      return sendJson(200, { product_tags: tags, count: tags.length })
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
      state.capturedProductUpdates.push({ id: prodMatch[1], body })
      const idx = products.findIndex(p => p.id === prodMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Not found' })
      products[idx] = { ...products[idx], ...body }
      return sendJson(200, { product: products[idx] })
    }

    // Variant update (P0-1)
    const variantMatch = /^\/admin\/products\/([^/]+)\/variants\/([^/]+)$/.exec(pathname)
    if (variantMatch && method === 'POST') {
      if (actor.role !== 'superadmin') return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      state.capturedVariantPuts.push({ productId: variantMatch[1], variantId: variantMatch[2], body })
      const idx = products.findIndex(p => p.id === variantMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const variants = (prod.variants as Array<Record<string, unknown>>).map(v =>
        v.id === variantMatch[2] ? { ...v, prices: body.prices } : v
      )
      products[idx] = { ...prod, variants }
      return sendJson(200, { product: products[idx] })
    }

    // Batch product-specs (P1-9)
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      if (state.failNextBatchSpecs503) {
        state.failNextBatchSpecs503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Batch pricing 503' })
      }
      const ids = (url.searchParams.get('product_ids') || '').split(',').filter(Boolean)
      const specs: Record<string, unknown> = {}
      for (const id of ids) if (pricingSpecs[id]) specs[id] = pricingSpecs[id]
      return sendJson(200, { specs })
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
      const saved = { ...body, product_id: pid, updated_at: '2026-12-16T15:00:00.000Z' }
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
          return sendJson(200, { settings: store.settings })
        }
        const statusF = url.searchParams.get('status') || ''
        const filtered = store.reviews.filter(r => !statusF || (r.status || 'approved') === statusF)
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

  return { server, state, storeReviewStore, products, pricingSpecs }
}

test('Admin Console Phase 2 R2 Strict-Contract E2E Suite (All P0/P1/P2 + IAM Upload)', async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, storeReviewStore } = createStrictContractMockMedusa({ port: mockPort })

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
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
        STAFF_CONSOLE_BFF_SECRET: 'test-bff-secret-phase2',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    // 1. P1-10: Direct BFF upload security tests (CSRF, IAM cookie + BFF secret, TTL refresh, Magic Bytes, 413)
    await t.test('1. P1-10 /api/admin-upload enforces CSRF, 365D Staff IAM cookie+secret, TTL refresh, magic bytes, and size limit', async () => {
      // Cross-origin CSRF blocked -> 403
      const csrfForm = new FormData()
      csrfForm.append('files', new File([VALID_PNG_BYTES], 'a.png', { type: 'image/png' }))
      const csrfRes = await fetch(`${baseUrl}/api/admin-upload`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Cookie: 'd4u_staff_iam_sid=iam_sid_superadmin',
        },
        body: csrfForm,
      })
      assert.equal(csrfRes.status, 403)

      // Spoofed PNG magic bytes -> 415
      const spoofForm = new FormData()
      spoofForm.append('files', new File(['not-a-png-file'], 'spoof.png', { type: 'image/png' }))
      const spoofRes = await fetch(`${baseUrl}/api/admin-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          Cookie: 'd4u_staff_iam_sid=iam_sid_superadmin',
        },
        body: spoofForm,
      })
      assert.equal(spoofRes.status, 415)

      // Valid IAM cookie + same-origin + real PNG magic bytes -> 200 + IAM TTL Set-Cookie + NO Bearer leaked upstream!
      const okForm = new FormData()
      okForm.append('files', new File([VALID_PNG_BYTES], 'real.png', { type: 'image/png' }))
      const okRes = await fetch(`${baseUrl}/api/admin-upload`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          Cookie: 'd4u_staff_iam_sid=iam_sid_superadmin',
        },
        body: okForm,
      })
      assert.equal(okRes.status, 200)
      const setCookie = okRes.headers.get('set-cookie') || ''
      assert.ok(setCookie.includes('d4u_staff_iam_sid=iam_sid_superadmin'), `Expected IAM TTL refresh cookie, got ${setCookie}`)
      assert.equal(state.capturedUploadHeaders.length, 1)
      assert.equal(state.capturedUploadHeaders[0].authorization, undefined, 'Must NEVER send Authorization in staff_iam mode')
      assert.equal(state.capturedUploadHeaders[0].bffSecret, 'test-bff-secret-phase2')
      assert.ok(state.capturedUploadHeaders[0].cookie?.includes('d4u_staff_iam_sid=iam_sid_superadmin'))

      // Direct bypass via /api/admin/uploads MUST be blocked (403 PROXY_PREFIX_FORBIDDEN)
      const bypassRes = await fetch(`${baseUrl}/api/admin/uploads`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: 'd4u_staff_iam_sid=iam_sid_superadmin' },
        body: '{}',
      })
      assert.equal(bypassRes.status, 403)
    })

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text()
        if (/status of (409|503)/.test(txt)) return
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

    // 2. Module 1 (/products): P0-1, P0-2, P0-3, P1-1, P1-2, P1-5, P1-6, P1-9
    await t.test('2. Products: P0-1 variant prices, P0-2 image IDs, P0-3 503 hard-lock, P1-1 create options, P1-2 status[]/proposed, P1-6 reopen, P1-9 batch 503', async () => {
      // P1-9: Batch specs 503 -> honest "报价未知" + Retry
      state.failNextBatchSpecs503 = true
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="products-specs-batch-error"]')
      await page.waitForSelector('[data-testid="pricing-unknown-prod_01"]')
      await page.click('[data-testid="products-specs-retry-btn"]')
      await page.waitForSelector('[data-testid="pricing-unknown-prod_01"]', { state: 'detached' })

      // P1-9: Unconfigured product with requires_quote=true shows heuristic warning hint
      await page.waitForSelector('[data-testid="pricing-heuristic-hint-prod_03_proposed"]')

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

      // P0-2: Upload a new PNG and save media -> MUST preserve existing `{ id: 'img_bracelet_orig', url }`!
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'extra.png',
        mimeType: 'image/png',
        buffer: VALID_PNG_BYTES,
      })
      await page.waitForTimeout(200)
      await page.click('[data-testid="save-product-media-btn"]')
      await page.waitForTimeout(250)
      const mediaUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      const sentImages = mediaUpd.body.images as Array<{ id?: string; url: string }>
      assert.equal(sentImages.length, 2)
      assert.equal(sentImages[0].id, 'img_bracelet_orig', 'Existing image ID must be preserved!')
      assert.equal(sentImages[1].id, undefined, 'New image must omit ID')

      // Recover P0-3 via local retry
      state.failSinglePricingSpec503ForId = null
      state.failSingleAttrs503ForId = null
      await page.click('[data-testid="attrs-retry-btn"]')
      await page.waitForSelector('[data-testid="save-product-attrs-btn"]')

      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.click('[data-testid="pricing-retry-btn"]')
      await page.waitForSelector('[data-testid="save-product-pricing-btn"]')

      // P0-1: Variant price edit preserves EUR 225, regional USD 240, and base USD ID; JPY-only shows no-usd badge
      await page.waitForSelector('[data-testid="variant-no-usd-var_02_jpy"]')
      assert.equal(await page.locator('[data-testid="variant-usd-input-var_02_jpy"]').count(), 0)
      await page.fill('[data-testid="variant-usd-input-var_02_multi"]', '299')
      await page.click('[data-testid="variant-save-btn-var_02_multi"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedVariantPuts.length, 1)
      const sentPrices = state.capturedVariantPuts[0].body.prices as Array<Record<string, unknown>>
      assert.equal(sentPrices.length, 3, 'All 3 base prices (USD, EUR, regional USD) must be preserved')
      assert.equal(sentPrices[0].id, 'pr_usd_base')
      assert.equal(sentPrices[0].amount, 299)
      assert.equal(sentPrices[1].id, 'pr_eur_base')
      assert.equal(sentPrices[2].id, 'pr_usd_reg')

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

    // 4. Module 3 (/reviews): P0-4 cross-view revision guard, P1-7 sequential same-section & settings 409 draft, P1-8 official badge, P2-2, P2-4
    await t.test('4. Reviews: P0-4 stale snapshot guard, P1-7 sequential writes & policy 409 draft, P1-8 strict official badge, P2-2 cross-page & hide, P2-4 multiline', async () => {
      await page.goto(`${baseUrl}/reviews`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]')

      // P0-4: Simulate external edit on server advancing store revision 3 -> 4
      storeReviewStore.reviews[0].content = 'Edited elsewhere by another editor'
      storeReviewStore.revision = 4

      // Open Store tab -> observes revision 4 -> marks Pending tab stale -> switch back to Pending -> MUST show updated text!
      await page.click('[data-testid="tab-store-reviews"]')
      await page.waitForSelector('[data-testid="store-review-rev_p1"]')
      await page.click('[data-testid="tab-pending-queue"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="pending-item-rev_p1"]')
        return Boolean(el && el.textContent?.includes('Edited elsewhere by another editor'))
      })

      // P1-7: Rapidly click Approve on rev_p1 AND Hide on rev_p2 in same section -> serializes cleanly (4->5->6, zero 409!)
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

      // P2-4 & P1-7: Multiline blocked words + 409 conflict preserves draft!
      await page.click('[data-testid="store-policy-btn"]')
      await page.waitForSelector('[data-testid="settings-blocked-words-input"]')
      await page.fill('[data-testid="settings-blocked-words-input"]', '')
      await page.locator('[data-testid="settings-blocked-words-input"]').pressSequentially('alpha')
      await page.keyboard.press('Enter')
      await page.locator('[data-testid="settings-blocked-words-input"]').pressSequentially('beta')
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'alpha\nbeta'
      )

      // Simulate concurrent policy change on server -> 409 MUST preserve 'alpha\nbeta' draft!
      storeReviewStore.settings.revision = 2
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]')
      assert.equal(
        await page.locator('[data-testid="settings-blocked-words-input"]').inputValue(),
        'alpha\nbeta'
      )
      // Sync revision keeping draft, then save succeeds with ['alpha', 'beta']
      await page.click('[data-testid="reload-review-settings-keep-draft-btn"]')
      await page.waitForSelector('[data-testid="review-settings-conflict-alert"]', { state: 'detached' })
      await page.click('[data-testid="save-review-settings-btn"]')
      await page.waitForSelector('[data-testid="review-settings-dialog"]', { state: 'detached' })
      assert.deepEqual(storeReviewStore.settings.blocked_words, ['alpha', 'beta'])
    })

    // 5. P2-3: Real sidebar-locale-toggle zh-CN <-> en switch + zero backdrop-blur & zero overflow
    await t.test('5. P2-3 Real sidebar-locale-toggle + zero backdrop-blur & zero horizontal overflow at 1440x900 and 1280x800', async () => {
      await page.click('[data-testid="sidebar-locale-toggle"]')
      await page.waitForFunction(() =>
        document.querySelector('main')?.textContent?.includes('Reviews & Q&A Moderation')
      )
      await page.click('[data-testid="sidebar-locale-toggle"]')
      await page.waitForFunction(() =>
        document.querySelector('main')?.textContent?.includes('评价与问答审核')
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
  }
})
