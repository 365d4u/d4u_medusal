import assert from 'node:assert/strict'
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
  process.env.PHASE2_SCREENSHOT_DIR || path.join(os.tmpdir(), 'item264-phase2-e2e-shots')
const PRODUCTS_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase2-products.png')
const REVIEWS_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase2-reviews.png')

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

function createPhase2MockMedusa(mockPortRef: { port: number }) {
  const state = {
    failNextProductsList503: true,
    delayProductId: null as string | null,
    releaseDelayedProduct: null as (() => void) | null,
    delayCustomerId: null as string | null,
    releaseDelayedCustomer: null as (() => void) | null,
    delayReviewIds: new Set<string>(),
    reviewPostReleases: new Map<string, () => void>(),
    reviewPostCounts: new Map<string, number>(),
    r2PreparedBytes: [] as number[],
    r2PutReceived: 0,
    r2CompletedReceipts: [] as string[],
    uploadedImageCount: 0,
    capturedPricingPuts: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedAttrPosts: [] as Array<Record<string, unknown>>,
    capturedCustomerUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedConciergeReplies: [] as Array<Record<string, unknown>>,
  }

  // Categories
  const categories: Array<Record<string, unknown>> = [
    {
      id: 'pcat_pendants',
      name: 'Custom Pendants',
      handle: 'custom-pendants',
      description: 'Bespoke hip-hop pendants',
      is_active: true,
      is_internal: false,
      rank: 0,
      parent_category_id: null,
      products: [{ id: 'prod_01' }, { id: 'prod_02' }],
    },
    {
      id: 'pcat_name_pendants',
      name: 'Name Pendants',
      handle: 'name-pendants',
      description: 'Custom name lettering',
      is_active: true,
      is_internal: false,
      rank: 1,
      parent_category_id: 'pcat_pendants',
      products: [{ id: 'prod_01' }],
    },
    {
      id: 'pcat_chains',
      name: 'Cuban & Tennis Chains',
      handle: 'cuban-tennis-chains',
      description: 'VVS Moissanite chains',
      is_active: true,
      is_internal: false,
      rank: 2,
      parent_category_id: null,
      products: [{ id: 'prod_03' }],
    },
    {
      id: 'pcat_internal_vip',
      name: 'Internal VIP Archive',
      handle: 'internal-vip-archive',
      description: 'Admin only',
      is_active: true,
      is_internal: true,
      rank: 9,
      parent_category_id: null,
      products: [],
    },
  ]

  // Tags
  const tags = [
    { id: 'ptag_best', value: 'best-seller' },
    { id: 'ptag_custom', value: 'bespoke' },
    { id: 'ptag_new', value: 'new-arrival' },
  ]

  // Generate 24 products to verify real server pagination (PAGE_SIZE = 20 -> Page 1: 20, Page 2: 4)
  const products: Array<Record<string, unknown>> = [
    {
      id: 'prod_01',
      title: '14K Iced Brush Name Pendant',
      subtitle: 'Handcrafted VVS Moissanite',
      handle: '14k-iced-brush-name-pendant',
      status: 'published',
      description: 'Signature bespoke 14K gold name pendant with VVS1 moissanite setting.',
      thumbnail: null,
      images: [],
      categories: [{ id: 'pcat_pendants', name: 'Custom Pendants', handle: 'custom-pendants' }],
      tags: [{ id: 'ptag_best', value: 'best-seller' }],
      variants: [
        { id: 'var_01', title: '14K Yellow Gold', sku: 'PEND-14K-YG', prices: [{ currency_code: 'usd', amount: 1280 }] },
      ],
      metadata: {
        seo_preserved_key: 'keep-intact-123',
        legacy: {
          id: 'legacy_101',
          specifications: '14K Solid Gold · VVS1 Moissanite · 2.5 inch',
          short_description: 'Custom hand-set pendant',
          personal_summary: '2D sketch + 3D CAD included',
          checkout_summary: 'Ships in 14–21 days',
          cd_no: 'CD-2026-01',
          is_semi: false,
          is_ready_to_ship: false,
          semi_deposit: false,
          full_payment_only: false,
          semi_full_payment_only: false,
          show_on_checkout: true,
          sort: 10,
          video: '',
          untouched_legacy_flag: 'must-survive',
        },
      },
      created_at: '2026-12-10T08:00:00.000Z',
    },
    {
      id: 'prod_02',
      title: 'S925 Moissanite Tennis Bracelet',
      subtitle: '4mm Single Row Ready to Ship',
      handle: 's925-moissanite-tennis-bracelet',
      status: 'published',
      description: 'Ready-to-ship S925 sterling silver tennis bracelet.',
      thumbnail: null,
      images: [],
      categories: [{ id: 'pcat_chains', name: 'Cuban & Tennis Chains', handle: 'cuban-tennis-chains' }],
      tags: [{ id: 'ptag_new', value: 'new-arrival' }],
      variants: [
        { id: 'var_02_7', title: '7 inch / White Gold Plated', sku: 'TB-S925-7', prices: [{ currency_code: 'usd', amount: 249 }] },
        { id: 'var_02_8', title: '8 inch / White Gold Plated', sku: 'TB-S925-8', prices: [{ currency_code: 'usd', amount: 269 }] },
      ],
      metadata: {
        seo_preserved_key: 'bracelet-seo-ok',
        legacy: {
          id: 'legacy_102',
          specifications: 'S925 Sterling Silver · 4mm Moissanite',
          short_description: 'Ready to ship in 48h',
          personal_summary: '',
          checkout_summary: 'In stock',
          cd_no: '',
          is_semi: false,
          is_ready_to_ship: true,
          semi_deposit: false,
          full_payment_only: true,
          semi_full_payment_only: true,
          show_on_checkout: false,
          sort: 20,
          video: '',
        },
      },
      created_at: '2026-12-11T08:00:00.000Z',
    },
  ]

  for (let i = 3; i <= 24; i++) {
    const id = `prod_${String(i).padStart(2, '0')}`
    products.push({
      id,
      title: `Catalog Piece #${i} Moissanite Ring`,
      subtitle: 'Studio Edition',
      handle: `catalog-piece-${i}`,
      status: i % 5 === 0 ? 'draft' : 'published',
      description: `Standard catalog item #${i}`,
      thumbnail: null,
      images: [],
      categories: [{ id: 'pcat_chains', name: 'Cuban & Tennis Chains', handle: 'cuban-tennis-chains' }],
      tags: [],
      variants: [
        { id: `var_${i}`, title: 'Default', sku: `SKU-${i}`, prices: [{ currency_code: 'usd', amount: 180 + i * 5 }] },
      ],
      metadata: { legacy: {} },
      created_at: `2026-12-01T0${i % 9}:00:00.000Z`,
    })
  }

  const pricingSpecs: Record<string, Record<string, unknown>> = {
    prod_01: {
      product_id: 'prod_01',
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: 'Final price depends on gold weight and letter count.',
      self_serve_deposit_enabled: false,
      updated_by: 'usr_1',
      updated_at: '2026-12-15T12:00:00.000Z',
    },
  }

  // Customers (22 records to verify pagination)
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
          id: 'addr_marcus_1',
          first_name: 'Marcus',
          last_name: 'Johnson',
          address_1: '880 Brickell Ave Apt 14B',
          city: 'Miami',
          province: 'FL',
          postal_code: '33131',
          country_code: 'us',
          phone: '+1 305-555-0198',
          is_default_shipping: true,
        },
      ],
    },
    {
      id: 'cus_kenji',
      email: 'kenji.t@tokyo.jp',
      first_name: 'Kenji',
      last_name: 'Takahashi',
      phone: '+81 90-1234-5678',
      has_account: false,
      created_at: '2026-12-01T09:10:00.000Z',
      addresses: [
        {
          id: 'addr_kenji_1',
          first_name: 'Kenji',
          last_name: 'Takahashi',
          address_1: '1-2-3 Shibuya',
          city: 'Tokyo',
          postal_code: '150-0002',
          country_code: 'jp',
          is_default_shipping: true,
        },
      ],
    },
  ]

  for (let i = 3; i <= 22; i++) {
    customers.push({
      id: `cus_extra_${String(i).padStart(2, '0')}`,
      email: `client${i}@example.com`,
      first_name: `Client`,
      last_name: `No${i}`,
      phone: `+1 212-555-01${String(i).padStart(2, '0')}`,
      has_account: i % 2 === 0,
      created_at: '2026-10-15T10:00:00.000Z',
      addresses: [],
    })
  }

  const customOrdersByCustomer: Record<string, Array<Record<string, unknown>>> = {
    cus_marcus: [
      {
        id: 'co_marcus_01',
        order_no: 'CO-20261216-018',
        customer_id: 'cus_marcus',
        customer_email: 'marcus.j@gmail.com',
        title: '14K Iced Brush Name Pendant',
        status: 'active',
        current_stage: 2,
        stage_started: true,
        currency_code: 'usd',
        product_total_cents: 128000,
        shipping_fee_cents: 0,
        paid_total_cents: 40000,
        refunded_total_cents: 0,
        created_at: '2026-12-12T10:00:00.000Z',
      },
    ],
    cus_kenji: [
      {
        id: 'co_kenji_01',
        order_no: 'CO-20261214-007',
        customer_id: 'cus_kenji',
        customer_email: 'kenji.t@tokyo.jp',
        title: 'Custom Kanji Signet Ring',
        status: 'active',
        current_stage: 3,
        stage_started: true,
        currency_code: 'usd',
        product_total_cents: 85000,
        shipping_fee_cents: 3000,
        paid_total_cents: 60000,
        refunded_total_cents: 0,
        created_at: '2026-12-10T10:00:00.000Z',
      },
    ],
  }

  const nativeOrdersByCustomer: Record<string, Array<Record<string, unknown>>> = {
    cus_marcus: [
      {
        id: 'ord_std_501',
        display_id: 501,
        status: 'completed',
        currency_code: 'usd',
        total: 249.5,
        created_at: '2026-12-08T16:00:00.000Z',
      },
    ],
    cus_kenji: [
      {
        id: 'ord_std_502',
        display_id: 502,
        status: 'completed',
        currency_code: 'jpy',
        total: 42000,
        created_at: '2026-12-09T11:30:00.000Z',
      },
    ],
  }

  const paymentCardsByCustomer: Record<string, Array<Record<string, unknown>>> = {
    cus_marcus: [
      {
        id: 'pc_marcus_1',
        card_no: 'PC-20261216-101',
        customer_id: 'cus_marcus',
        customer_email: 'marcus.j@gmail.com',
        status: 'open',
        effective_status: 'open',
        currency_code: 'usd',
        total_amount_cents: 34000,
        created_at: '2026-12-16T08:00:00.000Z',
      },
      {
        id: 'pc_marcus_2',
        card_no: 'PC-20261210-088',
        customer_id: 'cus_marcus',
        customer_email: 'marcus.j@gmail.com',
        status: 'paid',
        effective_status: 'paid',
        currency_code: 'usd',
        total_amount_cents: 40000,
        created_at: '2026-12-10T09:00:00.000Z',
      },
    ],
    cus_kenji: [
      {
        id: 'pc_kenji_1',
        card_no: 'PC-20261205-033',
        customer_id: 'cus_kenji',
        customer_email: 'kenji.t@tokyo.jp',
        status: 'processing',
        effective_status: 'processing',
        currency_code: 'usd',
        total_amount_cents: 28000,
        created_at: '2026-12-05T09:00:00.000Z',
      },
    ],
  }

  // Reviews & Product Q&A
  const storeReviewStore = {
    revision: 3,
    settings: { revision: 1, require_approval: true, blocked_words: ['spam', 'scam'] },
    reviews: [
      {
        id: 'rev_p1',
        reviewer_name: 'Devon K.',
        email: 'devon.k@icloud.com',
        title: 'Insane shine on my 14K custom piece!',
        content: 'Passed diamond tester immediately. The 3D CAD team nailed every edge of my logo pendant.',
        rating: 5,
        status: 'pending',
        review_kind: 'store-reviews',
        review_date: '2026-12-16T11:20:00.000Z',
        media: [],
        helpful_count: 2,
      },
      {
        id: 'rev_p2',
        reviewer_name: 'Spam Bot 99',
        email: 'bot@spam.invalid',
        title: 'Cheap crypto links',
        content: 'Buy discounted links here immediately!',
        rating: 1,
        status: 'pending',
        review_kind: 'store-reviews',
        review_date: '2026-12-16T10:15:00.000Z',
        media: [],
        helpful_count: 0,
      },
      {
        id: 'rev_p3',
        reviewer_name: 'Trash Candidate',
        email: 'trash@example.com',
        title: 'Duplicate test',
        content: 'Accidental double submission please remove.',
        rating: 4,
        status: 'pending',
        review_kind: 'store-reviews',
        review_date: '2026-12-16T09:30:00.000Z',
        media: [],
        helpful_count: 0,
      },
      {
        id: 'rev_a1',
        reviewer_name: 'Sarah L.',
        email: 'sarah.l@gmail.com',
        title: 'Best Cuban link finish',
        content: 'Super heavy clasp and fast DHL shipping.',
        rating: 5,
        status: 'approved',
        review_kind: 'store-reviews',
        review_date: '2026-12-14T15:00:00.000Z',
        media: [],
        helpful_count: 9,
      },
    ] as Array<Record<string, unknown>>,
  }

  const productReviewStore = {
    revision: 5,
    settings: { revision: 2, require_approval: true, blocked_words: ['fake'] },
    reviews: [
      {
        id: 'qa_p1',
        reviewer_name: 'Jayden M.',
        email: 'jayden.m@gmail.com',
        title: '',
        content: 'Can this brush name pendant be made in 18K rose gold with a 6mm Cuban bail?',
        rating: null,
        status: 'pending',
        review_kind: 'product-comments',
        product_id: 'prod_01',
        parent_id: '',
        review_date: '2026-12-16T12:00:00.000Z',
        media: [],
      },
      {
        id: 'qa_a1',
        reviewer_name: 'Marcus J.',
        email: 'marcus.j@gmail.com',
        title: '',
        content: 'How long does CAD approval usually take after paying the $100 deposit?',
        rating: null,
        status: 'approved',
        review_kind: 'product-comments',
        product_id: 'prod_01',
        parent_id: '',
        review_date: '2026-12-15T10:00:00.000Z',
        media: [],
      },
    ] as Array<Record<string, unknown>>,
  }

  let nextCatSeq = 10
  let nextReplySeq = 100

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }

    // Mock R2 presigned PUT endpoint with CORS for real browser XHR upload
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

    // Auth endpoints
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
      if (body.email === 'wilson@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_superadmin' })
      }
      return sendJson(401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' })
    }

    const auth = req.headers.authorization || ''
    if (auth !== 'Bearer tok_superadmin') {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: [
            'orders',
            'custom-orders',
            'invoices',
            'products',
            'customers',
            'reviews',
            'product-reviews',
            'tracking',
            'store-settings',
          ],
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        auth_provider: 'emailpass',
        iam_profile: {
          subject: 'sub_wilson',
          display_name: 'Wilson',
          email: 'wilson@365d4u.com',
          avatar_url: null,
        },
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'usr_1', email: 'wilson@365d4u.com', first_name: 'Wilson', last_name: '' },
      })
    }

    // Uploads (multipart/form-data proxy via /api/admin-upload)
    if (pathname === '/admin/uploads' && method === 'POST') {
      const buf = await readRawBody(req)
      assert.ok(buf.byteLength > 0, 'Expected non-empty multipart upload body')
      state.uploadedImageCount += 1
      return sendJson(200, {
        files: [{ id: `file_${state.uploadedImageCount}`, url: `https://img.3654u.top/mock-img-${state.uploadedImageCount}.png` }],
      })
    }

    // R2 Video Upload 3-step protocol
    if (pathname === '/admin/r2-video-upload' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.action === 'prepare') {
        const bytes = Number(body.bytes)
        state.r2PreparedBytes.push(bytes)
        return sendJson(200, {
          url: `http://127.0.0.1:${mockPortRef.port}/mock-r2-put`,
          headers: { 'content-type': 'video/mp4' },
          receipt: `rcpt_${state.r2PreparedBytes.length}.sig`,
        })
      }
      if (body.action === 'complete') {
        const receipt = String(body.receipt || '')
        state.r2CompletedReceipts.push(receipt)
        return sendJson(200, {
          url: 'https://img.3654u.top/video-uploaded-phase2.mp4',
          type: 'video',
        })
      }
      return sendJson(400, { message: 'Invalid R2 action' })
    }

    // Product Categories
    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, { product_categories: categories, count: categories.length })
    }
    if (pathname === '/admin/product-categories' && method === 'POST') {
      const body = await readJsonBody(req)
      const created = {
        id: `pcat_new_${nextCatSeq++}`,
        name: String(body.name || ''),
        handle: String(body.handle || 'new-cat'),
        description: String(body.description || ''),
        parent_category_id: (body.parent_category_id as string | null) ?? null,
        is_active: body.is_active !== false,
        is_internal: body.is_internal === true,
        rank: Number(body.rank ?? 0),
        products: [],
      }
      categories.push(created)
      return sendJson(200, { product_category: created })
    }
    const catMatch = /^\/admin\/product-categories\/([^/]+)$/.exec(pathname)
    if (catMatch && method === 'POST') {
      const body = await readJsonBody(req)
      const idx = categories.findIndex(c => c.id === catMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Category not found' })
      categories[idx] = { ...categories[idx], ...body }
      return sendJson(200, { product_category: categories[idx] })
    }

    // Product Tags
    if (pathname === '/admin/product-tags' && method === 'GET') {
      return sendJson(200, { product_tags: tags, count: tags.length })
    }

    // Products list & detail & update
    if (pathname === '/admin/products' && method === 'GET') {
      if (state.failNextProductsList503) {
        state.failNextProductsList503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Simulated catalog 503 outage' })
      }
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const statusF = url.searchParams.get('status') || ''
      const catF = url.searchParams.get('category_id') || ''
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)

      const filtered = products.filter(p => {
        if (q && !`${p.title} ${p.handle}`.toLowerCase().includes(q)) return false
        if (statusF && p.status !== statusF) return false
        if (
          catF &&
          !(Array.isArray(p.categories) && (p.categories as Array<{ id: string }>).some(c => c.id === catF))
        ) {
          return false
        }
        return true
      })
      return sendJson(200, {
        products: filtered.slice(offset, offset + limit),
        count: filtered.length,
        limit,
        offset,
      })
    }

    const prodDetailMatch = /^\/admin\/products\/([^/]+)$/.exec(pathname)
    if (prodDetailMatch && method === 'GET') {
      const pid = prodDetailMatch[1]
      if (state.delayProductId === pid) {
        await new Promise<void>(resolve => {
          state.releaseDelayedProduct = resolve
        })
      }
      const found = products.find(p => p.id === pid)
      if (!found) return sendJson(404, { message: 'Product not found' })
      return sendJson(200, { product: found })
    }

    if (prodDetailMatch && method === 'POST') {
      const pid = prodDetailMatch[1]
      const body = await readJsonBody(req)
      const idx = products.findIndex(p => p.id === pid)
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const next = { ...products[idx], ...body }
      if (Array.isArray(body.categories)) {
        next.categories = (body.categories as Array<{ id: string }>).map(ref => {
          const c = categories.find(cat => cat.id === ref.id)
          return { id: ref.id, name: String(c?.name || ref.id), handle: String(c?.handle || '') }
        })
      }
      if (Array.isArray(body.tags)) {
        next.tags = (body.tags as Array<{ id: string }>).map(ref => {
          const tg = tags.find(t => t.id === ref.id)
          return { id: ref.id, value: tg?.value || ref.id }
        })
      }
      products[idx] = next
      return sendJson(200, { product: next })
    }

    // Batch product-specs
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      const ids = (url.searchParams.get('product_ids') || '').split(',').filter(Boolean)
      const specs: Record<string, unknown> = {}
      for (const id of ids) {
        if (pricingSpecs[id]) specs[id] = pricingSpecs[id]
      }
      return sendJson(200, { specs })
    }

    // Single product-specs GET / PUT
    const specMatch = /^\/admin\/custom-orders\/product-specs\/([^/]+)$/.exec(pathname)
    if (specMatch && method === 'GET') {
      const pid = specMatch[1]
      if (state.delayProductId === pid) {
        // Already delayed on product detail; keep fast or align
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
      state.capturedPricingPuts.push({ productId: pid, body })
      const saved = {
        ...body,
        product_id: pid,
        updated_by: 'usr_1',
        updated_at: '2026-12-16T14:00:00.000Z',
      }
      pricingSpecs[pid] = saved
      return sendJson(200, { product_id: pid, spec: saved })
    }

    // Product attributes (safe shallow merge into metadata.legacy)
    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      const pid = url.searchParams.get('id') || ''
      const found = products.find(p => p.id === pid)
      if (!found) return sendJson(404, { message: 'Product not found' })
      const legacy = ((found.metadata as Record<string, unknown>)?.legacy || {}) as Record<string, unknown>
      return sendJson(200, { product: found, attributes: legacy })
    }

    if (pathname === '/admin/store-management/product-attributes' && method === 'POST') {
      const body = await readJsonBody(req)
      state.capturedAttrPosts.push(body)
      const pid = String(body.id || '')
      const idx = products.findIndex(p => p.id === pid)
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const existingMeta = (products[idx].metadata || {}) as Record<string, unknown>
      const existingLegacy = (existingMeta.legacy || {}) as Record<string, unknown>
      products[idx] = {
        ...products[idx],
        metadata: {
          ...existingMeta,
          legacy: {
            ...existingLegacy,
            ...(body.attributes as Record<string, unknown>),
          },
        },
      }
      return sendJson(200, { product: products[idx] })
    }

    // Customers list / detail / update
    if (pathname === '/admin/customers' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      const filtered = customers.filter(c => {
        if (!q) return true
        return `${c.first_name || ''} ${c.last_name || ''} ${c.email || ''}`.toLowerCase().includes(q)
      })
      return sendJson(200, {
        customers: filtered.slice(offset, offset + limit),
        count: filtered.length,
        limit,
        offset,
      })
    }

    const cusMatch = /^\/admin\/customers\/([^/]+)$/.exec(pathname)
    if (cusMatch && method === 'GET') {
      const cid = cusMatch[1]
      if (state.delayCustomerId === cid) {
        await new Promise<void>(resolve => {
          state.releaseDelayedCustomer = resolve
        })
      }
      const found = customers.find(c => c.id === cid)
      if (!found) return sendJson(404, { message: 'Customer not found' })
      return sendJson(200, { customer: found })
    }

    if (cusMatch && method === 'POST') {
      const cid = cusMatch[1]
      const body = await readJsonBody(req)
      state.capturedCustomerUpdates.push({ id: cid, body })
      const idx = customers.findIndex(c => c.id === cid)
      if (idx < 0) return sendJson(404, { message: 'Customer not found' })
      customers[idx] = { ...customers[idx], ...body }
      return sendJson(200, { customer: customers[idx] })
    }

    // Customer 360 slices: custom-orders, orders, payment-cards
    if (pathname === '/admin/custom-orders' && method === 'GET') {
      const cid = url.searchParams.get('customer_id') || ''
      const list = cid ? customOrdersByCustomer[cid] || [] : []
      return sendJson(200, { orders: list, count: list.length, limit: 50, offset: 0 })
    }
    if (pathname === '/admin/orders' && method === 'GET') {
      const cid = url.searchParams.get('customer_id') || ''
      const list = cid ? nativeOrdersByCustomer[cid] || [] : []
      return sendJson(200, { orders: list, count: list.length, limit: 50, offset: 0 })
    }
    if (pathname === '/admin/payment-cards' && method === 'GET') {
      const cid = url.searchParams.get('customer_id') || ''
      const list = cid ? paymentCardsByCustomer[cid] || [] : []
      return sendJson(200, { payment_cards: list, count: list.length, limit: 50, offset: 0 })
    }

    // Store reviews & product reviews
    const reviewSecMatch = /^\/admin\/store-management\/(reviews|product-reviews)$/.exec(pathname)
    if (reviewSecMatch) {
      const sec = reviewSecMatch[1]
      const store = sec === 'reviews' ? storeReviewStore : productReviewStore
      const kind = sec === 'product-reviews' ? 'product-comments' : 'store-reviews'

      if (method === 'GET') {
        if (url.searchParams.get('settings') === 'true') {
          return sendJson(200, { settings: store.settings })
        }
        const statusF = url.searchParams.get('status') || ''
        const q = (url.searchParams.get('q') || '').toLowerCase()
        const prodF = url.searchParams.get('product_id') || ''
        const limit = Number(url.searchParams.get('limit') || 25)
        const offset = Number(url.searchParams.get('offset') || 0)

        const filtered = store.reviews
          .filter(r => {
            if (statusF && (r.status || 'approved') !== statusF) return false
            if (prodF && String(r.product_id || '') !== prodF) return false
            if (q && !`${r.id} ${r.reviewer_name} ${r.content} ${r.title || ''}`.toLowerCase().includes(q)) {
              return false
            }
            return true
          })
          .sort((a, b) => String(b.review_date || '').localeCompare(String(a.review_date || '')))

        return sendJson(200, {
          kind,
          reviews: filtered.slice(offset, offset + limit),
          count: filtered.length,
          revision: store.revision,
          limit,
          offset,
        })
      }

      if (method === 'POST') {
        const body = await readJsonBody(req)
        if (body.action === 'settings') {
          const incoming = body.settings as Record<string, unknown>
          store.settings = {
            revision: store.settings.revision + 1,
            require_approval: Boolean(incoming.require_approval),
            blocked_words: Array.isArray(incoming.blocked_words)
              ? (incoming.blocked_words as string[])
              : [],
          }
          return sendJson(200, { settings: store.settings })
        }

        const incomingReview = body.review as Record<string, unknown>
        const revId = String(incomingReview?.id || `reply_${nextReplySeq++}`)
        state.reviewPostCounts.set(revId, (state.reviewPostCounts.get(revId) || 0) + 1)

        if (state.delayReviewIds.has(revId)) {
          await new Promise<void>(resolve => {
            state.reviewPostReleases.set(revId, resolve)
          })
        }

        if (sec === 'product-reviews' && incomingReview.parent_id) {
          state.capturedConciergeReplies.push(incomingReview)
        }

        const saved = {
          ...incomingReview,
          id: revId,
          review_kind: kind,
          review_date: String(incomingReview.review_date || new Date().toISOString()),
        }
        const idx = store.reviews.findIndex(r => r.id === revId)
        if (idx >= 0) store.reviews[idx] = { ...store.reviews[idx], ...saved }
        else store.reviews.unshift(saved)

        store.revision += 1
        return sendJson(200, { success: true, revision: store.revision })
      }
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock path ${method} ${pathname}` })
  })

  return { server, state, products }
}

test('Admin Console Phase 2 E2E Suite (Products/Categories + Customer 360 + Reviews/Q&A)', async t => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, products } = createPhase2MockMedusa({ port: mockPort })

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
    page.setDefaultTimeout(12_000)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text()
        // Ignore the intentionally simulated initial 503 network resource error log
        if (txt.includes('status of 503')) return
        consoleErrors.push(txt)
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const assertViewportHealth = async (label: string) => {
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(vp)
        await page.waitForTimeout(100)
        const check = await page.evaluate(() => {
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
        assert.equal(check.blurCount, 0, `[${label} ${vp.width}x${vp.height}] Forbidden backdrop-filter found`)
        assert.equal(
          check.overflow,
          false,
          `[${label} ${vp.width}x${vp.height}] Horizontal overflow: scrollWidth=${check.scrollWidth}, innerWidth=${check.innerWidth}`
        )
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }

    // Sign in once via real login page
    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await page.fill('#login-email', 'wilson@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForURL(u => !u.pathname.includes('/login'))

    await t.test('1. Products & Categories: 503 retry, pagination, switch race guard, custom pricing, R2 video, image upload, categories', async () => {
      await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })

      // Initial 503 must render explicit error alert (never empty state) + Retry recovers
      await page.waitForSelector('[data-testid="products-load-error"]')
      await page.click('[data-testid="products-retry-btn"]')
      await page.waitForSelector('[data-testid="product-row-prod_01"]')

      // Verify custom quote vs standard retail badges on Page 1
      const row01Text = await page.locator('[data-testid="product-row-prod_01"]').innerText()
      assert.ok(row01Text.includes('定制询价'), `Expected custom quote badge on prod_01, got ${row01Text}`)
      const row02Text = await page.locator('[data-testid="product-row-prod_02"]').innerText()
      assert.ok(row02Text.includes('标准标品'), `Expected standard badge on prod_02, got ${row02Text}`)

      // Real server pagination Page 1 -> Page 2 -> Page 1
      await page.click('[data-testid="products-next-page"]')
      await page.waitForSelector('[data-testid="product-row-prod_21"]')
      await page.click('[data-testid="products-prev-page"]')
      await page.waitForSelector('[data-testid="product-row-prod_01"]')

      // Race condition guard: delay prod_01, click prod_01, immediately close & click prod_02, then release prod_01
      state.delayProductId = 'prod_01'
      await page.click('[data-testid="edit-product-btn-prod_01"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      await page.click('[data-testid="edit-product-btn-prod_02"]')
      await page.waitForSelector('[data-testid="product-title-input"]')
      assert.equal(
        await page.locator('[data-testid="product-title-input"]').inputValue(),
        'S925 Moissanite Tennis Bracelet'
      )

      // Release delayed prod_01 -> must NOT overwrite prod_02 form!
      state.delayProductId = null
      state.releaseDelayedProduct?.()
      state.releaseDelayedProduct = null
      await page.waitForTimeout(250)
      assert.equal(
        await page.locator('[data-testid="product-title-input"]').inputValue(),
        'S925 Moissanite Tennis Bracelet'
      )

      // Switch to Pricing tab on prod_02 -> switch Standard -> Custom Quote -> test range validation & save
      await page.click('[data-testid="product-sheet-tab-pricing"]')
      await page.waitForSelector('[data-testid="pricing-mode-custom_quote"]')
      await page.click('[data-testid="pricing-mode-custom_quote"]')

      // Invalid range: min > max must block submission
      await page.fill('[data-testid="pricing-deposit-input"]', '150')
      await page.fill('[data-testid="pricing-min-input"]', '2000')
      await page.fill('[data-testid="pricing-max-input"]', '1200')
      await page.waitForSelector('[data-testid="pricing-range-error"]')
      const putCountBefore = state.capturedPricingPuts.length
      await page.click('[data-testid="save-product-pricing-btn"]')
      assert.equal(state.capturedPricingPuts.length, putCountBefore, 'Invalid range must block PUT')

      // Valid pricing + self_serve_deposit_enabled toggle -> save
      await page.fill('[data-testid="pricing-deposit-input"]', '120')
      await page.fill('[data-testid="pricing-min-input"]', '980')
      await page.fill('[data-testid="pricing-max-input"]', '1650')
      await page.fill('[data-testid="pricing-note-input"]', 'Includes 2D sketch, 3D CAD, and VVS1 upgrade option.')
      await page.click('[data-testid="pricing-self-serve-switch"]')
      await page.click('[data-testid="save-product-pricing-btn"]')
      await page.waitForTimeout(250)

      assert.equal(state.capturedPricingPuts.length, putCountBefore + 1)
      const lastPut = state.capturedPricingPuts[state.capturedPricingPuts.length - 1]
      assert.equal(lastPut.productId, 'prod_02')
      assert.equal(lastPut.body.deposit_cents, 12000)
      assert.equal(lastPut.body.estimated_total_min_cents, 98000)
      assert.equal(lastPut.body.estimated_total_max_cents, 165000)
      assert.equal(lastPut.body.self_serve_deposit_enabled, true)

      // Capture 2x DPR screenshot of Products unified editor drawer with Custom Quote pricing!
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: PRODUCTS_SCREENSHOT, fullPage: false })

      // Switch to Media, R2 & Attrs tab -> upload image via /api/admin-upload + upload R2 video + save attributes
      await page.click('[data-testid="product-sheet-tab-media"]')
      await page.waitForSelector('[data-testid="r2-video-file-input"]')

      // Multipart image upload
      await page.setInputFiles('[data-testid="product-image-file-input"]', {
        name: 'bracelet.png',
        mimeType: 'image/png',
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]),
      })
      await page.waitForTimeout(200)
      assert.equal(state.uploadedImageCount, 1)
      await page.click('[data-testid="save-product-media-btn"]')
      await page.waitForTimeout(150)

      // R2 3-step video upload
      const fakeMp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(64)])
      await page.setInputFiles('[data-testid="r2-video-file-input"]', {
        name: 'showcase.mp4',
        mimeType: 'video/mp4',
        buffer: fakeMp4,
      })
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="r2-video-url-input"]') as HTMLInputElement | null
        return Boolean(el && el.value.includes('video-uploaded-phase2.mp4'))
      })
      assert.equal(state.r2PreparedBytes.length, 1)
      assert.equal(state.r2PutReceived, fakeMp4.byteLength)
      assert.equal(state.r2CompletedReceipts.length, 1)

      // Update extended attribute and save -> verify unrelated metadata keys preserved
      await page.fill('[data-testid="attr-cd_no-input"]', 'CD-BRACELET-88')
      await page.click('[data-testid="save-product-attrs-btn"]')
      await page.waitForTimeout(250)
      const updatedProd02 = products.find(p => p.id === 'prod_02')
      const meta02 = updatedProd02?.metadata as Record<string, unknown>
      assert.equal(meta02.seo_preserved_key, 'bracelet-seo-ok', 'Unrelated top-level metadata key must be preserved')
      assert.equal(
        (meta02.legacy as Record<string, unknown>).video,
        'https://img.3654u.top/video-uploaded-phase2.mp4'
      )

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })

      // Category management tab: create subcategory + deactivate existing category
      await page.click('[data-testid="tab-categories"]')
      await page.waitForSelector('[data-testid="category-row-pcat_pendants"]')
      await page.click('[data-testid="new-category-btn"]')
      await page.waitForSelector('[data-testid="category-editor-sheet"]')
      await page.fill('[data-testid="category-name-input"]', 'Iced Out Rings')
      await page.click('[data-testid="save-category-btn"]')
      await page.waitForSelector('[data-testid="category-editor-sheet"]', { state: 'detached' })
      assert.ok((await page.locator('table').innerText()).includes('Iced Out Rings'))

      // Deactivate pcat_chains
      await page.click('[data-testid="edit-category-btn-pcat_chains"]')
      await page.waitForSelector('[data-testid="category-active-switch"]')
      await page.click('[data-testid="category-active-switch"]')
      await page.click('[data-testid="save-category-btn"]')
      await page.waitForSelector('[data-testid="category-editor-sheet"]', { state: 'detached' })
      const chainsRow = await page.locator('[data-testid="category-row-pcat_chains"]').innerText()
      assert.ok(chainsRow.includes('已停用'), `Expected inactive badge on pcat_chains, got ${chainsRow}`)

      await assertViewportHealth('products')
    })

    await t.test('2. Customer 360° Directory: pagination, switch race guard, profile edit, and all 3 order/card slices', async () => {
      await page.goto(`${baseUrl}/customers`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="customer-row-cus_marcus"]')

      // Server pagination Page 1 -> Page 2 -> Page 1
      await page.click('[data-testid="customers-next-page"]')
      await page.waitForSelector('[data-testid="customer-row-cus_extra_21"]')
      await page.click('[data-testid="customers-prev-page"]')
      await page.waitForSelector('[data-testid="customer-row-cus_marcus"]')

      // Race protection: delay cus_marcus, open cus_marcus, close and open cus_kenji, release cus_marcus
      state.delayCustomerId = 'cus_marcus'
      await page.click('[data-testid="open-customer-360-cus_marcus"]')
      await page.waitForSelector('[data-testid="customer-360-sheet"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="customer-360-sheet"]', { state: 'detached' })

      await page.click('[data-testid="open-customer-360-cus_kenji"]')
      await page.waitForSelector('[data-testid="customer-standard-order-ord_std_502"]')
      state.delayCustomerId = null
      state.releaseDelayedCustomer?.()
      state.releaseDelayedCustomer = null
      await page.waitForTimeout(250)

      // Verify Kenji's 360° data is intact (including JPY 0-decimal formatting JPY 42,000!)
      const kenjiSheetText = await page.locator('[data-testid="customer-360-sheet"]').innerText()
      assert.ok(kenjiSheetText.includes('Kenji Takahashi'))
      assert.ok(kenjiSheetText.includes('JPY 42,000'), `Expected JPY 0-decimal format, got ${kenjiSheetText}`)
      assert.ok(kenjiSheetText.includes('CO-20261214-007'))
      assert.ok(kenjiSheetText.includes('PC-20261205-033'))
      assert.ok(kenjiSheetText.includes('支付处理中'))

      // Close Kenji & open Marcus -> edit profile + verify deep links
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="customer-360-sheet"]', { state: 'detached' })

      await page.click('[data-testid="open-customer-360-cus_marcus"]')
      await page.waitForSelector('[data-testid="customer-custom-order-co_marcus_01"]')
      const customHref = await page
        .locator('[data-testid="customer-custom-order-co_marcus_01"]')
        .getAttribute('href')
      assert.equal(customHref, '/orders/custom?orderId=co_marcus_01')

      const newCardHref = await page
        .locator('[data-testid="customer-create-card-link"]')
        .getAttribute('href')
      assert.equal(newCardHref, '/orders/payment-cards?email=marcus.j%40gmail.com')

      // Edit Marcus phone & save
      await page.fill('[data-testid="customer-phone-input"]', '+1 305-888-9999')
      await page.click('[data-testid="save-customer-profile-btn"]')
      await page.waitForTimeout(200)
      assert.equal(state.capturedCustomerUpdates.length, 1)
      assert.equal(state.capturedCustomerUpdates[0].body.phone, '+1 305-888-9999')

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="customer-360-sheet"]', { state: 'detached' })
      assert.ok((await page.locator('[data-testid="customer-row-cus_marcus"]').innerText()).includes('+1 305-888-9999'))

      await assertViewportHealth('customers')
    })

    await t.test('3. Reviews & Q&A Moderation: pending queue, screenshot, concurrent per-ID lock, delete dialog, official Concierge reply', async () => {
      await page.goto(`${baseUrl}/reviews`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]')
      await page.waitForSelector('[data-testid="pending-item-qa_p1"]')

      // Verify moderation policy bar shows approval required
      const policyText = await page.locator('[data-testid="moderation-policy-bar"]').innerText()
      assert.ok(policyText.includes('先审后发'), `Expected approval required badge, got ${policyText}`)

      // Capture 2x DPR screenshot of Pending Queue state!
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: REVIEWS_SCREENSHOT, fullPage: false })

      // Per-ID concurrent lock test: delay rev_p1 approval, click rev_p1 -> verify disabled while rev_p2 can still be hidden!
      state.delayReviewIds.add('rev_p1')
      await page.click('[data-testid="pending-approve-rev_p1"]')
      await page.waitForTimeout(100)
      assert.equal(await page.locator('[data-testid="pending-approve-rev_p1"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="pending-hide-rev_p2"]').isDisabled(), false)

      // Hide rev_p2 while rev_p1 is still in-flight!
      await page.click('[data-testid="pending-hide-rev_p2"]')
      await page.waitForTimeout(200)

      // Release rev_p1 -> verify only 1 POST sent for rev_p1
      state.delayReviewIds.delete('rev_p1')
      state.reviewPostReleases.get('rev_p1')?.()
      state.reviewPostReleases.delete('rev_p1')
      await page.waitForSelector('[data-testid="pending-item-rev_p1"]', { state: 'detached' })
      assert.equal(state.reviewPostCounts.get('rev_p1'), 1, 'Per-ID lock must prevent duplicate POSTs')

      // Delete rev_p3 via confirmation Dialog
      await page.click('[data-testid="pending-delete-rev_p3"]')
      await page.waitForSelector('[data-testid="review-delete-confirm-dialog"]')
      await page.click('[data-testid="review-delete-confirm-btn"]')
      await page.waitForSelector('[data-testid="pending-item-rev_p3"]', { state: 'detached' })

      // Switch to Product Q&A tab -> submit official 365D4U Concierge reply
      await page.click('[data-testid="tab-product-qa"]')
      await page.waitForSelector('[data-testid="product-thread-qa_a1"]')
      await page.click('[data-testid="open-reply-btn-qa_a1"]')
      await page.fill(
        '[data-testid="concierge-reply-input-qa_a1"]',
        'Our CAD engineers deliver your 3D render within 3–5 business days after deposit confirmation.'
      )
      await page.click('[data-testid="concierge-reply-submit-qa_a1"]')
      await page.waitForTimeout(300)

      assert.equal(state.capturedConciergeReplies.length, 1)
      assert.equal(state.capturedConciergeReplies[0].reviewer_name, '365D4U Concierge')
      assert.equal(state.capturedConciergeReplies[0].parent_id, 'qa_a1')
      const threadText = await page.locator('[data-testid="product-thread-qa_a1"]').innerText()
      assert.ok(threadText.includes('365D4U Concierge'))
      assert.ok(threadText.includes('官方客服'))

      await assertViewportHealth('reviews')
    })

    await t.test('4. Bilingual zh-CN / en switch & zero raw enum leaks + zero console/page errors', async () => {
      // Check zh-CN has no raw status enums leaking on /reviews
      const zhBody = await page.locator('main').innerText()
      assert.ok(!/\b(pending|approved|spam|trash)\b/.test(zhBody), `Raw English review status leaked in zh-CN: ${zhBody}`)

      // Toggle locale to English
      const localeBtn = page.locator('[data-testid="locale-toggle"]')
      if ((await localeBtn.count()) > 0) {
        await localeBtn.click()
        await page.waitForTimeout(200)
        const enBody = await page.locator('main').innerText()
        assert.ok(enBody.includes('Reviews & Q&A Moderation'), 'Expected English title after locale switch')
        // Toggle back to zh-CN
        await localeBtn.click()
        await page.waitForTimeout(150)
      }

      assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
    })
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
