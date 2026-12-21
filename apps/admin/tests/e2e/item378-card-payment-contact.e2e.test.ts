import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type {
  CardPaymentSubmittedContact,
  PaymentBillDetail,
  PaymentBillListItem,
} from '@d4u/contracts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const RAW_BASE_PATH = (process.env.TEST_BASE_PATH || '').trim()
const BASE_PATH = RAW_BASE_PATH === '/' ? '' : RAW_BASE_PATH.replace(/\/$/, '')

const FORBIDDEN_STAFF_JARGON = [
  'Cloudflare R2',
  'tranche',
  'Outbox',
  'Medusa',
  'woo_legacy',
  'self_serve_deposit',
  'openId',
  'BFF',
]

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

function buildProgress(
  customOrderId: string,
  grandTotalCents: number,
  paidCents: number,
  stage: 1 | 2 | 3 | 4,
  canShip: boolean
) {
  const remaining = Math.max(0, grandTotalCents - paidCents)
  return {
    custom_order_id: customOrderId,
    total_paid_cents: paidCents,
    grand_total_cents: grandTotalCents,
    remaining_balance_cents: remaining,
    overpaid_cents: 0,
    paid_ratio_bps: grandTotalCents > 0 ? Math.round((paidCents / grandTotalCents) * 10000) : 0,
    paid_percentage: grandTotalCents > 0 ? Math.round((paidCents / grandTotalCents) * 100) : 0,
    is_fully_paid: remaining === 0,
    is_promoted_from_draft: true,
    current_unlocked_stage: stage,
    next_stage_no: stage < 4 ? ((stage + 1) as 2 | 3 | 4) : null,
    next_stage_shortfall_cents: 0,
    can_auto_unlock_next_stage: stage < 4,
    highest_threshold_met_stage_no: stage,
    can_ship: canShip,
    ship_blocked_reason: canShip ? null : 'ADDRESS_UNVERIFIED',
    stages: ([1, 2, 3, 4] as const).map(s => ({
      stage_no: s,
      stage_code: `s${s}`,
      label: `Stage 0${s}`,
      unlock_threshold_cents: Math.round((grandTotalCents * s) / 4),
      is_already_unlocked: s <= stage,
      is_threshold_met: s <= stage,
      is_underfunded_after_repricing: false,
      shortfall_cents: 0,
      previous_stage_artifact_approved: true,
      has_supervisor_override: false,
      can_auto_unlock: s === stage + 1,
      blocking_reasons: [],
      shortfall_message: null,
    })),
  }
}

