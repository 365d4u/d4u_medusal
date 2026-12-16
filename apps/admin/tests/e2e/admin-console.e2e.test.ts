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

// Configurable screenshot dir (defaults to OS temp dir, never hardcoded to a personal path)
const SCREENSHOT_DIR =
  process.env.ADMIN_SCREENSHOT_DIR || path.join(os.tmpdir(), 'item264-admin-e2e-shots')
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

/**
 * Authoritative Policy B calculation matching `apps/backend/src/shared/customization-core/threshold-policy.ts`:
 * S1 = min(P, $100), S2 = min(P, $100 + round(20% * P)), S3 = min(P, $100 + round(50% * P)), S4 = P + shipping.
 */
function computePolicyBThresholds(productCents: number, shippingCents: number): [number, number, number, number] {
  const s1 = Math.min(productCents, 10_000)
  const s2 = Math.min(productCents, 10_000 + Math.round(productCents * 0.2))
  const s3 = Math.min(productCents, 10_000 + Math.round(productCents * 0.5))
  const s4 = productCents + shippingCents
  return [s1, s2, s3, s4]
}

function createRealContractMockMedusa() {
  const tokens: Record<
    string,
    { role: 'superadmin' | 'finance' | 'staff' | 'pending' | 'null_grant'; email: string; name: string }
  > = {
    tok_superadmin: { role: 'superadmin', email: 'wilson@365d4u.com', name: 'Wilson' },
    tok_finance: { role: 'finance', email: 'fin@365d4u.com', name: 'Fin' },
    tok_staff_only: { role: 'staff', email: 'ada@365d4u.com', name: 'Ada' },
    tok_pending: { role: 'pending', email: 'new@365d4u.com', name: 'New Staff' },
    tok_null_grant: { role: 'null_grant', email: 'unassigned@365d4u.com', name: 'Unassigned' },
  }

  // Test instrumentation hooks
  const state = {
    failAnomaliesWith503: false,
    failNextRefundWith503: false,
    delayOrderId: null as string | null,
    releaseDelayedOrder: null as (() => void) | null,
    capturedQuotePosts: [] as Array<{ path: string; body: Record<string, unknown> }>,
    capturedSpecPatches: [] as Array<{ path: string; body: Record<string, unknown> }>,
    capturedRefundKeys: [] as string[],
    capturedCardPosts: [] as Array<Record<string, unknown>>,
  }

  let nextDraftSeq = 30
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
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 128000, // Policy B: 100 / 356 / 740 / 1280
      shipping_fee_cents: 0,
      paid_total_cents: 38000, // Net 380 => S2 ($356) MET (shortfall 0!), S3 ($740) short $360!
      refunded_total_cents: 0,
      threshold_policy_code: 'policy_b',
      spec_json: {
        metal_type: '14K 白金',
        main_stone: '莫桑全钻',
        ring_size_or_dimension: '2.5 inch',
        engraving_text: 'JIGG',
        craftsmanship_notes: '双层立体拉丝质感',
        note: '客户要求 3D 确认后再出蜡模',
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
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 100000, // Policy B: 100 / 300 / 600 / 1100 (w/ shipping 100)
      shipping_fee_cents: 10000,
      paid_total_cents: 110000,
      refunded_total_cents: 20000, // Net = 900 -> remaining 200!
      threshold_policy_code: 'policy_b',
      spec_json: {
        metal_type: 'S925',
        main_stone: 'VVS Moissanite',
        ring_size_or_dimension: '18 inch',
        engraving_text: 'DEVON',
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
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 25000,
      shipping_fee_cents: 0,
      paid_total_cents: 25000,
      refunded_total_cents: 0,
      threshold_policy_code: 'policy_b',
      spec_json: { metal_type: 'S925', main_stone: 'Moissanite' },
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
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 165000,
      shipping_fee_cents: 0,
      paid_total_cents: 20000,
      refunded_total_cents: 0,
      threshold_policy_code: 'policy_b',
      spec_json: { metal_type: '14K 黄金', main_stone: '梯方莫桑钻', ring_size_or_dimension: '20 inch' },
      staff_id: 'staff_Mina',
      version: 2,
      promoted_at: '2026-12-16T02:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-16T02:10:00.000Z',
      updated_at: '2026-12-16T05:00:00.000Z',
    },
    {
      id: 'co_draft_05',
      order_no: 'CO-20261216-025',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: 'Custom Moissanite Watch Bezel (Draft)',
      status: 'draft',
      current_stage: 1,
      stage_started: false,
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 90000,
      shipping_fee_cents: 0,
      paid_total_cents: 0,
      refunded_total_cents: 0,
      threshold_policy_code: 'policy_b',
      spec_json: { metal_type: '14K 黄金' },
      staff_id: 'staff_Wilson',
      version: 1,
      promoted_at: null,
      cancelled_at: null,
      created_at: '2026-12-16T01:00:00.000Z',
      updated_at: '2026-12-16T01:00:00.000Z',
    },
  ]

  // Exact real OrderCenter projections (NO customer_email/title/items on order-center rows!)
  const orderCenterStandardRows = [
    {
      order_id: 'ord_8841',
      order_no: 'ORD-8841',
      order_kind: 'standard',
      source: 'storefront',
      order_status: 'active',
      payment_status: 'settled',
      refund_status: 'none',
      fulfillment_status: 'unfulfilled',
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
      allowed_actions: ['ship'],
      blocked_actions: {},
      version: 'a'.repeat(64),
      created_at: '2026-12-15T12:00:00.000Z',
      updated_at: '2026-12-15T12:05:00.000Z',
    },
    {
      order_id: 'ord_unpriced_9',
      order_no: 'ORD-9009',
      order_kind: 'standard',
      source: 'storefront',
      order_status: 'active',
      payment_status: 'review',
      refund_status: 'none',
      fulfillment_status: 'review',
      risk_status: 'review',
      currency_code: 'usd',
      minor_digits: null,
      amounts: null,
      custom_stage: null,
      allowed_actions: [],
      blocked_actions: {},
      version: 'c'.repeat(64),
      created_at: '2026-12-13T10:00:00.000Z',
      updated_at: '2026-12-13T10:00:00.000Z',
    },
  ]

  // Real Medusa Native Order payload for GET /admin/orders/:id -> { order }
  const nativeMedusaOrders: Record<string, Record<string, unknown>> = {
    ord_8841: {
      id: 'ord_8841',
      display_id: 8841,
      status: 'pending',
      email: 'elena.r@outlook.com',
      currency_code: 'usd',
      total: 189,
      created_at: '2026-12-15T12:00:00.000Z',
      customer: { id: 'cus_elena', email: 'elena.r@outlook.com', first_name: 'Elena', last_name: 'Reyes' },
      items: [
        {
          id: 'li_8841',
          title: '1.5" Fully Iced 360 Cross Pendant',
          quantity: 1,
          unit_price: 189,
          variant_sku: 'CROSS-360-S925',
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
    },
  }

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
        review_note: 'WhatsApp 确认字体风格',
        notes: null,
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
      payment_url: 'http://127.0.0.1:13001/pay/tok_card_001',
    },
    {
      id: 'pc_proc_02',
      card_no: 'PC-20261216-002',
      customer_id: 'cus_devon',
      customer_email: 'devon.k@icloud.com',
      status: 'processing',
      effective_status: 'processing',
      currency_code: 'usd',
      total_amount_cents: 50000,
      settled_total_cents: null,
      ocean_over_limit: false,
      allow_item_deselect: false,
      items: [
        {
          custom_order_id: 'co_02',
          custom_order_no: 'CO-20261215-042',
          amount_cents: 50000,
          suggested_amount_cents: 50000,
          allow_amount_edit: false,
          allow_customer_deselect: false,
        },
      ],
      expires_at: '2026-12-20T08:00:00.000Z',
      paid_at: null,
      created_at: '2026-12-16T07:30:00.000Z',
    },
  ]

  const refunds: Array<{
    id: string
    refund_no: string
    custom_order_id: string | null
    tranche_id: string | null
    payment_intent_id: string | null
    amount_cents: number
    currency_code: string
    provider: string
    provider_family: string
    provider_refund_id: string | null
    status: string
    reason: string
    actor_staff_id: string
    failure_reason: string | null
    completed_at: string | null
    created_at: string
    can_admin_close: boolean
    closed_by: string | null
    closed_at: string | null
    closure_reason: string | null
  }> = [
    {
      id: 'ref_01',
      refund_no: 'RF-20261215-001',
      custom_order_id: 'co_02',
      tranche_id: 'tr_02',
      payment_intent_id: null,
      amount_cents: 20000,
      currency_code: 'usd',
      provider: 'paypal_ppcp',
      provider_family: 'paypal',
      provider_refund_id: 'PP-REF-8812',
      status: 'pending',
      reason: '客户减配链长退差价',
      actor_staff_id: 'staff_Wilson',
      failure_reason: null,
      completed_at: null,
      created_at: '2026-12-15T15:55:00.000Z',
      can_admin_close: true,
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
    {
      id: 'ob_02',
      delivery_channel: 'customer_email',
      event_key: 'evt_suppressed_002',
      aggregate_type: 'custom_order',
      aggregate_id: 'co_02',
      event_type: 'custom_order.stage_advanced',
      schema_version: '1.0',
      status: 'suppressed',
      attempts: 0,
      max_attempts: 5,
      next_retry_at: '2026-12-16T09:00:00.000Z',
      last_error: null,
      delivered_at: null,
      locked_at: null,
      created_at: '2026-12-16T06:00:00.000Z',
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
    {
      kind: 'checkout',
      gateway_family: 'oceanpayment',
      psp_transaction_id: null,
      target_type: 'storefront_checkout',
      target_ref: 'cart_missing_amt',
      session_id: 'sess_100',
      amount_minor: null,
      currency_code: 'usd',
      status: 'manual_resolution_required',
      note: 'Missing captured amount',
      psp_refund_id: null,
      updated_at: '2026-12-16T06:00:00.000Z',
    },
  ]

  function buildAuthoritativeProgress(o: (typeof customOrders)[number]) {
    const thresholds = computePolicyBThresholds(o.product_total_cents, o.shipping_fee_cents)
    const total = o.product_total_cents + o.shipping_fee_cents
    const netPaid = Math.max(0, o.paid_total_cents - o.refunded_total_cents)
    const labels = ['平面概念', '3D 设计', '工厂生产', '正式发货']
    const orderArtifacts = artifactsByOrder[o.id] || []
    const stages = ([1, 2, 3, 4] as const).map((no, idx) => {
      const threshold = thresholds[idx]
      const shortfall = Math.max(0, threshold - netPaid)
      const unlocked = o.stage_started && o.current_stage >= no
      const prevStageArts = no === 1 ? [] : orderArtifacts.filter(a => a.stage === no - 1)
      const prevApproved =
        no === 1 || prevStageArts.length === 0 || prevStageArts.some(a => a.review_status === 'approved')
      const reasons: string[] = []
      if (!unlocked && shortfall > 0) reasons.push('INSUFFICIENT_PAYMENT')
      if (!unlocked && !prevApproved) reasons.push('PREVIOUS_STAGE_ARTIFACT_UNAPPROVED')
      return {
        stage_no: no,
        stage_code: `stage_${no}`,
        label: labels[idx],
        unlock_threshold_cents: threshold,
        is_already_unlocked: unlocked,
        is_threshold_met: shortfall === 0,
        is_underfunded_after_repricing: false,
        shortfall_cents: shortfall,
        previous_stage_artifact_approved: prevApproved,
        has_supervisor_override: false,
        can_auto_unlock: no === o.current_stage + 1 && shortfall === 0 && prevApproved,
        blocking_reasons: reasons,
        shortfall_message: shortfall > 0 ? `仍需补款 $${(shortfall / 100).toFixed(2)}` : null,
      }
    })
    const nextStage = o.stage_started && o.current_stage < 4 ? o.current_stage + 1 : null
    return {
      custom_order_id: o.id,
      policy: {
        policy_id: 'policy_b',
        allow_stage_override_for_stages: [1, 2, 3],
        lock_final_shipment_full_payment: true,
      },
      total_paid_cents: netPaid,
      grand_total_cents: total,
      remaining_balance_cents: Math.max(0, total - netPaid),
      overpaid_cents: 0,
      paid_ratio_bps: total > 0 ? Math.round((netPaid / total) * 10000) : 0,
      paid_percentage: total > 0 ? Math.round((netPaid / total) * 100) : 0,
      is_fully_paid: netPaid >= total,
      is_promoted_from_draft: o.status !== 'draft',
      current_unlocked_stage: o.stage_started ? o.current_stage : 0,
      next_stage_no: nextStage,
      next_stage_shortfall_cents: nextStage ? stages[nextStage - 1].shortfall_cents : 0,
      can_auto_unlock_next_stage: nextStage ? stages[nextStage - 1].can_auto_unlock : false,
      highest_threshold_met_stage_no: o.stage_started ? o.current_stage : 0,
      can_ship: o.status === 'active' && o.stage_started && o.current_stage === 4 && netPaid >= total,
      ship_blocked_reason:
        o.current_stage === 4 && netPaid < total ? 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP' : null,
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
      if (body.email === 'disabled@365d4u.com') {
        return sendJson(403, {
          code: 'PASSWORD_LOGIN_DISABLED',
          message: 'Password login disabled while Staff IAM is active',
        })
      }
      if (body.email === 'wilson@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_superadmin' })
      }
      if (body.email === 'fin@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_finance' })
      }
      if (body.email === 'ada@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_staff_only' })
      }
      if (body.email === 'new@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_pending' })
      }
      if (body.email === 'unassigned@365d4u.com' && body.password === 'secret123') {
        return sendJson(200, { token: 'tok_null_grant' })
      }
      return sendJson(401, { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' })
    }

    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      if (actor.role === 'pending') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Pending staff grant' })
      }
      if (actor.role === 'null_grant') {
        return sendJson(200, { grant: null, auth_provider: 'emailpass', iam_profile: null, pages: [] })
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
          iam_profile: { subject: 'sub_ada', display_name: 'Ada', email: 'ada@365d4u.com', avatar_url: null },
          pages: [],
        })
      }
      if (actor.role === 'finance') {
        return sendJson(200, {
          grant: {
            enabled: true,
            super_admin: false,
            pages: ['orders', 'custom-orders'],
            create_invoices: false,
            manage_payment_limit: true,
            custom_order_role: 'finance',
          },
          auth_provider: 'emailpass',
          iam_profile: { subject: 'sub_fin', display_name: 'Fin', email: 'fin@365d4u.com', avatar_url: null },
          pages: [],
        })
      }
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: ['orders', 'custom-orders', 'invoices', 'products', 'customers', 'reviews', 'tracking', 'store-settings'],
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        auth_provider: 'feishu',
        iam_profile: { subject: 'sub_wilson', display_name: 'Wilson', email: 'wilson@365d4u.com', avatar_url: null },
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, { user: { id: 'usr_1', email: actor.email, first_name: actor.name, last_name: '' } })
    }

    if (pathname === '/admin/custom-orders/context' && method === 'GET') {
      const isSuper = actor.role === 'superadmin'
      const isFin = isSuper || actor.role === 'finance'
      return sendJson(200, {
        actor: {
          staff_id: `staff_${actor.name}`,
          role: isSuper ? 'admin' : actor.role === 'finance' ? 'finance' : 'staff',
          is_superadmin: isSuper,
          can_override_stage_1_to_3: isSuper,
          can_override_stage_4: isSuper,
          can_exempt_ocean: isSuper || actor.role === 'finance',
          can_finance: isFin,
          can_admin: isSuper,
        },
        ocean_policy: { enabled: true, limit_cents: 100000, currency_code: 'usd' },
        policies: [],
        default_sku: 'CUSTOM-JEWELRY-GENERIC',
        storefront_origin: 'http://127.0.0.1:13001',
      })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      const email = url.searchParams.get('customer_email')?.toLowerCase()
      const status = url.searchParams.get('status')
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      let list = [...customOrders]
      if (email) list = list.filter(o => o.customer_email.toLowerCase() === email)
      if (status) list = list.filter(o => o.status === status)
      return sendJson(200, {
        orders: list.slice(offset, offset + limit),
        count: list.length,
        limit,
        offset,
      })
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
        sku: String(body.sku || 'CUSTOM-JEWELRY-GENERIC'),
        product_classification: 'physical_custom',
        requires_shipping: true,
        is_billable_digital_good: false,
        currency_code: 'usd',
        product_total_cents: Number(body.estimated_product_total_cents || 120000),
        shipping_fee_cents: Number(body.shipping_fee_cents || 0),
        paid_total_cents: 0,
        refunded_total_cents: 0,
        threshold_policy_code: 'policy_b',
        spec_json: (body.specs as Record<string, unknown>) || {},
        staff_id: 'staff_Wilson',
        version: 1,
        promoted_at: null,
        cancelled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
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
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      return sendJson(200, {
        refunds: refunds.slice(offset, offset + limit),
        count: refunds.length,
        limit,
        offset,
      })
    }

    const closeRefundMatch = /^\/admin\/custom-orders\/refunds\/([^/]+)\/close$/.exec(pathname)
    if (closeRefundMatch && method === 'POST') {
      const rf = refunds.find(r => r.id === closeRefundMatch[1])
      if (rf) {
        rf.status = 'failed'
        rf.can_admin_close = false
        rf.failure_reason = 'MERCHANT_CONFIRMED_NOT_REFUNDED'
      }
      return sendJson(200, rf || { id: closeRefundMatch[1], status: 'failed' })
    }

    if (pathname === '/admin/custom-orders/outbox' && method === 'GET') {
      const status = url.searchParams.get('status')
      const list = status ? outboxEvents.filter(e => e.status === status) : outboxEvents
      return sendJson(200, { events: list, count: list.length, limit: 20, offset: 0 })
    }

    const replayMatch = /^\/admin\/custom-orders\/outbox\/([^/]+)\/replay$/.exec(pathname)
    if (replayMatch && method === 'POST') {
      const ev = outboxEvents.find(e => e.id === replayMatch[1])
      if (ev) {
        ev.status = 'pending'
        ev.last_error = null
      }
      return sendJson(200, { id: replayMatch[1], status: 'pending', next_retry_at: new Date().toISOString() })
    }

    const customDetailMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customDetailMatch && method === 'GET') {
      const id = customDetailMatch[1]
      if (state.delayOrderId === id) {
        await new Promise<void>(resolve => {
          state.releaseDelayedOrder = resolve
        })
      }
      const found = customOrders.find(o => o.id === id)
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const progress = buildAuthoritativeProgress(found)
      return sendJson(200, {
        can_ship: progress.can_ship,
        ship_blocked_reason: progress.ship_blocked_reason,
        order_refundable_cents: progress.total_paid_cents,
        order: found,
        progress,
        artifacts: artifactsByOrder[found.id] || [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [
          {
            id: 'tr_01',
            custom_order_id: found.id,
            payment_card_id: 'pc_01',
            amount_cents: found.paid_total_cents,
            refundable_cents: progress.total_paid_cents,
            effective_refundable_cents: progress.total_paid_cents,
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
      state.capturedSpecPatches.push({ path: pathname, body })
      found.spec_json = { ...(found.spec_json || {}), ...((body.specs as Record<string, unknown>) || {}) } as typeof found.spec_json
      found.version += 1
      return sendJson(200, found)
    }

    const quoteMatch = /^\/admin\/custom-orders\/([^/]+)\/quote-revisions$/.exec(pathname)
    if (quoteMatch && method === 'POST') {
      const found = customOrders.find(o => o.id === quoteMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readRequestBody(req)
      state.capturedQuotePosts.push({ path: pathname, body })
      if (body.customer_acknowledged === true && !body.crm_message_ref) {
        return sendJson(409, { code: 'PAYMENT_CONFLICT', message: 'crm_message_ref required' })
      }
      if (body.customer_acknowledged === true) {
        found.product_total_cents = Number(body.new_product_total_cents)
        found.shipping_fee_cents = Number(body.new_shipping_fee_cents || 0)
        found.version += 1
      }
      return sendJson(200, {
        revision: {
          revision_no: 1,
          customer_acknowledged: body.customer_acknowledged === true,
        },
      })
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
      state.capturedRefundKeys.push(String(body.idempotency_key || ''))
      if (state.failNextRefundWith503) {
        state.failNextRefundWith503 = false
        return sendJson(503, { code: 'CUSTOMIZATION_UNAVAILABLE', message: 'Temporary gateway timeout' })
      }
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
      const paymentStatus = url.searchParams.get('payment_status')
      const fulfillmentStatus = url.searchParams.get('fulfillment_status')
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)

      const customAsOc = customOrders.map(c => {
        const total = c.product_total_cents + c.shipping_fee_cents
        const net = Math.max(0, c.paid_total_cents - c.refunded_total_cents)
        const due = Math.max(0, total - net)
        return {
          order_id: c.id,
          order_no: c.order_no,
          order_kind: 'custom',
          source: 'customization',
          order_status: c.status === 'draft' ? 'active' : c.status,
          payment_status: net <= 0 ? 'unpaid' : due === 0 ? 'settled' : 'partial',
          refund_status: c.refunded_total_cents > 0 ? 'partial' : 'none',
          fulfillment_status:
            c.current_stage === 4 && c.stage_started
              ? 'ready_to_ship'
              : c.current_stage === 3 && c.stage_started
                ? 'production'
                : 'design',
          risk_status: 'clear',
          currency_code: c.currency_code,
          minor_digits: 2,
          amounts: {
            total_minor: total,
            captured_minor: c.paid_total_cents,
            refunded_minor: c.refunded_total_cents,
            net_minor: net,
            due_minor: due,
            overpaid_minor: 0,
          },
          custom_stage: c.stage_started ? c.current_stage : 0,
          allowed_actions: [],
          blocked_actions: {},
          version: 'b'.repeat(64),
          created_at: c.created_at,
          updated_at: c.updated_at,
        }
      })

      let list: Array<Record<string, unknown>> =
        kind === 'standard'
          ? [...orderCenterStandardRows]
          : kind === 'custom'
            ? [...customAsOc]
            : [...customAsOc, ...orderCenterStandardRows]

      if (paymentStatus) list = list.filter(o => o.payment_status === paymentStatus)
      if (fulfillmentStatus) list = list.filter(o => o.fulfillment_status === fulfillmentStatus)
      if (q) {
        list = list.filter(
          o =>
            String(o.order_no).toLowerCase() === q ||
            String(o.order_id).toLowerCase() === q
        )
      }

      const usdRows = list.filter(o => o.amounts !== null)
      const totals = [
        {
          currency_code: 'usd',
          minor_digits: 2,
          count: usdRows.length,
          total_minor: usdRows.reduce((s, r) => s + ((r.amounts as { total_minor: number }).total_minor || 0), 0),
          captured_minor: usdRows.reduce((s, r) => s + ((r.amounts as { captured_minor: number }).captured_minor || 0), 0),
          refunded_minor: usdRows.reduce((s, r) => s + ((r.amounts as { refunded_minor: number }).refunded_minor || 0), 0),
          net_minor: usdRows.reduce((s, r) => s + ((r.amounts as { net_minor: number }).net_minor || 0), 0),
          due_minor: usdRows.reduce((s, r) => s + ((r.amounts as { due_minor: number }).due_minor || 0), 0),
          overpaid_minor: 0,
        },
      ]

      return sendJson(200, {
        orders: list.slice(offset, offset + limit),
        count: list.length,
        limit,
        offset,
        totals,
        unpriced_count: list.filter(o => o.amounts === null).length,
      })
    }

    // Real `{ order }` wrapper for GET /admin/order-center/orders/:id (P1-06)
    const ocDetailMatch = /^\/admin\/order-center\/orders\/([^/]+)$/.exec(pathname)
    if (ocDetailMatch && method === 'GET') {
      const found = orderCenterStandardRows.find(o => o.order_id === ocDetailMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, {
        order: {
          ...found,
          custom: null,
          aliases: [{ source: 'medusa', value: found.order_id }],
          review_reasons: [],
        },
      })
    }

    // Real `{ order }` wrapper for native GET /admin/orders/:id (P1-06)
    const nativeOrderMatch = /^\/admin\/orders\/([^/]+)$/.exec(pathname)
    if (nativeOrderMatch && method === 'GET') {
      const nat = nativeMedusaOrders[nativeOrderMatch[1]]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, { order: nat })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      const statusFilter = url.searchParams.get('status')
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      const list = statusFilter ? paymentCards.filter(c => c.effective_status === statusFilter) : paymentCards
      return sendJson(200, {
        payment_cards: list.slice(offset, offset + limit),
        count: list.length,
        limit,
        offset,
      })
    }

    if (pathname === '/admin/payment-cards' && method === 'POST') {
      const body = await readRequestBody(req)
      state.capturedCardPosts.push(body)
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
        currency_code: String(body.currency_code || 'usd'),
        total_amount_cents: totalCents,
        settled_total_cents: null,
        ocean_over_limit: totalCents >= 100000,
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
        payment_url: `http://127.0.0.1:13001/pay/${tokenStr}`,
      }
      paymentCards.unshift(created)
      return sendJson(201, created)
    }

    if (pathname === '/admin/customers' && method === 'GET') {
      return sendJson(200, {
        customers: [
          { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
          { id: 'cus_devon', email: 'devon.k@icloud.com', first_name: 'Devon', last_name: 'King' },
        ],
        count: 2,
      })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, {
        products: [
          { id: 'prod_custom_pendant', title: 'Custom 3D Iced Logo Pendant (Item 233)', status: 'published' },
        ],
        count: 1,
      })
    }

    // Real WP export-history / import-history payload (P1-09)
    if (pathname === '/admin/legacy-orders' && method === 'GET') {
      return sendJson(200, {
        orders: [
          {
            id: 55102,
            status: 'wc-completed',
            currency: 'USD',
            total_amount: '420.00',
            billing_email: 'legacy.vip@gmail.com',
            date_created_gmt: '2025-11-20 10:15:00',
            payment_method: 'paypal',
            transaction_id: 'TXN-55102',
            addresses: [
              { address_type: 'billing', first_name: 'Chris', last_name: 'Lee', email: 'legacy.vip@gmail.com' },
              { address_type: 'shipping', first_name: 'Chris', last_name: 'Lee', address_1: '100 Ocean Dr', city: 'Miami', state: 'FL', postcode: '33139', country: 'US' },
            ],
            items: [
              { id: 1, name: 'Vintage 14K Cuban Ring', type: 'line_item', metadata: { _qty: '2', _line_total: '420.00' } },
              { id: 2, name: 'DHL Express', type: 'shipping', metadata: { cost: '0.00' } },
            ],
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
      if (actor.role !== 'superadmin' && actor.role !== 'finance') {
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      if (state.failAnomaliesWith503) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE' })
      }
      return sendJson(200, { anomalies, limit: 20, offset: 0 })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock path ${method} ${pathname}` })
  })

  return { server, state }
}

test('Admin Console Phase 1 Round-2 E2E regressions (all 17 P1s + 4 P2s + real contracts + 2x screenshots)', async () => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state } = createRealContractMockMedusa()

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

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const assertNoOverflowOrBlur = async (label: string) => {
      const check = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1
        let blurCount = 0
        for (const el of document.querySelectorAll('*')) {
          const style = getComputedStyle(el)
          const bf =
            style.backdropFilter || (style as unknown as Record<string, string>).webkitBackdropFilter
          if (bf && bf !== 'none') blurCount++
        }
        return { overflow, scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, blurCount }
      })
      assert.equal(check.blurCount, 0, `[${label}] Found forbidden backdrop-filter on DOM`)
      assert.equal(
        check.overflow,
        false,
        `[${label}] Horizontal overflow: scrollWidth=${check.scrollWidth}, innerWidth=${check.innerWidth}`
      )
    }

    // 1. Auth guard + P1-04 (PASSWORD_LOGIN_DISABLED vs ADMIN_ACCESS_PENDING vs null grant) + P1-05 (custom public port)
    await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
    assert.ok(page.url().includes('/login'))

    const iamHref = await page.locator('[data-testid="login-feishu-iam-link"]').getAttribute('href')
    assert.ok(
      iamHref?.startsWith('http://127.0.0.1:19000/auth/staff/iam/start'),
      `Expected custom public Medusa origin 19000 in IAM href, got ${iamHref}`
    )

    // PASSWORD_LOGIN_DISABLED distinct alert
    await page.fill('#login-email', 'disabled@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForSelector('[data-testid="login-password-disabled"]')

    // Null grant rejected as ADMIN_ACCESS_PENDING (P1-17)
    await page.fill('#login-email', 'unassigned@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForSelector('[data-testid="login-access-pending"]')

    // Superadmin login -> honors returnTo=/orders
    await page.fill('#login-email', 'wilson@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForSelector('[data-testid="orders-table"]')

    // Verify P1-05: superadmin native link uses runtime custom port 19000
    const superLink = await page.locator('[data-testid="superadmin-medusa-link"]').getAttribute('href')
    assert.equal(superLink, 'http://127.0.0.1:19000/app')

    // 2. P1-06 + P1-07: Standard order `{ order }` unwrap + native Medusa items/address + unpriced row
    const unpricedRowText = await page.locator('[data-testid="order-row-ORD-9009"]').textContent()
    assert.ok(unpricedRowText?.includes('待核对'), 'Unpriced order must show 待核对, never $0 paid')

    await page.click('[data-testid="order-row-ORD-8841"]')
    await page.waitForSelector('[data-testid="native-order-items"]')
    const nativeItemsText = await page.locator('[data-testid="native-order-items"]').textContent()
    assert.ok(nativeItemsText?.includes('Fully Iced 360 Cross Pendant'))
    const nativeAddrText = await page.locator('[data-testid="native-order-address"]').textContent()
    assert.ok(nativeAddrText?.includes('742 Evergreen Terrace'))
    await page.keyboard.press('Escape')

    // Capture 2x DPR screenshot #1: All Orders + Custom Order authoritative Policy B Sheet open
    await page.click('[data-testid="order-row-CO-20261216-018"]')
    await page.waitForSelector('[data-testid="sheet-authoritative-stages"]')
    const stagesText = await page.locator('[data-testid="sheet-authoritative-stages"]').textContent()
    assert.ok(stagesText?.includes('$356.00'), `Expected Policy B S2 $356.00, got ${stagesText}`)
    assert.ok(stagesText?.includes('$740.00'), `Expected Policy B S3 $740.00, got ${stagesText}`)
    assert.ok(stagesText?.includes('$360.00'), `Expected Policy B S3 shortfall $360.00, got ${stagesText}`)
    await page.waitForTimeout(250)
    await assertNoOverflowOrBlur('All Orders + Sheet 1440x900')
    await page.screenshot({ path: ORDERS_SCREENSHOT, fullPage: false })
    await page.keyboard.press('Escape')

    // Verify 1280x800 zero overflow
    await page.setViewportSize({ width: 1280, height: 800 })
    await assertNoOverflowOrBlur('All Orders 1280x800')
    await page.setViewportSize({ width: 1440, height: 900 })

    // 3. P1-02: Custom Kanban Policy B thresholds + unstarted draft separation + screenshot #2
    await page.click('[data-testid="nav-orders-custom"]')
    await page.waitForSelector('[data-testid="custom-kanban-board"]')
    await page.waitForTimeout(350)
    const card018Text = await page.locator('[data-testid="kanban-card-CO-20261216-018"]').textContent()
    assert.ok(card018Text?.includes('$360'), `Expected Policy B next-stage shortfall $360 on card, got ${card018Text}`)
    assert.ok(!card018Text?.includes('差 $4'), 'Must never display old hardcoded 30% $4 shortfall!')
    // Also verify refunded CO-20261215-042 ($1100 gross - $200 refund = $900 net) shows $900 / $1,100
    const card042Text = await page.locator('[data-testid="kanban-card-CO-20261215-042"]').textContent()
    assert.ok(card042Text?.includes('$900'), `Expected net paid $900 after $200 refund, got ${card042Text}`)
    await assertNoOverflowOrBlur('Custom Kanban 1440x900')
    await page.screenshot({ path: KANBAN_SCREENSHOT, fullPage: false })

    // 4. P1-01 Delayed switch-order race + P1-03 quote revision + P1-14 explicit null spec clear
    state.delayOrderId = 'co_01'
    await page.click('[data-testid="kanban-card-CO-20261216-018"]')
    await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
    await page.keyboard.press('Escape')
    // Now open co_02 while co_01 is still in flight
    await page.click('[data-testid="kanban-card-CO-20261215-042"]')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="fulfillment-sheet-order-no"]')?.textContent?.trim() ===
        'CO-20261215-042'
    )
    // Release delayed co_01 response and ensure it DOES NOT overwrite co_02!
    state.delayOrderId = null
    state.releaseDelayedOrder?.()
    await page.waitForTimeout(250)
    const boundOrderNo = await page.locator('[data-testid="fulfillment-sheet-order-no"]').textContent()
    assert.equal(boundOrderNo?.trim(), 'CO-20261215-042', 'Delayed co_01 response must not overwrite co_02!')

    // P1-03: Submit quote revision on co_02 -> default unchecked (pending proposal), then confirmed with crm_message_ref
    await page.click('[data-testid="sheet-tab-quote"]')
    assert.equal(
      await page.locator('[data-testid="quote-agreed-checkbox"]').getAttribute('data-state'),
      'unchecked',
      'quoteAgreed must default to false'
    )
    await page.fill('[data-testid="quote-product-input"]', '1050.00')
    await page.fill('[data-testid="quote-reason-input"]', 'Upgraded clasp')
    await page.click('[data-testid="quote-agreed-checkbox"]')
    await page.fill('[data-testid="quote-crm-ref-input"]', 'WA-MSG-9988')
    await page.click('[data-testid="quote-revision-submit"]')
    await page.waitForTimeout(250)
    assert.equal(state.capturedQuotePosts.length, 1)
    assert.equal(state.capturedQuotePosts[0].path, '/admin/custom-orders/co_02/quote-revisions')
    assert.equal(state.capturedQuotePosts[0].body.crm_message_ref, 'WA-MSG-9988')

    // P1-14: Clearing engraving_text sends explicit null
    await page.click('[data-testid="sheet-tab-specs"]')
    await page.fill('[data-testid="spec-engraving-input"]', '')
    await page.click('[data-testid="save-specs-submit"]')
    await page.waitForTimeout(250)
    assert.equal(state.capturedSpecPatches.length, 1)
    assert.equal(
      (state.capturedSpecPatches[0].body.specs as Record<string, unknown>).engraving_text,
      null,
      'Cleared spec field must serialize as explicit null'
    )
    await page.keyboard.press('Escape')

    // 5. P1-10 + P1-11 + P1-12: Payment Cards — SKU, processing badge, language toggle preserves amounts, Ocean == $1,000 alert!
    await page.click('[data-testid="nav-orders-payment-cards"]')
    await page.waitForSelector('[data-testid="default-sku-badge"]')
    const skuText = await page.locator('[data-testid="default-sku-badge"]').textContent()
    assert.ok(skuText?.includes('CUSTOM-JEWELRY-GENERIC'), `Expected CUSTOM-JEWELRY-GENERIC, got ${skuText}`)

    const historyText = await page.locator('[data-testid="payment-cards-history-table"]').textContent()
    assert.ok(historyText?.includes('支付处理中'), 'processing card must show 支付处理中, never 已作废')

    await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
    await page.click('[data-testid="card-customer-search-btn"]')
    await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
    await page.waitForSelector('[data-testid="payables-list"]')

    // Edit amounts so total is EXACTLY $1,000.00 (100 + 900)
    await page.fill('[data-testid="payable-amount-CO-20261216-018"]', '100.00')
    await page.fill('[data-testid="payable-amount-CO-20261216-025"]', '900.00')

    // P1-12: Exactly $1,000.00 MUST trigger Ocean limit alert!
    await page.waitForSelector('[data-testid="ocean-limit-alert"]')
    assert.equal(await page.locator('[data-testid="card-total-amount"]').textContent(), '$1,000.00')

    // P1-10: Switch language zh-CN -> EN -> zh-CN and assert edited amounts did NOT reset!
    await page.click('[data-testid="sidebar-locale-toggle"]')
    await page.waitForTimeout(200)
    assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261216-018"]'), '100.00')
    assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261216-025"]'), '900.00')
    assert.equal(await page.locator('[data-testid="card-total-amount"]').textContent(), '$1,000.00')
    await page.click('[data-testid="sidebar-locale-toggle"]')
    await page.waitForTimeout(150)

    // Issue payment card & verify dynamic item_kind
    await page.click('[data-testid="issue-payment-card-btn"]')
    await page.waitForSelector('[data-testid="issued-card-result"]')
    const cardPayload = state.capturedCardPosts[0]
    const postedItems = cardPayload.items as Array<{ custom_order_id: string; item_kind: string }>
    assert.equal(postedItems.find(i => i.custom_order_id === 'co_01')?.item_kind, 'active_order_installment')
    assert.equal(postedItems.find(i => i.custom_order_id === 'co_draft_05')?.item_kind, 'new_draft_deposit')

    // 6. P1-09: Legacy WP real export/import fields
    await page.click('[data-testid="nav-orders-legacy"]')
    await page.waitForSelector('[data-testid="legacy-wp-row-55102"]')
    const wpRowText = await page.locator('[data-testid="legacy-wp-row-55102"]').textContent()
    assert.ok(wpRowText?.includes('legacy.vip@gmail.com'))
    assert.ok(wpRowText?.includes('$420.00'))
    assert.ok(wpRowText?.includes('Vintage 14K Cuban Ring × 2'))
    assert.ok(wpRowText?.includes('completed'))

    // 7. P1-08 (503 anomalies error) + P1-15 (stable refund idempotency key on 503 retry) + P1-16 (suppressed outbox + close refund dialog)
    state.failAnomaliesWith503 = true
    await page.click('[data-testid="nav-finance-reconciliation"]')
    await page.waitForSelector('[data-testid="finance-anomalies-error"]')
    state.failAnomaliesWith503 = false
    await page.click('[data-testid="finance-anomalies-error"] button')
    await page.waitForSelector('[data-testid="finance-anomalies-table"]')

    // P1-15: Refund 503 -> retry keeps EXACT same idempotency_key!
    await page.click('[data-testid="tab-finance-refunds"]')
    await page.waitForSelector('[data-testid="finance-refunds-table"]')
    state.failNextRefundWith503 = true
    await page.click('[data-testid="open-refund-dialog-btn"]')
    await page.fill('[data-testid="refund-order-id-input"]', 'co_01')
    await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_01')
    await page.fill('[data-testid="refund-amount-input"]', '50.00')
    await page.fill('[data-testid="refund-reason-input"]', 'Idempotency retry test')
    await page.click('[data-testid="refund-submit-btn"]')
    await page.waitForSelector('[data-testid="refund-receipt-alert"]')
    // Retry immediately without touching key
    await page.click('[data-testid="refund-submit-btn"]')
    await page.waitForTimeout(300)
    assert.equal(state.capturedRefundKeys.length, 2)
    assert.equal(
      state.capturedRefundKeys[0],
      state.capturedRefundKeys[1],
      '503 retry MUST reuse the exact same idempotency_key!'
    )

    // P1-16: Outbox suppressed status + Finance-only role cannot see admin-only Close/Replay buttons
    await page.click('[data-testid="tab-finance-outbox"]')
    await page.waitForSelector('[data-testid="finance-outbox-table"]')
    const outboxText = await page.locator('[data-testid="finance-outbox-table"]').textContent()
    assert.ok(outboxText?.includes('suppressed'), 'Expected suppressed outbox status to be shown')

    // Finance-only user check (can_finance=true, can_admin=false)
    const finCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const finPage = await finCtx.newPage()
    await finPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await finPage.fill('#login-email', 'fin@365d4u.com')
    await finPage.fill('#login-password', 'secret123')
    await finPage.click('[data-testid="login-submit"]')
    await finPage.waitForSelector('[data-testid="kpi-custom-orders"]')
    await finPage.goto(`${baseUrl}/finance/reconciliation`, { waitUntil: 'networkidle' })
    await finPage.click('[data-testid="tab-finance-refunds"]')
    await finPage.waitForSelector('[data-testid="finance-refunds-table"]')
    assert.equal(
      await finPage.locator('[data-testid="close-refund-btn-RF-20261215-001"]').count(),
      0,
      'Finance-only role must NOT see admin-only close refund button'
    )
    await finPage.click('[data-testid="tab-finance-outbox"]')
    await finPage.waitForSelector('[data-testid="finance-outbox-table"]')
    assert.equal(
      await finPage.locator('[data-testid="replay-outbox-ob_01"]').count(),
      0,
      'Finance-only role must NOT see admin-only outbox replay button'
    )
    await finCtx.close()

    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`)
    const unexpectedConsoleErrors = consoleErrors.filter(
      msg => !msg.includes('status of 403') && !msg.includes('status of 503')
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
