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

interface MockCustomOrder {
  id: string
  order_no: string
  cd_no?: string | null
  bundle_group_no: string | null
  medusa_order_id: string | null
  customer_id: string
  customer_email: string
  title: string
  status: string
  current_stage: number
  stage_started: boolean
  product_id: string
  variant_id: string
  sku: string
  product_classification: string
  requires_shipping: boolean
  is_billable_digital_good: boolean
  currency_code: string
  product_total_cents: number
  shipping_fee_cents: number
  paid_total_cents: number
  refunded_total_cents: number
  threshold_policy_code: string
  spec_json: Record<string, unknown>
  staff_id: string
  version: number
  promoted_at: string | null
  cancelled_at: string | null
  created_at: string
  updated_at: string
}

function createRealContractMockMedusa(options: {
  consoleOrigin: string
  expectedBffSecret: string
}) {
  const { consoleOrigin, expectedBffSecret } = options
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

  let nextHandoffSeq = 1
  let nextIamSidSeq = 1
  const iamPendingHandoffs = new Map<
    string,
    {
      consoleTx: string
      returnTo: string
      role: 'superadmin' | 'finance' | 'staff' | 'pending'
      email: string
      displayName: string
      subject: string
      avatarUrl: string | null
    }
  >()
  const iamSessions = new Map<
    string,
    {
      role: 'superadmin' | 'finance' | 'staff' | 'pending'
      email: string
      name: string
      subject: string
      avatarUrl: string | null
    }
  >()
  const revokedIamSids = new Set<string>()

  // Test instrumentation hooks
  const state = {
    iamConfig: {
      enabled: true,
      console_iam_enabled: true,
      password_login_enabled: true,
      legacy_feishu_enabled: false,
      start_path: '/auth/staff/iam/start',
      logout_path: '/auth/staff/iam/logout',
    },
    iamConfigFailMode: 'none' as
      | 'none'
      | '503'
      | 'invalid_json'
      | 'missing_console_iam'
      | 'non_boolean_console_iam',
    staffAccessMeStatusOverride: null as null | 403 | 503 | 401,
    usersMeStatusOverride: null as null | 401,
    logoutEndSessionUrl: null as string | null,
    delayPaymentCardsUntilLogout: false,
    releaseDelayedPaymentCards: null as (() => void) | null,
    nextIamStartBehavior: 'success' as 'success' | 'access_pending_redirect',
    nextRefreshMaxAgeMs: null as number | null,
    capturedIamStartCalls: [] as Array<{
      client: string | null
      returnTo: string | null
      consoleTx: string | null
    }>,
    capturedExchangeCalls: [] as Array<{
      code: string
      console_tx: string
      bffSecret: string
      origin: string
    }>,
    capturedIamAdminAuthChecks: [] as Array<{
      path: string
      cookie: string
      authorization: string
      bffSecret: string
      origin: string
    }>,
    capturedIamLogoutCalls: [] as Array<{
      cookie: string
      bffSecret: string
      origin: string
    }>,
    revokedIamSids,
    revokeIamSession: (sid: string) => {
      iamSessions.delete(sid)
      revokedIamSids.add(sid)
    },
    failAnomaliesWith503: false,
    failContextWith503: false,
    failNextRefundWith503: false,
    failNextCustomDetailGet503: false,
    delayOrderId: null as string | null,
    releaseDelayedOrder: null as (() => void) | null,
    delayProductSpec: false,
    releaseDelayedProductSpec: null as (() => void) | null,
    delayCustomerSearchQuery: null as string | null,
    releaseDelayedCustomerSearch: null as (() => void) | null,
    delayArtifactReviewIds: new Set<string>(),
    artifactReviewReleases: new Map<string, () => void>(),
    capturedQuotePosts: [] as Array<{ path: string; body: Record<string, unknown> }>,
    capturedSpecPatches: [] as Array<{ path: string; body: Record<string, unknown> }>,
    capturedRefundKeys: [] as string[],
    capturedRefundPosts: [] as Array<{ path: string; body: Record<string, unknown> }>,
    capturedCardPosts: [] as Array<Record<string, unknown>>,
    capturedCustomOrderGets: [] as string[],
    capturedOutboxRoles: [] as string[],
    capturedArtifactReviews: [] as Array<{ path: string; body: Record<string, unknown> }>,
    lastDetailArtifactsByOrder: new Map<string, Array<Record<string, unknown>>>(),
  }

  let nextDraftSeq = 30
  let nextCardSeq = 10

  // Core custom orders with STRICTLY SEPARATE native Medusa `medusa_order_id` (`order_9188` vs `co_01`)
  const customOrders: MockCustomOrder[] = [
    {
      id: 'co_01',
      order_no: 'CO-20261216-018',
      cd_no: 'TAGXYZ987',
      bundle_group_no: null,
      medusa_order_id: 'order_9188',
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
      paid_total_cents: 38000, // Net 380 => S2 ($356) MET, S3 ($740) short $360!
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
      cd_no: null,
      bundle_group_no: null,
      medusa_order_id: 'order_9189',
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
      cd_no: null,
      bundle_group_no: null,
      medusa_order_id: 'order_9190',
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
      cd_no: null,
      bundle_group_no: null,
      medusa_order_id: 'order_9191',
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
      cd_no: null,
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
    // P1-11: Shipped order with partial refund ($1280 paid - $130 refunded) — MUST NOT enter payables!
    {
      id: 'co_shipped_06',
      order_no: 'CO-20261210-006',
      cd_no: null,
      bundle_group_no: null,
      medusa_order_id: 'order_9192',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: 'Shipped Iced Cuban (Partial Goodwill Refund)',
      status: 'shipped',
      current_stage: 4,
      stage_started: true,
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 128000,
      shipping_fee_cents: 0,
      paid_total_cents: 128000,
      refunded_total_cents: 13000,
      threshold_policy_code: 'policy_b',
      spec_json: { metal_type: '14K 黄金' },
      staff_id: 'staff_Wilson',
      version: 8,
      promoted_at: '2026-12-01T10:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-01T09:00:00.000Z',
      updated_at: '2026-12-10T12:00:00.000Z',
    },
  ]

  // P1-08: 101 orders for cus_paged (first 100 completed, 101st active) to prove pagination past limit=100!
  const pagedCustomerOrders: MockCustomOrder[] = Array.from({ length: 100 }, (_, i) => ({
    id: `co_paged_done_${i + 1}`,
    order_no: `CO-20250101-${String(i + 1).padStart(3, '0')}`,
    cd_no: null,
    bundle_group_no: null,
    medusa_order_id: `order_paged_${i + 1}`,
    customer_id: 'cus_paged',
    customer_email: 'paged.vip@gmail.com',
    title: `Completed Legacy Custom #${i + 1}`,
    status: 'completed',
    current_stage: 4,
    stage_started: true,
    product_id: 'prod_generic',
    variant_id: 'var_generic',
    sku: 'CUSTOM-JEWELRY-GENERIC',
    product_classification: 'physical_custom',
    requires_shipping: true,
    is_billable_digital_good: false,
    currency_code: 'usd',
    product_total_cents: 50000,
    shipping_fee_cents: 0,
    paid_total_cents: 50000,
    refunded_total_cents: 0,
    threshold_policy_code: 'policy_b',
    spec_json: {},
    staff_id: 'staff_Wilson',
    version: 5,
    promoted_at: '2025-01-01T00:00:00.000Z',
    cancelled_at: null,
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-02T00:00:00.000Z',
  }))
  pagedCustomerOrders.push({
    id: 'co_paged_101',
    order_no: 'CO-20261216-101',
    cd_no: null,
    bundle_group_no: null,
    medusa_order_id: 'order_paged_101',
    customer_id: 'cus_paged',
    customer_email: 'paged.vip@gmail.com',
    title: '101st Active Custom Ring (Page 2)',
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
    product_total_cents: 60000,
    shipping_fee_cents: 0,
    paid_total_cents: 10000,
    refunded_total_cents: 0,
    threshold_policy_code: 'policy_b',
    spec_json: {},
    staff_id: 'staff_Wilson',
    version: 2,
    promoted_at: '2026-12-16T01:00:00.000Z',
    cancelled_at: null,
    created_at: '2026-12-16T01:00:00.000Z',
    updated_at: '2026-12-16T01:00:00.000Z',
  })

  // Exact real OrderCenter standard & invoice projections (#8841, #9009, INV-9001)
  const orderCenterNonCustomRows = [
    {
      order_id: 'ord_8841',
      order_no: '#8841',
      display_id: 8841,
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
      order_no: '#9009',
      display_id: 9009,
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
    {
      order_id: 'ord_inv_9001',
      order_no: 'INV-9001',
      display_id: 9001,
      order_kind: 'invoice',
      source: 'legacy_invoice',
      order_status: 'active',
      payment_status: 'settled',
      refund_status: 'none',
      fulfillment_status: 'manual',
      risk_status: 'clear',
      currency_code: 'usd',
      minor_digits: 2,
      amounts: {
        total_minor: 85000,
        captured_minor: 85000,
        refunded_minor: 0,
        net_minor: 85000,
        due_minor: 0,
        overpaid_minor: 0,
      },
      custom_stage: null,
      allowed_actions: [],
      blocked_actions: {},
      version: 'd'.repeat(64),
      created_at: '2025-12-01T08:00:00.000Z',
      updated_at: '2025-12-01T08:00:00.000Z',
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
      {
        id: 'art_03',
        custom_order_id: 'co_01',
        stage: 2,
        kind: 'cad_3d_render',
        url: 'https://img.365d4u.com/mock/cad-03.png',
        title: '3D 侧面厚度视图 v2',
        media_urls: ['https://img.365d4u.com/mock/cad-03.png'],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: null,
        review_status: 'pending_review',
        notes: '等待客户确认吊扣尺寸',
        created_at: '2026-12-16T08:50:00.000Z',
      },
    ],
    co_02: [
      {
        id: 'art_co02_1',
        custom_order_id: 'co_02',
        stage: 1,
        kind: 'concept_sketch',
        url: 'https://img.365d4u.com/mock/co02-s1.png',
        title: '草图定稿',
        media_urls: ['https://img.365d4u.com/mock/co02-s1.png'],
        uploaded_by_staff_id: 'staff_Tina',
        customer_confirmed_at: '2026-12-14T12:00:00.000Z',
        review_status: 'approved',
        created_at: '2026-12-14T11:30:00.000Z',
      },
      {
        id: 'art_co02_2',
        custom_order_id: 'co_02',
        stage: 2,
        kind: 'cad_3d_render',
        url: 'https://img.365d4u.com/mock/co02-s2.png',
        title: '3D 定稿',
        media_urls: ['https://img.365d4u.com/mock/co02-s2.png'],
        uploaded_by_staff_id: 'staff_Tina',
        customer_confirmed_at: '2026-12-15T08:00:00.000Z',
        review_status: 'approved',
        created_at: '2026-12-15T07:00:00.000Z',
      },
    ],
    co_03: [
      {
        id: 'art_co03_1',
        custom_order_id: 'co_03',
        stage: 1,
        kind: 'concept_sketch',
        url: 'https://img.365d4u.com/mock/co03-s1.png',
        title: '草图定稿',
        media_urls: [],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: '2026-12-12T12:00:00.000Z',
        review_status: 'approved',
        created_at: '2026-12-12T11:00:00.000Z',
      },
      {
        id: 'art_co03_2',
        custom_order_id: 'co_03',
        stage: 2,
        kind: 'cad_3d_render',
        url: 'https://img.365d4u.com/mock/co03-s2.png',
        title: '3D 定稿',
        media_urls: [],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: '2026-12-13T12:00:00.000Z',
        review_status: 'approved',
        created_at: '2026-12-13T11:00:00.000Z',
      },
      {
        id: 'art_co03_3',
        custom_order_id: 'co_03',
        stage: 3,
        kind: 'factory_qc',
        url: 'https://img.365d4u.com/mock/co03-s3.png',
        title: '出厂质检定稿',
        media_urls: [],
        uploaded_by_staff_id: 'staff_Ada',
        customer_confirmed_at: '2026-12-14T12:00:00.000Z',
        review_status: 'approved',
        created_at: '2026-12-14T11:00:00.000Z',
      },
    ],
  }

  // P1-07: Mixed-currency open payment cards ($100 USD + €50 EUR) + processing card
  const paymentCards = [
    {
      id: 'pc_01',
      card_no: 'PC-20261216-001',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      status: 'open',
      effective_status: 'open',
      currency_code: 'usd',
      total_amount_cents: 10000,
      settled_total_cents: null,
      ocean_over_limit: false,
      allow_item_deselect: true,
      items: [
        {
          custom_order_id: 'co_01',
          custom_order_no: 'CO-20261216-018',
          amount_cents: 10000,
          suggested_amount_cents: 10000,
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
      id: 'pc_eur_03',
      card_no: 'PC-20261216-003',
      customer_id: 'cus_sarah',
      customer_email: 'sarah.l@gmail.com',
      status: 'open',
      effective_status: 'open',
      currency_code: 'eur',
      total_amount_cents: 5000,
      settled_total_cents: null,
      ocean_over_limit: false,
      allow_item_deselect: false,
      items: [
        {
          custom_order_id: 'co_04',
          custom_order_no: 'CO-20261216-021',
          amount_cents: 5000,
          suggested_amount_cents: 5000,
          allow_amount_edit: false,
          allow_customer_deselect: false,
        },
      ],
      expires_at: '2026-12-20T08:00:00.000Z',
      paid_at: null,
      created_at: '2026-12-16T07:45:00.000Z',
      access_token: 'tok_card_003',
      share_path: '/pay/tok_card_003',
      payment_url: 'http://127.0.0.1:13001/pay/tok_card_003',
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
      tranche_id: 'tr_co_02',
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

  const legacyInvoices = [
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
    {
      id: 'ord_inv_9002',
      display_id: 9002,
      created_at: '2025-11-28T08:00:00.000Z',
      amount: 320,
      currency_code: 'usd',
      status: 'paid',
      email: 'other.invoice@gmail.com',
      customer_note: 'Other legacy invoice',
      items: [{ title: 'Legacy Chain Balance', quantity: 1, unit_price: 320 }],
    },
  ]

  function allCustomOrders(): MockCustomOrder[] {
    return [...customOrders, ...pagedCustomerOrders]
  }

  /**
   * Matches real `apps/backend/src/shared/customization-core/progress-gate.ts`:
   * Previous stage requires an actual approved artifact in stage (no - 1); empty list is NOT approved!
   */
  function buildAuthoritativeProgress(o: MockCustomOrder) {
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
        no === 1 || prevStageArts.some(a => a.review_status === 'approved')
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

  function toOrderCenterCustomRow(c: MockCustomOrder) {
    const total = c.product_total_cents + c.shipping_fee_cents
    const net = Math.max(0, c.paid_total_cents - c.refunded_total_cents)
    const due = Math.max(0, total - net)
    return {
      // STRICTLY native Medusa order_id (`order_9188`), NOT `co_01`!
      order_id: c.medusa_order_id!,
      order_no: c.order_no,
      order_kind: 'custom',
      source: 'customization',
      order_status: c.status,
      payment_status: net <= 0 ? 'unpaid' : due === 0 ? 'settled' : 'partial',
      refund_status: c.refunded_total_cents > 0 ? 'partial' : 'none',
      fulfillment_status:
        c.status === 'shipped'
          ? 'shipped'
          : c.current_stage === 4 && c.stage_started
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
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()
    const auth = req.headers.authorization || ''
    const cookieHeader = req.headers.cookie || ''
    const bffSecretHeader = String(req.headers['x-d4u-console-bff-secret'] || '')
    const originHeader = String(req.headers.origin || '')

    const iamSidMatch = /(?:^|;\s*)d4u_staff_iam_sid=([^;]+)/.exec(cookieHeader)
    const iamSid = iamSidMatch ? decodeURIComponent(iamSidMatch[1].trim()) : ''

    let extraResponseHeaders: Record<string, string> = {}
    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraResponseHeaders })
      res.end(JSON.stringify(data))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      if (state.iamConfigFailMode === '503') {
        return sendJson(503, { code: 'IAM_UNAVAILABLE', message: 'IAM config temporarily down' })
      }
      if (state.iamConfigFailMode === 'invalid_json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('not-valid-json{{{')
        return
      }
      if (state.iamConfigFailMode === 'missing_console_iam') {
        const { console_iam_enabled: _omitted, ...withoutConsoleFlag } = state.iamConfig
        return sendJson(200, withoutConsoleFlag)
      }
      if (state.iamConfigFailMode === 'non_boolean_console_iam') {
        return sendJson(200, { ...state.iamConfig, console_iam_enabled: 'true' })
      }
      return sendJson(200, { ...state.iamConfig })
    }

    if (pathname === '/mock-idp/avatar.svg' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#64748b"/></svg>')
      return
    }

    if (pathname === '/mock-idp/end-session' && method === 'GET') {
      await new Promise(resolve => setTimeout(resolve, 350))
      res.writeHead(302, {
        Location: `${consoleOrigin}/login`,
        'Cache-Control': 'private, no-store',
      })
      res.end()
      return
    }

    if (pathname === '/auth/staff/iam/start' && method === 'GET') {
      const client = url.searchParams.get('client')
      const returnTo = url.searchParams.get('returnTo') || '/'
      const consoleTx = url.searchParams.get('console_tx') || ''
      state.capturedIamStartCalls.push({ client, returnTo, consoleTx })

      if (state.nextIamStartBehavior === 'access_pending_redirect') {
        state.nextIamStartBehavior = 'success'
        res.writeHead(302, {
          Location: `${consoleOrigin}/login?iam_error=access_pending`,
          'Cache-Control': 'private, no-store',
        })
        res.end()
        return
      }

      if (client !== 'console' || !consoleTx) {
        res.writeHead(302, {
          Location: `${consoleOrigin}/login?iam_error=invalid_state`,
          'Cache-Control': 'private, no-store',
        })
        res.end()
        return
      }

      const handoffCode = `handoff_${nextHandoffSeq++}`
      iamPendingHandoffs.set(handoffCode, {
        consoleTx,
        returnTo,
        role: 'superadmin',
        email: 'wilson.iam@365d4u.com',
        displayName: 'Wilson IAM',
        subject: 'sub_iam_wilson',
        avatarUrl: `http://127.0.0.1:${req.socket.localPort}/mock-idp/avatar.svg`,
      })
      res.writeHead(302, {
        Location: `${consoleOrigin}/api/auth/iam/callback?code=${encodeURIComponent(handoffCode)}`,
        'Cache-Control': 'private, no-store',
      })
      res.end()
      return
    }

    if (pathname === '/auth/staff/iam/console/exchange' && method === 'POST') {
      const body = await readRequestBody(req)
      const code = String(body.code || '')
      const consoleTx = String(body.console_tx || '')
      state.capturedExchangeCalls.push({
        code,
        console_tx: consoleTx,
        bffSecret: bffSecretHeader,
        origin: originHeader,
      })

      if (bffSecretHeader !== expectedBffSecret || originHeader !== consoleOrigin) {
        return sendJson(401, { code: 'INVALID_BFF_AUTH', message: 'BFF secret or origin mismatch' })
      }

      const pending = iamPendingHandoffs.get(code)
      iamPendingHandoffs.delete(code)
      if (!pending || !consoleTx || pending.consoleTx !== consoleTx) {
        return sendJson(401, { code: 'INVALID_STATE', message: 'Handoff code or console_tx mismatch' })
      }

      const sid = `sid_iam_${nextIamSidSeq++}`
      iamSessions.set(sid, {
        role: pending.role,
        email: pending.email,
        name: pending.displayName,
        subject: pending.subject,
        avatarUrl: pending.avatarUrl,
      })

      return sendJson(200, {
        sid,
        return_to: pending.returnTo,
        max_age_ms: 3_600_000,
      })
    }

    if (pathname === '/auth/staff/iam/logout' && method === 'POST') {
      state.capturedIamLogoutCalls.push({
        cookie: cookieHeader,
        bffSecret: bffSecretHeader,
        origin: originHeader,
      })
      if (bffSecretHeader !== expectedBffSecret || originHeader !== consoleOrigin) {
        return sendJson(401, { code: 'INVALID_BFF_AUTH', message: 'BFF secret or origin mismatch' })
      }
      if (iamSid) {
        iamSessions.delete(iamSid)
        revokedIamSids.add(iamSid)
      }
      if (state.releaseDelayedPaymentCards) {
        const release = state.releaseDelayedPaymentCards
        state.releaseDelayedPaymentCards = null
        state.delayPaymentCardsUntilLogout = false
        setTimeout(() => release(), 20)
      }
      return sendJson(200, {
        ok: true,
        revoked: true,
        end_session_url: state.logoutEndSessionUrl,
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

    let actor:
      | {
          role: 'superadmin' | 'finance' | 'staff' | 'pending' | 'null_grant'
          email: string
          name: string
          viaIam?: boolean
          subject?: string
          avatarUrl?: string | null
        }
      | null = null

    if (iamSid) {
      state.capturedIamAdminAuthChecks.push({
        path: pathname,
        cookie: cookieHeader,
        authorization: auth,
        bffSecret: bffSecretHeader,
        origin: originHeader,
      })
      // Strictly mirror Medusa authenticateStaffIam invariant: Authorization Bearer MUST NOT coexist!
      if (auth) {
        return sendJson(401, {
          code: 'IAM_BEARER_CONFLICT',
          message: 'Authorization Bearer must not be sent alongside d4u_staff_iam_sid',
        })
      }
      if (bffSecretHeader !== expectedBffSecret || originHeader !== consoleOrigin) {
        return sendJson(401, { code: 'INVALID_BFF_AUTH', message: 'Invalid BFF headers for IAM session' })
      }
      const iamActor = iamSessions.get(iamSid)
      if (!iamActor) {
        return sendJson(401, { code: 'UNAUTHORIZED', message: 'IAM session expired or revoked' })
      }
      actor = { ...iamActor, viaIam: true }
      if (state.nextRefreshMaxAgeMs !== null) {
        extraResponseHeaders = { 'x-d4u-staff-iam-max-age-ms': String(state.nextRefreshMaxAgeMs) }
        state.nextRefreshMaxAgeMs = null
      }
    } else {
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      actor = tokens[token] || null
    }

    if (!actor) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      if (state.staffAccessMeStatusOverride !== null) {
        const overrideStatus = state.staffAccessMeStatusOverride
        state.staffAccessMeStatusOverride = null
        return sendJson(overrideStatus, {
          code:
            overrideStatus === 401
              ? 'UNAUTHORIZED'
              : overrideStatus === 403
                ? 'ADMIN_ACCESS_PENDING'
                : 'STAFF_ACCESS_UNAVAILABLE',
          message: `Mock override status ${overrideStatus}`,
        })
      }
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
        auth_provider: actor.viaIam ? 'feishu' : 'emailpass',
        iam_profile: actor.viaIam
          ? {
              subject: actor.subject || 'sub_iam_wilson',
              display_name: actor.name,
              email: actor.email,
              avatar_url: actor.avatarUrl ?? null,
            }
          : {
              subject: 'sub_wilson',
              display_name: 'Wilson',
              email: 'wilson@365d4u.com',
              avatar_url: null,
            },
        applications: [{ key: 'admin-console', name: '365D4U Console' }],
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      if (state.usersMeStatusOverride !== null) {
        const overrideStatus = state.usersMeStatusOverride
        state.usersMeStatusOverride = null
        return sendJson(overrideStatus, { code: 'UNAUTHORIZED', message: 'User session rejected' })
      }
      return sendJson(200, { user: { id: 'usr_1', email: actor.email, first_name: actor.name, last_name: '' } })
    }

    if (pathname === '/admin/custom-orders/context' && method === 'GET') {
      if (state.failContextWith503) {
        return sendJson(503, { code: 'CONTEXT_UNAVAILABLE', message: 'Context service temporarily unavailable' })
      }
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
      let list = email === 'paged.vip@gmail.com' ? [...pagedCustomerOrders] : [...customOrders]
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
      const created: MockCustomOrder = {
        id,
        order_no: orderNo,
        cd_no: null,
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
      customOrders.unshift(created)
      return sendJson(201, created)
    }

    if (pathname.startsWith('/admin/custom-orders/product-specs/') && method === 'GET') {
      const productId = pathname.split('/').pop() || ''
      if (state.delayProductSpec) {
        await new Promise<void>(resolve => {
          state.releaseDelayedProductSpec = resolve
        })
      }
      if (productId === 'prod_standard_ring') {
        return sendJson(200, {
          product_id: productId,
          spec: { pricing_mode: 'standard', currency_code: 'usd' },
          resolved_pricing: { pricing_mode: 'standard', currency_code: 'usd' },
          source: 'default',
        })
      }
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
      if (actor.role !== 'superadmin' && actor.role !== 'finance') {
        return sendJson(403, { code: 'FORBIDDEN' })
      }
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
      state.capturedOutboxRoles.push(actor.role)
      if (actor.role !== 'superadmin' && actor.role !== 'finance') {
        return sendJson(403, { code: 'FORBIDDEN', message: 'Finance capability required for outbox' })
      }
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

    // Artifact review endpoint with parallel delay hook for P2-1!
    const artifactReviewMatch = /^\/admin\/custom-orders\/([^/]+)\/artifacts\/([^/]+)\/review$/.exec(pathname)
    if (artifactReviewMatch && method === 'POST') {
      const orderId = artifactReviewMatch[1]
      const artId = artifactReviewMatch[2]
      const body = await readRequestBody(req)
      state.capturedArtifactReviews.push({ path: pathname, body })
      if (state.delayArtifactReviewIds.has(artId)) {
        await new Promise<void>(resolve => {
          state.artifactReviewReleases.set(artId, resolve)
        })
      }
      const list = artifactsByOrder[orderId] || []
      const target = list.find(a => a.id === artId)
      const isApproved = body.decision === 'approved'
      const nowIso = new Date().toISOString()
      if (target) {
        target.review_status = isApproved ? 'approved' : 'revision_requested'
        target.reviewed_at = nowIso
        target.customer_confirmed_at = isApproved ? nowIso : null
        target.review_note = body.review_note || null
      }
      return sendJson(200, {
        artifact: target || {
          id: artId,
          review_status: isApproved ? 'approved' : 'revision_requested',
          reviewed_at: nowIso,
        },
      })
    }

    const customDetailMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customDetailMatch && method === 'GET') {
      const id = customDetailMatch[1]
      state.capturedCustomOrderGets.push(id)
      if (state.failNextCustomDetailGet503) {
        state.failNextCustomDetailGet503 = false
        return sendJson(503, { code: 'DETAIL_UNAVAILABLE', message: 'Temporary detail reload failure' })
      }
      if (state.delayOrderId === id) {
        await new Promise<void>(resolve => {
          state.releaseDelayedOrder = resolve
        })
      }
      // STRICT real backend lookup: only by custom PK (`co_*`) or business `order_no` (`CO-*`), NEVER native `order_9188`!
      const found = allCustomOrders().find(
        o => o.id === id || o.order_no.toLowerCase() === id.toLowerCase()
      )
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const progress = buildAuthoritativeProgress(found)
      const currentArtifacts = (artifactsByOrder[found.id] || []).map(a => ({ ...a }))
      state.lastDetailArtifactsByOrder.set(found.id, currentArtifacts)
      return sendJson(200, {
        can_ship: progress.can_ship,
        ship_blocked_reason: progress.ship_blocked_reason,
        order_refundable_cents: progress.total_paid_cents,
        order: found,
        progress,
        artifacts: currentArtifacts,
        quote_revisions: [],
        stage_overrides: [],
        payments: [
          {
            // Distinct tranche_id strictly bound to this order!
            id: `tr_${found.id}`,
            custom_order_id: found.id,
            payment_card_id: 'pc_01',
            amount_cents: found.paid_total_cents,
            refundable_cents: progress.total_paid_cents,
            effective_refundable_cents: progress.total_paid_cents,
            currency_code: found.currency_code,
            provider: 'paypal_ppcp',
            payment_method: 'paypal',
            provider_payment_id: `PP-CAP-${found.id}`,
            status: 'captured',
            paid_at: found.created_at,
            created_at: found.created_at,
          },
        ],
      })
    }

    if (customDetailMatch && method === 'PATCH') {
      const found = allCustomOrders().find(o => o.id === customDetailMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readRequestBody(req)
      state.capturedSpecPatches.push({ path: pathname, body })
      found.spec_json = { ...(found.spec_json || {}), ...((body.specs as Record<string, unknown>) || {}) }
      found.version += 1
      return sendJson(200, found)
    }

    const quoteMatch = /^\/admin\/custom-orders\/([^/]+)\/quote-revisions$/.exec(pathname)
    if (quoteMatch && method === 'POST') {
      const found = allCustomOrders().find(o => o.id === quoteMatch[1])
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
      const found = allCustomOrders().find(o => o.id === advanceMatch[1])
      if (!found) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readRequestBody(req)
      const targetStageNo = Number(body.target_stage_no || found.current_stage + 1)
      const progress = buildAuthoritativeProgress(found)
      const stageEval = progress.stages.find(s => s.stage_no === targetStageNo)
      if (!stageEval) return sendJson(400, { code: 'INVALID_STAGE', message: 'Invalid stage' })
      if (!stageEval.previous_stage_artifact_approved) {
        return sendJson(409, {
          code: 'PREVIOUS_STAGE_ARTIFACT_UNAPPROVED',
          message: 'Previous stage deliverable must be approved first',
        })
      }
      if (stageEval.shortfall_cents > 0 && !body.override_reason) {
        return sendJson(409, { code: 'INSUFFICIENT_PAYMENT', message: 'Shortfall exists' })
      }
      found.current_stage = targetStageNo
      found.version += 1
      return sendJson(200, { order: found })
    }

    const orderRefundMatch = /^\/admin\/custom-orders\/([^/]+)\/refunds$/.exec(pathname)
    if (orderRefundMatch && method === 'POST') {
      const targetOrderId = orderRefundMatch[1]
      const body = await readRequestBody(req)
      state.capturedRefundPosts.push({ path: pathname, body })
      state.capturedRefundKeys.push(String(body.idempotency_key || ''))
      if (String(body.tranche_id || '') !== `tr_${targetOrderId}`) {
        return sendJson(400, {
          code: 'TRANCHE_ORDER_MISMATCH',
          message: `Tranche ${String(body.tranche_id)} does not belong to ${targetOrderId}`,
        })
      }
      if (state.failNextRefundWith503) {
        state.failNextRefundWith503 = false
        return sendJson(503, { code: 'CUSTOMIZATION_UNAVAILABLE', message: 'Temporary gateway timeout' })
      }
      const created = {
        id: `ref_new_${refunds.length + 1}`,
        refund_no: `RF-20261216-00${refunds.length + 1}`,
        custom_order_id: targetOrderId,
        tranche_id: String(body.tranche_id),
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

    // Real Order Center list: excludes draft custom orders, uses native order_id (`order_9188`), supports alias search (`TAGXYZ987`, `co_01`, `INV-9001`, `#8841`), returns 3 currency totals (USD/JPY/KWD)!
    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const q = url.searchParams.get('q')?.trim().toLowerCase() || ''
      const kind = url.searchParams.get('order_kind')
      const orderStatus = url.searchParams.get('order_status')
      const paymentStatus = url.searchParams.get('payment_status')
      const fulfillmentStatus = url.searchParams.get('fulfillment_status')
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)

      // Exclude drafts (matching real order-center-query.ts)
      const activeOrShippedCustom = customOrders.filter(c => c.status !== 'draft' && c.medusa_order_id)
      const customAsOc = activeOrShippedCustom.map(toOrderCenterCustomRow)
      const standardRows = orderCenterNonCustomRows.filter(r => r.order_kind === 'standard')

      let list: Array<Record<string, unknown>> =
        kind === 'standard'
          ? [...standardRows]
          : kind === 'custom'
            ? [...customAsOc]
            : [...customAsOc, ...orderCenterNonCustomRows]

      if (orderStatus) list = list.filter(o => o.order_status === orderStatus)
      if (paymentStatus) list = list.filter(o => o.payment_status === paymentStatus)
      if (fulfillmentStatus) list = list.filter(o => o.fulfillment_status === fulfillmentStatus)
      if (q) {
        list = list.filter(o => {
          const idMatch = String(o.order_id).toLowerCase() === q
          const noMatch = String(o.order_no).toLowerCase() === q
          const dispMatch = o.display_id !== undefined && String(o.display_id) === q.replace(/^#/, '')
          const co = activeOrShippedCustom.find(c => c.medusa_order_id === o.order_id)
          const customIdMatch = co ? co.id.toLowerCase() === q : false
          const cdNoMatch = co?.cd_no ? co.cd_no.toLowerCase() === q : false
          return idMatch || noMatch || dispMatch || customIdMatch || cdNoMatch
        })
      }

      const usdRows = list.filter(o => o.amounts !== null && o.currency_code === 'usd')
      // P1-07: Include 3 currency buckets (USD/2, JPY/0, KWD/3) so we verify NO .slice(0, 2) truncation!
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
        {
          currency_code: 'jpy',
          minor_digits: 0,
          count: 1,
          total_minor: 540,
          captured_minor: 540,
          refunded_minor: 0,
          net_minor: 540,
          due_minor: 0,
          overpaid_minor: 0,
        },
        {
          currency_code: 'kwd',
          minor_digits: 3,
          count: 1,
          total_minor: 21345,
          captured_minor: 21345,
          refunded_minor: 0,
          net_minor: 21345,
          due_minor: 0,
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

    // Real `{ order }` wrapper for GET /admin/order-center/orders/:id (handles standard, invoice, AND custom via native order_id!)
    const ocDetailMatch = /^\/admin\/order-center\/orders\/([^/]+)$/.exec(pathname)
    if (ocDetailMatch && method === 'GET') {
      const targetId = ocDetailMatch[1]
      const foundNonCustom = orderCenterNonCustomRows.find(o => o.order_id === targetId)
      if (foundNonCustom) {
        return sendJson(200, {
          order: {
            ...foundNonCustom,
            custom: null,
            aliases: [{ source: 'medusa', value: foundNonCustom.order_id }],
            review_reasons: [],
          },
        })
      }
      const foundCustom = customOrders.find(c => c.medusa_order_id === targetId)
      if (foundCustom) {
        const ocRow = toOrderCenterCustomRow(foundCustom)
        const progress = buildAuthoritativeProgress(foundCustom)
        return sendJson(200, {
          order: {
            ...ocRow,
            custom: {
              custom_order_id: foundCustom.id,
              stage_no: foundCustom.current_stage,
              stage_started: foundCustom.stage_started,
              stages: progress.stages.map(s => ({
                stage_no: s.stage_no,
                threshold_minor: s.unlock_threshold_cents,
                shortfall_minor: s.shortfall_cents,
                unlocked: s.is_already_unlocked,
                blocking_reasons: s.blocking_reasons,
              })),
            },
            aliases: [
              { source: 'medusa', value: foundCustom.medusa_order_id! },
              { source: 'custom_id', value: foundCustom.id },
              ...(foundCustom.cd_no ? [{ source: 'cd_no', value: foundCustom.cd_no }] : []),
            ],
            review_reasons: [],
          },
        })
      }
      return sendJson(404, { code: 'NOT_FOUND' })
    }

    // Real `{ order }` wrapper for native GET /admin/orders/:id
    const nativeOrderMatch = /^\/admin\/orders\/([^/]+)$/.exec(pathname)
    if (nativeOrderMatch && method === 'GET') {
      const nat = nativeMedusaOrders[nativeOrderMatch[1]]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, { order: nat })
    }

    if (pathname === '/admin/shipping-fee-bills' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      return sendJson(200, { bills: [], count: 0, limit, offset })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      if (state.delayPaymentCardsUntilLogout) {
        await new Promise<void>(resolve => {
          state.releaseDelayedPaymentCards = resolve
        })
        // Re-check IAM session after logout revoked it -> return 401 late business error!
        if (iamSid && !iamSessions.has(iamSid)) {
          return sendJson(401, { code: 'UNAUTHORIZED', message: 'Session revoked during logout' })
        }
      }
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
      const q = url.searchParams.get('q')?.trim().toLowerCase() || ''
      if (state.delayCustomerSearchQuery && q === state.delayCustomerSearchQuery.toLowerCase()) {
        await new Promise<void>(resolve => {
          state.releaseDelayedCustomerSearch = resolve
        })
      }
      const allCustomers = [
        { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
        { id: 'cus_devon', email: 'devon.k@icloud.com', first_name: 'Devon', last_name: 'King' },
        { id: 'cus_paged', email: 'paged.vip@gmail.com', first_name: 'Paged', last_name: 'VIP' },
      ]
      const filtered = q
        ? allCustomers.filter(
            c =>
              c.email.toLowerCase().includes(q) ||
              `${c.first_name} ${c.last_name}`.toLowerCase().includes(q)
          )
        : allCustomers
      return sendJson(200, { customers: filtered, count: filtered.length })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, {
        products: [
          { id: 'prod_custom_pendant', title: 'Custom 3D Iced Logo Pendant (Item 233)', status: 'published' },
          { id: 'prod_standard_ring', title: 'Standard S925 Iced Ring', status: 'published' },
        ],
        count: 2,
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

    // Real backend `listInvoiceReport` search behavior: strips leading `#` ONLY, matches exact display_id or order_id!
    if (pathname === '/admin/payment-bills' && method === 'GET') {
      return sendJson(200, {
        items: [
          {
            source: 'medusa_invoice',
            ref: '9001',
            bill_key: 'medusa_invoice:9001',
            origin: 'manual',
            display_number: '9001',
            title: 'Legacy Custom Invoice #9001',
            currency_code: 'usd',
            gross_cents: 45000,
            captured_cents: 45000,
            refunded_cents: 0,
            net_cents: 45000,
            payment_status: 'paid',
            risk_status: 'clear',
            risk_reasons: [],
            gateway: 'pp_paypal_paypal',
            transaction_id: 'PP-9001',
            paypal_order_id: 'PP-ORD-9001',
            recipient_email: 'inv9001@example.com',
            payer_email: 'inv9001@example.com',
            customer_name: 'Buyer 9001',
            created_at: '2026-12-10T09:00:00.000Z',
            paid_at: '2026-12-10T09:15:00.000Z',
            time_basis: 'capture_settled_at',
            created_by: 'usr_super',
            medusa_order_id: 'order_inv_9001',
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
          today_paid_gross_cents: 45000,
          today_by_source: {
            medusa_invoice: { count: 1, gross_cents: 45000 },
            woo_legacy: { count: 0, gross_cents: 0 },
          },
          filtered_count: 1,
          filtered_paid_count: 1,
          filtered_paid_gross_cents: 45000,
          filtered_refunded_cents: 0,
          filtered_review_count: 0,
        },
      })
    }

    if (pathname === '/admin/payment-bills/medusa_invoice/9001' && method === 'GET') {
      return sendJson(200, {
        source: 'medusa_invoice',
        ref: '9001',
        bill_key: 'medusa_invoice:9001',
        origin: 'manual',
        display_number: '9001',
        title: 'Legacy Custom Invoice #9001',
        currency_code: 'usd',
        gross_cents: 45000,
        captured_cents: 45000,
        refunded_cents: 0,
        net_cents: 45000,
        payment_status: 'paid',
        risk_status: 'clear',
        risk_reasons: [],
        gateway: 'pp_paypal_paypal',
        transaction_id: 'PP-9001',
        paypal_order_id: 'PP-ORD-9001',
        recipient_email: 'inv9001@example.com',
        payer_email: 'inv9001@example.com',
        customer_name: 'Buyer 9001',
        created_at: '2026-12-10T09:00:00.000Z',
        paid_at: '2026-12-10T09:15:00.000Z',
        time_basis: 'capture_settled_at',
        created_by: 'usr_super',
        medusa_order_id: 'order_inv_9001',
        woo_order_number: null,
        capabilities: {
          can_copy_payment_url: false,
          can_edit_contact: false,
          can_resend: false,
          can_void: false,
          can_manage_payment_limit: false,
          can_export_pdf: true,
        },
        note: null,
        creator_name: 'Wilson',
        order_status: 'completed',
        items: [{ title: 'Legacy Custom Invoice #9001', quantity: 1, unit_price_cents: 45000, total_cents: 45000 }],
        billing_address: null,
        shipping_address: null,
        payment_url: null,
        contact_version: 1,
        no_ocean_limit: false,
        attempts: [],
        payments: [],
        captures: [],
        refunds: [],
        ocean_verified_receipt: null,
        notifications: [],
        receipt_events: [],
        legacy_receipt_review: false,
        audit_history: [],
        audit_next_cursor: null,
      })
    }

    if (pathname === '/admin/invoices' && method === 'GET') {
      const rawSearch = url.searchParams.get('search')?.trim() || ''
      const clean = rawSearch.replace(/^#/, '')
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)
      const list = clean
        ? legacyInvoices.filter(inv => String(inv.display_id) === clean || inv.id === clean)
        : legacyInvoices
      return sendJson(200, {
        invoices: list.slice(offset, offset + limit),
        count: list.length,
        limit,
        offset,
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

test('Admin Console Phase 1 R3 + 365D Staff IAM E2E Suite (Real Backend Contracts + All Independent Regressions)', async t => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const baseUrl = `http://localhost:${adminPort}`
  const expectedBffSecret = 'e2e-staff-console-bff-secret-264'
  const { server: mockServer, state } = createRealContractMockMedusa({
    consoleOrigin: baseUrl,
    expectedBffSecret,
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
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: baseUrl,
        STAFF_CONSOLE_BFF_SECRET: expectedBffSecret,
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
        NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH: 'true',
      },
      stdio: 'pipe',
    })

    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)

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

    await t.test('1. Standalone 365D IAM (Feishu) login/refresh/logout loop, CSRF guard, iam_error alerts & emergency fallback', async () => {
      // 1a. Unauthenticated navigation to /orders redirects to /login?returnTo=%2Forders
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      assert.ok(page.url().includes('/login'))
      await assertNoOverflowOrBlur('Login Page 1440x900')

      // Primary 365D IAM button routes through console BFF /api/auth/iam/start (NOT native Medusa /app)
      await page.waitForSelector('[data-testid="login-feishu-iam-link"]')
      const iamHref = await page.locator('[data-testid="login-feishu-iam-link"]').getAttribute('href')
      assert.equal(
        iamHref,
        '/api/auth/iam/start?returnTo=%2Forders',
        `Expected console BFF IAM start href with returnTo=/orders, got ${iamHref}`
      )

      // 1b. password_login_enabled=false completely hides emergency password form
      state.iamConfig.password_login_enabled = false
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="login-password-hidden-notice"]')
      assert.equal(await page.locator('[data-testid="login-form"]').count(), 0)
      assert.equal(await page.locator('[data-testid="login-emergency-password-toggle"]').count(), 0)
      assert.equal(await page.locator('#login-email').count(), 0)
      state.iamConfig.password_login_enabled = true

      // 1c. iam_error=access_pending alert renders clear bilingual guidance
      await page.goto(`${baseUrl}/login?iam_error=access_pending`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="login-access-pending"]')
      const pendingText = await page.locator('[data-testid="login-access-pending"]').textContent()
      assert.ok(
        pendingText?.includes('365D IAM') && pendingText?.includes('超级管理员'),
        `Expected clear 365D IAM access_pending guidance, got: ${pendingText}`
      )

      // 1d. Callback with missing/mismatched console_tx is rejected -> /login?iam_error=invalid_state & tx cookie cleared
      await context.addCookies([
        {
          name: 'd4u_console_iam_tx',
          value: 'stale_wrong_tx',
          url: baseUrl,
          httpOnly: true,
          sameSite: 'Lax',
        },
      ])
      await page.goto(`${baseUrl}/api/auth/iam/callback?code=unknown_handoff`, {
        waitUntil: 'networkidle',
      })
      assert.ok(
        page.url().includes('/login?iam_error=invalid_state'),
        `Expected invalid_state redirect on bad callback, got ${page.url()}`
      )
      await page.waitForSelector('[data-testid="login-iam-error"]')
      const cookiesAfterBadCb = await context.cookies(baseUrl)
      assert.equal(
        cookiesAfterBadCb.find(c => c.name === 'd4u_console_iam_tx'),
        undefined,
        'd4u_console_iam_tx MUST be cleared unconditionally after failed callback'
      )

      // 1e. Full standalone 365D IAM Feishu login loop returning directly to /orders
      state.capturedIamStartCalls.length = 0
      state.capturedExchangeCalls.length = 0
      state.capturedIamAdminAuthChecks.length = 0
      state.capturedIamLogoutCalls.length = 0
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="login-feishu-iam-link"]')
      await page.click('[data-testid="login-feishu-iam-link"]')
      await page.waitForURL(u => u.pathname === '/orders')
      await page.waitForSelector('[data-testid="orders-table"]')

      // Verify start & console/exchange contract
      assert.equal(state.capturedIamStartCalls.length, 1)
      assert.equal(state.capturedIamStartCalls[0].client, 'console')
      assert.equal(state.capturedIamStartCalls[0].returnTo, '/orders')
      assert.ok((state.capturedIamStartCalls[0].consoleTx || '').length >= 32)

      assert.equal(state.capturedExchangeCalls.length, 1)
      assert.equal(state.capturedExchangeCalls[0].console_tx, state.capturedIamStartCalls[0].consoleTx)
      assert.equal(state.capturedExchangeCalls[0].bffSecret, expectedBffSecret)
      assert.equal(state.capturedExchangeCalls[0].origin, baseUrl)

      // Verify HttpOnly d4u_console_iam_sid cookie set & tx/emergency cookies absent
      const cookiesAfterIamLogin = await context.cookies(baseUrl)
      const iamSidCookie = cookiesAfterIamLogin.find(c => c.name === 'd4u_console_iam_sid')
      assert.ok(iamSidCookie, 'Expected d4u_console_iam_sid cookie after IAM callback')
      assert.equal(iamSidCookie.httpOnly, true)
      assert.equal(iamSidCookie.sameSite, 'Lax')
      assert.equal(cookiesAfterIamLogin.find(c => c.name === 'd4u_console_iam_tx'), undefined)
      assert.equal(cookiesAfterIamLogin.find(c => c.name === 'd4u_admin_token'), undefined)

      // Verify /api/admin/* & /api/auth/session forwarded d4u_staff_iam_sid Cookie + BFF secret + Origin and ZERO Authorization Bearer!
      assert.ok(
        state.capturedIamAdminAuthChecks.length >= 2,
        'Expected authenticated IAM upstream calls for session and /api/admin/*'
      )
      for (const check of state.capturedIamAdminAuthChecks) {
        assert.equal(check.authorization, '', `IAM request to ${check.path} MUST NOT send Authorization header`)
        assert.ok(check.cookie.includes(`d4u_staff_iam_sid=${iamSidCookie.value}`))
        assert.equal(check.bffSecret, expectedBffSecret)
        assert.equal(check.origin, baseUrl)
      }

      // Verify sidebar displays clean 365D IAM profile (display_name + email ONLY; NO auth badge, NO Switch 365D Apps link, NO sidebar locale toggle)
      await page.waitForSelector('[data-testid="staff-profile-name"]')
      assert.equal(await page.locator('[data-testid="staff-profile-name"]').textContent(), 'Wilson IAM')
      assert.equal(await page.locator('[data-testid="staff-profile-email"]').textContent(), 'wilson.iam@365d4u.com')
      assert.equal(await page.locator('[data-testid="staff-auth-badge"]').count(), 0)
      assert.equal(await page.locator('[data-testid="switch-365d-apps-link"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sidebar-locale-toggle"]').count(), 0)
      const iamSidebarText = await page.locator('[data-testid="admin-sidebar"]').innerText()
      assert.equal(iamSidebarText.includes('365D IAM 已认证'), false)
      assert.equal(iamSidebarText.includes('365D IAM Verified'), false)
      assert.equal(iamSidebarText.includes('切换 365D 应用'), false)
      assert.equal(iamSidebarText.includes('Switch 365D Apps'), false)

      // 1f. Silent TTL refresh via x-d4u-staff-iam-max-age-ms updates browser cookie expiration
      const prevExpires = iamSidCookie.expires
      state.nextRefreshMaxAgeMs = 7_200_000 // 2 hours (longer than initial 1 hour)
      const refreshProbeRes: Response = await fetch(`${baseUrl}/api/admin/custom-orders/context`, {
        headers: { Cookie: `d4u_console_iam_sid=${iamSidCookie.value}` },
      })
      assert.equal(refreshProbeRes.status, 200)
      const refreshSetCookie = refreshProbeRes.headers.get('set-cookie') || ''
      assert.match(
        refreshSetCookie,
        /d4u_console_iam_sid=.*Max-Age=7200/,
        `Expected refreshed d4u_console_iam_sid Set-Cookie with Max-Age=7200, got: ${refreshSetCookie}`
      )
      assert.ok(prevExpires > 0)

      // 1g. BFF CSRF same-origin enforcement rejects cross-origin POSTs with 403 CSRF_FORBIDDEN
      for (const endpoint of ['/api/admin/custom-orders', '/api/auth/logout', '/api/auth/login']) {
        const csrfRes: Response = await fetch(`${baseUrl}${endpoint}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.attacker.example',
            Cookie: `d4u_console_iam_sid=${iamSidCookie.value}`,
          },
          body: JSON.stringify({}),
        })
        assert.equal(csrfRes.status, 403, `Expected 403 CSRF_FORBIDDEN on cross-origin POST ${endpoint}`)
        const csrfJson = (await csrfRes.json()) as { code?: string }
        assert.equal(csrfJson.code, 'CSRF_FORBIDDEN')
      }

      // 1h. Click Sign Out in sidebar -> verify clean staff dropdown & revoke upstream IAM session via /auth/staff/iam/logout
      await page.click('[data-testid="staff-menu-trigger"]')
      assert.equal(await page.locator('[data-testid="staff-menu-switch-apps"]').count(), 0)
      await page.click('[data-testid="staff-logout-btn"]')
      await page.waitForURL(u => u.pathname === '/login')
      assert.equal(state.capturedIamLogoutCalls.length, 1)
      assert.equal(state.capturedIamLogoutCalls[0].bffSecret, expectedBffSecret)
      assert.equal(state.capturedIamLogoutCalls[0].origin, baseUrl)
      assert.ok(state.revokedIamSids.has(iamSidCookie.value), 'Upstream IAM session sid must be revoked')
      const cookiesAfterLogout = await context.cookies(baseUrl)
      assert.equal(cookiesAfterLogout.find(c => c.name === 'd4u_console_iam_sid'), undefined)

      // 1i. Emergency password fallback flows: PASSWORD_LOGIN_DISABLED, null-grant pending, and superadmin login
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      assert.ok(page.url().includes('/login'))
      await page.waitForSelector('[data-testid="login-preferences-menu"]')
      await expandEmergencyPassword(page)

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

      // Superadmin emergency password login -> honors returnTo=/orders & keeps clean sidebar
      await page.fill('#login-email', 'wilson@365d4u.com')
      await page.fill('#login-password', 'secret123')
      await page.click('[data-testid="login-submit"]')
      await page.waitForSelector('[data-testid="orders-table"]')
      assert.equal(await page.locator('[data-testid="staff-auth-badge"]').count(), 0)
      assert.equal(await page.locator('[data-testid="switch-365d-apps-link"]').count(), 0)
      assert.equal(await page.locator('[data-testid="sidebar-locale-toggle"]').count(), 0)

      // Native Medusa /app link is retired from the sidebar
      assert.equal(await page.locator('[data-testid="superadmin-medusa-link"]').count(), 0)
    })

    await t.test('1b. Sidebar bottom-left user avatar menu switches language & Light/Dark/System theme with reload persistence (topbar stays clean)', async () => {
      // Content area top header MUST NOT render a preferences icon button
      assert.equal(await page.locator('[data-testid="topbar-preferences-menu"]').count(), 0)
      assert.equal(await page.locator('header [data-testid="topbar-preferences-menu"]').count(), 0)

      // Initial state: Light mode, zh-CN
      assert.equal(
        await page.evaluate(() => document.documentElement.classList.contains('dark')),
        false
      )

      // Switch language zh-CN -> English without page reload via sidebar user avatar menu
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      assert.equal(await page.locator('[data-testid="pref-lang-zh"]').getAttribute('data-active'), 'true')
      assert.equal(await page.locator('[data-testid="pref-theme-light"]').getAttribute('data-active'), 'true')
      assert.equal(await page.locator('[data-testid="staff-logout-btn"]').isVisible(), true)
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="nav-dashboard"]')?.textContent?.includes('Dashboard')
      )

      // Switch Light -> Dark
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      assert.equal(await page.locator('[data-testid="pref-lang-en"]').getAttribute('data-active'), 'true')
      await page.click('[data-testid="pref-theme-dark"]')
      const darkState = await page.evaluate(() => ({
        hasDark: document.documentElement.classList.contains('dark'),
        colorScheme: document.documentElement.style.colorScheme,
        stored: window.localStorage.getItem('d4u_admin_theme'),
      }))
      assert.deepEqual(darkState, { hasDark: true, colorScheme: 'dark', stored: 'dark' })

      // Reload page -> both .dark class AND English locale MUST persist across reload
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="orders-table"]')
      const persistedDark = await page.evaluate(() => ({
        hasDark: document.documentElement.classList.contains('dark'),
        colorScheme: document.documentElement.style.colorScheme,
        stored: window.localStorage.getItem('d4u_admin_theme'),
      }))
      assert.deepEqual(persistedDark, { hasDark: true, colorScheme: 'dark', stored: 'dark' })
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="nav-dashboard"]')?.textContent?.includes('Dashboard')
      )

      // Verify collapsed sidebar mode also opens the user avatar menu cleanly inside viewport
      await page.click('[data-testid="sidebar-trigger"]')
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="admin-sidebar"]')?.getAttribute('data-state') === 'collapsed'
      )
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      const collapsedMenuBox = await page.locator('[data-testid="staff-menu-content"]').boundingBox()
      const viewportSize = page.viewportSize()
      assert.ok(collapsedMenuBox && viewportSize, 'Expected collapsed avatar menu bounding box')
      assert.ok(collapsedMenuBox.x >= 0 && collapsedMenuBox.y >= 0, 'Collapsed menu must not clip top/left')
      assert.ok(
        collapsedMenuBox.x + collapsedMenuBox.width <= viewportSize.width &&
          collapsedMenuBox.y + collapsedMenuBox.height <= viewportSize.height,
        'Collapsed menu must fit within viewport'
      )
      // Switch back to 简体中文 while in collapsed mode, then re-expand sidebar
      await page.click('[data-testid="pref-lang-zh"]')
      await page.click('[data-testid="sidebar-trigger"]')
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="admin-sidebar"]')?.getAttribute('data-state') === 'expanded'
      )
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="nav-dashboard"]')?.textContent?.includes('工作台')
      )

      // Switch Dark -> System & verify matchMedia dark/light responsiveness
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-theme-system"]')
      assert.equal(await page.evaluate(() => window.localStorage.getItem('d4u_admin_theme')), 'system')
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true)

      await page.emulateMedia({ colorScheme: 'light' })
      await page.waitForFunction(() => !document.documentElement.classList.contains('dark'))
      assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), 'light')

      // Restore explicit Light mode for subsequent tests
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-theme-light"]')
      assert.equal(await page.evaluate(() => window.localStorage.getItem('d4u_admin_theme')), 'light')
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false)
    })

    await t.test('2. Orders: 3+ currency buckets (USD/JPY/KWD), mixed-currency cards, zero raw English enum leak, native #8841 & Policy B Sheet', async () => {
      // P1-07: Mixed-currency open cards ($100 USD + €50 EUR) MUST NOT merge into $150.00
      const openPendingText = await page.locator('[data-testid="orders-open-cards-pending"]').textContent()
      assert.ok(openPendingText?.includes('$100.00'), `Expected $100.00 in open cards summary, got ${openPendingText}`)
      assert.ok(openPendingText?.includes('EUR 50.00'), `Expected EUR 50.00 in open cards summary, got ${openPendingText}`)
      assert.ok(!openPendingText?.includes('$150.00'), `Must NEVER merge USD+EUR into $150.00! Got ${openPendingText}`)

      // P1-07: All 3 currency buckets MUST render (NO .slice(0, 2) silent truncation!)
      const totalsText = await page.locator('[data-testid="orders-currency-totals"]').textContent()
      assert.ok(totalsText?.includes('$'), `Expected USD bucket ($) in ${totalsText}`)
      assert.ok(totalsText?.includes('JPY 540'), `Expected JPY 540 bucket in ${totalsText}`)
      assert.ok(totalsText?.includes('KWD 21.345'), `Expected 3rd bucket KWD 21.345 in ${totalsText}`)

      // P2-3: Zero raw English enum leaks like "标准履约 · unfulfilled" in zh-CN table
      const tableText = await page.locator('[data-testid="orders-table"]').textContent()
      assert.ok(!tableText?.includes('unfulfilled'), `Raw enum 'unfulfilled' leaked into zh-CN orders table`)

      // P1-07: Unpriced row #9009 shows 待核对
      const unpricedRowText = await page.locator('[data-testid="order-row-#9009"]').textContent()
      assert.ok(unpricedRowText?.includes('待核对'), 'Unpriced order must show 待核对, never $0 paid')

      // P1-06: Standard order #8841 `{ order }` unwrap + native Medusa items/address
      await page.click('[data-testid="order-row-#8841"]')
      await page.waitForSelector('[data-testid="native-order-items"]')
      const nativeItemsText = await page.locator('[data-testid="native-order-items"]').textContent()
      assert.ok(nativeItemsText?.includes('Fully Iced 360 Cross Pendant'))
      const nativeAddrText = await page.locator('[data-testid="native-order-address"]').textContent()
      assert.ok(nativeAddrText?.includes('742 Evergreen Terrace'))
      await page.keyboard.press('Escape')

      // P1-08: Selecting conflicting fulfillment=shipped BEFORE switching to ready-to-ship tabs MUST NOT leak shipped orders!
      await page.click('[data-testid="orders-fulfillment-filter"]')
      await page.getByRole('option', { name: '已发货' }).click()
      await page.waitForSelector('[data-testid="order-row-CO-20261210-006"]')

      await page.click('[data-testid="tab-orders-standard-ready"]')
      await page.waitForSelector('[data-testid="order-row-#8841"]')
      assert.equal(await page.locator('[data-testid="order-row-CO-20261210-006"]').count(), 0)

      await page.click('[data-testid="tab-orders-custom-ready"]')
      await page.waitForSelector('[data-testid="order-row-CO-20261214-009"]')
      assert.equal(
        await page.locator('[data-testid="order-row-CO-20261210-006"]').count(),
        0,
        'Shipped order CO-20261210-006 MUST NOT appear in custom_ready tab even after selecting shipped filter!'
      )
      await page.click('[data-testid="tab-orders-all"]')
      await page.waitForSelector('[data-testid="order-row-CO-20261216-018"]')

      // Capture 2x DPR screenshot #1: All Orders + Custom Order authoritative Policy B Sheet open
      state.capturedCustomOrderGets.length = 0
      await page.click('[data-testid="order-row-CO-20261216-018"]')
      await page.waitForSelector('[data-testid="sheet-authoritative-stages"]')
      const stagesText = await page.locator('[data-testid="sheet-authoritative-stages"]').textContent()
      assert.ok(stagesText?.includes('$356.00'), `Expected Policy B S2 $356.00, got ${stagesText}`)
      assert.ok(stagesText?.includes('$740.00'), `Expected Policy B S3 $740.00, got ${stagesText}`)
      assert.ok(stagesText?.includes('$360.00'), `Expected Policy B S3 shortfall $360.00, got ${stagesText}`)

      // P1-08: Footer link MUST carry true custom PK `co_01`, NEVER native `order_9188`!
      const sheetLink = await page
        .locator('[data-testid="sheet-open-custom-fulfillment-link"]')
        .getAttribute('href')
      assert.equal(sheetLink, '/orders/custom?orderId=co_01', `Footer link used wrong ID: ${sheetLink}`)
      assert.ok(
        !state.capturedCustomOrderGets.includes('order_9188'),
        `Native order_9188 must NEVER be sent to /admin/custom-orders/:id!`
      )

      await page.waitForTimeout(250)
      await assertNoOverflowOrBlur('All Orders + Sheet 1440x900')
      await page.screenshot({ path: ORDERS_SCREENSHOT, fullPage: false })
      await page.keyboard.press('Escape')

      // Verify 1280x800 zero overflow
      await page.setViewportSize({ width: 1280, height: 800 })
      await assertNoOverflowOrBlur('All Orders 1280x800')
      await page.setViewportSize({ width: 1440, height: 900 })
    })

    await t.test('3. Double-ID CommandSearch: alias TAGXYZ987 -> co_01 (never order_9188) & INV-9001 -> search=9001 + browser Back clears URL params', async () => {
      // Start on /orders/custom (no ?orderId) so CommandSearch pushes /orders/custom?orderId=co_01 in-place and goBack() pops it in-place!
      await page.click('[data-testid="nav-orders-custom"]')
      await page.waitForURL(u => u.pathname === '/orders/custom' && !u.searchParams.has('orderId'))
      await page.waitForSelector('[data-testid="custom-kanban-board"]')

      state.capturedCustomOrderGets.length = 0
      await page.click('[data-testid="global-search-trigger"]')
      await page.fill('[data-testid="command-search-input"]', 'TAGXYZ987')
      // Server-matched alias hit MUST NOT be dropped by client-side cmdk fuzzy filtering!
      await page.waitForSelector('[data-testid="command-hit-CO-20261216-018"]')
      await page.click('[data-testid="command-hit-CO-20261216-018"]')
      await page.waitForURL(u => u.pathname === '/orders/custom' && u.searchParams.get('orderId') === 'co_01')
      await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="fulfillment-sheet-order-no"]')?.textContent?.trim() ===
          'CO-20261216-018'
      )
      const openedNo = await page.locator('[data-testid="fulfillment-sheet-order-no"]').textContent()
      assert.equal(openedNo?.trim(), 'CO-20261216-018')
      assert.ok(
        !state.capturedCustomOrderGets.includes('order_9188'),
        `CommandSearch must NEVER request /admin/custom-orders/order_9188`
      )

      // P1-08: Browser Back removing ?orderId in-place MUST close custom-fulfillment-sheet!
      await page.goBack()
      await page.waitForURL(u => u.pathname === '/orders/custom' && !u.searchParams.has('orderId'))
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="custom-fulfillment-sheet"]').length === 0
      )

      // CommandSearch INV-9001 now routes directly to /payment-bills?bill=medusa_invoice:9001 (not /orders/legacy)
      await page.click('[data-testid="global-search-trigger"]')
      await page.fill('[data-testid="command-search-input"]', 'INV-9001')
      await page.waitForSelector('[data-testid="command-hit-INV-9001"]')
      await page.click('[data-testid="command-hit-INV-9001"]')
      await page.waitForURL(
        u =>
          u.pathname === '/payment-bills' &&
          u.searchParams.get('bill') === 'medusa_invoice:9001'
      )
      await page.waitForSelector('[data-testid="payment-bill-detail-sheet"]')
      const sheetText = await page.locator('[data-testid="payment-bill-detail-sheet"]').textContent()
      assert.ok(sheetText?.includes('#9001'), `Expected #9001 in detail sheet, got ${sheetText}`)
      await page.keyboard.press('Escape')
    })

    await t.test('4. Custom Kanban: Policy B, delayed switch-order race, quote revision, explicit null spec, parallel artifact lock & 2x screenshot', async () => {
      await page.click('[data-testid="nav-orders-custom"]')
      await page.waitForSelector('[data-testid="custom-kanban-board"]')
      await page.waitForTimeout(350)
      const card018Text = await page.locator('[data-testid="kanban-card-CO-20261216-018"]').textContent()
      assert.ok(card018Text?.includes('$360'), `Expected Policy B next-stage shortfall $360 on card, got ${card018Text}`)
      assert.ok(!card018Text?.includes('差 $4'), 'Must never display old hardcoded 30% $4 shortfall!')
      const card042Text = await page.locator('[data-testid="kanban-card-CO-20261215-042"]').textContent()
      assert.ok(card042Text?.includes('$900'), `Expected net paid $900 after $200 refund, got ${card042Text}`)
      await assertNoOverflowOrBlur('Custom Kanban 1440x900')
      await page.screenshot({ path: KANBAN_SCREENSHOT, fullPage: false })

      // P1-01: Delayed switch-order race
      state.delayOrderId = 'co_01'
      await page.click('[data-testid="kanban-card-CO-20261216-018"]')
      await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
      await page.keyboard.press('Escape')
      await page.click('[data-testid="kanban-card-CO-20261215-042"]')
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="fulfillment-sheet-order-no"]')?.textContent?.trim() ===
          'CO-20261215-042'
      )
      state.delayOrderId = null
      state.releaseDelayedOrder?.()
      await page.waitForTimeout(250)
      const boundOrderNo = await page.locator('[data-testid="fulfillment-sheet-order-no"]').textContent()
      assert.equal(boundOrderNo?.trim(), 'CO-20261215-042', 'Delayed co_01 response must not overwrite co_02!')

      // P1-03: Quote revision + crm_message_ref
      await page.click('[data-testid="sheet-tab-quote"]')
      assert.equal(
        await page.locator('[data-testid="quote-agreed-checkbox"]').getAttribute('data-state'),
        'unchecked'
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

      // P2-1 & P2-4: Parallel artifact review lock (art_02 & art_03 on co_01) + superseded reload silence + approved state after reload!
      // Run BEFORE the intentional 503 reload test so Sonner has zero prior warning toasts on screen!
      await page.keyboard.press('Escape')
      await page.click('[data-testid="kanban-card-CO-20261216-018"]')
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="fulfillment-sheet-order-no"]')?.textContent?.trim() ===
          'CO-20261216-018'
      )
      await page.click('[data-testid="sheet-tab-artifacts"]')
      await page.waitForSelector('[data-testid="approve-artifact-art_02"]')
      await page.waitForSelector('[data-testid="approve-artifact-art_03"]')

      // P2-3: Artifact kind uses translated label (3D 建模渲染图, NOT cad_3d_render)
      const artTabBefore = await page.locator('[data-testid="custom-fulfillment-sheet"]').textContent()
      assert.ok(artTabBefore?.includes('3D 建模渲染图'), 'Expected translated artifact kind 3D 建模渲染图')
      assert.ok(!artTabBefore?.includes('cad_3d_render'), 'Raw enum cad_3d_render must not leak in zh-CN')

      state.capturedArtifactReviews.length = 0
      state.delayArtifactReviewIds.add('art_02')
      state.delayArtifactReviewIds.add('art_03')

      await page.fill('[data-testid="artifact-evidence-art_02"]', 'WhatsApp confirmed CAD v1')
      await page.fill('[data-testid="artifact-evidence-art_03"]', 'WhatsApp confirmed side view')

      await page.click('[data-testid="approve-artifact-art_02"]')
      await page.click('[data-testid="approve-artifact-art_03"]')
      await page.waitForTimeout(150)
      assert.equal(
        await page.locator('[data-testid="approve-artifact-art_02"]').isDisabled(),
        true,
        'art_02 button MUST remain disabled while art_02 review is still in flight (independent Set lock)!'
      )
      assert.equal(
        await page.locator('[data-testid="approve-artifact-art_03"]').isDisabled(),
        true,
        'art_03 button MUST be disabled while in flight'
      )

      // Release art_02 while holding its reload, then release art_03 so art_03's reload supersedes art_02's reload!
      state.delayOrderId = 'co_01'
      state.delayArtifactReviewIds.clear()
      state.artifactReviewReleases.get('art_02')?.()
      await page.waitForTimeout(150)
      const releaseFirstReload = state.releaseDelayedOrder
      state.delayOrderId = null
      const latestReloadDone = page.waitForResponse(async res => {
        if (
          !res.url().includes('/api/admin/custom-orders/co_01') ||
          res.request().method() !== 'GET' ||
          res.status() !== 200
        ) {
          return false
        }
        try {
          const json = (await res.json()) as { artifacts?: Array<{ id: string; review_status?: string }> }
          const a2 = json.artifacts?.find(a => a.id === 'art_02')
          const a3 = json.artifacts?.find(a => a.id === 'art_03')
          return a2?.review_status === 'approved' && a3?.review_status === 'approved'
        } catch {
          return false
        }
      })
      state.artifactReviewReleases.get('art_03')?.()
      releaseFirstReload?.()
      await latestReloadDone
      await page.waitForSelector('[data-testid="sheet-tab-artifacts"]')
      await page.click('[data-testid="sheet-tab-artifacts"]')
      await page.waitForFunction(() => {
        const sheet = document.querySelector('[data-testid="custom-fulfillment-sheet"]')
        if (!sheet) return false
        const noApproveBtns =
          sheet.querySelectorAll('[data-testid="approve-artifact-art_02"]').length === 0 &&
          sheet.querySelectorAll('[data-testid="approve-artifact-art_03"]').length === 0
        const confirmedMatches = (sheet.textContent || '').match(/已确认/g) || []
        return noApproveBtns && confirmedMatches.length >= 3
      })

      // Positively assert reloaded artifact payload & rendered cards for BOTH art_02 and art_03!
      const reloadedArts = state.lastDetailArtifactsByOrder.get('co_01') || []
      const reloadedArt02 = reloadedArts.find(a => a.id === 'art_02')
      const reloadedArt03 = reloadedArts.find(a => a.id === 'art_03')
      assert.equal(reloadedArt02?.review_status, 'approved', 'Reloaded art_02 MUST have review_status=approved')
      assert.equal(reloadedArt03?.review_status, 'approved', 'Reloaded art_03 MUST have review_status=approved')
      assert.ok(Boolean(reloadedArt02?.reviewed_at), 'Reloaded art_02 MUST have non-empty reviewed_at')
      assert.ok(Boolean(reloadedArt02?.customer_confirmed_at), 'Reloaded art_02 MUST have non-empty customer_confirmed_at')
      assert.ok(Boolean(reloadedArt03?.reviewed_at), 'Reloaded art_03 MUST have non-empty reviewed_at')
      assert.ok(Boolean(reloadedArt03?.customer_confirmed_at), 'Reloaded art_03 MUST have non-empty customer_confirmed_at')

      const artSheetTextAfter = await page.locator('[data-testid="custom-fulfillment-sheet"]').textContent()
      assert.ok(artSheetTextAfter?.includes('3D 建模渲染稿 v1'), 'Expected art_02 card rendered')
      assert.ok(artSheetTextAfter?.includes('3D 侧面厚度视图 v2'), 'Expected art_03 card rendered')
      assert.ok(
        !artSheetTextAfter?.includes('客户要求修改'),
        'Approved art_02/art_03 MUST NOT render as 客户要求修改!'
      )

      // Assert ZERO false-positive "刷新详情失败" warning when first reload was superseded!
      const bodyTextAfterParallel = await page.locator('body').textContent()
      assert.ok(
        !bodyTextAfterParallel?.includes('写入已成功，但刷新详情失败'),
        'Superseded reload MUST NOT show refresh-failed warning toast!'
      )

      const art02Posts = state.capturedArtifactReviews.filter(r => r.path.endsWith('/art_02/review'))
      const art03Posts = state.capturedArtifactReviews.filter(r => r.path.endsWith('/art_03/review'))
      assert.equal(art02Posts.length, 1, `Expected exactly 1 POST for art_02, got ${art02Posts.length}`)
      assert.equal(art03Posts.length, 1, `Expected exactly 1 POST for art_03, got ${art03Posts.length}`)
      assert.equal(art02Posts[0].body.decision, 'approved')
      assert.equal(art03Posts[0].body.decision, 'approved')

      // P1-14: Explicit null spec clear + P2-1: 503 post-write reload shows Retry button above kept detail!
      await page.click('[data-testid="sheet-tab-specs"]')
      await page.fill('[data-testid="spec-engraving-input"]', '')
      state.failNextCustomDetailGet503 = true
      await page.click('[data-testid="save-specs-submit"]')
      await page.waitForSelector('[data-testid="fulfillment-sheet-retry-reload"]')
      assert.equal(state.capturedSpecPatches.length, 1)
      assert.equal((state.capturedSpecPatches[0].body.specs as Record<string, unknown>).engraving_text, null)
      // Clicking Retry button reloads detail and clears the warning banner
      await page.click('[data-testid="fulfillment-sheet-retry-reload"]')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="fulfillment-sheet-retry-reload"]').length === 0
      )
      // P2-3: Payment tranche badge in Quote tab uses translated Chinese status (已入账, NOT captured)
      await page.click('[data-testid="sheet-tab-quote"]')
      const quoteTabText = await page.locator('[data-testid="custom-fulfillment-sheet"]').textContent()
      assert.ok(quoteTabText?.includes('已入账'), 'Expected translated tranche status 已入账')
      assert.ok(!quoteTabText?.includes('captured'), 'Raw enum captured must not leak in zh-CN')
      await page.keyboard.press('Escape')
    })

    await t.test('5. Payment Cards: delayed spec preserves manual deposit, clearing ref product resets auto-fill, shipped excluded, same-customer re-select keeps payables, >100 pagination, Ocean == $1,000 & locale toggle', async () => {
      await page.click('[data-testid="nav-orders-payment-cards"]')
      await page.waitForSelector('[data-testid="inline-draft-form"]')
      assert.equal(
        await page.locator('[data-testid="default-sku-badge"]').count(),
        0,
        'Internal SKU badge must not be rendered on the Create Custom Draft card'
      )

      const historyText = await page.locator('[data-testid="payment-cards-history-table"]').textContent()
      assert.ok(historyText?.includes('支付处理中'), 'processing card must show 支付处理中, never 已作废')

      // Select Marcus
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payables-list"]')

      // P1-11: Shipped refunded order CO-20261210-006 MUST be excluded from payables!
      assert.equal(
        await page.locator('[data-testid="payable-check-CO-20261210-006"]').count(),
        0,
        'Shipped order with partial refund MUST NOT appear in payables list!'
      )

      // P1-10: Re-selecting the SAME customer MUST NOT clear payables!
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForTimeout(200)
      assert.ok(
        (await page.locator('[data-testid="payable-check-CO-20261216-018"]').count()) === 1,
        'Re-selecting same customer must preserve payables list'
      )

      // P1-11: Delayed product spec MUST NOT overwrite manually typed deposit 88.88 & total 1500.00!
      state.delayProductSpec = true
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /Custom 3D Iced Logo Pendant/i }).click()
      await page.fill('[data-testid="draft-deposit-input"]', '88.88')
      await page.fill('[data-testid="draft-total-input"]', '1500.00')
      state.delayProductSpec = false
      state.releaseDelayedProductSpec?.()
      await page.waitForTimeout(250)
      assert.equal(
        await page.inputValue('[data-testid="draft-deposit-input"]'),
        '88.88',
        'Delayed product spec response MUST NOT overwrite manual deposit 88.88!'
      )
      assert.equal(
        await page.inputValue('[data-testid="draft-total-input"]'),
        '1500.00',
        'Delayed product spec response MUST NOT overwrite manual total 1500.00!'
      )

      // P1-10: Auto-fill from ref product clears when switching to 'none'
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /不关联参考款/i }).click()
      await page.waitForTimeout(150)
      assert.equal(await page.inputValue('[data-testid="draft-title-input"]'), '')

      // P1-10: Cancelling ref product BEFORE delayed spec returns MUST immediately clear auto-filled title!
      await page.fill('[data-testid="card-customer-search-input"]', 'devon')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-devon.k@icloud.com"]')
      await page.waitForSelector('[data-testid="payable-check-CO-20261215-042"]')

      state.delayProductSpec = true
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /Custom 3D Iced Logo Pendant/i }).click()
      assert.ok(
        (await page.inputValue('[data-testid="draft-title-input"]')).includes('Custom 3D Iced Logo Pendant')
      )
      // Cancel to 'none' while spec is STILL in flight -> title MUST clear immediately!
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /不关联参考款/i }).click()
      state.delayProductSpec = false
      state.releaseDelayedProductSpec?.()
      await page.waitForTimeout(150)
      assert.equal(
        await page.inputValue('[data-testid="draft-title-input"]'),
        '',
        'Cancelling ref product before spec returns MUST clear auto-filled title!'
      )

      // P1-10: Select custom pendant (auto-fills 350.00 / 1200.00), then switch to STANDARD product -> BOTH deposit & total MUST clear (NO stale 1200.00)!
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /Custom 3D Iced Logo Pendant/i }).click()
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="draft-deposit-input"]') as HTMLInputElement | null)?.value ===
            '350.00' &&
          (document.querySelector('[data-testid="draft-total-input"]') as HTMLInputElement | null)?.value ===
            '1200.00'
      )
      await page.click('[data-testid="draft-ref-product-select"]')
      await page.getByRole('option', { name: /Standard S925 Iced Ring/i }).click()
      await page.waitForTimeout(200)
      assert.equal(
        await page.inputValue('[data-testid="draft-deposit-input"]'),
        '',
        'Switching from custom quote product to standard product MUST clear auto-filled deposit!'
      )
      assert.equal(
        await page.inputValue('[data-testid="draft-total-input"]'),
        '',
        'Switching from custom quote product to standard product MUST clear auto-filled total (no stale 1200.00)!'
      )

      // P1-10: Editing customer input invalidates in-flight old email search so stale empty response NEVER reverts input!
      state.delayCustomerSearchQuery = 'old.ghost@example.com'
      await page.fill('[data-testid="card-customer-search-input"]', 'old.ghost@example.com')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.waitForTimeout(100)
      await page.fill('[data-testid="card-customer-search-input"]', 'new.real@example.com')
      state.delayCustomerSearchQuery = null
      state.releaseDelayedCustomerSearch?.()
      await page.waitForTimeout(250)
      assert.equal(
        await page.inputValue('[data-testid="card-customer-search-input"]'),
        'new.real@example.com',
        'Delayed empty search for old email MUST NOT overwrite edited customer email input!'
      )

      // P1-08: Customer with count=101 (first 100 completed, 101st active) -> MUST paginate and show CO-20261216-101!
      await page.fill('[data-testid="card-customer-search-input"]', 'paged')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-paged.vip@gmail.com"]')
      await page.waitForSelector('[data-testid="payable-check-CO-20261216-101"]')

      // Switch back to Marcus for Ocean == $1,000 + locale toggle + card issue
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payable-amount-CO-20261216-018"]')

      await page.fill('[data-testid="payable-amount-CO-20261216-018"]', '100.00')
      await page.fill('[data-testid="payable-amount-CO-20261216-025"]', '900.00')

      // P1-12: Exactly $1,000.00 MUST trigger Ocean limit alert
      await page.waitForSelector('[data-testid="ocean-limit-alert"]')
      assert.equal(await page.locator('[data-testid="card-total-amount"]').textContent(), '$1,000.00')

      // P1-10: Language toggle via sidebar user avatar menu preserves edited amounts
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-en"]')
      await page.waitForTimeout(200)
      assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261216-018"]'), '100.00')
      assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261216-025"]'), '900.00')
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-lang-zh"]')
      await page.waitForTimeout(150)

      await page.click('[data-testid="issue-payment-card-btn"]')
      await page.waitForSelector('[data-testid="issued-card-result"]')
      const cardPayload = state.capturedCardPosts[0]
      const postedItems = cardPayload.items as Array<{ custom_order_id: string; item_kind: string }>
      assert.equal(postedItems.find(i => i.custom_order_id === 'co_01')?.item_kind, 'active_order_installment')
      assert.equal(postedItems.find(i => i.custom_order_id === 'co_draft_05')?.item_kind, 'new_draft_deposit')
    })

    await t.test('6. Legacy WP real export/import fields (55102)', async () => {
      await page.click('[data-testid="nav-orders-legacy"]')
      await page.waitForSelector('[data-testid="legacy-wp-row-55102"]')
      const wpRowText = await page.locator('[data-testid="legacy-wp-row-55102"]').textContent()
      assert.ok(wpRowText?.includes('legacy.vip@gmail.com'))
      assert.ok(wpRowText?.includes('$420.00'))
      assert.ok(wpRowText?.includes('Vintage 14K Cuban Ring × 2'))
      assert.ok(wpRowText?.includes('已完成'), `Expected translated WP status 已完成, got ${wpRowText}`)
      assert.ok(!wpRowText?.includes('completed'), 'Raw English completed must not leak in zh-CN WP archive')
    })

    await t.test('7. Dashboard partial failure (anomalies 503 never says 0) & plain staff skips outbox', async () => {
      state.failAnomaliesWith503 = true
      await page.click('[data-testid="nav-dashboard"]')
      await page.waitForSelector('[data-testid="dashboard-alerts-banner"]')
      const bannerText = await page.locator('[data-testid="dashboard-alerts-banner"]').textContent()
      assert.ok(
        bannerText?.includes('加载失败') || bannerText?.includes('failed'),
        `Expected explicit anomalies failure text in banner, got: ${bannerText}`
      )
      assert.ok(
        !bannerText?.includes('0 笔异常'),
        `Dashboard banner MUST NEVER display '0 笔异常' when anomalies returned 503! Got: ${bannerText}`
      )
      state.failAnomaliesWith503 = false

      // Plain staff (custom-orders page only, custom_order_role='staff') MUST NOT call /admin/custom-orders/outbox!
      const staffCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const staffPage = await staffCtx.newPage()
      state.capturedOutboxRoles.length = 0
      await staffPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await expandEmergencyPassword(staffPage)
      await staffPage.fill('#login-email', 'ada@365d4u.com')
      await staffPage.fill('#login-password', 'secret123')
      await staffPage.click('[data-testid="login-submit"]')
      await staffPage.waitForSelector('[data-testid="kpi-custom-orders"]')
      await staffPage.waitForTimeout(300)
      assert.equal(
        state.capturedOutboxRoles.includes('staff'),
        false,
        'Plain staff with custom-orders page MUST NOT fire GET /admin/custom-orders/outbox!'
      )
      await staffCtx.close()
    })

    await t.test('8. Finance Reconciliation: context 503 hides admin buttons, finance-only hides admin buttons, outbox suppressed', async () => {
      // P1-16: Even for superadmin, if /custom-orders/context returns 503 -> hide close/replay buttons + show warning!
      state.failContextWith503 = true
      await page.click('[data-testid="nav-finance-reconciliation"]')
      await page.waitForSelector('[data-testid="finance-context-error"]')
      await page.click('[data-testid="tab-finance-refunds"]')
      await page.waitForSelector('[data-testid="finance-refunds-table"]')
      assert.equal(
        await page.locator('[data-testid="close-refund-btn-RF-20261215-001"]').count(),
        0,
        'Superadmin MUST NOT see close-refund button when /custom-orders/context returned 503!'
      )
      await page.click('[data-testid="tab-finance-outbox"]')
      await page.waitForSelector('[data-testid="finance-outbox-table"]')
      assert.equal(
        await page.locator('[data-testid="replay-outbox-ob_01"]').count(),
        0,
        'Superadmin MUST NOT see replay-outbox button when /custom-orders/context returned 503!'
      )
      const outboxText = await page.locator('[data-testid="finance-outbox-table"]').textContent()
      assert.ok(outboxText?.includes('已抑制'), `Expected translated suppressed status (已抑制), got ${outboxText}`)

      // Recover context via Retry button -> admin buttons appear!
      state.failContextWith503 = false
      await page.click('[data-testid="finance-context-error"] button')
      await page.waitForSelector('[data-testid="replay-outbox-ob_01"]')

      // Finance-only role (can_finance=true, can_admin=false)
      const finCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const finPage = await finCtx.newPage()
      await finPage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await expandEmergencyPassword(finPage)
      await finPage.fill('#login-email', 'fin@365d4u.com')
      await finPage.fill('#login-password', 'secret123')
      await finPage.click('[data-testid="login-submit"]')
      await finPage.waitForSelector('[data-testid="kpi-custom-orders"]')
      await finPage.goto(`${baseUrl}/finance/reconciliation`, { waitUntil: 'networkidle' })
      await finPage.click('[data-testid="tab-finance-refunds"]')
      await finPage.waitForSelector('[data-testid="finance-refunds-table"]')
      assert.equal(await finPage.locator('[data-testid="close-refund-btn-RF-20261215-001"]').count(), 0)
      await finPage.click('[data-testid="tab-finance-outbox"]')
      await finPage.waitForSelector('[data-testid="finance-outbox-table"]')
      assert.equal(await finPage.locator('[data-testid="replay-outbox-ob_01"]').count(), 0)
      await finCtx.close()
    })

    await t.test('9. Refund P1-15: switch-order unbinds old target & page reload direct manual re-entry reuses K1', async () => {
      await page.click('[data-testid="tab-finance-refunds"]')
      await page.waitForSelector('[data-testid="finance-refunds-table"]')

      // Scenario A: Load co_01 (auto-selects tr_co_01), then change order input to co_02 -> old detail & tranche MUST clear!
      state.capturedRefundPosts.length = 0
      state.capturedRefundKeys.length = 0
      await page.click('[data-testid="open-refund-dialog-btn"]')
      // P2-3 & anti-jargon cleanup: Refund dialog zh-CN MUST NOT leak raw English 'pending' or technical subtitle '幂等键'
      const refundDialogText = await page.locator('[role="dialog"]').textContent()
      assert.ok(
        refundDialogText?.includes('发起定制单退款'),
        `Expected Chinese 发起定制单退款 in refund dialog, got ${refundDialogText}`
      )
      assert.ok(
        !refundDialogText?.includes('幂等键'),
        `Technical jargon '幂等键' must not appear in refund dialog: ${refundDialogText}`
      )
      assert.ok(
        !refundDialogText?.includes('pending'),
        `Raw English 'pending' must not appear in zh-CN refund dialog: ${refundDialogText}`
      )

      // P2-1 / P1-15: Delayed manual lookup + submit triggering auto-lookup 503 MUST NOT leave "查可退流水" stuck disabled!
      await page.fill('[data-testid="refund-order-id-input"]', 'co_01')
      state.delayOrderId = 'co_01'
      await page.click('[data-testid="refund-load-tranches-btn"]')
      await page.waitForTimeout(120)
      assert.equal(
        await page.locator('[data-testid="refund-load-tranches-btn"]').isDisabled(),
        true,
        'Manual lookup button should be disabled while manual GET is in flight'
      )
      const releaseManualLookup = state.releaseDelayedOrder
      state.delayOrderId = null
      state.failNextCustomDetailGet503 = true
      await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_co_01')
      await page.fill('[data-testid="refund-amount-input"]', '15.00')
      await page.fill('[data-testid="refund-reason-input"]', 'Overlap 503 recovery test')
      await page.click('[data-testid="refund-submit-btn"]')
      releaseManualLookup?.()
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="refund-load-tranches-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })
      // Clicking "查可退流水" again under the SAME order ID co_01 MUST work and load tr_co_01!
      await page.click('[data-testid="refund-load-tranches-btn"]')
      await page.waitForSelector('[data-testid="refund-loaded-order-box"]')
      assert.equal(await page.inputValue('[data-testid="refund-tranche-id-input"]'), 'tr_co_01')

      // Switch order input to co_02 -> immediately clears loaded box & tranche!
      await page.fill('[data-testid="refund-order-id-input"]', 'co_02')
      assert.equal(await page.locator('[data-testid="refund-loaded-order-box"]').count(), 0)
      assert.equal(await page.inputValue('[data-testid="refund-tranche-id-input"]'), '')

      // Submit valid refund for co_02 with tr_co_02 while delaying auto-lookup GET -> verify ALL intent inputs lock during refundSubmitting!
      await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_co_02')
      await page.fill('[data-testid="refund-amount-input"]', '25.00')
      await page.fill('[data-testid="refund-reason-input"]', 'Switch order target binding test')
      state.delayOrderId = 'co_02'
      await page.click('[data-testid="refund-submit-btn"]')
      await page.waitForTimeout(150)
      assert.equal(
        await page.locator('[data-testid="refund-order-id-input"]').isDisabled(),
        true,
        'Order input MUST be disabled while auto-lookup/submission is in flight!'
      )
      assert.equal(
        await page.locator('[data-testid="refund-tranche-id-input"]').isDisabled(),
        true,
        'Tranche input MUST be disabled while auto-lookup/submission is in flight!'
      )
      assert.equal(
        await page.locator('[data-testid="refund-amount-input"]').isDisabled(),
        true,
        'Amount input MUST be disabled while auto-lookup/submission is in flight!'
      )
      state.delayOrderId = null
      state.releaseDelayedOrder?.()
      await page.waitForTimeout(300)
      assert.equal(state.capturedRefundPosts.length, 1)
      assert.equal(
        state.capturedRefundPosts[0].path,
        '/admin/custom-orders/co_02/refunds',
        `Refund POST went to wrong order: ${state.capturedRefundPosts[0].path}`
      )

      // Scenario B: 503 on co_01 / tr_co_01 / 50.00 / reason (key K1) -> PAGE RELOAD -> direct manual re-entry WITHOUT clicking "Load Tranches" -> MUST reuse exact same K1!
      state.capturedRefundPosts.length = 0
      state.capturedRefundKeys.length = 0
      state.failNextRefundWith503 = true
      await page.click('[data-testid="open-refund-dialog-btn"]')
      await page.fill('[data-testid="refund-order-id-input"]', 'co_01')
      await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_co_01')
      await page.fill('[data-testid="refund-amount-input"]', '50.00')
      await page.fill('[data-testid="refund-reason-input"]', 'Reload direct retry test')
      await page.click('[data-testid="refund-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-receipt-alert"]')
      assert.equal(state.capturedRefundKeys.length, 1)
      const firstKey = state.capturedRefundKeys[0]
      assert.ok(firstKey.startsWith('refund_'), `Expected refund_ idempotency key, got ${firstKey}`)

      // Reload the entire browser page!
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="open-refund-dialog-btn"]')
      await page.click('[data-testid="open-refund-dialog-btn"]')
      // DO NOT click "Load Tranches"! Type the exact same business params directly and submit!
      await page.fill('[data-testid="refund-order-id-input"]', 'co_01')
      await page.fill('[data-testid="refund-tranche-id-input"]', 'tr_co_01')
      await page.fill('[data-testid="refund-amount-input"]', '50.00')
      await page.fill('[data-testid="refund-reason-input"]', 'Reload direct retry test')
      await page.click('[data-testid="refund-submit-btn"]')
      await page.waitForTimeout(350)

      assert.equal(state.capturedRefundKeys.length, 2, 'Expected 2nd refund POST after reload')
      assert.equal(
        state.capturedRefundKeys[1],
        firstKey,
        `Post-reload direct manual re-entry MUST reuse exact same K1 (${firstKey}), got ${state.capturedRefundKeys[1]}!`
      )
      assert.equal(state.capturedRefundPosts[1].path, '/admin/custom-orders/co_01/refunds')
    })

    await t.test('10. R2 Codex Regressions: 6-combo IAM matrix (P1-01), config 503/invalid retry (P2-03), session 200/403/503/401 refresh (P2-02) & late-401 logout suppression (P2-01)', async () => {
      const r2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const r2Page = await r2Ctx.newPage()
      r2Page.setDefaultTimeout(10_000)

      try {
        // 10a. P1-01: All 6 (enabled x console_iam_enabled x password_login_enabled) combinations
        const matrix: Array<{
          enabled: boolean
          console_iam_enabled: boolean
          password_login_enabled: boolean
          expectIamButton: boolean
          expectUnconfiguredAlert: boolean
          expectExpandedPasswordForm: boolean
          expectCollapsedPasswordToggle: boolean
          expectPasswordHiddenNotice: boolean
          expectNoMethodsAlert: boolean
        }> = [
          {
            enabled: true,
            console_iam_enabled: false,
            password_login_enabled: false,
            expectIamButton: false,
            expectUnconfiguredAlert: true,
            expectExpandedPasswordForm: false,
            expectCollapsedPasswordToggle: false,
            expectPasswordHiddenNotice: false,
            expectNoMethodsAlert: true,
          },
          {
            enabled: true,
            console_iam_enabled: false,
            password_login_enabled: true,
            expectIamButton: false,
            expectUnconfiguredAlert: true,
            expectExpandedPasswordForm: true,
            expectCollapsedPasswordToggle: false,
            expectPasswordHiddenNotice: false,
            expectNoMethodsAlert: false,
          },
          {
            enabled: false,
            console_iam_enabled: false,
            password_login_enabled: false,
            expectIamButton: false,
            expectUnconfiguredAlert: false,
            expectExpandedPasswordForm: false,
            expectCollapsedPasswordToggle: false,
            expectPasswordHiddenNotice: false,
            expectNoMethodsAlert: true,
          },
          {
            enabled: false,
            console_iam_enabled: false,
            password_login_enabled: true,
            expectIamButton: false,
            expectUnconfiguredAlert: false,
            expectExpandedPasswordForm: true,
            expectCollapsedPasswordToggle: false,
            expectPasswordHiddenNotice: false,
            expectNoMethodsAlert: false,
          },
          {
            enabled: true,
            console_iam_enabled: true,
            password_login_enabled: false,
            expectIamButton: true,
            expectUnconfiguredAlert: false,
            expectExpandedPasswordForm: false,
            expectCollapsedPasswordToggle: false,
            expectPasswordHiddenNotice: true,
            expectNoMethodsAlert: false,
          },
          {
            enabled: true,
            console_iam_enabled: true,
            password_login_enabled: true,
            expectIamButton: true,
            expectUnconfiguredAlert: false,
            expectExpandedPasswordForm: false,
            expectCollapsedPasswordToggle: true,
            expectPasswordHiddenNotice: false,
            expectNoMethodsAlert: false,
          },
        ]

        state.capturedIamStartCalls.length = 0
        for (const row of matrix) {
          state.iamConfig.enabled = row.enabled
          state.iamConfig.console_iam_enabled = row.console_iam_enabled
          state.iamConfig.password_login_enabled = row.password_login_enabled

          await r2Page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
          await r2Page.waitForFunction(
            () => document.querySelectorAll('[data-testid="login-config-loading"]').length === 0
          )

          const label = `enabled=${row.enabled}, console=${row.console_iam_enabled}, pwd=${row.password_login_enabled}`
          assert.equal(
            await r2Page.locator('[data-testid="login-feishu-iam-link"]').count(),
            row.expectIamButton ? 1 : 0,
            `[${label}] login-feishu-iam-link count mismatch`
          )
          assert.equal(
            await r2Page.locator('a[href*="/api/auth/iam/start"]').count(),
            row.expectIamButton ? 1 : 0,
            `[${label}] /api/auth/iam/start link count mismatch`
          )
          assert.equal(
            await r2Page.locator('[data-testid="login-console-iam-unconfigured"]').count(),
            row.expectUnconfiguredAlert ? 1 : 0,
            `[${label}] login-console-iam-unconfigured count mismatch`
          )
          if (row.expectUnconfiguredAlert) {
            const unconfText = await r2Page
              .locator('[data-testid="login-console-iam-unconfigured"]')
              .textContent()
            assert.ok(
              unconfText?.includes('365D IAM') && unconfText?.includes('超级管理员'),
              `[${label}] Unconfigured warning must show employee-facing guidance, got: ${unconfText}`
            )
            assert.ok(
              !unconfText?.includes('STAFF_CONSOLE_BFF_SECRET') &&
                !unconfText?.includes('STAFF_CONSOLE_ORIGIN'),
              `[${label}] Unconfigured warning must NOT expose internal env var names, got: ${unconfText}`
            )
          }
          assert.equal(
            await r2Page.locator('[data-testid="login-form"]').count(),
            row.expectExpandedPasswordForm ? 1 : 0,
            `[${label}] login-form count mismatch`
          )
          assert.equal(
            await r2Page.locator('[data-testid="login-emergency-password-toggle"]').count(),
            row.expectCollapsedPasswordToggle ? 1 : 0,
            `[${label}] login-emergency-password-toggle count mismatch`
          )
          assert.equal(
            await r2Page.locator('[data-testid="login-password-hidden-notice"]').count(),
            row.expectPasswordHiddenNotice ? 1 : 0,
            `[${label}] login-password-hidden-notice count mismatch`
          )
          assert.equal(
            await r2Page.locator('[data-testid="login-no-methods-available"]').count(),
            row.expectNoMethodsAlert ? 1 : 0,
            `[${label}] login-no-methods-available count mismatch`
          )
        }
        assert.equal(
          state.capturedIamStartCalls.length,
          0,
          'Matrix rendering with console_iam_enabled=false must trigger zero /auth/staff/iam/start requests'
        )

        // 10b. P2-03: /api/auth/iam-config 503 & invalid JSON never forge password_login_enabled=true; Retry recovers
        state.iamConfigFailMode = '503'
        const cfg503Res: Response = await fetch(`${baseUrl}/api/auth/iam-config`)
        assert.equal(cfg503Res.status, 503)
        const cfg503Json = (await cfg503Res.json()) as {
          config_unavailable?: boolean
          password_login_enabled?: boolean
          console_iam_enabled?: boolean
        }
        assert.equal(cfg503Json.config_unavailable, true)
        assert.equal(cfg503Json.password_login_enabled, false)
        assert.equal(cfg503Json.console_iam_enabled, false)

        await r2Page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
        await r2Page.waitForSelector('[data-testid="login-config-unavailable"]')
        assert.equal(await r2Page.locator('[data-testid="login-form"]').count(), 0)
        assert.equal(await r2Page.locator('[data-testid="login-feishu-iam-link"]').count(), 0)

        // Invalid JSON, missing console_iam_enabled, and non-boolean console_iam_enabled all return 503 unavailable and never show password form
        for (const mode of ['invalid_json', 'missing_console_iam', 'non_boolean_console_iam'] as const) {
          state.iamConfigFailMode = mode
          const badCfgRes: Response = await fetch(`${baseUrl}/api/auth/iam-config`)
          assert.equal(badCfgRes.status, 503, `Expected 503 for iamConfigFailMode=${mode}`)
          const badCfgJson = (await badCfgRes.json()) as {
            config_unavailable?: boolean
            password_login_enabled?: boolean
          }
          assert.equal(badCfgJson.config_unavailable, true)
          assert.equal(badCfgJson.password_login_enabled, false)

          await r2Page.click('[data-testid="login-config-retry-btn"]')
          await r2Page.waitForSelector('[data-testid="login-config-unavailable"]')
          assert.equal(await r2Page.locator('[data-testid="login-form"]').count(), 0)
        }

        // Recover config -> Retry restores primary 365D IAM sign-in button
        state.iamConfigFailMode = 'none'
        state.iamConfig.enabled = true
        state.iamConfig.console_iam_enabled = true
        state.iamConfig.password_login_enabled = true
        await r2Page.click('[data-testid="login-config-retry-btn"]')
        await r2Page.waitForSelector('[data-testid="login-feishu-iam-link"]')
        assert.equal(await r2Page.locator('[data-testid="login-config-unavailable"]').count(), 0)

        // 10c. P2-02: /api/auth/session preserves x-d4u-staff-iam-max-age-ms refresh cookie on 200, 503, 403; omits on no-header; clears on 401
        await r2Page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
        await r2Page.waitForSelector('[data-testid="login-feishu-iam-link"]')
        await r2Page.click('[data-testid="login-feishu-iam-link"]')
        await r2Page.waitForURL(u => u.pathname === '/orders')
        await r2Page.waitForSelector('[data-testid="orders-table"]')

        const r2Cookies = await r2Ctx.cookies(baseUrl)
        const r2Sid = r2Cookies.find(c => c.name === 'd4u_console_iam_sid')?.value
        assert.ok(r2Sid, 'Expected d4u_console_iam_sid after IAM login in r2Ctx')

        // 200 with refresh header -> 200 + Max-Age=5400
        state.nextRefreshMaxAgeMs = 5_400_000
        const sess200Res: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sess200Res.status, 200)
        assert.match(sess200Res.headers.get('set-cookie') || '', /d4u_console_iam_sid=.*Max-Age=5400/)

        // 503 with refresh header -> 503 + Max-Age=7200 (NEVER drop refresh cookie on 503!)
        state.staffAccessMeStatusOverride = 503
        state.nextRefreshMaxAgeMs = 7_200_000
        const sess503Res: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sess503Res.status, 503)
        assert.match(
          sess503Res.headers.get('set-cookie') || '',
          /d4u_console_iam_sid=.*Max-Age=7200/,
          'Session route MUST sync refreshed d4u_console_iam_sid cookie even on upstream 503'
        )

        // 403 with refresh header -> 403 + Max-Age=6600
        state.staffAccessMeStatusOverride = 403
        state.nextRefreshMaxAgeMs = 6_600_000
        const sess403Res: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sess403Res.status, 403)
        assert.match(sess403Res.headers.get('set-cookie') || '', /d4u_console_iam_sid=.*Max-Age=6600/)

        // 200 without refresh header -> 200 + no Set-Cookie
        state.nextRefreshMaxAgeMs = null
        const sessNoRefreshRes: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sessNoRefreshRes.status, 200)
        assert.equal(sessNoRefreshRes.headers.get('set-cookie'), null)

        // 401 with refresh header -> 401 + Max-Age=0 clear (401 clear ALWAYS takes priority)
        state.staffAccessMeStatusOverride = 401
        state.nextRefreshMaxAgeMs = 7_200_000
        const sess401Res: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sess401Res.status, 401)
        const sess401SetCookie = sess401Res.headers.get('set-cookie') || ''
        assert.match(sess401SetCookie, /d4u_console_iam_sid=;.*Max-Age=0/)
        assert.doesNotMatch(sess401SetCookie, /Max-Age=7200/)

        // /admin/staff-access/me 200+refresh followed by /admin/users/me 401 -> MUST return 401, authenticated=false, clear cookie, never refresh!
        state.nextRefreshMaxAgeMs = 7_200_000
        state.usersMeStatusOverride = 401
        const sessUsers401Res: Response = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: `d4u_console_iam_sid=${r2Sid}` },
        })
        assert.equal(sessUsers401Res.status, 401)
        const sessUsers401Json = (await sessUsers401Res.json()) as { authenticated?: boolean }
        assert.equal(sessUsers401Json.authenticated, false)
        const sessUsers401SetCookie = sessUsers401Res.headers.get('set-cookie') || ''
        assert.match(sessUsers401SetCookie, /d4u_console_iam_sid=;.*Max-Age=0/)
        assert.doesNotMatch(sessUsers401SetCookie, /Max-Age=7200/)

        // 10d. P2-01: Late business 401 during logout (both non-empty delayed end_session_url and null end_session_url)
        for (const endSessionUrl of [
          `http://127.0.0.1:${mockPort}/mock-idp/end-session`,
          null,
        ]) {
          const logoutCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
          const logoutPage = await logoutCtx.newPage()
          logoutPage.setDefaultTimeout(10_000)

          try {
            // Log in via IAM and hold /api/admin/payment-cards in flight until logout revokes session
            state.logoutEndSessionUrl = endSessionUrl
            state.delayPaymentCardsUntilLogout = true
            state.releaseDelayedPaymentCards = null

            await logoutPage.goto(`${baseUrl}/orders`, { waitUntil: 'domcontentloaded' })
            await logoutPage.waitForSelector('[data-testid="login-feishu-iam-link"]')
            await logoutPage.click('[data-testid="login-feishu-iam-link"]')
            await logoutPage.waitForURL(u => u.pathname === '/orders')
            await logoutPage.waitForSelector('[data-testid="orders-table"]')

            // Wait until the held /api/admin/payment-cards request is genuinely in flight on mock backend
            const waitDeadline = Date.now() + 5000
            while (!state.releaseDelayedPaymentCards && Date.now() < waitDeadline) {
              await logoutPage.waitForTimeout(50)
            }
            assert.ok(
              state.releaseDelayedPaymentCards !== null,
              'Expected held /api/admin/payment-cards request to be in flight before logout'
            )

            let postLogoutSessionCalls = 0
            const postLogoutLoginReturnToUrls: string[] = []
            let trackingLogout = false
            logoutPage.on('request', req => {
              if (!trackingLogout) return
              const u = req.url()
              if (u.includes('/api/auth/session')) postLogoutSessionCalls++
              if (u.includes('/login?returnTo=')) postLogoutLoginReturnToUrls.push(u)
            })

            await logoutPage.click('[data-testid="staff-menu-trigger"]')
            trackingLogout = true
            await logoutPage.click('[data-testid="staff-logout-btn"]')
            await logoutPage.waitForURL(u => u.pathname === '/login')
            await logoutPage.waitForTimeout(300)

            assert.equal(
              new URL(logoutPage.url()).search,
              '',
              `Logout (${endSessionUrl ? 'end_session_url' : 'local'}) must land cleanly on /login without returnTo, got ${logoutPage.url()}`
            )
            assert.equal(
              postLogoutSessionCalls,
              0,
              `Late business 401 during logout (${endSessionUrl ? 'end_session_url' : 'local'}) MUST NOT fire extra /api/auth/session calls`
            )
            assert.deepEqual(
              postLogoutLoginReturnToUrls,
              [],
              `Late business 401 during logout (${endSessionUrl ? 'end_session_url' : 'local'}) MUST NOT trigger /login?returnTo=... navigation`
            )
          } finally {
            state.delayPaymentCardsUntilLogout = false
            state.releaseDelayedPaymentCards?.()
            state.releaseDelayedPaymentCards = null
            state.logoutEndSessionUrl = null
            await logoutCtx.close()
          }
        }
      } finally {
        state.iamConfigFailMode = 'none'
        state.staffAccessMeStatusOverride = null
        state.usersMeStatusOverride = null
        state.nextRefreshMaxAgeMs = null
        state.logoutEndSessionUrl = null
        state.delayPaymentCardsUntilLogout = false
        state.iamConfig.enabled = true
        state.iamConfig.console_iam_enabled = true
        state.iamConfig.password_login_enabled = true
        await r2Ctx.close()
      }
    })

    await t.test('11. Item 277 SPA navigation persistence: sidebar/topbar never unmount, 0 extra /api/auth/session calls, and post-nav 401 preserves latest returnTo', async () => {
      const spaCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const spaPage = await spaCtx.newPage()
      spaPage.setDefaultTimeout(10_000)

      const spaPageErrors: string[] = []
      spaPage.on('pageerror', err => spaPageErrors.push(err.message))

      let trackingSessionCalls = false
      let sessionCallsDuringNav = 0
      spaPage.on('request', req => {
        if (!trackingSessionCalls) return
        if (req.url().includes('/api/auth/session')) {
          sessionCallsDuringNav++
        }
      })

      try {
        // Log in via 365D IAM landing on initial mount route '/' (Dashboard)
        await spaPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
        await spaPage.waitForSelector('[data-testid="login-feishu-iam-link"]')
        await spaPage.click('[data-testid="login-feishu-iam-link"]')
        await spaPage.waitForURL(u => u.pathname === '/')
        await spaPage.waitForSelector('[data-testid="kpi-custom-orders"]')
        await spaPage.waitForLoadState('networkidle')

        // Mark <aside> and <header> DOM nodes to assert strict node identity across SPA transitions
        const stamped = await spaPage.evaluate(() => {
          const aside = document.querySelector('aside')
          const header = document.querySelector('header')
          ;(window as unknown as Record<string, unknown>).__sidebarNode = aside
          ;(window as unknown as Record<string, unknown>).__headerNode = header
          return Boolean(aside && header)
        })
        assert.equal(stamped, true, 'Expected <aside> and <header> to exist on console shell after login')

        sessionCallsDuringNav = 0
        trackingSessionCalls = true

        const navSteps: Array<{
          label: string
          navTestId: string
          expectedPathname: string
          readySelector: string
        }> = [
          {
            label: '/orders',
            navTestId: 'nav-orders-all',
            expectedPathname: '/orders',
            readySelector: '[data-testid="orders-table"]',
          },
          {
            label: '/orders/custom',
            navTestId: 'nav-orders-custom',
            expectedPathname: '/orders/custom',
            readySelector: '[data-testid="custom-kanban-board"]',
          },
          {
            label: '/orders/payment-cards',
            navTestId: 'nav-orders-payment-cards',
            expectedPathname: '/orders/payment-cards',
            readySelector: '[data-testid="inline-draft-form"]',
          },
          {
            label: '/finance/reconciliation',
            navTestId: 'nav-finance-reconciliation',
            expectedPathname: '/finance/reconciliation',
            readySelector: '[data-testid="tab-finance-refunds"]',
          },
          {
            label: '/',
            navTestId: 'nav-dashboard',
            expectedPathname: '/',
            readySelector: '[data-testid="kpi-custom-orders"]',
          },
        ]

        for (const step of navSteps) {
          await spaPage.click(`[data-testid="${step.navTestId}"]`)
          await spaPage.waitForURL(u => u.pathname === step.expectedPathname)
          await spaPage.waitForSelector(step.readySelector)
          await spaPage.waitForLoadState('networkidle')

          const domIdentity = await spaPage.evaluate(() => {
            const win = window as unknown as Record<string, unknown>
            return {
              sameAside: document.querySelector('aside') === win.__sidebarNode,
              sameHeader: document.querySelector('header') === win.__headerNode,
            }
          })
          assert.equal(
            domIdentity.sameAside,
            true,
            `Sidebar <aside> MUST stay mounted (same DOM node) after navigating to ${step.label}`
          )
          assert.equal(
            domIdentity.sameHeader,
            true,
            `Topbar <header> MUST stay mounted (same DOM node) after navigating to ${step.label}`
          )
          assert.equal(
            sessionCallsDuringNav,
            0,
            `SPA navigation to ${step.label} MUST fire 0 extra /api/auth/session requests, got ${sessionCallsDuringNav}`
          )
        }

        // Navigate from '/' to '/finance/reconciliation', then revoke IAM session and trigger a business 401:
        // redirect MUST carry latest pathname '/finance/reconciliation' (NOT stale initial mount path '/').
        // SPA navigation can inherit the previous page's networkidle state. Finish the initial
        // finance reads before revoking the session so only Refresh All triggers the 401.
        const financeReads = [
          '/api/admin/custom-orders/context',
          '/api/admin/payment-reconciliation/anomalies',
          '/api/admin/custom-orders/refunds',
          '/api/admin/custom-orders/outbox',
        ]
        await Promise.all([
          ...financeReads.map(pathname =>
            spaPage.waitForResponse(res => new URL(res.url()).pathname === pathname && res.ok())
          ),
          spaPage.click('[data-testid="nav-finance-reconciliation"]'),
        ])
        await spaPage.waitForURL(u => u.pathname === '/finance/reconciliation')
        await spaPage.waitForSelector('[data-testid="tab-finance-refunds"]')
        assert.equal(
          sessionCallsDuringNav,
          0,
          `Expected 0 /api/auth/session requests before 401 expiry, got ${sessionCallsDuringNav}`
        )

        const spaCookies = await spaCtx.cookies(baseUrl)
        const spaSid = spaCookies.find(c => c.name === 'd4u_console_iam_sid')?.value
        assert.ok(spaSid, 'Expected d4u_console_iam_sid cookie in SPA regression context')

        trackingSessionCalls = false
        state.revokeIamSession(spaSid)

        await spaPage.getByRole('button', { name: /全部刷新|Refresh All/ }).click()
        await spaPage.waitForURL(u => u.pathname === '/login')
        const redirectedUrl = new URL(spaPage.url())
        assert.equal(
          redirectedUrl.searchParams.get('returnTo'),
          '/finance/reconciliation',
          `Business 401 after SPA nav MUST redirect with latest pathname returnTo=/finance/reconciliation, got ${spaPage.url()}`
        )

        assert.deepEqual(spaPageErrors, [], `Uncaught page errors in SPA nav test: ${spaPageErrors.join('; ')}`)
      } finally {
        await spaCtx.close()
      }
    })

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
