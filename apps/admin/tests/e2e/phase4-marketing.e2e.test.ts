import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const DEFAULT_SCREENSHOT_PATH =
  '/Users/wilson/Library/Application Support/orca/chat-scratch/74d5bf378e7ce305ff78f7f14bff3748/item277-promotions.png'
const SCREENSHOT_PATH =
  process.env.PHASE4_MARKETING_SCREENSHOT_PATH || DEFAULT_SCREENSHOT_PATH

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

interface MockPromotion {
  id: string
  code: string
  is_automatic: boolean
  type: 'standard' | 'buyget'
  status: 'active' | 'draft' | 'inactive'
  limit: number | null
  used: number
  campaign: { id: string; name: string } | null
  rules: Array<{ id: string; attribute: string; operator: string; values: Array<{ value: string }> }>
  application_method: {
    id: string
    type: 'percentage' | 'fixed'
    target_type: 'order' | 'items' | 'shipping_methods'
    allocation?: 'across' | 'each' | 'once' | null
    value: number
    currency_code?: string | null
    max_quantity?: number | null
    target_rules?: Array<{ id: string; attribute: string; operator: string; values: Array<{ value: string }> }>
    buy_rules?: Array<{ id: string; attribute: string; operator: string; values: Array<{ value: string }> }>
  }
  created_at: string
  updated_at: string
}

interface MockPriceListPrice {
  id: string
  currency_code: string
  amount: number
  min_quantity?: number | null
  max_quantity?: number | null
  price_set: {
    id: string
    variant: {
      id: string
      title: string
      sku: string
      product: { id: string; title: string }
    }
  }
}

interface MockPriceList {
  id: string
  title: string
  description: string
  type: 'sale' | 'override'
  status: 'active' | 'draft'
  starts_at: string | null
  ends_at: string | null
  rules: Record<string, string[]>
  prices: MockPriceListPrice[]
  created_at: string
  updated_at: string
}