function createItem378MockMedusa() {
  const customOrders = [
    {
      id: 'co_addr_01',
      order_no: 'CO-20261221-101',
      bundle_group_no: null,
      medusa_order_id: 'order_co_101',
      customer_id: 'cus_alice',
      customer_email: 'owner.alice@example.com',
      title: '18K Custom Diamond Cuban Necklace',
      status: 'active',
      current_stage: 2,
      stage_started: true,
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom_jewelry',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 240000,
      shipping_fee_cents: 0,
      paid_total_cents: 120000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard',
      spec_json: { metal_type: '18K Yellow Gold' },
      staff_id: 'staff_ada',
      version: 2,
      promoted_at: '2026-12-21T01:00:00.000Z',
      cancelled_at: null,
      shipping_address: {
        first_name: 'Alice',
        last_name: 'Owner',
        company: null,
        address_1: '742 Evergreen Terrace',
        address_2: 'Apt 9C',
        city: 'Austin',
        province: 'TX',
        postal_code: '78701',
        country_code: 'us',
        phone: '+1 512-555-0144',
      },
      created_at: '2026-12-21T01:00:00.000Z',
      updated_at: '2026-12-21T02:00:00.000Z',
    },
    {
      id: 'co_empty_02',
      order_no: 'CO-20261221-102',
      bundle_group_no: null,
      medusa_order_id: 'order_co_102',
      customer_id: 'cus_bob',
      customer_email: 'owner.bob@example.com',
      title: 'Platinum Solitaire Engagement Ring',
      status: 'active',
      current_stage: 1,
      stage_started: true,
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom_jewelry',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 180000,
      shipping_fee_cents: 0,
      paid_total_cents: 50000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard',
      spec_json: { metal_type: 'Platinum' },
      staff_id: 'staff_ada',
      version: 1,
      promoted_at: '2026-12-21T01:30:00.000Z',
      cancelled_at: null,
      shipping_address: null,
      created_at: '2026-12-21T01:30:00.000Z',
      updated_at: '2026-12-21T01:30:00.000Z',
    },
    {
      id: 'co_ship_03',
      order_no: 'CO-20261221-103',
      bundle_group_no: null,
      medusa_order_id: 'order_co_103',
      customer_id: 'cus_claire',
      customer_email: 'owner.claire@example.com',
      title: '14K Rose Gold Halo Earrings',
      status: 'active',
      current_stage: 4,
      stage_started: true,
      product_id: 'prod_generic',
      variant_id: 'var_generic',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical_custom_jewelry',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 100000,
      shipping_fee_cents: 0,
      paid_total_cents: 100000,
      refunded_total_cents: 0,
      threshold_policy_code: 'standard',
      spec_json: { metal_type: '14K Rose Gold' },
      staff_id: 'staff_ada',
      version: 5,
      promoted_at: '2026-12-20T05:00:00.000Z',
      cancelled_at: null,
      shipping_address: {
        first_name: 'Claire',
        last_name: 'Verified',
        company: null,
        address_1: '200 Market St',
        address_2: null,
        city: 'San Francisco',
        province: 'CA',
        postal_code: '94105',
        country_code: 'us',
        phone: '+1 415-555-0177',
      },
      created_at: '2026-12-20T05:00:00.000Z',
      updated_at: '2026-12-21T04:00:00.000Z',
    },
  ]

  const customPaymentsByOrder: Record<string, Array<Record<string, unknown>>> = {
    co_addr_01: [
      {
        id: 'tr_frozen_diff',
        custom_order_id: 'co_addr_01',
        payment_card_id: 'pc_101',
        amount_cents: 40000,
        currency_code: 'usd',
        provider: 'ocean_card',
        payment_method: 'ocean_card',
        provider_payment_id: 'OCN-TX-101',
        status: 'captured',
        paid_at: '2026-12-21T02:10:00.000Z',
        created_at: '2026-12-21T02:10:00.000Z',
        submitted_contact: {
          source: 'payment_card_frozen',
          email: 'friend.payer@example.com',
          shipping_address: {
            first_name: 'Devon',
            last_name: 'Recipient',
            address_1: '888 Pine Ave',
            address_2: 'Unit 12',
            city: 'Seattle',
            province: 'WA',
            postal_code: '98101',
            country_code: 'us',
            phone: '+1 206-555-0191',
          },
          billing_address: {
            first_name: 'Friend',
            last_name: 'Sponsor',
            address_1: '500 Fifth Ave',
            address_2: '',
            city: 'New York',
            province: 'NY',
            postal_code: '10110',
            country_code: 'us',
            phone: '+1 212-555-0122',
          },
          same_address: false,
          provider_id: 'ocean_card',
          captured_at: '2026-12-21T02:10:00.000Z',
          payment_intent_id: 'cpi_intent_frozen_diff_01',
          shipping_address_differs: true,
        } satisfies CardPaymentSubmittedContact,
      },
      {
        id: 'tr_frozen_same',
        custom_order_id: 'co_addr_01',
        payment_card_id: 'pc_102',
        amount_cents: 40000,
        currency_code: 'usd',
        provider: 'paypal_ppcp',
        payment_method: 'paypal_ppcp',
        provider_payment_id: 'PP-TX-102',
        status: 'captured',
        paid_at: '2026-12-21T03:00:00.000Z',
        created_at: '2026-12-21T03:00:00.000Z',
        submitted_contact: {
          source: 'payment_card_frozen',
          email: 'alice.paypal@example.com',
          shipping_address: {
            first_name: 'Alice',
            last_name: 'Owner',
            address_1: '742 Evergreen Terrace',
            address_2: 'Apt 9C',
            city: 'Austin',
            province: 'TX',
            postal_code: '78701',
            country_code: 'us',
            phone: '+1 512-555-0144',
          },
          billing_address: {
            first_name: 'Alice',
            last_name: 'Owner',
            address_1: '742 Evergreen Terrace',
            address_2: 'Apt 9C',
            city: 'Austin',
            province: 'TX',
            postal_code: '78701',
            country_code: 'us',
            phone: '+1 512-555-0144',
          },
          same_address: true,
          provider_id: 'paypal_ppcp',
          captured_at: '2026-12-21T03:00:00.000Z',
          payment_intent_id: 'cpi_intent_frozen_same_02',
          shipping_address_differs: false,
        } satisfies CardPaymentSubmittedContact,
      },
      {
        id: 'tr_conflict',
        custom_order_id: 'co_addr_01',
        payment_card_id: 'pc_103',
        amount_cents: 20000,
        currency_code: 'usd',
        provider: 'klarna',
        payment_method: 'klarna',
        provider_payment_id: 'KL-TX-103',
        status: 'captured',
        paid_at: '2026-12-21T03:30:00.000Z',
        created_at: '2026-12-21T03:30:00.000Z',
        submitted_contact: { source: 'conflict' } satisfies CardPaymentSubmittedContact,
      },
      {
        id: 'tr_unavailable',
        custom_order_id: 'co_addr_01',
        payment_card_id: null,
        amount_cents: 20000,
        currency_code: 'usd',
        provider: 'paypal_ppcp',
        payment_method: 'paypal_ppcp',
        provider_payment_id: 'PP-LEG-104',
        status: 'captured',
        paid_at: '2026-12-21T04:00:00.000Z',
        created_at: '2026-12-21T04:00:00.000Z',
        submitted_contact: { source: 'unavailable' } satisfies CardPaymentSubmittedContact,
      },
    ],
    co_empty_02: [],
    co_ship_03: [],
  }

  const makeDepositBill = (opts: {
    ref: string
    displayNumber: string
    title: string
    ownerName: string
    ownerEmail: string
    shippingAddress: PaymentBillDetail['shipping_address']
    submittedContact: CardPaymentSubmittedContact
  }): PaymentBillDetail => ({
    pdf_available: false,
    self_serve_deposit: {
      custom_order_id: opts.ref,
      custom_order_no: `CO_${opts.ref}`,
      reference_product_id: 'prod_ref_01',
      reference_product_title: opts.title,
      reference_product_sku: 'D4U-REF-001',
      reference_product_handle: 'ref-ring',
      reference_product_thumbnail_url: null,
      customer_email: opts.ownerEmail,
      customer_phone: '+1 310-555-0100',
      customization_notes: 'Keep original prong profile.',
      preferred_contact: 'WhatsApp',
      metal_preference: '18K Rose Gold',
      size_note: 'US 6',
      payment_method_label: 'Klarna',
    },
    source: 'self_serve_deposit',
    ref: opts.ref,
    bill_key: `self_serve_deposit:${opts.ref}`,
    origin: 'self_serve_deposit',
    display_number: opts.displayNumber,
    title: opts.title,
    currency_code: 'usd',
    gross_cents: 10000,
    captured_cents: 10000,
    refunded_cents: 0,
    net_cents: 10000,
    payment_status: 'paid',
    risk_status: 'clear',
    risk_reasons: [],
    gateway: 'klarna',
    transaction_id: `TX-${opts.ref}`,
    paypal_order_id: null,
    recipient_email: opts.ownerEmail,
    payer_email: null,
    customer_name: opts.ownerName,
    created_at: '2026-12-21T02:00:00.000Z',
    paid_at: '2026-12-21T02:05:00.000Z',
    time_basis: 'payment_captured_at',
    created_by: null,
    medusa_order_id: `ord_${opts.ref}`,
    woo_order_number: null,
    capabilities: {
      can_copy_payment_url: false,
      can_edit_contact: false,
      can_resend: false,
      can_void: false,
      can_manage_payment_limit: false,
      can_export_pdf: false,
    },
    note: 'Keep original prong profile.',
    creator_name: null,
    order_status: 'active',
    items: [{ title: opts.title, quantity: 1, unit_price_cents: 10000, total_cents: 10000 }],
    billing_address: null,
    shipping_address: opts.shippingAddress,
    submitted_contact: opts.submittedContact,
    payment_url: null,
    contact_version: null,
    no_ocean_limit: null,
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

  const depositBills: PaymentBillDetail[] = [
    makeDepositBill({
      ref: 'co_dep_diff',
      displayNumber: 'INV-200301',
      title: '18K Emerald Solitaire Deposit',
      ownerName: 'Sophia Owner',
      ownerEmail: 'sophia.owner@example.com',
      shippingAddress: {
        first_name: 'Sophia',
        last_name: 'Owner',
        address_1: '101 Wilshire Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90017',
        country_code: 'us',
        phone: '+1 310-555-0100',
      },
      submittedContact: {
        source: 'payment_card_frozen',
        email: 'gift.sponsor@example.com',
        shipping_address: {
          first_name: 'Gift',
          last_name: 'Receiver',
          address_1: '999 Sunset Blvd',
          address_2: 'Floor 4',
          city: 'Beverly Hills',
          province: 'CA',
          postal_code: '90210',
          country_code: 'us',
          phone: '+1 310-555-0999',
        },
        billing_address: {
          first_name: 'Sponsor',
          last_name: 'Billing',
          address_1: '1 Wall St',
          address_2: '',
          city: 'New York',
          province: 'NY',
          postal_code: '10005',
          country_code: 'us',
          phone: '+1 212-555-0777',
        },
        same_address: false,
        provider_id: 'klarna',
        captured_at: '2026-12-21T02:05:00.000Z',
        payment_intent_id: 'cpi_dep_diff_01',
        shipping_address_differs: true,
      },
    }),
    makeDepositBill({
      ref: 'co_dep_same',
      displayNumber: 'INV-200302',
      title: '14K Cushion Halo Deposit',
      ownerName: 'Liam Owner',
      ownerEmail: 'liam.owner@example.com',
      shippingAddress: null,
      submittedContact: {
        source: 'payment_card_frozen',
        email: 'liam.payer@example.com',
        shipping_address: {
          first_name: 'Liam',
          last_name: 'Payer',
          address_1: '420 Bay St',
          address_2: '',
          city: 'Toronto',
          province: 'ON',
          postal_code: 'M5H 2Y4',
          country_code: 'ca',
          phone: '+1 416-555-0188',
        },
        billing_address: {
          first_name: 'Liam',
          last_name: 'Payer',
          address_1: '420 Bay St',
          address_2: '',
          city: 'Toronto',
          province: 'ON',
          postal_code: 'M5H 2Y4',
          country_code: 'ca',
          phone: '+1 416-555-0188',
        },
        same_address: true,
        provider_id: 'ocean_applepay',
        captured_at: '2026-12-21T02:20:00.000Z',
        payment_intent_id: 'cpi_dep_same_02',
        shipping_address_differs: true,
      },
    }),
    makeDepositBill({
      ref: 'co_dep_conflict',
      displayNumber: 'INV-200303',
      title: 'Conflict Contact Deposit',
      ownerName: 'Noah Owner',
      ownerEmail: 'noah.owner@example.com',
      shippingAddress: null,
      submittedContact: { source: 'conflict' },
    }),
    makeDepositBill({
      ref: 'co_dep_unavail',
      displayNumber: 'INV-200304',
      title: 'Legacy No-Contact Deposit',
      ownerName: 'Emma Owner',
      ownerEmail: 'emma.owner@example.com',
      shippingAddress: null,
      submittedContact: { source: 'unavailable' },
    }),
  ]

  const toListItem = (d: PaymentBillDetail): PaymentBillListItem => ({
    pdf_available: d.pdf_available,
    self_serve_deposit: d.self_serve_deposit,
    source: d.source,
    ref: d.ref,
    bill_key: d.bill_key,
    origin: d.origin,
    display_number: d.display_number,
    title: d.title,
    currency_code: d.currency_code,
    gross_cents: d.gross_cents,
    captured_cents: d.captured_cents,
    refunded_cents: d.refunded_cents,
    net_cents: d.net_cents,
    payment_status: d.payment_status,
    risk_status: d.risk_status,
    risk_reasons: d.risk_reasons,
    gateway: d.gateway,
    transaction_id: d.transaction_id,
    paypal_order_id: d.paypal_order_id,
    recipient_email: d.recipient_email,
    payer_email: d.payer_email,
    customer_name: d.customer_name,
    created_at: d.created_at,
    paid_at: d.paid_at,
    time_basis: d.time_basis,
    created_by: d.created_by,
    medusa_order_id: d.medusa_order_id,
    woo_order_number: d.woo_order_number,
    capabilities: d.capabilities,
  })

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: false,
        console_iam_enabled: false,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      return sendJson(200, { token: 'tok_item378_e2e' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: ['orders', 'custom-orders', 'invoices', 'products', 'customers'],
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        auth_provider: 'emailpass',
        iam_profile: null,
        pages: [
          { id: 'orders', label: 'Orders' },
          { id: 'custom-orders', label: 'Custom orders' },
          { id: 'invoices', label: 'Payment Bills' },
        ],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'usr_378', email: 'ops@365d4u.com', first_name: 'Wilson', last_name: 'Ops' },
      })
    }

    if (pathname === '/admin/shipping-fee-bills' && method === 'GET') {
      return sendJson(200, { bills: [], count: 0, limit: 100, offset: 0 })
    }

    if (pathname === '/admin/payment-reconciliation/anomalies' && method === 'GET') {
      return sendJson(200, { anomalies: [] })
    }

    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      return sendJson(200, { orders: [], count: 0, limit: 20, offset: 0, totals: [], unpriced_count: 0 })
    }

    if (pathname === '/admin/payment-cards' && method === 'GET') {
      return sendJson(200, { payment_cards: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/custom-outbox' && method === 'GET') {
      return sendJson(200, { events: [], count: 0, limit: 20, offset: 0 })
    }

    if (pathname === '/admin/custom-orders' && method === 'GET') {
      return sendJson(200, {
        orders: customOrders,
        count: customOrders.length,
        limit: 20,
        offset: 0,
      })
    }

    const customDetailMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customDetailMatch && method === 'GET') {
      const id = decodeURIComponent(customDetailMatch[1])
      const found = customOrders.find(o => o.id === id)
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      const canShip = found.id === 'co_ship_03'
      const progress = buildProgress(
        found.id,
        found.product_total_cents + found.shipping_fee_cents,
        found.paid_total_cents,
        found.current_stage as 1 | 2 | 3 | 4,
        canShip
      )
      return sendJson(200, {
        can_ship: canShip,
        ship_blocked_reason: canShip ? null : 'ADDRESS_UNVERIFIED',
        order_refundable_cents: found.paid_total_cents,
        order: found,
        progress,
        artifacts: [],
        quote_revisions: [],
        stage_overrides: [],
        payments: customPaymentsByOrder[found.id] ?? [],
      })
    }

    if (pathname === '/admin/payment-bills' && method === 'GET') {
      return sendJson(200, {
        items: depositBills.map(toListItem),
        total: depositBills.length,
        limit: 50,
        offset: 0,
        visible_sources: ['medusa_invoice', 'woo_legacy', 'self_serve_deposit'],
        summary: {
          shanghai_date: '2026-12-21',
          today_paid_count: depositBills.length,
          today_paid_gross_cents: 40000,
          today_by_source: {
            medusa_invoice: { count: 0, gross_cents: 0 },
            woo_legacy: { count: 0, gross_cents: 0 },
            self_serve_deposit: { count: depositBills.length, gross_cents: 40000 },
          },
          filtered_count: depositBills.length,
          filtered_paid_count: depositBills.length,
          filtered_paid_gross_cents: 40000,
          filtered_refunded_cents: 0,
          filtered_review_count: 0,
        },
      })
    }

    const billDetailMatch = /^\/admin\/payment-bills\/self_serve_deposit\/([^/]+)$/.exec(pathname)
    if (billDetailMatch && method === 'GET') {
      const ref = decodeURIComponent(billDetailMatch[1])
      const found = depositBills.find(b => b.ref === ref)
      if (!found) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      return sendJson(200, found)
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return server
}

async function assertDomGuardrails(
  page: import('playwright').Page,
  label: string,
  options: { checkZhNoCaptured?: boolean } = {}
) {
  const audit = await page.evaluate(
    ({ forbidden, checkZhNoCaptured }) => {
      const text = document.body.innerText || ''
      const leakedTerms = forbidden.filter(term => text.includes(term))
      const leakedCaptured = checkZhNoCaptured && text.includes('captured')
      const blurHits: string[] = []
      for (const el of Array.from(document.querySelectorAll('*'))) {
        const style = window.getComputedStyle(el)
        const bf = (style.backdropFilter || '').trim()
        const wbf = (style.getPropertyValue('-webkit-backdrop-filter') || '').trim()
        if ((bf && bf !== 'none') || (wbf && wbf !== 'none')) {
          blurHits.push(`${el.tagName}.${el.className || ''}: ${bf || wbf}`)
        }
      }
      const overflowPx = document.documentElement.scrollWidth - window.innerWidth
      return { leakedTerms, leakedCaptured, blurHits, overflowPx }
    },
    { forbidden: FORBIDDEN_STAFF_JARGON, checkZhNoCaptured: Boolean(options.checkZhNoCaptured) }
  )

  assert.deepEqual(
    audit.leakedTerms,
    [],
    `[${label}] Forbidden jargon leaked: ${audit.leakedTerms.join(', ')}`
  )
  assert.equal(audit.leakedCaptured, false, `[${label}] Raw enum 'captured' leaked in ZH UI`)
  assert.deepEqual(
    audit.blurHits,
    [],
    `[${label}] Forbidden computed backdrop-filter found: ${audit.blurHits.join('; ')}`
  )
  assert.ok(
    audit.overflowPx <= 1,
    `[${label}] Horizontal overflow detected: ${audit.overflowPx}px`
  )
}

test(`Item 378 Wave 2B E2E (basePath="${BASE_PATH || '/'}"): custom order shipping address & per-payment submitted contacts + self-serve deposit Path C`, async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const mockServer = createItem378MockMedusa()
  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', resolve))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  const adminProc: ChildProcess = spawn(
    process.execPath,
    [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)],
    {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_PUBLIC_BASE_PATH: BASE_PATH,
        NEXT_PUBLIC_ENABLE_PAYMENT_CARDS_WORKBENCH: 'true',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  const origin = `http://127.0.0.1:${adminPort}`
  const p = (sub: string) => (BASE_PATH ? `${BASE_PATH}${sub === '/' ? '' : sub}` : sub)

  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null
  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  try {
    await waitForHttp(`${origin}${p('/login')}`, 30_000)

    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()

    page.on('console', msg => {
      const text = msg.text()
      if (msg.type() === 'error' || /hydration|did not match/i.test(text)) {
        consoleErrors.push(`[${msg.type()}] ${text}`)
      }
    })
    page.on('pageerror', err => {
      pageErrors.push(err.message)
    })

    // Sign in
    await page.goto(`${origin}${p('/login')}?returnTo=${encodeURIComponent('/orders/custom')}`, {
      waitUntil: 'networkidle',
    })
    await page.fill('input[type="email"]', 'ops@365d4u.com')
    await page.fill('input[type="password"]', 'test-password')
    await page.click('button[type="submit"]')
    await page.waitForSelector('[data-testid="staff-menu-trigger"]')

    await t.test('1. /orders/custom fulfillment sheet: Order Shipping Address (pending/empty/verified) & all 3 submitted_contact variants (ZH & EN)', async () => {
      await page.goto(`${origin}${p('/orders/custom')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="kanban-card-CO-20261221-101"]')

      // Open order WITH attached shipping address (unverified Stage 2) and 4 payments
      await page.click('[data-testid="kanban-card-CO-20261221-101"]')
      await page.waitForSelector('[data-testid="custom-order-shipping-address-card"]')

      const orderAddrCard = page.getByTestId('custom-order-shipping-address-card')
      const orderAddrText = await orderAddrCard.innerText()
      assert.match(orderAddrText, /Alice Owner/)
      assert.match(orderAddrText, /742 Evergreen Terrace/)
      assert.match(orderAddrText, /Apt 9C/)
      assert.match(orderAddrText, /Austin, TX, 78701/)
      assert.match(orderAddrText, /US/)
      assert.match(orderAddrText, /\+1 512-555-0144/)
      assert.equal(
        (await page.getByTestId('custom-order-shipping-address-card-status-badge').textContent())?.trim(),
        '待员工核验'
      )

      // Open Quote & Pay tab to verify per-payment submitted contacts
      await page.click('[data-testid="sheet-tab-quote"]')
      await page.waitForSelector('[data-testid="payment-contact-frozen-tr_frozen_diff"]')

      // Payment 1: payment_card_frozen, same_address=false, shipping_address_differs=true
      assert.equal(
        (await page.getByTestId('payment-contact-email-tr_frozen_diff').textContent())?.trim(),
        'friend.payer@example.com'
      )
      assert.equal(
        (await page.getByTestId('payment-contact-provider-tr_frozen_diff').textContent())?.trim(),
        '银行卡'
      )
      assert.match(
        (await page.getByTestId('payment-contact-differs-tr_frozen_diff').textContent()) || '',
        /与订单当前收货地址不同，发货前请与客户核对/
      )
      assert.match(
        (await page.getByTestId('payment-contact-shipping-tr_frozen_diff').textContent()) || '',
        /Devon Recipient.*888 Pine Ave.*Seattle, WA, 98101/
      )
      assert.match(
        (await page.getByTestId('payment-contact-billing-tr_frozen_diff').textContent()) || '',
        /Friend Sponsor.*500 Fifth Ave.*New York, NY, 10110/
      )

      // Collapse & re-expand toggle works cleanly
      await page.click('[data-testid="payment-contact-toggle-tr_frozen_diff"]')
      assert.equal(await page.locator('[data-testid="payment-contact-shipping-tr_frozen_diff"]').count(), 0)
      assert.equal(
        (await page.getByTestId('payment-contact-email-tr_frozen_diff').textContent())?.trim(),
        'friend.payer@example.com'
      )
      await page.click('[data-testid="payment-contact-toggle-tr_frozen_diff"]')
      await page.waitForSelector('[data-testid="payment-contact-shipping-tr_frozen_diff"]')

      // Payment 2: payment_card_frozen, same_address=true, shipping_address_differs=false
      assert.equal(
        (await page.getByTestId('payment-contact-same-address-tr_frozen_same').textContent())?.trim(),
        '同收货地址'
      )
      assert.equal(await page.locator('[data-testid="payment-contact-differs-tr_frozen_same"]').count(), 0)

      // Payment 3: conflict manual review alert
      assert.match(
        (await page.getByTestId('payment-contact-conflict-tr_conflict').textContent()) || '',
        /付款资料核对异常，请人工核查/
      )

      // Payment 4: unavailable — NEVER leaks owner email or owner address
      const unavailText =
        (await page.getByTestId('payment-contact-unavailable-tr_unavailable').textContent()) || ''
      assert.match(unavailText, /当时未采集付款地址/)
      assert.ok(!unavailText.includes('owner.alice@example.com'))
      assert.ok(!unavailText.includes('742 Evergreen Terrace'))

      await assertDomGuardrails(page, 'Custom Fulfillment Sheet Desktop ZH', {
        checkZhNoCaptured: true,
      })

      // Switch to mobile viewport (390x844) while sheet is open
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(150)
      await assertDomGuardrails(page, 'Custom Fulfillment Sheet Mobile ZH', {
        checkZhNoCaptured: true,
      })
      await page.setViewportSize({ width: 1440, height: 900 })

      // Close sheet -> verify empty shipping address order & Stage 4 verified order
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="custom-fulfillment-sheet"]').length === 0
      )

      await page.click('[data-testid="kanban-card-CO-20261221-102"]')
      await page.waitForSelector('[data-testid="custom-order-shipping-address-card"]')
      assert.match(
        (await page.getByTestId('custom-order-shipping-address-card').textContent()) || '',
        /暂未登记收货地址/
      )
      assert.equal(
        await page.locator('[data-testid="custom-order-shipping-address-card-status-badge"]').count(),
        0
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="custom-fulfillment-sheet"]').length === 0
      )

      await page.click('[data-testid="kanban-card-CO-20261221-103"]')
      await page.waitForSelector('[data-testid="custom-order-shipping-address-card-status-badge"]')
      assert.equal(
        (await page.getByTestId('custom-order-shipping-address-card-status-badge').textContent())?.trim(),
        '已核验可发货'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="custom-fulfillment-sheet"]').length === 0
      )
    })

    await t.test('2. /payment-bills Path C self-serve deposit detail: Order Shipping Address & Deposit Payer Contact (all variants + EN toggle + mobile)', async () => {
      await page.goto(`${origin}${p('/payment-bills')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="bill-row-self_serve_deposit:co_dep_diff"]')

      // Deposit 1: attached shipping_address + payment_card_frozen (same_address=false, shipping_address_differs=true)
      await page.click('[data-testid="bill-row-self_serve_deposit:co_dep_diff"]')
      await page.waitForSelector('[data-testid="detail-self-serve-shipping-address-card"]')

      // Existing owner summary untouched & visually distinct from payer
      assert.equal(
        (await page.getByTestId('detail-self-serve-customer-email').textContent())?.trim(),
        'sophia.owner@example.com'
      )
      assert.equal(
        (await page.getByTestId('detail-self-serve-customer-name').textContent())?.trim(),
        'Sophia Owner'
      )

      // Order attached shipping address card
      const depShipText =
        (await page.getByTestId('detail-self-serve-shipping-address-card').textContent()) || ''
      assert.match(depShipText, /Sophia Owner/)
      assert.match(depShipText, /101 Wilshire Blvd/)
      assert.equal(
        (await page.getByTestId('detail-self-serve-shipping-address-card-status-badge').textContent())?.trim(),
        '待员工核验'
      )

      // Deposit payer contact card
      assert.equal(
        (await page.getByTestId('payment-contact-email-self-serve-deposit').textContent())?.trim(),
        'gift.sponsor@example.com'
      )
      assert.equal(
        (await page.getByTestId('payment-contact-provider-self-serve-deposit').textContent())?.trim(),
        'Klarna'
      )
      assert.match(
        (await page.getByTestId('payment-contact-differs-self-serve-deposit').textContent()) || '',
        /与订单当前收货地址不同，发货前请与客户核对/
      )
      assert.match(
        (await page.getByTestId('payment-contact-shipping-self-serve-deposit').textContent()) || '',
        /Gift Receiver.*999 Sunset Blvd.*Beverly Hills, CA, 90210/
      )
      assert.match(
        (await page.getByTestId('payment-contact-billing-self-serve-deposit').textContent()) || '',
        /Sponsor Billing.*1 Wall St.*New York, NY, 10005/
      )

      await assertDomGuardrails(page, 'Self-Serve Deposit Drawer Desktop ZH', {
        checkZhNoCaptured: true,
      })

      // Mobile viewport check (390x844)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(150)
      await assertDomGuardrails(page, 'Self-Serve Deposit Drawer Mobile ZH', {
        checkZhNoCaptured: true,
      })
      await page.setViewportSize({ width: 1440, height: 900 })

      // Deposit 2: shipping_address=null + same_address=true + shipping_address_differs=true
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )
      await page.click('[data-testid="bill-row-self_serve_deposit:co_dep_same"]')
      await page.waitForSelector('[data-testid="payment-contact-same-address-self-serve-deposit"]')
      assert.match(
        (await page.getByTestId('detail-self-serve-shipping-address-card').textContent()) || '',
        /暂未登记收货地址/
      )
      assert.equal(
        (await page.getByTestId('payment-contact-same-address-self-serve-deposit').textContent())?.trim(),
        '同收货地址'
      )
      assert.equal(
        (await page.getByTestId('payment-contact-provider-self-serve-deposit').textContent())?.trim(),
        'Apple Pay'
      )
      assert.equal(
        await page.locator('[data-testid="payment-contact-differs-self-serve-deposit"]').count(),
        1
      )

      // Deposit 3: conflict
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )
      await page.click('[data-testid="bill-row-self_serve_deposit:co_dep_conflict"]')
      await page.waitForSelector('[data-testid="payment-contact-conflict-self-serve-deposit"]')
      assert.match(
        (await page.getByTestId('payment-contact-conflict-self-serve-deposit').textContent()) || '',
        /付款资料核对异常，请人工核查/
      )

      // Deposit 4: unavailable (must NOT leak owner email into payer card)
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )
      await page.click('[data-testid="bill-row-self_serve_deposit:co_dep_unavail"]')
      await page.waitForSelector('[data-testid="payment-contact-unavailable-self-serve-deposit"]')
      const depUnavailCardText =
        (await page.getByTestId('deposit-submitted-contact-self-serve-deposit').textContent()) || ''
      assert.match(depUnavailCardText, /当时未采集付款地址/)
      assert.ok(!depUnavailCardText.includes('emma.owner@example.com'))
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )

      // Switch locale to English and verify EN labels across BOTH Path C and Custom Fulfillment Sheet!
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.waitForSelector('[data-testid="staff-menu-content"]')
      await page.locator('[data-testid="staff-menu-content"]').getByText('English').click()
      await page.waitForFunction(() => document.body.innerText.includes('Payment Bills'))

      await page.click('[data-testid="bill-row-self_serve_deposit:co_dep_diff"]')
      await page.waitForSelector('[data-testid="detail-self-serve-shipping-address-card"]')
      assert.match(
        (await page.getByTestId('detail-self-serve-shipping-address-card').textContent()) || '',
        /Current Order Shipping Address.*Verification Pending/
      )
      assert.match(
        (await page.getByTestId('deposit-submitted-contact-self-serve-deposit').textContent()) || '',
        /Deposit Payer Contact.*Payer Email.*Differs from order shipping address — verify before shipping/
      )
      await assertDomGuardrails(page, 'Self-Serve Deposit Drawer Desktop EN')
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="payment-bill-detail-sheet"]').length === 0
      )

      await page.goto(`${origin}${p('/orders/custom')}`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="kanban-card-CO-20261221-101"]')
      await page.click('[data-testid="kanban-card-CO-20261221-101"]')
      await page.waitForSelector('[data-testid="custom-order-shipping-address-card"]')
      await page.click('[data-testid="sheet-tab-quote"]')
      await page.waitForSelector('[data-testid="payment-contact-frozen-tr_frozen_diff"]')
      assert.match(
        (await page.getByTestId('custom-order-shipping-address-card').textContent()) || '',
        /Current Order Shipping Address.*Verification Pending/
      )
      assert.match(
        (await page.getByTestId('payment-contact-frozen-tr_frozen_diff').textContent()) || '',
        /Submitted at Payment.*Payer Email.*Differs from order shipping address — verify before shipping/
      )
      assert.equal(
        (await page.getByTestId('payment-contact-same-address-tr_frozen_same').textContent())?.trim(),
        'Same as shipping'
      )
      assert.match(
        (await page.getByTestId('payment-contact-conflict-tr_conflict').textContent()) || '',
        /Payment contact conflict — manual review required/
      )
      assert.match(
        (await page.getByTestId('payment-contact-unavailable-tr_unavailable').textContent()) || '',
        /Contact not collected for this payment/
      )
      await assertDomGuardrails(page, 'Custom Fulfillment Sheet Desktop EN')
    })

    assert.deepEqual(consoleErrors, [], `Unexpected console/hydration errors: ${consoleErrors.join('\n')}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    adminProc.kill('SIGTERM')
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
