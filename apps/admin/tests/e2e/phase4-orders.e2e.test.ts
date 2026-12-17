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

function isMedusaSafeHttpUrl(val: unknown): boolean {
  if (typeof val !== 'string') return false
  if (val === '' || val === '#') return true
  try {
    const parsed = new URL(val)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

interface MockFulfillment {
  id: string
  packed_at: string | null
  shipped_at: string | null
  delivered_at: string | null
  canceled_at: string | null
  items: Array<{ id: string; line_item_id: string; quantity: number }>
  labels: Array<{ tracking_number: string; tracking_url: string; label_url: string }>
  metadata?: Record<string, unknown> | null
}

interface MockPayment {
  id: string
  provider_id: string
  currency_code: string
  amount: number
  captured_at: string | null
  canceled_at: string | null
  captures: Array<{ id: string; amount: number; created_at: string }>
  refunds: Array<{ id: string; amount: number; note?: string; idempotency_key?: string; created_at: string }>
}

interface MockNativeOrder {
  id: string
  display_id: number
  status: string
  fulfillment_status: string
  payment_status: string
  email: string
  currency_code: string
  total: number
  created_at: string
  updated_at: string
  canceled_at: string | null
  summary: {
    paid_total: number
    refunded_total: number
    current_order_total: number
    pending_difference: number
  }
  customer: { id: string; email: string; first_name: string; last_name: string }
  items: Array<{
    id: string
    title: string
    quantity: number
    unit_price: number
    variant_sku: string
    detail: { fulfilled_quantity: number; shipped_quantity: number; written_off_quantity: number }
  }>
  shipping_address: {
    first_name: string
    last_name: string
    address_1: string
    city: string
    province: string
    postal_code: string
    country_code: string
    phone: string
  }
  fulfillments: MockFulfillment[]
  payment_collections: Array<{
    id: string
    currency_code: string
    status: string
    payments: MockPayment[]
  }>
}

function createStrictPhase4MockMedusa() {
  const tokens: Record<
    string,
    { role: 'superadmin' | 'orders_staff'; userId: string; email: string; name: string }
  > = {
    tok_superadmin: {
      role: 'superadmin',
      userId: 'usr_super',
      email: 'wilson@365d4u.com',
      name: 'Wilson',
    },
    tok_orders_staff: {
      role: 'orders_staff',
      userId: 'usr_staff',
      email: 'ada@365d4u.com',
      name: 'Ada',
    },
  }

  const state = {
    failNextNativeOrderGet503For: 'ord_std_1' as string | null,
    delayNextFulfillMs: 0,
    failNextRefund503: false,
    delayNextRefundMs: 0,
    capturedDetailFieldQueries: [] as string[],
    fulfillmentPosts: [] as Array<{ orderId: string; body: Record<string, unknown> }>,
    shipmentPosts: [] as Array<{
      orderId: string
      fulfillmentId: string
      body: Record<string, unknown>
    }>,
    cancelPosts: [] as Array<{ orderId: string }>,
    refundPosts: [] as Array<{
      paymentId: string
      status: number
      body: Record<string, unknown>
      headerKey: string | null
    }>,
  }

  let fulSeq = 100
  let refSeq = 100

  const nativeOrders: Record<string, MockNativeOrder> = {
    ord_std_1: {
      id: 'ord_std_1',
      display_id: 9101,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'elena@example.com',
      currency_code: 'usd',
      total: 240,
      created_at: '2026-12-15T10:00:00.000Z',
      updated_at: '2026-12-15T10:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 240,
        refunded_total: 40,
        current_order_total: 240,
        pending_difference: 0,
      },
      customer: { id: 'cus_1', email: 'elena@example.com', first_name: 'Elena', last_name: 'Reyes' },
      items: [
        {
          id: 'orli_9101_a',
          title: '1.5" Iced Cross Pendant',
          quantity: 2,
          unit_price: 120,
          variant_sku: 'CROSS-S925',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Elena',
        last_name: 'Reyes',
        address_1: '742 Evergreen Terrace',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90001',
        country_code: 'us',
        phone: '+1 310-555-0192',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9101',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9101_paypal',
              provider_id: 'pp_paypal_paypal',
              currency_code: 'usd',
              amount: 240,
              captured_at: '2026-12-15T10:01:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9101_1', amount: 240, created_at: '2026-12-15T10:01:00.000Z' }],
              refunds: [
                {
                  id: 'ref_9101_init',
                  amount: 40,
                  note: 'Shipping adjustment',
                  created_at: '2026-12-15T11:00:00.000Z',
                },
              ],
            },
          ],
        },
      ],
    },
    ord_std_packed: {
      id: 'ord_std_packed',
      display_id: 9102,
      status: 'pending',
      fulfillment_status: 'fulfilled',
      payment_status: 'captured',
      email: 'marcus@example.com',
      currency_code: 'usd',
      total: 185,
      created_at: '2026-12-15T12:00:00.000Z',
      updated_at: '2026-12-15T12:30:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 185,
        refunded_total: 0,
        current_order_total: 185,
        pending_difference: 0,
      },
      customer: { id: 'cus_2', email: 'marcus@example.com', first_name: 'Marcus', last_name: 'Cole' },
      items: [
        {
          id: 'orli_9102_a',
          title: '6mm Cuban Link Bracelet',
          quantity: 1,
          unit_price: 185,
          variant_sku: 'CUBAN-6MM',
          detail: { fulfilled_quantity: 1, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Cole',
        address_1: '200 Market St',
        city: 'San Francisco',
        province: 'CA',
        postal_code: '94105',
        country_code: 'us',
        phone: '+1 415-555-0100',
      },
      fulfillments: [
        {
          id: 'ful_existing_1',
          packed_at: '2026-12-15T12:20:00.000Z',
          shipped_at: null,
          delivered_at: null,
          canceled_at: null,
          items: [{ id: 'fi_existing_1', line_item_id: 'orli_9102_a', quantity: 1 }],
          labels: [],
          metadata: null,
        },
      ],
      payment_collections: [
        {
          id: 'pay_col_9102',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9102_stripe',
              provider_id: 'pp_stripe_stripe',
              currency_code: 'usd',
              amount: 185,
              captured_at: '2026-12-15T12:01:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9102_1', amount: 185, created_at: '2026-12-15T12:01:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
    },
    ord_std_cancel: {
      id: 'ord_std_cancel',
      display_id: 9103,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'chloe@example.com',
      currency_code: 'usd',
      total: 95,
      created_at: '2026-12-16T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 95,
        refunded_total: 0,
        current_order_total: 95,
        pending_difference: 0,
      },
      customer: { id: 'cus_3', email: 'chloe@example.com', first_name: 'Chloe', last_name: 'Lin' },
      items: [
        {
          id: 'orli_9103_a',
          title: 'Minimalist Tennis Anklet',
          quantity: 1,
          unit_price: 95,
          variant_sku: 'ANKLET-925',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Chloe',
        last_name: 'Lin',
        address_1: '88 Broadway',
        city: 'New York',
        province: 'NY',
        postal_code: '10006',
        country_code: 'us',
        phone: '+1 212-555-0177',
      },
      fulfillments: [],
      payment_collections: [],
    },
  }

  const customOrder = {
    id: 'co_99',
    order_no: 'CO-20261216-099',
    bundle_group_no: null,
    medusa_order_id: 'ord_custom_99',
    customer_id: 'cus_99',
    customer_email: 'vip.custom@example.com',
    title: '18K Bespoke Diamond Pendant',
    status: 'active',
    current_stage: 2,
    stage_started: true,
    product_id: 'prod_custom',
    variant_id: 'var_custom',
    sku: 'CUSTOM-JEWELRY-GENERIC',
    product_classification: 'custom_physical',
    requires_shipping: true,
    is_billable_digital_good: false,
    currency_code: 'usd',
    product_total_cents: 120000,
    shipping_fee_cents: 0,
    paid_total_cents: 60000,
    refunded_total_cents: 0,
    threshold_policy_code: 'POLICY_A',
    spec_json: { metal_type: '18K Gold', main_stone: 'VVS1 Moissanite' },
    staff_id: 'usr_super',
    version: 3,
    promoted_at: '2026-12-16T09:00:00.000Z',
    cancelled_at: null,
    created_at: '2026-12-16T09:00:00.000Z',
    updated_at: '2026-12-16T09:00:00.000Z',
  }

  function buildOrderCenterSummaryFromNative(nat: MockNativeOrder) {
    const payments = nat.payment_collections.flatMap(pc => pc.payments)
    const capturedMinor = payments.reduce(
      (s, p) => s + p.captures.reduce((cs, c) => cs + Math.round(c.amount * 100), 0),
      0
    )
    const refundedMinor = payments.reduce(
      (s, p) => s + p.refunds.reduce((rs, r) => rs + Math.round(r.amount * 100), 0),
      0
    )
    const totalMinor = Math.round(nat.total * 100)
    const netMinor = Math.max(0, capturedMinor - refundedMinor)
    const dueMinor = Math.max(0, totalMinor - netMinor)
    const fulfillmentStatus =
      nat.fulfillment_status === 'not_fulfilled' ? 'unfulfilled' : nat.fulfillment_status
    const orderStatus = nat.status === 'canceled' ? 'cancelled' : 'active'

    return {
      order_id: nat.id,
      order_no: `#${nat.display_id}`,
      order_kind: 'standard' as const,
      source: 'storefront',
      order_status: orderStatus,
      payment_status: capturedMinor >= totalMinor ? 'settled' : capturedMinor > 0 ? 'partial' : 'unpaid',
      refund_status:
        refundedMinor <= 0 ? 'none' : refundedMinor >= capturedMinor ? 'full' : 'partial',
      fulfillment_status: fulfillmentStatus,
      risk_status: 'clear',
      currency_code: nat.currency_code,
      minor_digits: 2,
      amounts: {
        total_minor: totalMinor,
        captured_minor: capturedMinor,
        refunded_minor: refundedMinor,
        net_minor: netMinor,
        due_minor: dueMinor,
        overpaid_minor: 0,
      },
      custom_stage: null,
      version: '1',
      created_at: nat.created_at,
      updated_at: nat.updated_at,
      custom: null,
      aliases: [{ source: 'medusa', value: nat.id }],
      review_reasons: [],
      allowed_actions: [],
      blocked_actions: {},
    }
  }

  function buildCustomCenterSummary() {
    return {
      order_id: customOrder.medusa_order_id,
      order_no: customOrder.order_no,
      order_kind: 'custom' as const,
      source: 'custom',
      order_status: 'active',
      payment_status: 'partial',
      refund_status: 'none',
      fulfillment_status: 'design',
      risk_status: 'clear',
      currency_code: 'usd',
      minor_digits: 2,
      amounts: {
        total_minor: 120000,
        captured_minor: 60000,
        refunded_minor: 0,
        net_minor: 60000,
        due_minor: 60000,
        overpaid_minor: 0,
      },
      custom_stage: 2,
      version: '3',
      created_at: customOrder.created_at,
      updated_at: customOrder.updated_at,
      custom: {
        custom_order_id: customOrder.id,
        version: 3,
        quote_revision: 1,
        product_minor: 120000,
        shipping_minor: 0,
        stages: [
          { stage: 1, threshold_minor: 12000, previous_approved: true },
          { stage: 2, threshold_minor: 36000, previous_approved: true },
          { stage: 3, threshold_minor: 60000, previous_approved: false },
          { stage: 4, threshold_minor: 120000, previous_approved: false },
        ],
        artifacts: [],
      },
      aliases: [
        { source: 'medusa', value: customOrder.medusa_order_id },
        { source: 'custom_id', value: customOrder.id },
      ],
      review_reasons: [],
      allowed_actions: [],
      blocked_actions: {},
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // Password login
    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      const email = String(body.email || '').toLowerCase()
      if (email === 'wilson@365d4u.com') return sendJson(200, { token: 'tok_superadmin' })
      if (email === 'ada@365d4u.com') return sendJson(200, { token: 'tok_orders_staff' })
      return sendJson(401, { message: 'Invalid credentials' })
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

    const authHeader = req.headers.authorization || ''
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    const actor = tokens[bearer]
    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }
    const isSuper = actor.role === 'superadmin'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: actor.userId, email: actor.email, first_name: actor.name },
        grant: {
          enabled: true,
          super_admin: isSuper,
          pages: isSuper
            ? ['orders', 'custom-orders', 'invoices', 'products', 'customers', 'tracking']
            : ['orders', 'custom-orders'],
          create_invoices: isSuper,
          manage_payment_limit: isSuper,
          custom_order_role: isSuper ? 'admin' : 'staff',
        },
        pages: [
          { id: 'orders', label: 'Orders' },
          { id: 'custom-orders', label: 'Custom orders' },
        ],
      })
    }

    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const all = [
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_1),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_packed),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_cancel),
        buildCustomCenterSummary(),
      ]
      const kind = url.searchParams.get('order_kind')
      const filtered = kind ? all.filter(o => o.order_kind === kind) : all
      return sendJson(200, {
        orders: filtered,
        count: filtered.length,
        limit: 20,
        offset: 0,
        totals: [],
      })
    }

    const ocDetailMatch = /^\/admin\/order-center\/orders\/([^/]+)$/.exec(pathname)
    if (ocDetailMatch && method === 'GET') {
      const id = decodeURIComponent(ocDetailMatch[1])
      if (nativeOrders[id]) {
        return sendJson(200, { order: buildOrderCenterSummaryFromNative(nativeOrders[id]) })
      }
      if (id === customOrder.medusa_order_id || id === customOrder.id) {
        return sendJson(200, { order: buildCustomCenterSummary() })
      }
      return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      return sendJson(200, { orders: [customOrder], count: 1, limit: 20, offset: 0 })
    }

    if (pathname === `/admin/custom-orders/${customOrder.id}` && method === 'GET') {
      return sendJson(200, {
        order: customOrder,
        progress: {
          custom_order_id: customOrder.id,
          total_paid_cents: 60000,
          grand_total_cents: 120000,
          remaining_balance_cents: 60000,
          overpaid_cents: 0,
          paid_ratio_bps: 5000,
          paid_percentage: 50,
          is_fully_paid: false,
          is_promoted_from_draft: true,
          current_unlocked_stage: 2,
          next_stage_no: 3,
          next_stage_shortfall_cents: 0,
          can_auto_unlock_next_stage: false,
          highest_threshold_met_stage_no: 3,
          stages: [
            {
              stage_no: 1,
              stage_code: 'concept_2d',
              label: '2D',
              unlock_threshold_cents: 12000,
              is_already_unlocked: true,
              is_threshold_met: true,
              is_underfunded_after_repricing: false,
              shortfall_cents: 0,
              previous_stage_artifact_approved: true,
              has_supervisor_override: false,
              can_auto_unlock: true,
              blocking_reasons: [],
              shortfall_message: null,
            },
          ],
        },
        artifacts: [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [],
      })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      return sendJson(200, { payment_cards: [], count: 0, limit: 50, offset: 0 })
    }

    // Native Medusa GET /admin/orders/:id
    const natGetMatch = /^\/admin\/orders\/([^/]+)$/.exec(pathname)
    if (natGetMatch && method === 'GET') {
      const id = decodeURIComponent(natGetMatch[1])
      const fieldsParam = url.searchParams.get('fields') || ''
      state.capturedDetailFieldQueries.push(fieldsParam)
      if (state.failNextNativeOrderGet503For === id) {
        state.failNextNativeOrderGet503For = null
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Medusa order store busy (503)' })
      }
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Native order not found' })
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/orders/:id/fulfillments
    const natFulfillMatch = /^\/admin\/orders\/([^/]+)\/fulfillments$/.exec(pathname)
    if (natFulfillMatch && method === 'POST') {
      if (!isSuper) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      }
      const id = decodeURIComponent(natFulfillMatch[1])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const body = await readJsonBody(req)
      if (state.delayNextFulfillMs > 0) {
        const ms = state.delayNextFulfillMs
        state.delayNextFulfillMs = 0
        await new Promise(r => setTimeout(r, ms))
      }
      state.fulfillmentPosts.push({ orderId: id, body })

      const items = Array.isArray(body.items)
        ? (body.items as Array<{ id: string; quantity: number }>)
        : []
      if (items.length === 0) {
        return sendJson(400, { code: 'INVALID_DATA', message: 'items must be non-empty' })
      }
      for (const reqItem of items) {
        const found = nat.items.find(i => i.id === reqItem.id)
        if (!found || typeof reqItem.quantity !== 'number' || reqItem.quantity <= 0) {
          return sendJson(400, { code: 'INVALID_DATA', message: `Invalid item ${reqItem.id}` })
        }
        found.detail.fulfilled_quantity += reqItem.quantity
      }
      const newFulId = `ful_created_${++fulSeq}`
      nat.fulfillments.push({
        id: newFulId,
        packed_at: '2026-12-17T04:00:00.000Z',
        shipped_at: null,
        delivered_at: null,
        canceled_at: null,
        items: items.map((i, idx) => ({
          id: `fi_${fulSeq}_${idx}`,
          line_item_id: i.id,
          quantity: i.quantity,
        })),
        labels: [],
        metadata: (body.metadata as Record<string, unknown> | undefined) ?? null,
      })
      nat.fulfillment_status = 'fulfilled'
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments
    const natShipMatch = /^\/admin\/orders\/([^/]+)\/fulfillments\/([^/]+)\/shipments$/.exec(pathname)
    if (natShipMatch && method === 'POST') {
      if (!isSuper) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      }
      const id = decodeURIComponent(natShipMatch[1])
      const fulfillmentId = decodeURIComponent(natShipMatch[2])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const ful = nat.fulfillments.find(f => f.id === fulfillmentId && !f.canceled_at)
      if (!ful) return sendJson(404, { code: 'NOT_FOUND', message: 'Fulfillment not found' })

      const body = await readJsonBody(req)
      state.shipmentPosts.push({ orderId: id, fulfillmentId, body })

      // Strict Medusa 2.23.2 OrderCreateShipment Zod checks
      if (!Array.isArray(body.items)) {
        return sendJson(400, { code: 'INVALID_DATA', message: 'items array is required' })
      }
      const labels = Array.isArray(body.labels)
        ? (body.labels as Array<Record<string, unknown>>)
        : []
      for (const lbl of labels) {
        if (
          typeof lbl.tracking_number !== 'string' ||
          !isMedusaSafeHttpUrl(lbl.tracking_url) ||
          !isMedusaSafeHttpUrl(lbl.label_url)
        ) {
          return sendJson(400, { code: 'INVALID_DATA', message: 'Invalid label schema or unsafe URL' })
        }
      }

      ful.shipped_at = '2026-12-17T04:05:00.000Z'
      ful.labels = labels.map(l => ({
        tracking_number: String(l.tracking_number),
        tracking_url: String(l.tracking_url),
        label_url: String(l.label_url),
      }))
      if (body.metadata && typeof body.metadata === 'object') {
        ful.metadata = { ...(ful.metadata || {}), ...(body.metadata as Record<string, unknown>) }
      }
      nat.fulfillment_status = 'shipped'
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/orders/:id/cancel
    const natCancelMatch = /^\/admin\/orders\/([^/]+)\/cancel$/.exec(pathname)
    if (natCancelMatch && method === 'POST') {
      if (!isSuper) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      }
      const id = decodeURIComponent(natCancelMatch[1])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      if (nat.status === 'canceled') {
        return sendJson(400, { code: 'NOT_ALLOWED', message: 'Order already canceled' })
      }
      if (nat.fulfillments.some(f => !f.canceled_at)) {
        return sendJson(400, {
          code: 'NOT_ALLOWED',
          message: 'All fulfillments must be canceled before canceling an order',
        })
      }
      state.cancelPosts.push({ orderId: id })
      nat.status = 'canceled'
      nat.canceled_at = '2026-12-17T04:10:00.000Z'
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/payments/:payment_id/refund (STRICT AdminCreatePaymentRefund + MAJOR units!)
    const natRefundMatch = /^\/admin\/payments\/([^/]+)\/refund$/.exec(pathname)
    if (natRefundMatch && method === 'POST') {
      if (!isSuper) {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      }
      const paymentId = decodeURIComponent(natRefundMatch[1])
      const body = await readJsonBody(req)
      const headerKey =
        typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null

      // Strict Zod .strict() check: ONLY amount, note, refund_reason_id, idempotency_key
      const allowedKeys = new Set(['amount', 'note', 'refund_reason_id', 'idempotency_key'])
      for (const k of Object.keys(body)) {
        if (!allowedKeys.has(k)) {
          state.refundPosts.push({ paymentId, status: 400, body, headerKey })
          return sendJson(400, { code: 'INVALID_DATA', message: `Unrecognized key "${k}"` })
        }
      }

      if (state.delayNextRefundMs > 0) {
        const ms = state.delayNextRefundMs
        state.delayNextRefundMs = 0
        await new Promise(r => setTimeout(r, ms))
      }

      if (state.failNextRefund503) {
        state.failNextRefund503 = false
        state.refundPosts.push({ paymentId, status: 503, body, headerKey })
        return sendJson(503, {
          code: 'UPSTREAM_UNAVAILABLE',
          message: 'Payment gateway timeout (503)',
        })
      }

      let foundPayment: MockPayment | null = null
      let ownerOrder: MockNativeOrder | null = null
      for (const ord of Object.values(nativeOrders)) {
        for (const pc of ord.payment_collections) {
          const p = pc.payments.find(x => x.id === paymentId)
          if (p) {
            foundPayment = p
            ownerOrder = ord
            break
          }
        }
      }
      if (!foundPayment || !ownerOrder) {
        return sendJson(404, { code: 'NOT_FOUND', message: 'Payment not found' })
      }

      const amount = Number(body.amount)
      const idempKey = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : ''
      if (!Number.isFinite(amount) || amount <= 0) {
        return sendJson(400, { code: 'INVALID_DATA', message: 'amount must be positive major units' })
      }
      if (!idempKey) {
        return sendJson(400, { code: 'INVALID_DATA', message: 'Refund requires an idempotency key' })
      }

      // Replay deduplication by idempotency_key
      const existingReplay = foundPayment.refunds.find(r => r.idempotency_key === idempKey)
      if (existingReplay) {
        state.refundPosts.push({ paymentId, status: 200, body, headerKey })
        return sendJson(200, { payment: structuredClone(foundPayment) })
      }

      const capturedCents = foundPayment.captures.reduce((s, c) => s + Math.round(c.amount * 100), 0)
      const refundedCents = foundPayment.refunds.reduce((s, r) => s + Math.round(r.amount * 100), 0)
      const requestedCents = Math.round(amount * 100)
      if (requestedCents > capturedCents - refundedCents) {
        state.refundPosts.push({ paymentId, status: 400, body, headerKey })
        return sendJson(400, {
          code: 'INVALID_DATA',
          message: 'You are not allowed to refund more than the captured amount',
        })
      }

      foundPayment.refunds.push({
        id: `ref_created_${++refSeq}`,
        amount,
        note: typeof body.note === 'string' ? body.note : undefined,
        idempotency_key: idempKey,
        created_at: '2026-12-17T04:15:00.000Z',
      })
      ownerOrder.summary.refunded_total = Number(
        ((refundedCents + requestedCents) / 100).toFixed(2)
      )
      state.refundPosts.push({ paymentId, status: 200, body, headerKey })
      return sendJson(200, { payment: structuredClone(foundPayment) })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` })
  })

  return { server, state }
}

test('Phase 4 Lane 4A E2E: standard order fulfill+ship, packed-ship, refund (major unit + cap + 503 idempotent retry + lock), cancel, custom isolation, non-superadmin readonly, no Medusa Admin link, zh/en', async () => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state } = createStrictPhase4MockMedusa()

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  const nextProc: ChildProcess = spawn(
    nextBin,
    ['start', '-H', '127.0.0.1', '-p', String(adminPort)],
    {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  let nextStderr = ''
  nextProc.stderr?.on('data', chunk => {
    nextStderr += String(chunk)
  })

  const browser = await chromium.launch({ headless: true })

  try {
    await waitForHttp(`http://127.0.0.1:${adminPort}/login`, 30_000)

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    const signIn = async (targetPage: import('playwright').Page, email: string, password: string) => {
      await targetPage.goto(`http://127.0.0.1:${adminPort}/login`, { waitUntil: 'networkidle' })
      await targetPage.waitForSelector(
        '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
      )
      const toggle = targetPage.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await targetPage.locator('#login-email').count()) === 0) {
        await toggle.click()
        await targetPage.waitForSelector('#login-email')
      }
      await targetPage.fill('#login-email', email)
      await targetPage.fill('#login-password', password)
      await targetPage.click('[data-testid="login-submit"]')
      await targetPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 15_000 })
    }

    // 1. Sign in as super_admin
    await signIn(page, 'wilson@365d4u.com', 'SuperSecret123!')

    // Navigate to Orders page
    await page.goto(`http://127.0.0.1:${adminPort}/orders`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="order-row-#9101"]')

    // 2. Scenario A: 503 honest error state on first native GET + Retry button recovers cleanly
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-order-error"]')
    const errText = await page.locator('[data-testid="native-order-error"]').textContent()
    assert.match(errText || '', /503/)

    await page.click('[data-testid="native-order-retry-btn"]')
    await page.waitForSelector('[data-testid="native-order-actions"]')

    // Verify explicit Medusa 2.23.2 fields projection was sent on GET /admin/orders/ord_std_1
    assert.ok(state.capturedDetailFieldQueries.length >= 2)
    for (const requiredField of [
      'items.*',
      'fulfillments.*',
      'fulfillments.labels.*',
      'payment_collections.*',
      'payment_collections.payments.*',
      'payment_collections.payments.refunds.*',
      'summary.*',
    ]) {
      assert.ok(
        state.capturedDetailFieldQueries[0].includes(requiredField),
        `Expected fields query to include ${requiredField}`
      )
    }

    // 3. Scenario B: ZERO Medusa Admin external link + ZERO backdrop-filter
    const sheetText = await page.locator('[data-testid="order-detail-sheet"]').textContent()
    assert.equal(/在 Medusa 底层查看|Open in Medusa Admin/.test(sheetText || ''), false)
    assert.equal(await page.locator('[data-testid="order-detail-sheet"] a[href*="/app/orders"]').count(), 0)
    const hasBackdropFilter = await page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="order-detail-sheet"]')
      if (!sheet) return false
      const els = [sheet, ...Array.from(sheet.querySelectorAll('*'))]
      return els.some(el => {
        const bf = window.getComputedStyle(el).backdropFilter
        return bf && bf !== 'none'
      })
    })
    assert.equal(hasBackdropFilter, false, 'Zero backdrop-filter allowed in OrderDetailSheet')

    // 4. Scenario C: 1-click Fulfill & Ship on #9101 with double-click mutex lock
    state.delayNextFulfillMs = 250
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-88990011')
    await page.fill('[data-testid="native-ship-tracking-url"]', 'https://track.dhl.com/DHL-88990011')

    // Fire rapid double-click to prove concurrency mutex prevents duplicate fulfillments
    const shipBtn = page.locator('[data-testid="native-ship-submit-btn"]')
    await Promise.all([shipBtn.click(), shipBtn.click().catch(() => {})])

    await page.waitForSelector('[data-testid="native-tracking-list"]')
    const trackingText = await page.locator('[data-testid="native-tracking-list"]').textContent()
    assert.ok(trackingText?.includes('DHL-88990011'), 'Expected DHL-88990011 in tracking list')
    assert.ok(trackingText?.includes('DHL'), 'Expected carrier badge DHL')
    assert.equal(state.fulfillmentPosts.length, 1, 'Double-click must only create 1 fulfillment')
    assert.equal(state.shipmentPosts.length, 1, 'Must create 1 shipment')
    assert.deepEqual(state.fulfillmentPosts[0].body.items, [{ id: 'orli_9101_a', quantity: 2 }])

    // Shipped order must now disable Cancel button with clear reason
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), true)
    const disabledReason = await page.locator('[data-testid="native-cancel-disabled-reason"]').textContent()
    assert.match(disabledReason || '', /已发货/)

    // 5. Scenario E: Original-route Refund on #9101 (over-limit blocked + 503 retry with SAME idempotency_key + double-click lock + MAJOR unit!)
    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')

    // Over-limit check: refundable is $200.00 ($240 captured - $40 already refunded)
    await page.fill('[data-testid="native-refund-amount-input"]', '200.01')
    await page.waitForSelector('[data-testid="native-refund-error"]')
    const overErr = await page.locator('[data-testid="native-refund-error"]').textContent()
    assert.match(overErr || '', /\$200\.00/)
    assert.equal(await page.locator('[data-testid="native-refund-confirm-btn"]').isDisabled(), true)

    // Valid partial refund: $50.50 -> first attempt hits 503, second retry succeeds with SAME idempotency_key!
    await page.fill('[data-testid="native-refund-amount-input"]', '50.50')
    await page.fill('[data-testid="native-refund-note-input"]', 'Partial goodwill credit')
    state.failNextRefund503 = true
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.waitForSelector('[data-testid="native-refund-error"]')
    const ref503Err = await page.locator('[data-testid="native-refund-error"]').textContent()
    assert.match(ref503Err || '', /503/)

    // Retry with delay + rapid double-click
    state.delayNextRefundMs = 250
    const confirmRefBtn = page.locator('[data-testid="native-refund-confirm-btn"]')
    await Promise.all([confirmRefBtn.click(), confirmRefBtn.click().catch(() => {})])
    await page.locator('[data-testid="native-refund-dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })

    assert.equal(state.refundPosts.length, 2, 'Expected 1 failed 503 + 1 retried 200 (no double-click dup)')
    assert.equal(state.refundPosts[0].status, 503)
    assert.equal(state.refundPosts[1].status, 200)
    assert.equal(state.refundPosts[1].body.amount, 50.5, 'Medusa 2.23.2 refund amount MUST be MAJOR unit 50.5 (not 5050)')
    assert.equal(state.refundPosts[1].body.note, 'Partial goodwill credit')
    assert.equal(
      state.refundPosts[0].body.idempotency_key,
      state.refundPosts[1].body.idempotency_key,
      'Retried refund MUST preserve identical idempotency_key'
    )
    assert.equal(state.refundPosts[1].headerKey, state.refundPosts[1].body.idempotency_key)

    // Verify refreshed payment balance: $240 captured - $90.50 refunded = $149.50 refundable
    const payRowText = await page.locator('[data-testid="native-payment-row-pay_9101_paypal"]').textContent()
    assert.ok(payRowText?.includes('$90.50'), `Expected $90.50 refunded, got ${payRowText}`)
    assert.ok(payRowText?.includes('$149.50'), `Expected $149.50 refundable, got ${payRowText}`)

    // 6. Scenario H: Bilingual zh-CN -> en switch with clean English labels
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="sidebar-locale-toggle"]')
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-order-actions"]')
    const enActionsText = await page.locator('[data-testid="native-order-actions"]').textContent()
    assert.ok(enActionsText?.includes('Fulfillment & Tracking'))
    assert.ok(enActionsText?.includes('Payments & Refunds'))
    assert.ok(enActionsText?.includes('Shipped orders cannot be cancelled'))
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    // Toggle back to zh-CN
    await page.click('[data-testid="sidebar-locale-toggle"]')

    // 7. Scenario D: Packed-unshipped order #9102 -> directly calls /shipments WITHOUT creating duplicate fulfillment
    const prevFulfillCount = state.fulfillmentPosts.length
    await page.click('[data-testid="order-row-#9102"]')
    await page.waitForSelector('[data-testid="native-unshipped-fulfillments"]')
    const unshippedText = await page.locator('[data-testid="native-unshipped-fulfillments"]').textContent()
    assert.ok(unshippedText?.includes('ful_existing_1'))

    await page.fill('[data-testid="native-ship-tracking-number"]', 'FDX-776655')
    await page.click('[data-testid="native-ship-submit-btn"]')
    await page.waitForSelector('[data-testid="native-tracking-list"]')
    const packedTrackText = await page.locator('[data-testid="native-tracking-list"]').textContent()
    assert.ok(packedTrackText?.includes('FDX-776655'))
    assert.equal(
      state.fulfillmentPosts.length,
      prevFulfillCount,
      'Must NOT create duplicate fulfillment when an unshipped fulfillment already exists'
    )
    const lastShip = state.shipmentPosts[state.shipmentPosts.length - 1]
    assert.equal(lastShip.orderId, 'ord_std_packed')
    assert.equal(lastShip.fulfillmentId, 'ful_existing_1')
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 8. Scenario F: Cancel standard order #9103 via high-risk confirmation dialog
    await page.click('[data-testid="order-row-#9103"]')
    await page.waitForSelector('[data-testid="native-cancel-open-btn"]')
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), false)
    await page.click('[data-testid="native-cancel-open-btn"]')
    await page.waitForSelector('[data-testid="native-cancel-dialog"]')
    await page.click('[data-testid="native-cancel-confirm-btn"]')
    await page.locator('[data-testid="native-cancel-dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })

    assert.equal(state.cancelPosts.length, 1)
    assert.equal(state.cancelPosts[0].orderId, 'ord_std_cancel')
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), true)
    const canceledReason = await page.locator('[data-testid="native-cancel-disabled-reason"]').textContent()
    assert.match(canceledReason || '', /已取消/)
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9. Scenario G: Custom order CO-20261216-099 MUST NEVER expose native standard refund/actions
    await page.click('[data-testid="order-row-CO-20261216-099"]')
    await page.waitForSelector('[data-testid="sheet-authoritative-stages"]')
    assert.equal(await page.locator('[data-testid="native-order-actions"]').count(), 0)
    assert.equal(await page.locator('[data-testid="native-refund-open-btn"]').count(), 0)
    assert.equal(await page.locator('[data-testid="sheet-open-custom-fulfillment-link"]').count(), 1)
    await page.keyboard.press('Escape')
    await context.close()

    // 10. Scenario I: Non-superadmin staff read-only gate (no dead 403 write buttons!)
    const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const staffPage = await staffContext.newPage()
    await signIn(staffPage, 'ada@365d4u.com', 'StaffPass123!')

    await staffPage.goto(`http://127.0.0.1:${adminPort}/orders`, { waitUntil: 'networkidle' })
    await staffPage.waitForSelector('[data-testid="order-row-#9101"]')
    await staffPage.click('[data-testid="order-row-#9101"]')
    await staffPage.waitForSelector('[data-testid="native-actions-readonly-notice"]')

    // Can still read items, tracking, and payment history
    assert.equal(await staffPage.locator('[data-testid="native-order-items"]').count(), 1)
    assert.equal(await staffPage.locator('[data-testid="native-tracking-list"]').count(), 1)
    assert.equal(await staffPage.locator('[data-testid="native-payment-row-pay_9101_paypal"]').count(), 1)

    // ZERO write buttons rendered for non-superadmin
    assert.equal(await staffPage.locator('[data-testid="native-ship-submit-btn"]').count(), 0)
    assert.equal(await staffPage.locator('[data-testid="native-refund-open-btn"]').count(), 0)
    assert.equal(await staffPage.locator('[data-testid="native-cancel-open-btn"]').count(), 0)

    await staffContext.close()
  } catch (err) {
    if (nextStderr) {
      console.error('Next server stderr:', nextStderr)
    }
    throw err
  } finally {
    await browser.close()
    nextProc.kill('SIGTERM')
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
