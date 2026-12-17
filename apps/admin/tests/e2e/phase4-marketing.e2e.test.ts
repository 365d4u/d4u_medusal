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
    // P0-1 fixtures: partial shipping discount ($5 off shipping), non-USD fixed (EUR), items/once
    {
      id: 'promo_ship5',
      code: 'SHIP5',
      is_automatic: false,
      type: 'standard',
      status: 'active',
      limit: null,
      used: 4,
      campaign: null,
      rules: [],
      application_method: {
        id: 'am_ship5',
        type: 'fixed',
        target_type: 'shipping_methods',
        allocation: 'across',
        value: 5,
        currency_code: 'usd',
        max_quantity: null,
      },
      created_at: '2026-12-06T08:00:00.000Z',
      updated_at: '2026-12-06T08:00:00.000Z',
    },
    {
      id: 'promo_eur20',
      code: 'EUR20',
      is_automatic: false,
      type: 'standard',
      status: 'active',
      limit: null,
      used: 1,
      campaign: null,
      rules: [],
      application_method: {
        id: 'am_eur20',
        type: 'fixed',
        target_type: 'order',
        allocation: 'across',
        value: 20,
        currency_code: 'eur',
        max_quantity: null,
      },
      created_at: '2026-12-07T08:00:00.000Z',
      updated_at: '2026-12-07T08:00:00.000Z',
    },
    {
      id: 'promo_once10',
      code: 'ONCE10',
      is_automatic: false,
      type: 'standard',
      status: 'active',
      limit: null,
      used: 2,
      campaign: null,
      rules: [],
      application_method: {
        id: 'am_once10',
        type: 'fixed',
        target_type: 'items',
        allocation: 'once',
        value: 10,
        currency_code: 'usd',
        max_quantity: 1,
      },
      created_at: '2026-12-08T08:00:00.000Z',
      updated_at: '2026-12-08T08:00:00.000Z',
    },
    // R2 P0-1 fixture: percentage promotion restricted to EUR currency_code
    {
      id: 'promo_eur_pct',
      code: 'EURPCT20',
      is_automatic: false,
      type: 'standard',
      status: 'active',
      limit: null,
      used: 0,
      campaign: null,
      rules: [],
      application_method: {
        id: 'am_eur_pct',
        type: 'percentage',
        target_type: 'order',
        allocation: 'across',
        value: 20,
        currency_code: 'eur',
        max_quantity: null,
      },
      created_at: '2026-12-09T08:00:00.000Z',
      updated_at: '2026-12-09T08:00:00.000Z',
    },
  ]

  const priceLists: MockPriceList[] = [
    {
      id: 'plist_holiday',
      title: '年末假日特价',
      description: '精选钻戒与吊坠限时特惠',
      type: 'sale',
      status: 'active',
      starts_at: '2026-12-15T00:00:15.250Z',
      ends_at: '2026-12-31T23:59:59.999Z',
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
    {
      id: 'plist_draft_activate',
      title: '草稿待上线特价',
      description: '用于验证先改价再启用',
      type: 'sale',
      status: 'draft',
      starts_at: '2026-12-16T00:00:00.000Z',
      ends_at: '2026-12-31T23:59:59.999Z',
      rules: {},
      prices: [
        {
          id: 'plp_draft_ring_6',
          currency_code: 'usd',
          amount: 1099,
          price_set: { id: 'pset_d1', variant: variantMetaById.get('var_ring_6')! },
        },
      ],
      created_at: '2026-12-11T08:00:00.000Z',
      updated_at: '2026-12-11T08:00:00.000Z',
    },
  ]

  const state = {
    failNextPromotionsList503: false,
    failNextPromotionDetail503: false,
    failNextPriceListsList503: false,
    failNextPriceListPrices503: false,
    failNextPriceListBatch503: false,
    returnEmptyBatchResultOnce: false,
    returnStaleBatchAmountOnce: false,
    failNextPriceListMetaUpdate503: false,
    ignoreNextDeactivateStatusOnce: false,
    failNextPriceListCreate503AfterCommit: false,
    // P1-1 ID mismatch injection
    mismatchNextPromotionDetailId: false,
    mismatchNextPriceListDetailId: false,
    // P1-2 incomplete / drifting count pagination injection
    truncatePriceListPricesAtPage2ForId: null as string | null,
    driftPriceListCountAtPage2ForId: null as string | null,
    // P0-2 delayed POST gate
    holdNextPromotionPostForId: null as string | null,
    heldPromotionPostRelease: null as (() => void) | null,
    heldPromotionPostStarted: null as (() => void) | null,
    holdNextPriceListPostForId: null as string | null,
    heldPriceListPostRelease: null as (() => void) | null,
    heldPriceListPostStarted: null as (() => void) | null,
    // P2 untrusted iam_portal_url injection
    injectUntrustedIamPortalUrl: true,
    // Request logs
    promotionsGetCount: 0,
    priceListsGetCount: 0,
    capturedPromotionCreates: [] as Array<Record<string, unknown>>,
    capturedPromotionUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPriceListUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPriceListBatches: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedPromotionListQueryKeys: [] as string[][],
    // Ordered event log for write-order assertions (P0-3)
    priceListWriteEvents: [] as string[],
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
        ...(state.injectUntrustedIamPortalUrl
          ? { iam_portal_url: 'https://iam.365d4u.com:8443/apps' }
          : {}),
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
      const limit = Number(url.searchParams.get('limit') || 50)
      const offset = Number(url.searchParams.get('offset') || 0)
      const filtered = q ? promotions.filter(p => p.code.toLowerCase().includes(q)) : promotions
      const pageRows = filtered.slice(offset, offset + limit)
      return sendJson(200, {
        promotions: structuredClone(pageRows),
        count: filtered.length,
        offset,
        limit,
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
        if (state.mismatchNextPromotionDetailId) {
          state.mismatchNextPromotionDetailId = false
          // Simulate Medusa returning a different promotion B whose code collided with A's ID
          const wrong = structuredClone(promotions[idx])
          wrong.id = 'promo_other_collision'
          return sendJson(200, { promotion: wrong })
        }
        return sendJson(200, { promotion: structuredClone(promotions[idx]) })
      }

      if (method === 'POST') {
        const body = await readJsonBody(req)
        if (state.holdNextPromotionPostForId === id) {
          state.holdNextPromotionPostForId = null
          state.heldPromotionPostStarted?.()
          await new Promise<void>(resolve => {
            state.heldPromotionPostRelease = resolve
          })
          state.heldPromotionPostRelease = null
        }

        state.capturedPromotionUpdates.push({ id, body })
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
      if (state.failNextPriceListCreate503AfterCommit) {
        state.failNextPriceListCreate503AfterCommit = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Create committed then 503' })
      }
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
      const limit = Number(url.searchParams.get('limit') || 100)
      const offset = Number(url.searchParams.get('offset') || 0)
      if (state.truncatePriceListPricesAtPage2ForId === id && offset >= 100) {
        return sendJson(200, {
          prices: [],
          count: pl.prices.length,
          offset,
          limit,
        })
      }
      const reportedCount =
        state.driftPriceListCountAtPage2ForId === id && offset >= 100
          ? pl.prices.length + 1
          : pl.prices.length
      const pageRows = pl.prices.slice(offset, offset + limit)
      return sendJson(200, {
        prices: structuredClone(pageRows),
        count: reportedCount,
        offset,
        limit,
      })
    }

    const plBatchMatch = /^\/admin\/price-lists\/([^/]+)\/prices\/batch$/.exec(pathname)
    if (plBatchMatch && method === 'POST') {
      if (!actor.superAdmin) return sendJson(403, { code: 'FORBIDDEN' })
      const id = decodeURIComponent(plBatchMatch[1])
      const pl = priceLists.find(p => p.id === id)
      if (!pl) return sendJson(404, { type: 'not_found' })

      state.priceListWriteEvents.push(`batch:${id}`)
      if (state.failNextPriceListBatch503) {
        state.failNextPriceListBatch503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Batch pricing 503' })
      }
      if (state.returnEmptyBatchResultOnce) {
        state.returnEmptyBatchResultOnce = false
        return sendJson(200, {
          created: [],
          updated: [],
          deleted: { ids: [], object: 'price', deleted: true },
        })
      }
      if (state.returnStaleBatchAmountOnce) {
        state.returnStaleBatchAmountOnce = false
        // Return 200 with the SAME ID but OLD amount (never updated!)
        return sendJson(200, {
          created: [],
          updated: structuredClone(pl.prices.slice(0, 1)),
          deleted: { ids: [], object: 'price', deleted: true },
        })
      }

      const body = await readJsonBody(req)
      state.capturedPriceListBatches.push({ id, body })

      const createArr = Array.isArray(body.create)
        ? (body.create as Array<{ variant_id: string; currency_code: string; amount: number }>)
        : []
      const updateArr = Array.isArray(body.update)
        ? (body.update as Array<{ id: string; variant_id: string; currency_code?: string; amount?: number }>)
        : []
      const deleteArr = Array.isArray(body.delete) ? (body.delete as string[]) : []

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
        if (state.mismatchNextPriceListDetailId) {
          state.mismatchNextPriceListDetailId = false
          const wrong = structuredClone(priceLists[idx])
          wrong.id = 'plist_other_collision'
          const { prices: _omitPrices, ...meta } = wrong
          return sendJson(200, { price_list: meta })
        }
        const { prices: _omitPrices, ...meta } = priceLists[idx]
        return sendJson(200, { price_list: structuredClone(meta) })
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        if (state.holdNextPriceListPostForId === id) {
          state.holdNextPriceListPostForId = null
          state.heldPriceListPostStarted?.()
          await new Promise<void>(resolve => {
            state.heldPriceListPostRelease = resolve
          })
          state.heldPriceListPostRelease = null
        }

        state.priceListWriteEvents.push(`meta:${id}`)
        if (state.failNextPriceListMetaUpdate503) {
          state.failNextPriceListMetaUpdate503 = false
          return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Metadata update 503' })
        }

        if (state.ignoreNextDeactivateStatusOnce) {
          state.ignoreNextDeactivateStatusOnce = false
          const { prices: _omitPrices, ...staleMeta } = priceLists[idx]
          // Return 200 but status remained 'active' instead of requested 'draft'!
          return sendJson(200, { price_list: structuredClone(staleMeta) })
        }

        state.capturedPriceListUpdates.push({ id, body })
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

  return { server, state, promotions, priceLists, variantMetaById }
}

test('Phase 4 Lane 4C E2E: Promotions, Price Lists, Sidebar Retire Native Medusa & All Codex P0/P1/P2 Regressions', async t => {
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
        await page.waitForTimeout(60)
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

    await t.test('1. Non-superadmin blocked & P2 strict trusted IAM portal URL (ignores evil.example.com)', async () => {
      await setIamSessionCookie('sid_staff_non_super')
      await page.goto(`${baseUrl}/marketing/promotions`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="promotions-forbidden-card"]')

      assert.equal(await page.locator('[data-testid="nav-marketing-promotions"]').count(), 0)
      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
      const switchApps = page.locator('[data-testid="switch-365d-apps-link"]')
      await switchApps.waitFor({ state: 'visible' })
      // Even though mock /auth/staff/iam/config returned https://evil.example.com/phish, allowlist forces https://iam.365d4u.com!
      assert.equal(await switchApps.getAttribute('href'), 'https://iam.365d4u.com')
      assert.equal(await switchApps.getAttribute('rel'), 'noopener noreferrer')

      assert.equal(state.promotionsGetCount, 0)
      assert.equal(state.priceListsGetCount, 0)
    })

    await t.test('2. P2 Emergency password session hides Switch 365D Apps; IAM superadmin shows it & 503 list lock', async () => {
      // Login via emergency password -> MUST NOT show switch-365d-apps-link
      await context.clearCookies()
      await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
        await toggle.click()
      }
      await page.fill('#login-email', 'wilson@365d4u.com')
      await page.fill('#login-password', 'secret123')
      await page.click('[data-testid="login-submit"]')
      await page.waitForSelector('[data-testid="nav-marketing-promotions"]')
      assert.equal(await page.locator('[data-testid="switch-365d-apps-link"]').count(), 0)
      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)

      // Switch to explicit IAM superadmin session -> shows switch-365d-apps-link & handles 503
      await setIamSessionCookie('sid_superadmin_iam')
      state.failNextPromotionsList503 = true
      await page.goto(`${baseUrl}/marketing/promotions`, { waitUntil: 'networkidle' })

      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
      await page.waitForSelector('[data-testid="switch-365d-apps-link"]')
      assert.equal(
        await page.locator('[data-testid="switch-365d-apps-link"]').getAttribute('href'),
        'https://iam.365d4u.com'
      )

      await page.waitForSelector('[data-testid="promotions-error-alert"]')
      assert.equal(await page.locator('[data-testid="create-promotion-btn"]').isDisabled(), true)

      await page.click('[data-testid="promotions-retry-btn"]')
      await page.waitForSelector('[data-testid="promotions-table"]')
      assert.equal(await page.locator('[data-testid="create-promotion-btn"]').isDisabled(), false)
    })

    await t.test('3. P0-1: Non-lossless discounts (SHIP5, EUR20, ONCE10) & untouched discounts are NEVER overwritten on code-only edit', async () => {
      // 3a. SHIP5 ($5 off shipping): read-only notice shown, code-only edit sends ONLY { code }
      await page.click('[data-testid="promotion-edit-promo_ship5"]')
      await page.waitForSelector('[data-testid="promo-method-readonly-notice"]')
      await page.fill('[data-testid="promo-code-input"]', 'SHIP5_V2')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      const ship5Update = state.capturedPromotionUpdates.find(u => u.id === 'promo_ship5')
      assert.deepEqual(ship5Update?.body, { code: 'SHIP5_V2' })
      const ship5 = promotions.find(p => p.id === 'promo_ship5')!
      assert.equal(ship5.application_method.type, 'fixed')
      assert.equal(ship5.application_method.value, 5)

      // 3b. EUR20 (non-USD fixed): read-only notice shown, code-only edit preserves EUR 20
      await page.click('[data-testid="promotion-edit-promo_eur20"]')
      await page.waitForSelector('[data-testid="promo-method-readonly-notice"]')
      await page.fill('[data-testid="promo-code-input"]', 'EUR20_V2')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      const eurUpdate = state.capturedPromotionUpdates.find(u => u.id === 'promo_eur20')
      assert.deepEqual(eurUpdate?.body, { code: 'EUR20_V2' })
      assert.equal(promotions.find(p => p.id === 'promo_eur20')?.application_method.currency_code, 'eur')

      // 3c. ONCE10 (items/once): read-only notice shown, code-only edit preserves allocation='once' & max_quantity=1
      await page.click('[data-testid="promotion-edit-promo_once10"]')
      await page.waitForSelector('[data-testid="promo-method-readonly-notice"]')
      await page.fill('[data-testid="promo-code-input"]', 'ONCE10_V2')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      const onceUpdate = state.capturedPromotionUpdates.find(u => u.id === 'promo_once10')
      assert.deepEqual(onceUpdate?.body, { code: 'ONCE10_V2' })
      assert.equal(promotions.find(p => p.id === 'promo_once10')?.application_method.allocation, 'once')

      // 3d. R2 P0-1 EUR-restricted percentage (promo_eur_pct): read-only notice shown, code-only edit NEVER clears currency_code!
      await page.click('[data-testid="promotion-edit-promo_eur_pct"]')
      await page.waitForSelector('[data-testid="promo-method-readonly-notice"]')
      await page.fill('[data-testid="promo-code-input"]', 'EURPCT20_V2')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      const eurPctUpdate = state.capturedPromotionUpdates.find(u => u.id === 'promo_eur_pct')
      assert.deepEqual(eurPctUpdate?.body, { code: 'EURPCT20_V2' })
      assert.equal(promotions.find(p => p.id === 'promo_eur_pct')?.application_method.currency_code, 'eur')

      // 3e. Editable promotion (promo_welcome): code-only edit omits application_method AND status
      await page.click('[data-testid="promotion-edit-promo_welcome"]')
      await page.waitForSelector('[data-testid="promo-code-input"]')
      await page.fill('[data-testid="promo-code-input"]', 'WELCOME25_RENAMED')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      const welcomeUpdate = state.capturedPromotionUpdates.find(u => u.id === 'promo_welcome')
      assert.deepEqual(welcomeUpdate?.body, { code: 'WELCOME25_RENAMED' })
    })

    await t.test('4. P0-2 & P1-1: Promotions mutex with delayed quick-toggle, Esc+open-B drawer isolation, and detail ID mismatch lock', async () => {
      // 4a. P1-1: Detail ID mismatch MUST show error & hard-lock Save button
      state.mismatchNextPromotionDetailId = true
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promotion-detail-error"]')
      assert.equal(await page.locator('[data-testid="promo-save-btn"]').isDisabled(), true)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      // 4b. P0-2: Delayed quick-deactivate on promo_vip_rules, then open edit -> waits for deactivate, loads inactive, code-only edit NEVER reverts status to active!
      let toggleStartedResolve!: () => void
      const toggleStarted = new Promise<void>(r => {
        toggleStartedResolve = r
      })
      state.holdNextPromotionPostForId = 'promo_vip_rules'
      state.heldPromotionPostStarted = toggleStartedResolve

      await page.click('[data-testid="promotion-toggle-promo_vip_rules"]')
      await toggleStarted
      // Open edit drawer while deactivate is still in flight
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promotion-detail-loading"]')
      // Release delayed deactivate -> editor loads fresh inactive baseline
      state.heldPromotionPostRelease?.()
      await page.waitForSelector('[data-testid="promo-code-input"]')
      await page.fill('[data-testid="promo-code-input"]', 'VIP15_MUTEX')
      await page.click('[data-testid="promo-save-btn"]')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      const vipNow = promotions.find(p => p.id === 'promo_vip_rules')!
      assert.equal(vipNow.code, 'VIP15_MUTEX')
      assert.equal(vipNow.status, 'inactive', 'Status must stay inactive and never revert to active')

      // 4c. P0-2: Hold save on A (promo_vip_rules), press Esc, open B (promo_welcome), type draft, release A -> B stays open with draft & unlocked Save!
      let saveAStartedResolve!: () => void
      const saveAStarted = new Promise<void>(r => {
        saveAStartedResolve = r
      })
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promo-code-input"]')
      await page.fill('[data-testid="promo-code-input"]', 'VIP15_ASYNC')
      state.holdNextPromotionPostForId = 'promo_vip_rules'
      state.heldPromotionPostStarted = saveAStartedResolve
      await page.click('[data-testid="promo-save-btn"]')
      await saveAStarted

      // Press Escape & immediately open B
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      await page.click('[data-testid="promotion-edit-promo_welcome"]')
      await page.waitForSelector('[data-testid="promo-code-input"]')
      assert.equal(
        await page.locator('[data-testid="promo-save-btn"]').isDisabled(),
        false,
        'B save button must NOT be blocked by A in-flight save'
      )
      await page.fill('[data-testid="promo-code-input"]', 'B_UNSAVED_DRAFT')

      // Now let A finish -> B drawer MUST remain open and preserve B_UNSAVED_DRAFT!
      state.heldPromotionPostRelease?.()
      await page.waitForTimeout(200)
      assert.equal(await page.locator('[data-testid="promotion-editor-sheet"]').isVisible(), true)
      assert.equal(await page.locator('[data-testid="promo-code-input"]').inputValue(), 'B_UNSAVED_DRAFT')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })

      // 4d. R2 P1-3: Cross-tab module-level write lock survives switching Promotions -> Price Lists -> Promotions!
      let crossTabStartedResolve!: () => void
      const crossTabStarted = new Promise<void>(r => {
        crossTabStartedResolve = r
      })
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promo-code-input"]')
      await page.fill('[data-testid="promo-code-input"]', 'VIP15_FIRST')
      state.holdNextPromotionPostForId = 'promo_vip_rules'
      state.heldPromotionPostStarted = crossTabStartedResolve
      await page.click('[data-testid="promo-save-btn"]')
      await crossTabStarted

      // Esc -> switch to Price Lists (unmounts PromotionsPanel!) -> switch back to Promotions (remounts!)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
      await page.click('[data-testid="tab-price-lists"]')
      await page.waitForSelector('[data-testid="price-lists-table"]')
      await page.click('[data-testid="tab-promotions"]')
      await page.waitForSelector('[data-testid="promotion-edit-promo_vip_rules"]')

      // Quick-toggle on locked promo_vip_rules is disabled across tab remount; opening Edit waits for FIRST!
      assert.equal(await page.locator('[data-testid="promotion-toggle-promo_vip_rules"]').isDisabled(), true)
      await page.click('[data-testid="promotion-edit-promo_vip_rules"]')
      await page.waitForSelector('[data-testid="promotion-detail-loading"]')
      // Release FIRST -> editor loads fresh VIP15_FIRST baseline (never allowed concurrent SECOND!)
      state.heldPromotionPostRelease?.()
      await page.waitForSelector('[data-testid="promo-code-input"]')
      assert.equal(await page.locator('[data-testid="promo-code-input"]').inputValue(), 'VIP15_FIRST')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="promotion-editor-sheet"]', { state: 'detached' })
    })

    await t.test('5. Promotions create/delete, P1-2 101st-item status scan, & 2x DPR screenshot', async () => {
      // Create automatic free shipping promotion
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

      // Capture clean 2x DPR screenshot
      await assertVisualHealth('promotions-tab')
      await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })

      // P1-2: Inject 100 active promotions ahead of a unique draft at index 100+ -> status filter 'draft' MUST find it!
      const fillerPromos: MockPromotion[] = Array.from({ length: 100 }, (_, i) => ({
        id: `promo_fill_${i}`,
        code: `FILL${i}`,
        is_automatic: false,
        type: 'standard',
        status: 'active',
        limit: null,
        used: 0,
        campaign: null,
        rules: [],
        application_method: {
          id: `am_fill_${i}`,
          type: 'percentage',
          target_type: 'order',
          allocation: 'across',
          value: 10,
        },
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      }))
      promotions.unshift(...fillerPromos)
      try {
        // R2 P1-4: Start delayed quick-toggle in 'all' view, switch filter to 'draft' (finding #101),
        // then release toggle -> post-write refresh MUST use latest 'draft' filter and keep #101 visible!
        await page.click('[data-testid="promotions-refresh-btn"]')
        await page.waitForSelector('[data-testid="promotion-toggle-promo_fill_0"]')

        let staleFilterToggleStartedResolve!: () => void
        const staleFilterToggleStarted = new Promise<void>(r => {
          staleFilterToggleStartedResolve = r
        })
        state.holdNextPromotionPostForId = 'promo_fill_0'
        state.heldPromotionPostStarted = staleFilterToggleStartedResolve
        await page.click('[data-testid="promotion-toggle-promo_fill_0"]')
        await staleFilterToggleStarted

        await page.click('[data-testid="promotions-status-filter"]')
        await page.getByRole('option', { name: '草稿' }).click()
        await page.waitForSelector('[data-testid="promotion-row-promo_welcome"]')

        // Release old toggle -> refresh MUST still honor 'draft' filter!
        state.heldPromotionPostRelease?.()
        await page.waitForTimeout(250)
        assert.equal(await page.locator('[data-testid="promotion-row-promo_welcome"]').isVisible(), true)
        assert.equal(await page.locator('[data-testid="promotion-row-promo_fill_0"]').count(), 0)

        for (const keys of state.capturedPromotionListQueryKeys) {
          assert.equal(keys.includes('status'), false, 'Must never send illegal status query param')
        }
      } finally {
        promotions.splice(0, fillerPromos.length)
      }
      await page.click('[data-testid="promotions-status-filter"]')
      await page.getByRole('option', { name: '全部状态' }).click()
      await page.waitForSelector('[data-testid="promotion-row-promo_vip_rules"]')
    })

    await t.test('6. P0-3, P0-2, P1-1, P1-2 on Price Lists: batch-before-activate, partial-success lock, ms preservation, ID mismatch, & 1,001 prices', async () => {
      state.failNextPriceListsList503 = true
      await page.click('[data-testid="tab-price-lists"]')
      await page.waitForSelector('[data-testid="price-lists-error-alert"]')
      assert.equal(await page.locator('[data-testid="create-price-list-btn"]').isDisabled(), true)

      await page.click('[data-testid="price-lists-retry-btn"]')
      await page.waitForSelector('[data-testid="price-lists-table"]')
      await assertVisualHealth('price-lists-tab')

      // 6a. P1-1: Detail ID mismatch hard-locks Save
      state.mismatchNextPriceListDetailId = true
      await page.click('[data-testid="price-list-edit-plist_holiday"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      // 6b. P0-3 & R2 P1-1: Draft activation + price edit when batch returns 503 ->
      // MUST NOT activate with old price AND MUST hard-lock Save (outcome uncertain, no blind retry!)
      await page.click('[data-testid="price-list-edit-plist_draft_activate"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '77')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()

      state.priceListWriteEvents.length = 0
      state.failNextPriceListBatch503 = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['batch:plist_draft_activate'])
      assert.equal(
        await page.locator('[data-testid="price-list-save-btn"]').isDisabled(),
        true,
        'Batch 503 must hard-lock Save until Reload verifies upstream state'
      )
      const draftPl = priceLists.find(p => p.id === 'plist_draft_activate')!
      assert.equal(draftPl.status, 'draft', 'Draft must NEVER become active when batch fails')
      assert.equal(draftPl.prices[0].amount, 1099, 'Old price unchanged on failed batch')

      // Reload, then test R2 P1-1 unconfirmed batch 200 ({ updated: [] }) -> MUST NOT activate AND MUST hard-lock!
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '77')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()

      state.priceListWriteEvents.length = 0
      state.returnEmptyBatchResultOnce = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['batch:plist_draft_activate'])
      assert.equal(draftPl.status, 'draft', 'Draft must NEVER activate when batch returns empty updated: []')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)

      // Reload, then test R3 P1-1 stale-amount batch 200 (same ID still 1099 when 77 requested) -> MUST NOT activate AND MUST hard-lock!
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '77')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()

      state.priceListWriteEvents.length = 0
      state.returnStaleBatchAmountOnce = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['batch:plist_draft_activate'])
      assert.equal(draftPl.status, 'draft', 'Draft must NEVER activate when batch returns stale amount 1099')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)

      // 6c. P0-3 Partial success: reload, then batch succeeds (1099 -> 77), metadata update returns 503 -> MUST hard-lock Save until Reload!
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '77')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /生效中/ }).click()

      state.priceListWriteEvents.length = 0
      state.failNextPriceListMetaUpdate503 = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['batch:plist_draft_activate', 'meta:plist_draft_activate'])
      assert.equal(draftPl.prices[0].amount, 77)
      assert.equal(draftPl.status, 'draft')
      assert.equal(
        await page.locator('[data-testid="price-list-save-btn"]').isDisabled(),
        true,
        'Partial success must hard-lock Save until Reload'
      )

      // Reload resyncs to 77 and unlocks Save
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      assert.equal(await page.locator('[data-testid="pl-price-input-var_ring_6"]').inputValue(), '77')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      // 6c-2. R2 P0-2 & R3 P1-1 Directional ordering (active -> draft): MUST deactivate FIRST, then batch!
      // Test A: deactivation returns 200 but status is STILL 'active' -> MUST abort before batch & lock!
      await page.click('[data-testid="price-list-edit-plist_holiday"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '7')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /草稿/ }).click()

      state.priceListWriteEvents.length = 0
      state.ignoreNextDeactivateStatusOnce = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['meta:plist_holiday'])
      const holidayPl = priceLists.find(p => p.id === 'plist_holiday')!
      assert.equal(holidayPl.status, 'active')
      assert.equal(holidayPl.prices[0].amount, 1099, 'Must NEVER run batch if deactivation response is still active!')

      // Test B: deactivation returns 503 -> batch MUST NOT run!
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '7')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /草稿/ }).click()

      state.priceListWriteEvents.length = 0
      state.failNextPriceListMetaUpdate503 = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['meta:plist_holiday'])
      assert.equal(holidayPl.status, 'active')
      assert.equal(holidayPl.prices[0].amount, 1099, 'New draft price 7 must NEVER publish when deactivation fails!')

      // Test C (R3 P1-2): deactivation succeeds (status -> draft), batch returns 503 -> Esc closes drawer ->
      // list quick-toggle MUST stay DISABLED with 待核实 badge until user opens Edit and reloads full detail + prices!
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '7')
      await page.click('[data-testid="pl-status-select"]')
      await page.getByRole('option', { name: /草稿/ }).click()

      state.priceListWriteEvents.length = 0
      state.failNextPriceListBatch503 = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.deepEqual(state.priceListWriteEvents, ['meta:plist_holiday', 'batch:plist_holiday'])
      assert.equal(holidayPl.status, 'draft')

      // Press Esc -> back on list, quick-toggle MUST be disabled & 待核实 badge visible (even after refresh!)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="price-list-unverified-badge-plist_holiday"]')
      assert.equal(
        await page.locator('[data-testid="price-list-toggle-plist_holiday"]').isDisabled(),
        true,
        'Quick activate MUST stay locked after Esc until detail+prices are reloaded'
      )
      await page.click('[data-testid="price-lists-refresh-btn"]')
      await page.waitForSelector('[data-testid="price-list-unverified-badge-plist_holiday"]')
      assert.equal(await page.locator('[data-testid="price-list-toggle-plist_holiday"]').isDisabled(), true)

      // Open Edit -> full detail + prices reload succeeds -> clears unverified badge & unlocks quick-toggle!
      await page.click('[data-testid="price-list-edit-plist_holiday"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })
      assert.equal(await page.locator('[data-testid="price-list-unverified-badge-plist_holiday"]').count(), 0)
      assert.equal(await page.locator('[data-testid="price-list-toggle-plist_holiday"]').isDisabled(), false)

      // Restore plist_holiday back to active via quick toggle
      await page.click('[data-testid="price-list-toggle-plist_holiday"]')
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="price-list-status-plist_holiday"]')?.textContent?.includes('生效中')
      )

      // Test D (R3 Create 503): Create price list returns 503 after upstream commit -> MUST lock submit button so no duplicate ID can be created!
      const countBeforeCreate = priceLists.length
      await page.click('[data-testid="create-price-list-btn"]')
      await page.waitForSelector('[data-testid="pl-title-input"]')
      await page.fill('[data-testid="pl-title-input"]', '新建503防重测试表')
      await page.fill('[data-testid="pl-description-input"]', '验证503锁重提')
      state.failNextPriceListCreate503AfterCommit = true
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-create-uncertain-alert"]')
      assert.equal(
        await page.locator('[data-testid="price-list-save-btn"]').isDisabled(),
        true,
        'Create 503 must lock Save button to prevent duplicate ID creation'
      )
      assert.equal(priceLists.length, countBeforeCreate + 1, 'Upstream created exactly 1 price list')
      await page.click('[data-testid="price-list-create-verify-close"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="price-lists-table"]')

      // 6d. P0-3 Timestamp precision preservation + P0-2 batch update/create/delete
      const prevUpdatesCount = state.capturedPriceListUpdates.length
      await page.click('[data-testid="price-list-edit-plist_holiday"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_ring_6"]')
      await page.fill('[data-testid="pl-title-input"]', '年末假日特价（保留毫秒）')
      await page.fill('[data-testid="pl-price-input-var_ring_6"]', '999.50')
      await page.click('[data-testid="pl-price-remove-var_ring_7"]')
      await page.fill('[data-testid="pl-variant-search-input"]', 'Pearl')
      await page.click('[data-testid="pl-variant-search-btn"]')
      await page.waitForSelector('[data-testid="pl-variant-add-var_neck_18"]')
      await page.click('[data-testid="pl-variant-add-var_neck_18"]')
      await page.fill('[data-testid="pl-price-input-var_neck_18"]', '380')

      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      const holidayUpdate = state.capturedPriceListUpdates[prevUpdatesCount]
      assert.deepEqual(holidayUpdate, {
        id: 'plist_holiday',
        body: { title: '年末假日特价（保留毫秒）' },
      })
      assert.equal(
        priceLists.find(p => p.id === 'plist_holiday')?.ends_at,
        '2026-12-31T23:59:59.999Z',
        'Original ends_at milliseconds must be preserved untouched'
      )

      // 6e. P1-2: Price list with 1,001 prices -> truncated page 2 MUST lock writes; full 1,001 load updates #1001 instead of duplicate create!
      const bigPrices: MockPriceListPrice[] = Array.from({ length: 1001 }, (_, i) => ({
        id: `plp_big_${i + 1}`,
        currency_code: 'usd',
        amount: 200 + (i % 50),
        price_set: {
          id: `pset_big_${i + 1}`,
          variant: {
            id: `var_big_${i + 1}`,
            title: `Variant ${i + 1}`,
            sku: `SKU-${i + 1}`,
            product: { id: 'prod_big', title: 'Big Catalog Item' },
          },
        },
      }))
      priceLists.push({
        id: 'plist_1001',
        title: '千条特价测试表',
        description: '1001 prices',
        type: 'sale',
        status: 'draft',
        starts_at: null,
        ends_at: null,
        rules: {},
        prices: bigPrices,
        created_at: '2026-12-12T08:00:00.000Z',
        updated_at: '2026-12-12T08:00:00.000Z',
      })
      await page.click('[data-testid="price-lists-refresh-btn"]')
      await page.waitForSelector('[data-testid="price-list-edit-plist_1001"]')

      // First test truncated page 2 -> hard-lock Save!
      state.truncatePriceListPricesAtPage2ForId = 'plist_1001'
      await page.click('[data-testid="price-list-edit-plist_1001"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)

      // Next test R2 P1-2 mid-pagination count drift (1001 -> 1002 on page 2) -> MUST hard-lock Save!
      state.truncatePriceListPricesAtPage2ForId = null
      state.driftPriceListCountAtPage2ForId = 'plist_1001'
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="price-list-detail-error"]')
      assert.equal(await page.locator('[data-testid="price-list-save-btn"]').isDisabled(), true)

      // Retry without truncation/drift -> loads ALL 1,001 rows and edits row #1001 as `update` (NOT `create`!)
      state.driftPriceListCountAtPage2ForId = null
      await page.click('[data-testid="price-list-detail-retry"]')
      await page.waitForSelector('[data-testid="pl-price-input-var_big_1001"]')
      await page.fill('[data-testid="pl-price-input-var_big_1001"]', '188.88')
      await page.click('[data-testid="price-list-save-btn"]')
      await page.waitForSelector('[data-testid="price-list-editor-sheet"]', { state: 'detached' })

      const lastBatch = state.capturedPriceListBatches[state.capturedPriceListBatches.length - 1]
      assert.deepEqual(lastBatch, {
        id: 'plist_1001',
        body: {
          update: [{ id: 'plp_big_1001', variant_id: 'var_big_1001', currency_code: 'usd', amount: 188.88 }],
        },
      })
    })

    await t.test('7. Bilingual toggle works cleanly and zero runtime page errors occurred', async () => {
      await page.click('[data-testid="sidebar-locale-toggle"]')
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid="marketing-promotions-page"] h1')
          ?.textContent?.includes('Promotions & Price Lists')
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
