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
const SCREENSHOT_DIR =
  '/Users/wilson/Library/Application Support/orca/chat-scratch/74d5bf378e7ce305ff78f7f14bff3748'
const ORDERS_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase1-orders.png')
const KANBAN_SCREENSHOT = path.join(SCREENSHOT_DIR, 'item264-phase1-kanban.png')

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

function readRequestBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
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

function createMockMedusaServer() {
  const tokens: Record<string, { role: 'superadmin' | 'staff' | 'pending'; email: string; name: string }> = {
    tok_superadmin: { role: 'superadmin', email: 'wilson@365d4u.com', name: 'Wilson' },
    tok_staff_only: { role: 'staff', email: 'ada@365d4u.com', name: 'Ada' },
    tok_pending: { role: 'pending', email: 'new@365d4u.com', name: 'New Staff' },
  }

  let nextDraftSeq = 22
  let nextCardSeq = 10

  const customOrders = [
    {
      id: 'co_01',
      order_no: 'CO-20261216-018',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: 'JIGG Brush Name Pendant',
      status: 'active',
      current_stage: 2,
      stage_started: true,
      product_id: 'prod_pendant_1',
      variant_id: 'var_1',
      sku: 'D4U-CUSTOM-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 128000,
      shipping_fee_cents: 0,
      paid_total_cents: 38000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard_4stage',
      spec_json: {
        metal_type: '14K 白金',
        main_stone: '莫桑全钻',
        ring_size_or_dimension: '2.5 inch',
        engraving_text: 'JIGG',
        craftsmanship_notes: '双层立体拉丝质感，需3D确认后再出蜡模',
      },
      staff_id: 'staff_Ada',
      version: 3,
      promoted_at: '2026-12-15T10:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-16T08:30:00.000Z',
      updated_at: '2026-12-16T09:00:00.000Z',
    },
    {
      id: 'co_02',
      order_no: 'CO-20261215-042',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_devon',
      customer_email: 'devon.k@icloud.com',
      title: '2mm Custom Name Tennis Chain',
      status: 'active',
      current_stage: 3,
      stage_started: true,
      product_id: 'prod_chain_1',
      variant_id: 'var_2',
      sku: 'D4U-CUSTOM-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 98000,
      shipping_fee_cents: 0,
      paid_total_cents: 64000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard_4stage',
      spec_json: {
        metal_type: 'S925',
        main_stone: 'VVS Moissanite',
        ring_size_or_dimension: '18 inch',
      },
      staff_id: 'staff_Tina',
      version: 4,
      promoted_at: '2026-12-14T11:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-15T14:20:00.000Z',
      updated_at: '2026-12-16T07:10:00.000Z',
    },
    {
      id: 'co_03',
      order_no: 'CO-20261214-009',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_jayden',
      customer_email: 'jayden.m@gmail.com',
      title: '1.4" Single Row Iced Ankh Pendant',
      status: 'active',
      current_stage: 4,
      stage_started: true,
      product_id: 'prod_ankh_1',
      variant_id: 'var_3',
      sku: 'D4U-CUSTOM-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 25000,
      shipping_fee_cents: 0,
      paid_total_cents: 25000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard_4stage',
      spec_json: {
        metal_type: 'S925',
        main_stone: 'Moissanite',
      },
      staff_id: 'staff_Ada',
      version: 5,
      promoted_at: '2026-12-12T10:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-14T09:15:00.000Z',
      updated_at: '2026-12-16T06:00:00.000Z',
    },
    {
      id: 'co_04',
      order_no: 'CO-20261216-021',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_sarah',
      customer_email: 'sarah.l@gmail.com',
      title: 'Baguette Block Cuban Chain',
      status: 'active',
      current_stage: 1,
      stage_started: true,
      product_id: 'prod_cuban_1',
      variant_id: 'var_4',
      sku: 'D4U-CUSTOM-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 165000,
      shipping_fee_cents: 0,
      paid_total_cents: 20000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard_4stage',
      spec_json: {
        metal_type: '14K 黄金',
        main_stone: '梯方莫桑钻',
        ring_size_or_dimension: '20 inch',
      },
      staff_id: 'staff_Mina',
      version: 2,
      promoted_at: '2026-12-16T02:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-16T02:10:00.000Z',
      updated_at: '2026-12-16T05:00:00.000Z',
    },
  ]

  const standardOrders = [
    {
      order_id: 'ord_8841',
      order_no: 'ORD-8841',
      order_kind: 'standard',
      source: 'storefront',
      order_status: 'active',
      payment_status: 'settled',
      refund_status: 'none',
      fulfillment_status: 'ready_to_ship',
      risk_status: 'clear',
      currency_code: 'usd',
      minor_digits: 2,
      amounts: {
        total_minor: 18900,
        captured_minor: 18900,
        refunded_minor: 0,
        net_minor: 18900,
        due_minor: 0,
        overpaid_minor: 0,
      },
      custom_stage: null,
      version: 'a'.repeat(64),
      created_at: '2026-12-15T12:00:00.000Z',
      updated_at: '2026-12-15T12:05:00.000Z',
      customer_email: 'elena.r@outlook.com',
      title: '1.5" Fully Iced 360 Cross Pendant',
      subtitle: 'Ready To Ship × 1',
      staff_name: '官网自助',
    },
  ]

  const artifactsByOrder: Record<string, Array<Record<string, unknown>>> = {
    co_01: [
      {
        id: 'art_01',
        custom_order_id: 'co_01',
        stage: 1,
        kind: 'concept_sketch',
        url: 'https://img.365d4u.com/mock/sketch-01.png',
        title: '平面手绘草图 v1',
        media_urls: ['https://img.365d4u.com/mock/sketch-01.png'],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: '2026-12-15T15:00:00.000Z',
        review_status: 'approved',
        notes: '客户已确认字体风格',
        created_at: '2026-12-15T12:00:00.000Z',
      },
      {
        id: 'art_02',
        custom_order_id: 'co_01',
        stage: 2,
        kind: 'cad_3d_render',
        url: 'https://img.365d4u.com/mock/cad-02.png',
        title: '3D 建模渲染稿 v1',
        media_urls: ['https://img.365d4u.com/mock/cad-02.png'],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: null,
        review_status: 'pending_review',
        notes: '等待客户确认厚度',
        created_at: '2026-12-16T08:40:00.000Z',
      },
    ],
  }

  const paymentCards = [
    {
      id: 'pc_01',
      card_no: 'PC-20261216-001',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      status: 'open',
      effective_status: 'open',
      currency_code: 'usd',
      total_amount_cents: 30000,
      settled_total_cents: null,
      ocean_over_limit: false,
      allow_item_deselect: true,
      items: [
        {
          custom_order_id: 'co_01',
          custom_order_no: 'CO-20261216-018',
          amount_cents: 30000,
          suggested_amount_cents: 30000,
          allow_amount_edit: false,
          allow_customer_deselect: true,
        },
      ],
      expires_at: '2026-12-20T08:00:00.000Z',
      paid_at: null,
      created_at: '2026-12-16T08:00:00.000Z',
      access_token: 'tok_card_001',
      share_path: '/pay/tok_card_001',
      payment_url: 'http://localhost:3001/pay/tok_card_001',
    },
  ]

  const refunds = [
    {
      id: 'ref_01',
      refund_no: 'RF-20261215-001',
      custom_order_id: 'co_02',
      tranche_id: 'tr_02',
      payment_intent_id: null,
      amount_cents: 5000,
      currency_code: 'usd',
      provider: 'paypal_ppcp',
      provider_family: 'paypal',
      provider_refund_id: 'PP-REF-8812',
      status: 'succeeded',
      reason: '客户减配链长退差价',
      actor_staff_id: 'staff_Wilson',
      failure_reason: null,
      completed_at: '2026-12-15T16:00:00.000Z',
      created_at: '2026-12-15T15:55:00.000Z',
      can_admin_close: false,
      closed_by: null,
      closed_at: null,
      closure_reason: null,
    },
  ]

  const outboxEvents: Array<{
    id: string
    delivery_channel: string
    event_key: string
    aggregate_type: string
    aggregate_id: string
    event_type: string
    schema_version: string
    status: string
    attempts: number
    max_attempts: number
    next_retry_at: string
    last_error: string | null
    delivered_at: string | null
    locked_at: string | null
    created_at: string
  }> = [
    {
      id: 'ob_01',
      delivery_channel: 'webhook',
      event_key: 'evt_custom_paid_001',
      aggregate_type: 'custom_order',
      aggregate_id: 'co_01',
      event_type: 'custom_order.payment_recorded',
      schema_version: '1.0',
      status: 'dead_letter',
      attempts: 5,
      max_attempts: 5,
      next_retry_at: '2026-12-16T09:00:00.000Z',
      last_error: 'CRM webhook timeout 504',
      delivered_at: null,
      locked_at: null,
      created_at: '2026-12-16T07:00:00.000Z',
    },
  ]

  const anomalies = [
    {
      kind: 'capture',
      gateway_family: 'paypal',
      psp_transaction_id: 'CAP-99812731',
      target_type: 'payment_card',
      target_ref: 'PC-20261215-099',
      session_id: 'sess_99',
      amount_minor: 15000,
      currency_code: 'usd',
      status: 'unallocated_extra_capture',
      note: 'Duplicate capture detected after card settlement',
      psp_refund_id: null,
      updated_at: '2026-12-16T06:30:00.000Z',
    },
  ]

  function buildProgress(o: (typeof customOrders)[number]) {
    const total = o.product_total_cents + o.shipping_fee_cents
    const paid = o.paid_total_cents
    const ratios = [10, 30, 50, 100]
    const labels = ['平面概念', '3D 设计', '工厂生产', '正式发货']
    const stages = [1, 2, 3, 4].map((no, idx) => {
      const threshold = Math.round((total * ratios[idx]) / 100)
      const shortfall = Math.max(0, threshold - paid)
      const unlocked = o.stage_started && o.current_stage >= no
      return {
        stage_no: no,
        stage_code: `stage_${no}`,
        label: labels[idx],
        unlock_threshold_cents: threshold,
        is_already_unlocked: unlocked,
        is_threshold_met: shortfall === 0,
        is_underfunded_after_repricing: false,
        shortfall_cents: shortfall,
        previous_stage_artifact_approved: true,
        has_supervisor_override: false,
        can_auto_unlock: no === o.current_stage + 1 && shortfall === 0,
        blocking_reasons: shortfall > 0 ? ['INSUFFICIENT_PAYMENT'] : [],
        shortfall_message: shortfall > 0 ? `仍需补款 $${(shortfall / 100).toFixed(2)}` : null,
      }
    })
    const nextStage = o.current_stage < 4 ? o.current_stage + 1 : null
    return {
      custom_order_id: o.id,
      total_paid_cents: paid,
      grand_total_cents: total,
      remaining_balance_cents: Math.max(0, total - paid),
      overpaid_cents: 0,
      paid_ratio_bps: total > 0 ? Math.round((paid / total) * 10000) : 0,
      paid_percentage: total > 0 ? Math.round((paid / total) * 100) : 0,
      is_fully_paid: paid >= total,
      is_promoted_from_draft: o.status !== 'draft',
      current_unlocked_stage: o.current_stage,
      next_stage_no: nextStage,
      next_stage_shortfall_cents: nextStage ? stages[nextStage - 1].shortfall_cents : 0,
      can_auto_unlock_next_stage: nextStage ? stages[nextStage - 1].can_auto_unlock : false,
      highest_threshold_met_stage_no: o.current_stage,
      can_ship: o.current_stage === 4 && paid >= total,
      ship_blocked_reason: null,
      stages,
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()
    const auth = req.headers.authorization || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const actor = tokens[token] || null

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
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
      const body = await readRequestBody(req)
      if (body.email === 'wilson@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_superadmin' })
      }
      if (body.email === 'ada@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_staff_only' })
      }
      if (body.email === 'new@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_pending' })
      }
      return sendJson(401, { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' })
    }

    if (pathname === '/auth/session' && method === 'DELETE') {
      return sendJson(200, { ok: true })
    }

    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      if (actor.role === 'pending') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Pending staff grant' })
      }
      if (actor.role === 'staff') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['orders', 'custom-orders'],
            create_invoices: false,
            manage_payment_limit: false,
            custom_order_role: 'staff',
          },
          auth_provider: 'emailpass',
          iam_profile: {
            subject: 'sub_ada',
            display_name: 'Ada',
            email: 'ada@365d4u.com',
            avatar_url: null,
          },
          pages: [],
        })
      }
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: ['orders', 'custom-orders', 'products', 'customers', 'reviews', 'tracking', 'store-settings'],
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        auth_provider: 'feishu',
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
        user: { id: 'usr_1', email: actor.email, first_name: actor.name, last_name: '' },
      })
    }

    if (pathname === '/admin/custom-orders/context' && method === 'GET') {
      return sendJson(200, {
        actor: {
          staff_id: 'staff_Wilson',
          role: actor.role === 'superadmin' ? 'admin' : 'staff',
          is_superadmin: actor.role === 'superadmin',
          can_override_stage_1_to_3: actor.role === 'superadmin',
          can_override_stage_4: actor.role === 'superadmin',
          can_exempt_ocean: actor.role === 'superadmin',
          can_finance: actor.role === 'superadmin',
          can_admin: actor.role === 'superadmin',
        },
        ocean_policy: { enabled: true, limit_cents: 100000, currency_code: 'usd' },
        policies: [],
        default_sku: 'D4U-CUSTOM-GENERIC',
        storefront_origin: 'http://localhost:3001',
      })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      const email = url.searchParams.get('customer_email')?.toLowerCase()
      const list = email
        ? customOrders.filter(o => o.customer_email.toLowerCase() === email)
        : customOrders
      return sendJson(200, { orders: list, count: list.length, limit: 100, offset: 0 })
    }

    if (pathname === '/admin/custom-orders' && method === 'POST') {
      const body = await readRequestBody(req)
      const id = `co_new_${nextDraftSeq}`
      const orderNo = `CO-20261216-0${nextDraftSeq++}`
      const created = {
        id,
        order_no: orderNo,
        bundle_group_no: null,
        medusa_order_id: null,
        customer_id: String(body.customer_id || 'cus_marcus'),
        customer_email: String(body.customer_email || ''),
        title: String(body.title || 'Custom Piece'),
        status: 'draft',
        current_stage: 1,
        stage_started: false,
        product_id: 'prod_generic',
        variant_id: 'var_generic',
        sku: String(body.sku || 'D4U-CUSTOM-GENERIC'),
        product_classification: 'physical_custom',
        requires_shipping: true,
        is_billable_digital_good: false,
        currency_code: 'usd',
        product_total_cents: Number(body.estimated_product_total_cents || 120000),
        shipping_fee_cents: Number(body.shipping_fee_cents || 0),
        paid_total_cents: 0,
        refunded_total_cents: 0,
        threshold_policy_code: 'standard_4stage',
        spec_json: (body.specs as Record<string, unknown>) || {},
        staff_id: 'staff_Wilson',
        version: 1,
        promoted_at: null,
        cancelled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        intended_deposit_cents: Number(body.intended_deposit_cents || 20000),
      }
      customOrders.unshift(created as unknown as (typeof customOrders)[number])
      return sendJson(201, created)
    }

    if (pathname.startsWith('/admin/custom-orders/product-specs/') && method === 'GET') {
      const productId = pathname.split('/').pop() || ''
      return sendJson(200, {
        product_id: productId,
        spec: {
          pricing_mode: 'custom_quote',
          currency_code: 'usd',
          deposit_cents: 35000,
          estimated_total_min_cents: 120000,
          estimated_total_max_cents: 160000,
          estimated_price_note: 'Final weight confirmed in 3D CAD',
        },
        resolved_pricing: {
          pricing_mode: 'custom_quote',
          currency_code: 'usd',
          deposit_cents: 35000,
          estimated_total_min_cents: 120000,
          estimated_total_max_cents: 160000,
          estimated_price_note: 'Final weight confirmed in 3D CAD',
        },
        source: 'spec',
      })
    }

    if (pathname === '/admin/custom-orders/refunds' && method === 'GET') {
      return sendJson(200, { refunds, count: refunds.length, limit: 50, offset: 0 })
    }

    if (pathname === '/admin/custom-orders/outbox' && method === 'GET') {
      return sendJson(200, { events: outboxEvents, count: outboxEvents.length, limit: 50, offset: 0 })
    }

    const replayMatch = /^\/admin\/custom-orders\/outbox\/([^/]+)\/replay$/.exec(pathname)
    if (replayMatch && method === 'POST') {
      const ev = outboxEvents.find(e => e.id === replayMatch[1])
      if (ev) {
        ev.status = 'pending'
        ev.last_error = null
      }
      return sendJson(200, {
        id: replayMatch[1],
        status: 'pending',
        next_retry_at: new Date().toISOString(),
      })
    }

    const customDetailMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customDetailMatch && method === 'GET') {
      const found = customOrders.find(o => o.id === customDetailMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      return sendJson(200, {
        order: found,
        progress: buildProgress(found),
        artifacts: artifactsByOrder[found.id] || [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [
          {
            id: 'tr_01',
            custom_order_id: found.id,
            payment_card_id: 'pc_01',
            amount_cents: found.paid_total_cents,
            currency_code: 'usd',
            provider: 'paypal_ppcp',
            payment_method: 'paypal',
            provider_payment_id: 'PP-CAP-1001',
            status: 'captured',
            paid_at: found.created_at,
            created_at: found.created_at,
          },
        ],
      })
    }

    if (customDetailMatch && method === 'PATCH') {
      const found = customOrders.find(o => o.id === customDetailMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readRequestBody(req)
      found.spec_json = { ...(found.spec_json || {}), ...((body.specs as Record<string, unknown>) || {}) } as typeof found.spec_json
      found.version += 1
      return sendJson(200, found)
    }

    const advanceMatch = /^\/admin\/custom-orders\/([^/]+)\/advance-stage$/.exec(pathname)
    if (advanceMatch && method === 'POST') {
      const found = customOrders.find(o => o.id === advanceMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readRequestBody(req)
      found.current_stage = Number(body.target_stage_no || found.current_stage + 1)
      found.version += 1
      return sendJson(200, { order: found })
    }

    const orderRefundMatch = /^\/admin\/custom-orders\/([^/]+)\/refunds$/.exec(pathname)
    if (orderRefundMatch && method === 'POST') {
      const body = await readRequestBody(req)
      const created = {
        id: `ref_new_${refunds.length + 1}`,
        refund_no: `RF-20261216-00${refunds.length + 1}`,
        custom_order_id: orderRefundMatch[1],
        tranche_id: String(body.tranche_id || 'tr_01'),
        payment_intent_id: null,
        amount_cents: Number(body.amount_cents || 5000),
        currency_code: 'usd',
        provider: 'paypal_ppcp',
        provider_family: 'paypal',
        provider_refund_id: 'PP-REF-NEW',
        status: 'succeeded',
        reason: String(body.reason || 'Manual refund'),
        actor_staff_id: 'staff_Wilson',
        failure_reason: null,
        completed_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        can_admin_close: false,
        closed_by: null,
        closed_at: null,
        closure_reason: null,
      }
      refunds.unshift(created)
      return sendJson(201, created)
    }

    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const q = url.searchParams.get('q')?.toLowerCase() || ''
      const kind = url.searchParams.get('order_kind')
      let list = [...standardOrders]
      if (!kind || kind === 'custom') {
        const customAsOc = customOrders.map(c => ({
          order_id: c.id,
          order_no: c.order_no,
          order_kind: 'custom',
          source: 'admin_workbench',
          order_status: c.status,
          payment_status: c.paid_total_cents >= c.product_total_cents ? 'settled' : 'partial',
          refund_status: 'none',
          fulfillment_status: 'design',
          risk_status: 'clear',
          currency_code: 'usd',
          minor_digits: 2,
          amounts: {
            total_minor: c.product_total_cents,
            captured_minor: c.paid_total_cents,
            refunded_minor: 0,
            net_minor: c.paid_total_cents,
            due_minor: Math.max(0, c.product_total_cents - c.paid_total_cents),
            overpaid_minor: 0,
          },
          custom_stage: c.current_stage,
          version: 'b'.repeat(64),
          created_at: c.created_at,
          updated_at: c.updated_at,
          customer_email: c.customer_email,
          title: c.title,
          subtitle: c.sku,
          staff_name: c.staff_id,
        }))
        list = kind === 'custom' ? (customAsOc as unknown as typeof standardOrders) : [...list, ...(customAsOc as unknown as typeof standardOrders)]
      }
      if (q) {
        list = list.filter(
          o =>
            o.order_no.toLowerCase().includes(q) ||
            (o.customer_email || '').toLowerCase().includes(q)
        )
      }
      return sendJson(200, { orders: list, count: list.length, limit: 100, offset: 0 })
    }

    const ocDetailMatch = /^\/admin\/order-center\/orders\/([^/]+)$/.exec(pathname)
    if (ocDetailMatch && method === 'GET') {
      const found = standardOrders.find(o => o.order_id === ocDetailMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, {
        ...found,
        custom: null,
        aliases: [],
        review_reasons: [],
        allowed_actions: ['ship'],
        blocked_actions: {},
        items: [{ id: 'li_1', title: found.title, quantity: 1, unit_price: 189, variant_sku: 'CROSS-360-S925' }],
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
      })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      const statusFilter = url.searchParams.get('status')
      const list = statusFilter
        ? paymentCards.filter(c => c.effective_status === statusFilter)
        : paymentCards
      return sendJson(200, { payment_cards: list, count: list.length, limit: 50, offset: 0 })
    }

    if (pathname === '/admin/payment-cards' && method === 'POST') {
      const body = await readRequestBody(req)
      const items = (body.items as Array<Record<string, unknown>>) || []
      const totalCents = items.reduce((s, i) => s + Number(i.suggested_amount_cents || 0), 0)
      const cardNo = `PC-20261216-0${nextCardSeq++}`
      const tokenStr = `tok_live_${nextCardSeq}`
      const created = {
        id: `pc_new_${nextCardSeq}`,
        card_no: cardNo,
        customer_id: String(body.customer_id || 'cus_marcus'),
        customer_email: String(body.customer_email || ''),
        status: 'open',
        effective_status: 'open',
        currency_code: 'usd',
        total_amount_cents: totalCents,
        settled_total_cents: null,
        ocean_over_limit: totalCents > 100000,
        allow_item_deselect: true,
        items: items.map(i => ({
          custom_order_id: String(i.custom_order_id),
          custom_order_no: String(i.label || i.custom_order_id).split(' ')[0],
          amount_cents: Number(i.suggested_amount_cents || 0),
          suggested_amount_cents: Number(i.suggested_amount_cents || 0),
          allow_amount_edit: false as const,
          allow_customer_deselect: true,
        })),
        expires_at: String(body.expires_at || '2026-12-20T00:00:00.000Z'),
        paid_at: null,
        created_at: new Date().toISOString(),
        access_token: tokenStr,
        share_path: `/pay/${tokenStr}`,
        payment_url: `http://localhost:3001/pay/${tokenStr}`,
      }
      paymentCards.unshift(created)
      return sendJson(201, created)
    }

    const cancelCardMatch = /^\/admin\/payment-cards\/([^/]+)\/cancel$/.exec(pathname)
    if (cancelCardMatch && method === 'POST') {
      const card = paymentCards.find(c => c.id === cancelCardMatch[1])
      if (card) {
        card.status = 'cancelled'
        card.effective_status = 'cancelled'
      }
      return sendJson(200, card || { id: cancelCardMatch[1], status: 'cancelled' })
    }

    if (pathname === '/admin/customers' && method === 'GET') {
      return sendJson(200, {
        customers: [
          {
            id: 'cus_marcus',
            email: 'marcus.j@gmail.com',
            first_name: 'Marcus',
            last_name: 'Jordan',
          },
          {
            id: 'cus_devon',
            email: 'devon.k@icloud.com',
            first_name: 'Devon',
            last_name: 'King',
          },
        ],
        count: 2,
      })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, {
        products: [
          { id: 'prod_custom_pendant', title: 'Custom 3D Iced Logo Pendant (Item 233)', status: 'published' },
          { id: 'prod_custom_cuban', title: 'Custom Baguette Cuban Link Chain', status: 'published' },
        ],
        count: 2,
      })
    }

    if (pathname === '/admin/legacy-orders' && method === 'GET') {
      return sendJson(200, {
        orders: [
          {
            id: 55102,
            number: '55102',
            status: 'completed',
            date_created: '2025-11-20T10:15:00.000Z',
            total: '420.00',
            currency: 'USD',
            billing: { email: 'legacy.vip@gmail.com', first_name: 'Chris', last_name: 'L' },
            line_items: [{ name: 'Vintage 14K Cuban Ring', quantity: 1, total: '420.00' }],
          },
        ],
        count: 1,
        limit: 20,
        offset: 0,
      })
    }

    if (pathname === '/admin/invoices' && method === 'GET') {
      return sendJson(200, {
        invoices: [
          {
            id: 'ord_inv_9001',
            display_id: 9001,
            created_at: '2025-12-01T08:00:00.000Z',
            amount: 850,
            currency_code: 'usd',
            status: 'paid',
            email: 'old.invoice@gmail.com',
            customer_note: 'Legacy custom deposit invoice',
            items: [{ title: 'Legacy Custom Grillz Deposit', quantity: 1, unit_price: 850 }],
          },
        ],
        count: 1,
        limit: 20,
        offset: 0,
      })
    }

    if (pathname === '/admin/payment-reconciliation/anomalies' && method === 'GET') {
      if (actor.role !== 'superadmin') {
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      return sendJson(200, { anomalies, limit: 50, offset: 0 })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock path ${method} ${pathname}` })
  })

  return server
}

test('Admin Console Phase 1 full E2E suite (auth, A1 shell, orders, kanban, payment cards, legacy, finance, i18n, visual gates)', async () => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const mockServer = createMockMedusaServer()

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
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://localhost:9000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://localhost:3001',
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

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const assertNoOverflowOrBlur = async (label: string) => {
      const check = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1
        let blurCount = 0
        for (const el of document.querySelectorAll('*')) {
          const style = getComputedStyle(el)
          const bf = style.backdropFilter || (style as unknown as Record<string, string>).webkitBackdropFilter
          if (bf && bf !== 'none') blurCount++
        }
        return { overflow, scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, blurCount }
      })
      assert.equal(check.blurCount, 0, `[${label}] Found forbidden backdrop-filter on DOM`)
      assert.equal(
        check.overflow,
        false,
        `[${label}] Horizontal overflow detected: scrollWidth=${check.scrollWidth}, innerWidth=${check.innerWidth}`
      )
    }

    // 1. Unauthenticated redirect guard -> /login
    await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
    assert.ok(page.url().includes('/login'), 'Expected unauthenticated user to be redirected to /login')

    // 2. Test Admin Access Pending (403) notice on login
    await page.fill('#login-email', 'new@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForSelector('[data-testid="login-access-pending"]')

    // 3. Real Superadmin login -> honors returnTo=/orders, then verify Dashboard (/)
    await page.fill('#login-email', 'wilson@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForSelector('[data-testid="orders-table"]')
    assert.ok(page.url().includes('/orders'), `Expected returnTo /orders after login, got ${page.url()}`)

    // Navigate to Dashboard (/) and verify KPI cards
    await page.click('[data-testid="nav-dashboard"]')
    await page.waitForSelector('[data-testid="kpi-custom-orders"]')
    await assertNoOverflowOrBlur('Dashboard 1440x900')

    // Verify BFF rejects unallowlisted / traversal paths even when logged in
    const traversalStatus = await page.evaluate(async () => {
      const res = await fetch('/api/admin/unknown-prefix/test')
      return res.status
    })
    assert.equal(traversalStatus, 403)

    // 4. Sidebar collapse (244px -> 56px) and expand back
    const widthExpanded = await page.locator('[data-testid="admin-sidebar"]').evaluate(el => el.getBoundingClientRect().width)
    assert.ok(Math.abs(widthExpanded - 244) < 3, `Expected 244px sidebar, got ${widthExpanded}`)
    await page.click('[data-testid="sidebar-trigger"]')
    await page.waitForTimeout(260)
    const widthCollapsed = await page.locator('[data-testid="admin-sidebar"]').evaluate(el => el.getBoundingClientRect().width)
    assert.ok(Math.abs(widthCollapsed - 56) < 3, `Expected 56px collapsed sidebar, got ${widthCollapsed}`)
    await page.click('[data-testid="sidebar-trigger"]')
    await page.waitForTimeout(260)

    // 5. Global ⌘K CommandDialog search & navigation
    await page.click('[data-testid="global-search-trigger"]')
    await page.waitForSelector('[data-testid="command-search-input"]')
    await page.fill('[data-testid="command-search-input"]', 'CO-20261216-018')
    await page.waitForTimeout(350)
    await page.keyboard.press('Escape')

    // 6. All Orders (/orders) + open right Sheet -> capture 2x DPR screenshot #1
    await page.click('[data-testid="nav-orders-all"]')
    await page.waitForSelector('[data-testid="orders-table"]')
    await assertNoOverflowOrBlur('All Orders 1440x900')

    // Click first custom order row to open right shadcn Sheet detail
    await page.click('[data-testid="order-row-CO-20261216-018"]')
    await page.waitForSelector('[data-testid="order-detail-sheet"]')
    await page.waitForTimeout(350)
    await assertNoOverflowOrBlur('All Orders + Sheet 1440x900')
    await page.screenshot({ path: ORDERS_SCREENSHOT, fullPage: false })
    await page.keyboard.press('Escape')

    // Verify 1280x800 zero horizontal overflow on All Orders
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForTimeout(150)
    await assertNoOverflowOrBlur('All Orders 1280x800')
    await page.setViewportSize({ width: 1440, height: 900 })

    // 7. Custom Fulfillment Kanban (/orders/custom) -> capture 2x DPR screenshot #2 -> Table toggle -> Advance stage with override
    await page.click('[data-testid="nav-orders-custom"]')
    await page.waitForSelector('[data-testid="custom-kanban-board"]')
    await page.waitForTimeout(300)
    await assertNoOverflowOrBlur('Custom Kanban 1440x900')
    await page.screenshot({ path: KANBAN_SCREENSHOT, fullPage: false })

    // Toggle to table view and back
    await page.click('[data-testid="toggle-view-table"]')
    await page.waitForSelector('[data-testid="custom-table-view"]')
    await page.click('[data-testid="toggle-view-kanban"]')
    await page.waitForSelector('[data-testid="custom-kanban-board"]')

    // Open fulfillment sheet for CO-20261216-018 and advance stage with supervisor override
    await page.click('[data-testid="kanban-card-CO-20261216-018"]')
    await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
    await page.click('[data-testid="stage-override-checkbox"]')
    await page.fill('[data-testid="stage-override-reason"]', 'VIP 客户已飞书审批特批进入排产')
    await page.click('[data-testid="advance-stage-submit"]')
    await page.waitForTimeout(300)
    await page.keyboard.press('Escape')

    // 8. Payment Cards & Drafts (/orders/payment-cards): lookup customer -> create draft with Item 233 auto-fill -> Ocean >$1000 alert -> generate card
    await page.click('[data-testid="nav-orders-payment-cards"]')
    await page.waitForSelector('[data-testid="card-customer-search-input"]')
    await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
    await page.click('[data-testid="card-customer-search-btn"]')
    await page.waitForSelector('[data-testid="customer-option-marcus.j@gmail.com"]')
    await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
    await page.waitForSelector('[data-testid="selected-customer-banner"]')

    // Create lightweight custom draft inline
    await page.fill('[data-testid="draft-title-input"]', 'Custom 18K Diamond Grillz Set')
    await page.fill('[data-testid="draft-deposit-input"]', '1150.00')
    await page.fill('[data-testid="draft-total-input"]', '2500.00')
    await page.click('[data-testid="draft-create-submit"]')
    await page.waitForSelector('[data-testid="ocean-limit-alert"]')

    // Issue payment card
    await page.click('[data-testid="issue-payment-card-btn"]')
    await page.waitForSelector('[data-testid="issued-card-result"]')
    const cardUrl = await page.inputValue('[data-testid="issued-card-url-input"]')
    assert.match(cardUrl, /\/pay\/tok_live_/, `Expected /pay/<token> link, got ${cardUrl}`)
    await assertNoOverflowOrBlur('Payment Cards 1440x900')

    // 9. Legacy Archive Read-Only (/orders/legacy)
    await page.click('[data-testid="nav-orders-legacy"]')
    await page.waitForSelector('[data-testid="legacy-readonly-banner"]')
    await page.waitForSelector('[data-testid="legacy-wp-table"]')
    await page.click('[data-testid="tab-legacy-invoices"]')
    await page.waitForSelector('[data-testid="legacy-invoices-table"]')
    // Verify strictly no "Create Invoice" button exists
    const createBtnCount = await page.getByRole('button', { name: /新建账单|Create Invoice/i }).count()
    assert.equal(createBtnCount, 0, 'Legacy archive must never show a Create Invoice button')

    // 10. Finance Reconciliation (/finance/reconciliation): Anomalies, Refunds + Dialog, Outbox + Replay
    await page.click('[data-testid="nav-finance-reconciliation"]')
    await page.waitForSelector('[data-testid="finance-anomalies-table"]')
    await page.click('[data-testid="tab-finance-refunds"]')
    await page.waitForSelector('[data-testid="finance-refunds-table"]')
    await page.click('[data-testid="open-refund-dialog-btn"]')
    await page.fill('[data-testid="refund-order-id-input"]', 'co_01')
    await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_01')
    await page.fill('[data-testid="refund-amount-input"]', '50.00')
    await page.fill('[data-testid="refund-reason-input"]', 'Test partial refund')
    await page.click('[data-testid="refund-submit-btn"]')
    await page.waitForTimeout(300)

    await page.click('[data-testid="tab-finance-outbox"]')
    await page.waitForSelector('[data-testid="finance-outbox-table"]')
    await page.click('[data-testid="replay-outbox-ob_01"]')
    await page.waitForTimeout(250)
    await assertNoOverflowOrBlur('Finance 1440x900')

    // 11. Bilingual zh-CN <-> EN toggle & persistence across reload
    await page.click('[data-testid="sidebar-locale-toggle"]')
    await page.waitForTimeout(150)
    const h1En = await page.locator('h1').textContent()
    assert.match(h1En || '', /Payment Reconciliation/i, `Expected English heading, got "${h1En}"`)
    await page.reload({ waitUntil: 'networkidle' })
    const h1EnReload = await page.locator('h1').textContent()
    assert.match(h1EnReload || '', /Payment Reconciliation/i, 'Expected EN locale to persist after reload')
    await page.click('[data-testid="sidebar-locale-toggle"]')

    // 12. Role guard check: Basic staff cannot see Finance nav section and sees access denied on /finance/reconciliation
    const staffCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const staffPage = await staffCtx.newPage()
    await staffPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await staffPage.fill('#login-email', 'ada@365d4u.com')
    await staffPage.fill('#login-password', 'secret123')
    await staffPage.click('[data-testid="login-submit"]')
    await staffPage.waitForSelector('[data-testid="kpi-custom-orders"]')
    assert.equal(await staffPage.locator('[data-testid="nav-section-finance"]').count(), 0)
    assert.equal(await staffPage.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
    await staffPage.goto(`${baseUrl}/finance/reconciliation`, { waitUntil: 'networkidle' })
    await staffPage.waitForSelector('[data-testid="finance-access-denied"]')
    await staffCtx.close()

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`)
    const unexpectedConsoleErrors = consoleErrors.filter(
      msg => !msg.includes('status of 403') // expected from the 403 pending-access login & 403 BFF guard test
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