function createStrictMedusaMarketingMock() {
  const products = [
    {
      id: 'prod_ring_01',
      title: '18K Gold Halo Diamond Ring',
      status: 'published',
      variants: [
        {
          id: 'var_ring_6',
          title: 'Size 6 / Yellow Gold',
          sku: 'RING-HALO-6',
          prices: [{ id: 'p_base_1', currency_code: 'usd', amount: 1280 }],
        },
        {
          id: 'var_ring_7',
          title: 'Size 7 / Rose Gold',
          sku: 'RING-HALO-7',
          prices: [{ id: 'p_base_2', currency_code: 'usd', amount: 1320 }],
        },
      ],
    },
    {
      id: 'prod_neck_02',
      title: 'Custom Pearl Pendant Necklace',
      status: 'published',
      variants: [
        {
          id: 'var_neck_18',
          title: '18 inch / 14K White Gold',
          sku: 'NECK-PRL-18',
          prices: [{ id: 'p_base_3', currency_code: 'usd', amount: 460 }],
        },
      ],
    },
  ]

  const variantMetaById = new Map<
    string,
    { id: string; title: string; sku: string; product: { id: string; title: string } }
  >()
  for (const p of products) {
    for (const v of p.variants) {
      variantMetaById.set(v.id, {
        id: v.id,
        title: v.title,
        sku: v.sku,
        product: { id: p.id, title: p.title },
      })
    }
  }

  let promoSeq = 10
  let priceListSeq = 10
  let priceSeq = 100

  const promotions: MockPromotion[] = [
    {
      id: 'promo_vip_rules',
      code: 'VIP15',
      is_automatic: false,
      type: 'standard',
      status: 'active',
      limit: 200,
      used: 18,
      campaign: { id: 'camp_vip', name: 'VIP Retention' },
      rules: [
        {
          id: 'pr_vip_1',
          attribute: 'customer_group_id',
          operator: 'in',
          values: [{ value: 'cg_vip_members' }],
        },
      ],
      application_method: {
        id: 'am_vip',
        type: 'percentage',
        target_type: 'order',
        allocation: 'across',
        value: 15,
        currency_code: null,
        max_quantity: null,
        target_rules: [
          {
            id: 'tr_vip_1',
            attribute: 'items.product.id',
            operator: 'in',
            values: [{ value: 'prod_ring_01' }],
          },
        ],
      },
      created_at: '2026-12-01T08:00:00.000Z',
      updated_at: '2026-12-10T08:00:00.000Z',
    },
    {
      id: 'promo_welcome',
      code: 'WELCOME25',
      is_automatic: false,
      type: 'standard',
      status: 'draft',
      limit: 500,
      used: 0,
      campaign: null,
      rules: [],
      application_method: {
        id: 'am_welcome',
        type: 'fixed',
        target_type: 'order',
        allocation: 'across',
        value: 25,
        currency_code: 'usd',
        max_quantity: null,
      },
      created_at: '2026-12-05T08:00:00.000Z',
      updated_at: '2026-12-05T08:00:00.000Z',
    },
  ]

  const priceLists: MockPriceList[] = [
    {
      id: 'plist_holiday',
      title: '年末假日特价',
      description: '精选钻戒与吊坠限时特惠',
      type: 'sale',
      status: 'active',
      starts_at: '2026-12-15T00:00:00.000Z',
      ends_at: '2026-12-31T23:59:00.000Z',
      rules: {},
      prices: [
        {
          id: 'plp_ring_6',
          currency_code: 'usd',
          amount: 1099,
          price_set: { id: 'pset_1', variant: variantMetaById.get('var_ring_6')! },
        },
        {
          id: 'plp_ring_7',
          currency_code: 'usd',
          amount: 1150,
          price_set: { id: 'pset_2', variant: variantMetaById.get('var_ring_7')! },
        },
      ],
      created_at: '2026-12-10T08:00:00.000Z',
      updated_at: '2026-12-12T08:00:00.000Z',
    },
  ]

  const state = {
    failNextPromotionsList503: false,
    failNextPromotionDetail503: false,
    failNextPriceListsList503: false,
    failNextPriceListPrices503: false,
    promotionsGetCount: 0,
    priceListsGetCount: 0,
    capturedPromotionCreates: [] as Array<Record<string, unknown>>,
    capturedPromotionUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPriceListBatches: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPromotionListQueryKeys: [] as string[][],
  }

  const staffPages = [
    { id: 'orders', label: 'Orders' },
    { id: 'custom-orders', label: 'Custom orders' },
    { id: 'products', label: 'Products' },
    { id: 'customers', label: 'Customers' },
    { id: 'reviews', label: 'Store reviews' },
  ]

  type Actor = {
    userId: string
    email: string
    name: string
    superAdmin: boolean
    authMode: 'staff_iam' | 'password_emergency'
  }

  const resolveActor = (req: http.IncomingMessage): Actor | null => {
    const cookie = String(req.headers.cookie || '')
    const auth = String(req.headers.authorization || '')
    if (cookie.includes('d4u_staff_iam_sid=sid_superadmin_iam')) {
      return {
        userId: 'usr_wilson',
        email: 'wilson@365d4u.com',
        name: 'Wilson Chen',
        superAdmin: true,
        authMode: 'staff_iam',
      }
    }
    if (cookie.includes('d4u_staff_iam_sid=sid_staff_non_super')) {
      return {
        userId: 'usr_ada',
        email: 'ada@365d4u.com',
        name: 'Ada Lin',
        superAdmin: false,
        authMode: 'staff_iam',
      }
    }
    if (auth === 'Bearer tok_superadmin_pw') {
      return {
        userId: 'usr_wilson',
        email: 'wilson@365d4u.com',
        name: 'Wilson Chen',
        superAdmin: true,
        authMode: 'password_emergency',
      }
    }
    return null
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = req.method || 'GET'

    const sendJson = (status: number, body: unknown) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json')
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
      if (body.email === 'wilson@365d4u.com') {
        return sendJson(200, { token: 'tok_superadmin_pw' })
      }
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const actor = resolveActor(req)
    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        auth_provider: actor.authMode === 'staff_iam' ? 'staff_iam' : 'emailpass',
        iam_profile:
          actor.authMode === 'staff_iam'
            ? {
                subject: `sub_${actor.userId}`,
                display_name: actor.name,
                email: actor.email,
                avatar_url: null,
              }
            : null,
        grant: {
          enabled: true,
          super_admin: actor.superAdmin,
          pages: staffPages.map(p => p.id),
          create_invoices: actor.superAdmin,
          manage_payment_limit: actor.superAdmin,
          custom_order_role: actor.superAdmin ? 'admin' : 'staff',
        },
        pages: staffPages,
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: actor.userId, email: actor.email, first_name: actor.name, last_name: '' },
      })
    }

    // ---- Products lookup for Price List variant picker ----
    if (pathname === '/admin/products' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = q
        ? products.filter(
            p =>
              p.title.toLowerCase().includes(q) ||
              p.variants.some(v => v.sku.toLowerCase().includes(q) || v.title.toLowerCase().includes(q))
          )
        : products
      return sendJson(200, { products: filtered, count: filtered.length, limit: 20, offset: 0 })
    }

    // ---- Promotions (strict Medusa 2.23.2 schema) ----
    if (pathname === '/admin/promotions' && method === 'GET') {
      state.promotionsGetCount++
      if (!actor.superAdmin) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      }
      // Enforce Medusa 2.23.2 AdminGetPromotionsParams.strict(): `status` is NOT allowed!
      const keys = [...url.searchParams.keys()]
      state.capturedPromotionListQueryKeys.push(keys)
      const allowedKeys = new Set([
        'q',
        'code',
        'id',
        'campaign_id',
        'limit',
        'offset',
        'order',
        'fields',
        'with_deleted',
      ])
      const illegal = keys.filter(k => !allowedKeys.has(k))
      if (illegal.length > 0) {
        return sendJson(400, {
          type: 'invalid_data',
          message: `Unrecognized key(s) in query: ${illegal.join(', ')}`,
        })
      }
      if (state.failNextPromotionsList503) {
        state.failNextPromotionsList503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Promotions DB unavailable' })
      }
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const list = q ? promotions.filter(p => p.code.toLowerCase().includes(q)) : promotions
      return sendJson(200, {
        promotions: structuredClone(list),
        count: list.length,
        offset: 0,
        limit: Number(url.searchParams.get('limit') || 50),
      })
    }

    if (pathname === '/admin/promotions' && method === 'POST') {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      state.capturedPromotionCreates.push(body)

      const code = typeof body.code === 'string' ? body.code.trim() : ''
      const am = body.application_method as MockPromotion['application_method'] | undefined
      if (!code || !body.type || !am || typeof am.value !== 'number') {
        return sendJson(400, { type: 'invalid_data', message: 'Missing required promotion fields' })
      }
      if (body.is_automatic === true && body.limit !== null && body.limit !== undefined) {
        return sendJson(400, {
          type: 'invalid_data',
          message: 'Automatic promotions cannot have a usage limit',
        })
      }
      if (am.allocation === 'across' && am.max_quantity !== null && am.max_quantity !== undefined) {
        return sendJson(400, {
          type: 'invalid_data',
          message: 'application_method.max_quantity is not allowed for allocation (across)',
        })
      }
      if (am.allocation === 'each' && (am.max_quantity === null || am.max_quantity === undefined)) {
        return sendJson(400, {
          type: 'invalid_data',
          message: 'application_method.max_quantity is required when allocation is each',
        })
      }
      if (promotions.some(p => p.code.toLowerCase() === code.toLowerCase())) {
        return sendJson(400, { type: 'duplicate_error', message: `Promotion code ${code} already exists` })
      }

      const now = new Date().toISOString()
      const created: MockPromotion = {
        id: `promo_${++promoSeq}`,
        code,
        is_automatic: body.is_automatic === true,
        type: body.type === 'buyget' ? 'buyget' : 'standard',
        status: (body.status as MockPromotion['status']) || 'draft',
        limit: typeof body.limit === 'number' ? body.limit : null,
        used: 0,
        campaign: null,
        rules: [],
        application_method: {
          id: `am_${promoSeq}`,
          type: am.type,
          target_type: am.target_type,
          allocation: am.allocation ?? 'across',
          value: am.value,
          currency_code: am.currency_code ?? null,
          max_quantity: am.max_quantity ?? null,
        },
        created_at: now,
        updated_at: now,
      }
      promotions.unshift(created)
      return sendJson(200, { promotion: structuredClone(created) })
    }

    const promoIdMatch = /^\/admin\/promotions\/([^/]+)$/.exec(pathname)
    if (promoIdMatch) {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const id = decodeURIComponent(promoIdMatch[1])
      const idx = promotions.findIndex(p => p.id === id)
      if (idx < 0) return sendJson(404, { type: 'not_found', message: 'Promotion not found' })

      if (method === 'GET') {
        if (state.failNextPromotionDetail503) {
          state.failNextPromotionDetail503 = false
          return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Detail unavailable' })
        }
        return sendJson(200, { promotion: structuredClone(promotions[idx]) })
      }

      if (method === 'POST') {
        const body = await readJsonBody(req)
        state.capturedPromotionUpdates.push({ id, body })
        // Strict Medusa 2.23.2 UpdatePromotion rejects `rules`
        if ('rules' in body) {
          return sendJson(400, { type: 'invalid_data', message: 'Unrecognized key: rules' })
        }
        if (body.is_automatic === true && body.limit !== null && body.limit !== undefined) {
          return sendJson(400, {
            type: 'invalid_data',
            message: 'Automatic promotions cannot have a usage limit',
          })
        }
        const existing = promotions[idx]
        if (typeof body.code === 'string') existing.code = body.code
        if (typeof body.is_automatic === 'boolean') existing.is_automatic = body.is_automatic
        if (typeof body.status === 'string') existing.status = body.status as MockPromotion['status']
        if ('limit' in body) existing.limit = (body.limit as number | null) ?? null
        if (body.application_method && typeof body.application_method === 'object') {
          const patchAm = body.application_method as Record<string, unknown>
          if ('target_rules' in patchAm || 'buy_rules' in patchAm) {
            return sendJson(400, { type: 'invalid_data', message: 'Unrecognized key in application_method' })
          }
          existing.application_method = {
            ...existing.application_method,
            ...(patchAm as Partial<MockPromotion['application_method']>),
          }
        }
        existing.updated_at = new Date().toISOString()
        return sendJson(200, { promotion: structuredClone(existing) })
      }

      if (method === 'DELETE') {
        promotions.splice(idx, 1)
        return sendJson(200, { id, object: 'promotion', deleted: true })
      }
    }

    // ---- Price Lists (strict Medusa 2.23.2 schema) ----
    if (pathname === '/admin/price-lists' && method === 'GET') {
      state.priceListsGetCount++
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      if (state.failNextPriceListsList503) {
        state.failNextPriceListsList503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Price lists DB unavailable' })
      }
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const statuses = url.searchParams.getAll('status[]')
      let list = [...priceLists]
      if (q) list = list.filter(pl => pl.title.toLowerCase().includes(q))
      if (statuses.length > 0) list = list.filter(pl => statuses.includes(pl.status))
      return sendJson(200, {
        price_lists: list.map(({ prices: _omitPrices, ...meta }) => structuredClone(meta)),
        count: list.length,
        offset: 0,
        limit: Number(url.searchParams.get('limit') || 50),
      })
    }

    if (pathname === '/admin/price-lists' && method === 'POST') {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      if (typeof body.title !== 'string' || !body.title.trim() || typeof body.description !== 'string') {
        return sendJson(400, { type: 'invalid_data', message: 'title and description strings are required' })
      }
      const now = new Date().toISOString()
      const initialPrices: MockPriceListPrice[] = []
      if (Array.isArray(body.prices)) {
        for (const p of body.prices as Array<{ variant_id: string; currency_code: string; amount: number }>) {
          const meta = variantMetaById.get(p.variant_id) || {
            id: p.variant_id,
            title: p.variant_id,
            sku: p.variant_id,
            product: { id: 'prod_unknown', title: 'Unknown' },
          }
          initialPrices.push({
            id: `plp_${++priceSeq}`,
            currency_code: p.currency_code,
            amount: p.amount,
            price_set: { id: `pset_${priceSeq}`, variant: meta },
          })
        }
      }
      const created: MockPriceList = {
        id: `plist_${++priceListSeq}`,
        title: body.title.trim(),
        description: body.description,
        type: body.type === 'override' ? 'override' : 'sale',
        status: body.status === 'active' ? 'active' : 'draft',
        starts_at: typeof body.starts_at === 'string' ? body.starts_at : null,
        ends_at: typeof body.ends_at === 'string' ? body.ends_at : null,
        rules: {},
        prices: initialPrices,
        created_at: now,
        updated_at: now,
      }
      priceLists.unshift(created)
      return sendJson(200, { price_list: structuredClone(created) })
    }

    const plPricesMatch = /^\/admin\/price-lists\/([^/]+)\/prices$/.exec(pathname)
    if (plPricesMatch && method === 'GET') {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const id = decodeURIComponent(plPricesMatch[1])
      const pl = priceLists.find(p => p.id === id)
      if (!pl) return sendJson(404, { type: 'not_found' })
      if (state.failNextPriceListPrices503) {
        state.failNextPriceListPrices503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Prices unavailable' })
      }
      return sendJson(200, {
        prices: structuredClone(pl.prices),
        count: pl.prices.length,
        offset: 0,
        limit: 100,
      })
    }

    const plBatchMatch = /^\/admin\/price-lists\/([^/]+)\/prices\/batch$/.exec(pathname)
    if (plBatchMatch && method === 'POST') {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const id = decodeURIComponent(plBatchMatch[1])
      const pl = priceLists.find(p => p.id === id)
      if (!pl) return sendJson(404, { type: 'not_found' })

      const body = await readJsonBody(req)
      state.capturedPriceListBatches.push({ id, body })

      const createArr = Array.isArray(body.create)
        ? (body.create as Array<{ variant_id: string; currency_code: string; amount: number }>)
        : []
      const updateArr = Array.isArray(body.update)
        ? (body.update as Array<{ id: string; variant_id: string; currency_code?: string; amount?: number }>)
        : []
      const deleteArr = Array.isArray(body.delete) ? (body.delete as string[]) : []

      // Enforce Medusa AdminUpdatePriceListPrice: both id and variant_id required
      for (const u of updateArr) {
        if (!u.id || !u.variant_id) {
          return sendJson(400, { type: 'invalid_data', message: 'update requires id and variant_id' })
        }
      }

      const created: MockPriceListPrice[] = []
      for (const c of createArr) {
        const meta = variantMetaById.get(c.variant_id) || {
          id: c.variant_id,
          title: c.variant_id,
          sku: c.variant_id,
          product: { id: 'prod_unknown', title: 'Unknown' },
        }
        const entry: MockPriceListPrice = {
          id: `plp_${++priceSeq}`,
          currency_code: c.currency_code,
          amount: c.amount,
          price_set: { id: `pset_${priceSeq}`, variant: meta },
        }
        pl.prices.push(entry)
        created.push(entry)
      }

      const updated: MockPriceListPrice[] = []
      for (const u of updateArr) {
        const target = pl.prices.find(p => p.id === u.id)
        if (target) {
          if (typeof u.amount === 'number') target.amount = u.amount
          if (typeof u.currency_code === 'string') target.currency_code = u.currency_code
          updated.push(target)
        }
      }

      if (deleteArr.length > 0) {
        const delSet = new Set(deleteArr)
        pl.prices = pl.prices.filter(p => !delSet.has(p.id))
      }

      return sendJson(200, {
        created: structuredClone(created),
        updated: structuredClone(updated),
        deleted: { ids: deleteArr, object: 'price', deleted: true },
      })
    }

    const plIdMatch = /^\/admin\/price-lists\/([^/]+)$/.exec(pathname)
    if (plIdMatch) {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const id = decodeURIComponent(plIdMatch[1])
      const idx = priceLists.findIndex(p => p.id === id)
      if (idx < 0) return sendJson(404, { type: 'not_found' })

      if (method === 'GET') {
        const { prices: _omitPrices, ...meta } = priceLists[idx]
        return sendJson(200, { price_list: structuredClone(meta) })
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const target = priceLists[idx]
        if (typeof body.title === 'string') target.title = body.title
        if (typeof body.description === 'string') target.description = body.description
        if (body.type === 'sale' || body.type === 'override') target.type = body.type
        if (body.status === 'active' || body.status === 'draft') target.status = body.status
        if ('starts_at' in body) target.starts_at = (body.starts_at as string | null) ?? null
        if ('ends_at' in body) target.ends_at = (body.ends_at as string | null) ?? null
        target.updated_at = new Date().toISOString()
        const { prices: _omitPrices, ...meta } = target
        return sendJson(200, { price_list: structuredClone(meta) })
      }
      if (method === 'DELETE') {
        priceLists.splice(idx, 1)
        return sendJson(200, { id, object: 'price_list', deleted: true })
      }
    }

    return sendJson(404, { message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return { server, state, promotions, priceLists }
}

test('Phase 4 Lane 4C E2E: Promotions, Price Lists, Sidebar Retire Native Medusa & Switch 365D Apps', async t => {
  mkdirSync(path.dirname(SCREENSHOT_PATH), { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, promotions, priceLists } = createStrictMedusaMarketingMock()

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

    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    const setIamSessionCookie = async (sid: string) => {
      await context.clearCookies()
      await context.addCookies([
        {
          name: 'd4u_console_iam_sid',
          value: sid,
          domain: '127.0.0.1',
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ])
    }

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
              style.backdropFilter ||
              (style as unknown as Record<string, string>).webkitBackdropFilter
            if (bf && bf !== 'none') blurCount++
          }
          return {
            overflow,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            blurCount,
          }
        })
        assert.equal(
          metrics.blurCount,
          0,
          `[${label} ${vp.width}x${vp.height}] backdrop-filter detected`
        )
        assert.equal(
          metrics.overflow,
          false,
          `[${label} ${vp.width}x${vp.height}] horizontal overflow: ${metrics.scrollWidth} > ${metrics.innerWidth}`
        )
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }

    await t.test('1. Non-superadmin blocked from /marketing/promotions & nav hidden; no Medusa link', async () => {
      await setIamSessionCookie('sid_staff_non_super')
      await page.goto(`${baseUrl}/marketing/promotions`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="promotions-forbidden-card"]')

      assert.equal(await page.locator('[data-testid="nav-marketing-promotions"]').count(), 0)
      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
      // IAM staff still gets the 365D app switcher
      const switchApps = page.locator('[data-testid="switch-365d-apps-link"]')
      await switchApps.waitFor({ state: 'visible' })
      assert.equal(await switchApps.getAttribute('href'), 'https://iam.365d4u.com')
      assert.equal(await switchApps.getAttribute('rel'), 'noopener noreferrer')

      // Must NOT fire any upstream promotion or price-list requests
      assert.equal(state.promotionsGetCount, 0)
      assert.equal(state.priceListsGetCount, 0)
    })

    await t.test('2. Superadmin sidebar has Promotions nav + Switch 365D Apps and NO Medusa Admin link', async () => {
      await setIamSessionCookie('sid_superadmin_iam')
      state.failNextPromotionsList503 = true
      await page.goto(`${baseUrl}/marketing/promotions`, { waitUntil: 'networkidle' })

      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
      const navPromo = page.locator('[data-testid="nav-marketing-promotions"]')
      await navPromo.waitFor({ state: 'visible' })

      const switchApps = page.locator('[data-testid="switch-365d-apps-link"]')
      await switchApps.waitFor({ state: 'visible' })
      assert.equal(await switchApps.getAttribute('href'), 'https://iam.365d4u.com')
      assert.equal(await switchApps.getAttribute('rel'), 'noopener noreferrer')

      // 503 honest error state locks Create button
      await page.waitForSelector('[data-testid="promotions-error-alert"]')
      assert.equal(await page.locator('[data-testid="create-promotion-btn"]').isDisabled(), true)

      // Retry loads promotions table
      await page.click('[data-testid="promotions-retry-btn"]')
      await page.waitForSelector('[data-testid="promotions-table"]')
      assert.equal(await page.locator('[data-testid="create-promotion-btn"]').isDisabled(), false)
    })

    await t.test('3. Promotions CRUD, strict query compliance, preserved complex rules, detail 503 lock & toggle', async () => {
      // Create new percentage order promotion
      await page.click('[data-testid="create-promotion-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]')
      await page.fill('[data-testid="promo-code-input"]', ' SPRING 20 ')
      await page.click('[data-testid="promo-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()
      await page.fill('[data-testid="promo-limit-input"]', '50')
      await page.fill('[data-testid="promo-value-input"]', '20')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      const createdPromo = promotions.find(p => p.code === 'SPRING20')
      assert.ok(createdPromo, 'Expected SPRING20 to be created')
      assert.equal(createdPromo.application_method.type, 'percentage')
      assert.equal(createdPromo.application_method.value, 20)
      assert.equal(createdPromo.limit, 50)

      // Create automatic free shipping promotion (must omit limit)
      await page.click('[data-testid="create-promotion-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]')
      await page.fill('[data-testid="promo-code-input"]', 'FREESHIP')
      await page.click('[data-testid="promo-automatic-switch"]')
      await page.click('[data-testid="promo-discount-mode-select"]')
      await page.getByRole('option', { name: /免运费/ }).click()
      await page.click('[data-testid="promo-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      const shipPromo = promotions.find(p => p.code === 'FREESHIP')
      assert.ok(shipPromo, 'Expected FREESHIP to be created')
      assert.equal(shipPromo.is_automatic, true)
      assert.equal(shipPromo.limit, null)
      assert.equal(shipPromo.application_method.target_type, 'shipping_methods')

      // Detail GET 503 locks Save button; retry loads preserved complex rules and update keeps rules intact
      state.failNextPromotionDetail503 = true
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promotion-detail-error"]')
      assert.equal(await page.locator('[data-testid="promo-save-btn"]').isDisabled(), true)

      await page.click('[data-testid="promotion-detail-retry"]')
      await page.waitForSelector('[data-testid="promo-readonly-summary"]')
      const summaryText = await page.locator('[data-testid="promo-readonly-summary"]').textContent()
      assert.ok(summaryText?.includes('customer_group_id'), 'Expected preserved rule summary')
      assert.ok(summaryText?.includes('VIP Retention'), 'Expected campaign summary')

      await page.fill('[data-testid="promo-value-input"]', '18')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      const vipPromo = promotions.find(p => p.id === 'promo_vip_rules')!
      assert.equal(vipPromo.application_method.value, 18)
      assert.equal(vipPromo.rules.length, 1, 'Existing complex rules must be preserved')
      assert.equal(vipPromo.application_method.target_rules?.length, 1, 'Existing target_rules must be preserved')

      // Status filter works client-side without sending illegal `status` query param to Medusa
      await page.click('[data-testid="promotions-status-filter"]')
      await page.getByRole('option', { name: '草稿' }).click()
      await page.waitForSelector('[data-testid="promotion-row-promo_welcome"]')
      assert.equal(await page.locator('[data-testid="promotion-row-promo_vip_rules"]').count(), 0)
      for (const keys of state.capturedPromotionListQueryKeys) {
        assert.equal(keys.includes('status'), false, 'Must never send illegal status query param to GET /admin/promotions')
      }

      // Reset filter to all
      await page.click('[data-testid="promotions-status-filter"]')
      await page.getByRole('option', { name: '全部状态' }).click()
      await page.waitForSelector('[data-testid="promotion-row-promo_vip_rules"]')

      // Quick toggle & delete
      await page.click(`[data-testid="promotion-toggle-${createdPromo.id}"]`)
      await page.waitForFunction(
        id =>
          document.querySelector(`[data-testid="promotion-status-${id}"]`)?.textContent?.includes('已停用'),
        createdPromo.id
      )

      await page.click(`[data-testid="promotion-delete-${createdPromo.id}"]`)
      await page.waitForSelector('[data-testid="promotion-delete-dialog"]')
      await page.click('[data-testid="promotion-delete-confirm-btn"]')
      await page.waitForSelector(`[data-testid="promotion-row-${createdPromo.id}"]`, { state: 'detached' })
      assert.equal(promotions.some(p => p.id === createdPromo.id), false)

      // Capture 2x DPR screenshot of Promotions tab at 1440x900
      await assertVisualHealth('promotions-tab')
      await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
    })

    await t.test('4. Price Lists: 503 lock on list & detail prices, CRUD, and batch variant price create/update/delete', async () => {
      state.failNextPriceListsList503 = true
      await page.click('[data-testid="tab-price-lists"]')
      await page.waitForSelector('[data-testid="price-lists-error-alert"]')
      assert.equal(await page.locator('[data-testid="create-price-list-btn"]').isDisabled(), true)

      await page.click('[data-testid="price-lists-retry-btn"]')
      await page.waitForSelector('[data-testid="price-lists-table"]')
      await assertVisualHealth('price-lists-tab')

      // Edit existing price list when GET /prices returns 503 -> MUST lock Save button (no overwrite!)
      state.failNextPriceListPrices503 = true
      await page.click('[data-testid="price-list-edit-plist_holiday"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)
      assert.equal(state.capturedPriceListBatches.length, 0)

      // Retry loads existing variant prices
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-prices-table"]')
      assert.equal(await page.locator('[data-testid="pl-price-input-var_ring_6"]').inputValue(), '1099')
      assert.equal(await page.locator('[data-testid="pl-price-input-var_ring_7"]').inputValue(), '1150')

      // 1) Update var_ring_6 price (1099 -> 999.50)
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '999.50')
      // 2) Mark var_ring_7 for delete
      await page.click('[data-testid="pl-price-remove-var_ring_7"]')
      // 3) Search & add var_neck_18 with new price 380
      await page.fill('[data-testid="pl-variant-search-input"]', 'Pearl')
      await page.click('[data-testid="pl-variant-search-btn"]')
      await page.waitForSelector('[data-testid="pl-variant-add-var_neck_18"]')
      await page.click('[data-testid="pl-variant-add-var_neck_18"]')
      await page.fill('[data-testid="pl-price-input-var_neck_18"]', '380')

      // Verify diff preview shows +1 / ~1 / -1
      const diffText = await page.locator('[data-testid="pl-batch-diff-summary"]').textContent()
      assert.equal(diffText?.trim(), '+1 / ~1 / -1')

      // Save -> sends POST /admin/price-lists/plist_holiday/prices/batch
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      assert.equal(state.capturedPriceListBatches.length, 1)
      assert.deepEqual(state.capturedPriceListBatches[0], {
        id: 'plist_holiday',
        body: {
          create: [{ variant_id: 'var_neck_18', currency_code: 'usd', amount: 380 }],
          update: [{ id: 'plp_ring_6', variant_id: 'var_ring_6', currency_code: 'usd', amount: 999.5 }],
          delete: ['plp_ring_7'],
        },
      })

      // Create a new price list & then delete it
      await page.click('[data-testid="create-price-list-btn"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]')
      await page.fill('[data-testid="pl-title-input"]', 'VIP 专属覆写价')
      await page.fill('[data-testid="pl-description-input"]', '测试新建特价表')
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      const createdPl = priceLists.find(p => p.title === 'VIP 专属覆写价')
      assert.ok(createdPl, 'Expected newly created price list')

      // Toggle draft -> active
      await page.click(`[data-testid="price-list-toggle-${createdPl.id}"]`)
      await page.waitForFunction(
        id =>
          document.querySelector(`[data-testid="price-list-status-${id}"]`)?.textContent?.includes('生效中'),
        createdPl.id
      )

      // Delete with confirmation dialog
      await page.click(`[data-testid="price-list-delete-${createdPl.id}"]`)
      await page.waitForSelector('[data-testid="price-list-delete-dialog"]')
      await page.click('[data-testid="price-list-delete-confirm-btn"]')
      await page.waitForSelector(`[data-testid="price-list-row-${createdPl.id}"]`, { state: 'detached' })
      assert.equal(priceLists.some(p => p.id === createdPl.id), false)
    })

    await t.test('5. Bilingual toggle works cleanly and zero runtime page errors occurred', async () => {
      await page.click('[data-testid="sidebar-locale-toggle"]')
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="marketing-promotions-page"] h1')?.textContent?.includes('Promotions & Price Lists')
      )
      await assertVisualHealth('en-locale')
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
    })
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
      await new Promise(resolve => setTimeout(resolve, 400))
      if (!nextProc.killed) nextProc.kill('SIGKILL')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
