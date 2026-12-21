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
  location_id: string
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
  refunds: Array<{
    id: string
    amount: number
    note?: string
    idempotency_key?: string
    created_at: string
  }>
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
  address_verified: boolean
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

  let heldShipmentResolve: (() => void) | null = null
  let heldShipmentStartedResolve: (() => void) | null = null
  let heldNativeGetResolve: (() => void) | null = null
  let heldNativeGetStartedResolve: (() => void) | null = null
  let heldRefundResolve: (() => void) | null = null
  let heldRefundStartedResolve: (() => void) | null = null
  let heldFulfillResolve: (() => void) | null = null
  let heldFulfillStartedResolve: (() => void) | null = null

  const state = {
    failNextNativeOrderGet503For: 'ord_std_1' as string | null,
    delayNextFulfillMs: 0,
    failNextRefund503: false,
    failNextRefund409: false,
    return202OnNextRefund: false,
    delayNextRefundMs: 0,
    injectAmbiguousConcurrentFulfillFor: null as string | null,
    injectAlreadyShippedWithOtherUpsFor: null as string | null,
    injectConcurrentUpsFor: null as string | null,
    conflictNextShipmentAlreadyShippedFor: null as string | null,
    omitFulfillmentsInCreateRespFor: null as string | null,
    omitFinanceFor: new Set<string>(['ord_std_refetch503']),
    holdNextRefundFor: null as string | null,
    heldRefundStartedPromise: null as Promise<void> | null,
    releaseHeldRefund: () => {
      heldRefundResolve?.()
      heldRefundResolve = null
    },
    armHoldNextRefund(paymentId: string) {
      this.holdNextRefundFor = paymentId
      this.heldRefundStartedPromise = new Promise<void>(resolve => {
        heldRefundStartedResolve = resolve
      })
    },
    holdNextFulfillFor: null as string | null,
    heldFulfillStartedPromise: null as Promise<void> | null,
    releaseHeldFulfill: () => {
      heldFulfillResolve?.()
      heldFulfillResolve = null
    },
    armHoldNextFulfill(orderId: string) {
      this.holdNextFulfillFor = orderId
      this.heldFulfillStartedPromise = new Promise<void>(resolve => {
        heldFulfillStartedResolve = resolve
      })
    },
    holdNextShipmentFor: null as string | null,
    heldShipmentStartedPromise: null as Promise<void> | null,
    releaseHeldShipment: () => {
      heldShipmentResolve?.()
      heldShipmentResolve = null
    },
    armHoldNextShipment(orderId: string) {
      this.holdNextShipmentFor = orderId
      this.heldShipmentStartedPromise = new Promise<void>(resolve => {
        heldShipmentStartedResolve = resolve
      })
    },
    holdNextNativeGetFor: null as string | null,
    heldNativeGetSnapshotOverrideTotalRefunded: null as number | null,
    heldNativeGetStartedPromise: null as Promise<void> | null,
    releaseHeldNativeGet: () => {
      heldNativeGetResolve?.()
      heldNativeGetResolve = null
    },
    armHoldNextNativeGet(orderId: string, staleRefundedMajor: number) {
      this.holdNextNativeGetFor = orderId
      this.heldNativeGetSnapshotOverrideTotalRefunded = staleRefundedMajor
      this.heldNativeGetStartedPromise = new Promise<void>(resolve => {
        heldNativeGetStartedResolve = resolve
      })
    },
    capturedDetailFieldQueries: [] as string[],
    nativeOrderGetIds: [] as string[],
    fulfillmentPosts: [] as Array<{ orderId: string; status: number; body: Record<string, unknown> }>,
    shipmentPosts: [] as Array<{
      orderId: string
      fulfillmentId: string
      status: number
      body: Record<string, unknown>
    }>,
    cancelPosts: [] as Array<{ orderId: string; status: number }>,
    refundPosts: [] as Array<{
      paymentId: string
      status: number
      body: Record<string, unknown>
      headerKey: string | null
    }>,
  }

  let fulSeq = 100
  let refSeq = 100

  const stockLocations = [
    { id: 'sloc_us_east', name: 'US East Warehouse' },
    { id: 'sloc_la', name: 'LA Studio Vault' },
  ]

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
      address_verified: true,
      summary: {
        paid_total: 240,
        refunded_total: 0,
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
              refunds: [],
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
      address_verified: true,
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
          location_id: 'sloc_us_east',
          packed_at: '2026-12-15T12:20:00.000Z',
          shipped_at: null,
          delivered_at: null,
          canceled_at: null,
          items: [{ id: 'fi_existing_1', line_item_id: 'orli_9102_a', quantity: 1 }],
          labels: [],
          metadata: { carrier: 'DHL' },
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
      // Unpaid & unfulfilled -> allowed_actions includes 'cancel'!
      id: 'ord_std_cancel',
      display_id: 9103,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'not_paid',
      email: 'chloe@example.com',
      currency_code: 'usd',
      total: 95,
      created_at: '2026-12-16T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
      canceled_at: null,
      address_verified: true,
      summary: {
        paid_total: 0,
        refunded_total: 0,
        current_order_total: 95,
        pending_difference: 95,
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
    ord_std_ocean: {
      // Paid via Oceanpayment -> native automatic refund disabled!
      id: 'ord_std_ocean',
      display_id: 9104,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'ocean@example.com',
      currency_code: 'usd',
      total: 320,
      created_at: '2026-12-16T09:00:00.000Z',
      updated_at: '2026-12-16T09:00:00.000Z',
      canceled_at: null,
      address_verified: false,
      summary: {
        paid_total: 320,
        refunded_total: 0,
        current_order_total: 320,
        pending_difference: 0,
      },
      customer: { id: 'cus_4', email: 'ocean@example.com', first_name: 'Ocean', last_name: 'Buyer' },
      items: [
        {
          id: 'orli_9104_a',
          title: '8mm Cuban Chain',
          quantity: 1,
          unit_price: 320,
          variant_sku: 'CUBAN-8MM',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Ocean',
        last_name: 'Buyer',
        address_1: '500 Pine St',
        city: 'Seattle',
        province: 'WA',
        postal_code: '98101',
        country_code: 'us',
        phone: '+1 206-555-0144',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9104',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9104_ocean',
              provider_id: 'pp_oceanpayment_oceanpayment',
              currency_code: 'usd',
              amount: 320,
              captured_at: '2026-12-16T09:01:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9104_1', amount: 320, created_at: '2026-12-16T09:01:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
    },
    ord_std_refetch503: {
      // Used to test P1-2: missing finance/allocations fail-closed + create 200 -> omitted fulfillments -> refetch GET 503 hard write-lock!
      id: 'ord_std_refetch503',
      display_id: 9105,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'nora@example.com',
      currency_code: 'usd',
      total: 140,
      created_at: '2026-12-16T10:00:00.000Z',
      updated_at: '2026-12-16T10:00:00.000Z',
      canceled_at: null,
      address_verified: true,
      summary: {
        paid_total: 140,
        refunded_total: 0,
        current_order_total: 140,
        pending_difference: 0,
      },
      customer: { id: 'cus_5', email: 'nora@example.com', first_name: 'Nora', last_name: 'West' },
      items: [
        {
          id: 'orli_9105_a',
          title: 'Iced Hoop Earrings',
          quantity: 1,
          unit_price: 140,
          variant_sku: 'HOOP-S925',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Nora',
        last_name: 'West',
        address_1: '101 King St',
        city: 'Austin',
        province: 'TX',
        postal_code: '78701',
        country_code: 'us',
        phone: '+1 512-555-0133',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9105',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9105_paypal',
              provider_id: 'pp_paypal_paypal',
              currency_code: 'usd',
              amount: 140,
              captured_at: '2026-12-16T10:01:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9105_1', amount: 140, created_at: '2026-12-16T10:01:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
    },
    ord_std_ambig: {
      // Used to test P1-1: concurrent fulfillment creation ambiguity stops without shipping onto wrong UPS package!
      id: 'ord_std_ambig',
      display_id: 9106,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'leo@example.com',
      currency_code: 'usd',
      total: 200,
      created_at: '2026-12-16T11:00:00.000Z',
      updated_at: '2026-12-16T11:00:00.000Z',
      canceled_at: null,
      address_verified: true,
      summary: {
        paid_total: 200,
        refunded_total: 0,
        current_order_total: 200,
        pending_difference: 0,
      },
      customer: { id: 'cus_6', email: 'leo@example.com', first_name: 'Leo', last_name: 'Park' },
      items: [
        {
          id: 'orli_9106_a',
          title: 'Tennis Bracelet 5mm',
          quantity: 2,
          unit_price: 100,
          variant_sku: 'TENNIS-5MM',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Leo',
        last_name: 'Park',
        address_1: '400 Lake Ave',
        city: 'Chicago',
        province: 'IL',
        postal_code: '60601',
        country_code: 'us',
        phone: '+1 312-555-0188',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9106',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9106_paypal',
              provider_id: 'pp_paypal_paypal',
              currency_code: 'usd',
              amount: 200,
              captured_at: '2026-12-16T11:01:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9106_1', amount: 200, created_at: '2026-12-16T11:01:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
    },
    ord_std_r4_conflict: {
      id: 'ord_std_r4_conflict',
      display_id: 9107,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'r4.conflict@example.com',
      currency_code: 'usd',
      total: 260,
      created_at: '2026-12-16T11:10:00.000Z',
      updated_at: '2026-12-16T11:10:00.000Z',
      canceled_at: null,
      address_verified: true,
      summary: {
        paid_total: 260,
        refunded_total: 0,
        current_order_total: 260,
        pending_difference: 0,
      },
      customer: { id: 'cus_7', email: 'r4.conflict@example.com', first_name: 'Nora', last_name: 'Wu' },
      items: [
        {
          id: 'orli_9107_a',
          title: 'Iced Cuban Chain 10mm',
          quantity: 2,
          unit_price: 130,
          variant_sku: 'CUBAN-10MM',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Nora',
        last_name: 'Wu',
        address_1: '500 Pine St',
        city: 'Seattle',
        province: 'WA',
        postal_code: '98101',
        country_code: 'us',
        phone: '+1 206-555-0177',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9107',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9107_paypal',
              provider_id: 'pp_paypal_paypal',
              currency_code: 'usd',
              amount: 260,
              captured_at: '2026-12-16T11:11:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9107_1', amount: 260, created_at: '2026-12-16T11:11:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
    },
    ord_std_r4_drop: {
      id: 'ord_std_r4_drop',
      display_id: 9108,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'r4.drop@example.com',
      currency_code: 'usd',
      total: 300,
      created_at: '2026-12-16T11:20:00.000Z',
      updated_at: '2026-12-16T11:20:00.000Z',
      canceled_at: null,
      address_verified: true,
      summary: {
        paid_total: 300,
        refunded_total: 0,
        current_order_total: 300,
        pending_difference: 0,
      },
      customer: { id: 'cus_8', email: 'r4.drop@example.com', first_name: 'Owen', last_name: 'Li' },
      items: [
        {
          id: 'orli_9108_a',
          title: 'VVS Signet Ring',
          quantity: 2,
          unit_price: 150,
          variant_sku: 'SIGNET-VVS',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Owen',
        last_name: 'Li',
        address_1: '600 Elm St',
        city: 'Boston',
        province: 'MA',
        postal_code: '02108',
        country_code: 'us',
        phone: '+1 617-555-0166',
      },
      fulfillments: [],
      payment_collections: [
        {
          id: 'pay_col_9108',
          currency_code: 'usd',
          status: 'completed',
          payments: [
            {
              id: 'pay_9108_paypal',
              provider_id: 'pp_paypal_paypal',
              currency_code: 'usd',
              amount: 300,
              captured_at: '2026-12-16T11:21:00.000Z',
              canceled_at: null,
              captures: [{ id: 'cap_9108_1', amount: 300, created_at: '2026-12-16T11:21:00.000Z' }],
              refunds: [],
            },
          ],
        },
      ],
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

  function buildOrderCenterSummaryFromNative(nat: MockNativeOrder, isSuper: boolean) {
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
    const paymentStatus =
      capturedMinor >= totalMinor ? 'settled' : capturedMinor > 0 ? 'partial' : 'unpaid'
    const refundStatus =
      refundedMinor <= 0 ? 'none' : refundedMinor >= capturedMinor ? 'full' : 'partial'

    const hasRemaining = nat.items.some(i => i.quantity - i.detail.fulfilled_quantity > 0)
    const hasUnshipped = nat.fulfillments.some(f => !f.canceled_at && !f.shipped_at)

    const allowed_actions: string[] = []
    const blocked_actions: Record<string, string> = {}

    if (!isSuper) {
      blocked_actions.fulfill = 'FORBIDDEN'
      blocked_actions.ship = 'FORBIDDEN'
      blocked_actions.cancel = 'FORBIDDEN'
      blocked_actions.refund = 'FORBIDDEN'
    } else {
      // Strictly aligned with packages/contracts/src/order-center.ts:143-176
      if (orderStatus === 'active' && paymentStatus === 'settled' && refundStatus === 'none') {
        if (!nat.address_verified) {
          blocked_actions.fulfill = 'ADDRESS_UNVERIFIED'
          blocked_actions.ship = 'ADDRESS_UNVERIFIED'
        } else {
          if (hasRemaining) allowed_actions.push('fulfill')
          else blocked_actions.fulfill = 'FULFILLMENT_REQUIRED'
          if (hasUnshipped) allowed_actions.push('ship')
          else blocked_actions.ship = 'FULFILLMENT_REQUIRED'
        }
      } else {
        blocked_actions.fulfill =
          orderStatus !== 'active'
            ? 'CLOSED'
            : paymentStatus !== 'settled'
              ? 'FINAL_PAYMENT_REQUIRED'
              : 'REVIEW_REQUIRED'
        blocked_actions.ship = blocked_actions.fulfill
      }

      if (
        orderStatus === 'active' &&
        paymentStatus === 'unpaid' &&
        fulfillmentStatus === 'unfulfilled'
      ) {
        allowed_actions.push('cancel')
      } else {
        blocked_actions.cancel = orderStatus !== 'active' ? 'CLOSED' : 'NATIVE_WORKFLOW'
      }

      const refundableMinor = Math.max(0, capturedMinor - refundedMinor)
      if (orderStatus === 'active' && refundableMinor > 0) {
        allowed_actions.push('refund')
      } else {
        blocked_actions.refund = refundableMinor <= 0 ? 'REFUND_LIMIT' : 'CLOSED'
      }
    }

    const allocations = payments.map(p => {
      const capM = p.captures.reduce((cs, c) => cs + Math.round(c.amount * 100), 0)
      const refM = p.refunds.reduce((rs, r) => rs + Math.round(r.amount * 100), 0)
      return {
        basis: 'payment' as const,
        capture_refundable_minor: null,
        allocation_id: p.id,
        captured_minor: capM,
        refunded_minor: refM,
        reserved_minor: 0,
        refundable_minor: Math.max(0, capM - refM),
      }
    })

    return {
      order_id: nat.id,
      order_no: `#${nat.display_id}`,
      order_kind: 'standard' as const,
      source: 'storefront',
      order_status: orderStatus,
      payment_status: paymentStatus,
      refund_status: refundStatus,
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
      version: 'a'.repeat(64),
      created_at: nat.created_at,
      updated_at: nat.updated_at,
      custom: null,
      aliases: [{ source: 'medusa', value: nat.id }],
      review_reasons: [],
      allowed_actions,
      blocked_actions,
      ...(state.omitFinanceFor.has(nat.id)
        ? {}
        : {
            finance: {
              reserved_minor: 0,
              refundable_minor: Math.max(0, capturedMinor - refundedMinor),
              allocations,
            },
          }),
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

    const sendJson = (status: number, body: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders })
      res.end(JSON.stringify(body))
    }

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

    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, { stock_locations: stockLocations, count: stockLocations.length })
    }

    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [{ id: 'store_1', name: '365D4U', default_location_id: 'sloc_us_east' }],
        count: 1,
      })
    }

    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const all = [
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_1, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_packed, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_cancel, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_ocean, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_refetch503, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_ambig, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_r4_conflict, isSuper),
        buildOrderCenterSummaryFromNative(nativeOrders.ord_std_r4_drop, isSuper),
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
        return sendJson(200, { order: buildOrderCenterSummaryFromNative(nativeOrders[id], isSuper) })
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
      state.nativeOrderGetIds.push(id)
      const fieldsParam = url.searchParams.get('fields') || ''
      state.capturedDetailFieldQueries.push(fieldsParam)

      if (state.failNextNativeOrderGet503For === id) {
        state.failNextNativeOrderGet503For = null
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Medusa order store busy (503)' })
      }
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Native order not found' })

      if (state.holdNextNativeGetFor === id) {
        state.holdNextNativeGetFor = null
        const staleSnapshot = structuredClone(nat)
        if (
          state.heldNativeGetSnapshotOverrideTotalRefunded !== null &&
          staleSnapshot.payment_collections[0]?.payments[0]
        ) {
          staleSnapshot.payment_collections[0].payments[0].refunds = [
            {
              id: 'ref_stale_old',
              amount: state.heldNativeGetSnapshotOverrideTotalRefunded,
              note: 'Stale snapshot',
              created_at: '2026-12-15T10:05:00.000Z',
            },
          ]
        }
        heldNativeGetStartedResolve?.()
        await new Promise<void>(resolve => {
          heldNativeGetResolve = resolve
        })
        return sendJson(200, { order: staleSnapshot })
      }

      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/orders/:id/fulfillments (STRICT location_id + allowed_actions!)
    const natFulfillMatch = /^\/admin\/orders\/([^/]+)\/fulfillments$/.exec(pathname)
    if (natFulfillMatch && method === 'POST') {
      if (!isSuper) return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      const id = decodeURIComponent(natFulfillMatch[1])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const body = await readJsonBody(req)
      if (state.holdNextFulfillFor === id) {
        state.holdNextFulfillFor = null
        heldFulfillStartedResolve?.()
        await new Promise<void>(resolve => {
          heldFulfillResolve = resolve
        })
      }
      if (state.delayNextFulfillMs > 0) {
        const ms = state.delayNextFulfillMs
        state.delayNextFulfillMs = 0
        await new Promise(r => setTimeout(r, ms))
      }

      const center = buildOrderCenterSummaryFromNative(nat, isSuper)
      if (!center.allowed_actions.includes('fulfill')) {
        state.fulfillmentPosts.push({ orderId: id, status: 409, body })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Blocked order operation' })
      }

      // STRICT native-order-boundary.ts:151 check: location_id is REQUIRED!
      if (typeof body.location_id !== 'string' || !body.location_id.trim()) {
        state.fulfillmentPosts.push({ orderId: id, status: 409, body })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Invalid fulfillment: location_id required' })
      }
      const items = Array.isArray(body.items)
        ? (body.items as Array<{ id: string; quantity: number }>)
        : []
      if (items.length === 0) {
        state.fulfillmentPosts.push({ orderId: id, status: 409, body })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'items must be non-empty' })
      }
      for (const reqItem of items) {
        const found = nat.items.find(i => i.id === reqItem.id)
        const remaining = found ? found.quantity - found.detail.fulfilled_quantity : 0
        if (!found || !Number.isInteger(reqItem.quantity) || reqItem.quantity <= 0 || reqItem.quantity > remaining) {
          state.fulfillmentPosts.push({ orderId: id, status: 409, body })
          return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: `Invalid item quantity for ${reqItem.id}` })
        }
        found.detail.fulfilled_quantity += reqItem.quantity
      }

      const newFulId = `ful_created_${++fulSeq}`
      if (state.injectAlreadyShippedWithOtherUpsFor === id) {
        state.injectAlreadyShippedWithOtherUpsFor = null
        // R3 P1-2 exact reproduction: another operator created unlabeled UPS (unshipped),
        // AND our newly created DHL (with matching client_fulfillment_ref) was ALREADY shipped!
        nat.fulfillments.push({
          id: 'ful_ups_unlabeled_other',
          location_id: body.location_id.trim(),
          packed_at: '2026-12-17T03:58:00.000Z',
          shipped_at: null,
          delivered_at: null,
          canceled_at: null,
          items: [{ id: `fi_ups_other_${fulSeq}`, line_item_id: items[0].id, quantity: 1 }],
          labels: [],
          metadata: { carrier: 'UPS' },
        })
        nat.fulfillments.push({
          id: newFulId,
          location_id: body.location_id.trim(),
          packed_at: '2026-12-17T04:00:00.000Z',
          shipped_at: '2026-12-17T04:00:30.000Z',
          delivered_at: null,
          canceled_at: null,
          items: items.map((i, idx) => ({
            id: `fi_${fulSeq}_${idx}`,
            line_item_id: i.id,
            quantity: i.quantity,
          })),
          labels: [{ tracking_number: 'OTHER-ALREADY-SHIPPED', tracking_url: '', label_url: '' }],
          metadata: (body.metadata as Record<string, unknown> | undefined) ?? null,
        })
      } else if (state.injectAmbiguousConcurrentFulfillFor === id) {
        state.injectAmbiguousConcurrentFulfillFor = null
        // Simulate another operator concurrently creating a UPS package AND metadata stripped
        nat.fulfillments.push({
          id: 'ful_concurrent_ups',
          location_id: body.location_id.trim(),
          packed_at: '2026-12-17T03:59:00.000Z',
          shipped_at: null,
          delivered_at: null,
          canceled_at: null,
          items: [{ id: `fi_ups_${fulSeq}`, line_item_id: items[0].id, quantity: 1 }],
          labels: [],
          metadata: { carrier: 'UPS' },
        })
        nat.fulfillments.push({
          id: newFulId,
          location_id: body.location_id.trim(),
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
          // Metadata stripped so client cannot match client_fulfillment_ref -> MUST treat as ambiguous!
          metadata: { carrier: 'DHL' },
        })
      } else if (state.injectConcurrentUpsFor === id) {
        state.injectConcurrentUpsFor = null
        // R4 P1-1: Another operator concurrently created unlabeled UPS (unshipped),
        // while our newly created DHL has exact client_fulfillment_ref!
        nat.fulfillments.push({
          id: 'ful_ups_r4_conflict',
          location_id: body.location_id.trim(),
          packed_at: '2026-12-17T03:58:00.000Z',
          shipped_at: null,
          delivered_at: null,
          canceled_at: null,
          items: [{ id: `fi_ups_r4_${fulSeq}`, line_item_id: items[0].id, quantity: 1 }],
          labels: [],
          metadata: { carrier: 'UPS' },
        })
        nat.fulfillments.push({
          id: newFulId,
          location_id: body.location_id.trim(),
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
      } else {
        nat.fulfillments.push({
          id: newFulId,
          location_id: body.location_id.trim(),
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
      }
      const allFulfilled = nat.items.every(i => i.detail.fulfilled_quantity >= i.quantity)
      nat.fulfillment_status = allFulfilled ? 'fulfilled' : 'partially_fulfilled'
      state.fulfillmentPosts.push({ orderId: id, status: 200, body })

      const responseOrder = structuredClone(nat)
      if (state.omitFulfillmentsInCreateRespFor === id) {
        state.omitFulfillmentsInCreateRespFor = null
        responseOrder.fulfillments = []
      }
      return sendJson(200, { order: responseOrder })
    }

    // Native Medusa POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments
    const natShipMatch = /^\/admin\/orders\/([^/]+)\/fulfillments\/([^/]+)\/shipments$/.exec(pathname)
    if (natShipMatch && method === 'POST') {
      if (!isSuper) return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      const id = decodeURIComponent(natShipMatch[1])
      const fulfillmentId = decodeURIComponent(natShipMatch[2])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const ful = nat.fulfillments.find(f => f.id === fulfillmentId && !f.canceled_at)
      if (!ful) return sendJson(404, { code: 'NOT_FOUND', message: 'Fulfillment not found' })

      const body = await readJsonBody(req)
      if (state.holdNextShipmentFor === id) {
        state.holdNextShipmentFor = null
        heldShipmentStartedResolve?.()
        await new Promise<void>(resolve => {
          heldShipmentResolve = resolve
        })
      }

      if (state.conflictNextShipmentAlreadyShippedFor === id) {
        state.conflictNextShipmentAlreadyShippedFor = null
        // R4 P1-1: Another operator shipped this DHL package right before our shipment POST -> 409!
        ful.shipped_at = '2026-12-17T04:04:00.000Z'
        ful.labels = [{ tracking_number: 'OTHER-OP-DHL-SHIPPED', tracking_url: '', label_url: '' }]
        state.shipmentPosts.push({ orderId: id, fulfillmentId, status: 409, body })
        return sendJson(409, {
          code: 'ORDER_ACTION_CONFLICT',
          message: 'Fulfillment was already shipped',
        })
      }

      if (!Array.isArray(body.items)) {
        state.shipmentPosts.push({ orderId: id, fulfillmentId, status: 400, body })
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
          state.shipmentPosts.push({ orderId: id, fulfillmentId, status: 400, body })
          return sendJson(400, { code: 'INVALID_DATA', message: 'Invalid label schema' })
        }
      }

      // Mirror real Medusa createOrderShipmentWorkflow: updates shipped_at & labels ONLY (ignores metadata.carrier)
      ful.shipped_at = '2026-12-17T04:05:00.000Z'
      ful.labels = labels.map(l => ({
        tracking_number: String(l.tracking_number),
        tracking_url: String(l.tracking_url),
        label_url: String(l.label_url),
      }))
      const allFulfilled = nat.items.every(i => i.detail.fulfilled_quantity >= i.quantity)
      nat.fulfillment_status = allFulfilled ? 'shipped' : 'partially_shipped'
      state.shipmentPosts.push({ orderId: id, fulfillmentId, status: 200, body })
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/orders/:id/cancel (STRICT allowed_actions!)
    const natCancelMatch = /^\/admin\/orders\/([^/]+)\/cancel$/.exec(pathname)
    if (natCancelMatch && method === 'POST') {
      if (!isSuper) return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      const id = decodeURIComponent(natCancelMatch[1])
      const nat = nativeOrders[id]
      if (!nat) return sendJson(404, { code: 'NOT_FOUND', message: 'Order not found' })
      const center = buildOrderCenterSummaryFromNative(nat, isSuper)
      if (!center.allowed_actions.includes('cancel')) {
        state.cancelPosts.push({ orderId: id, status: 409 })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Blocked order operation' })
      }
      nat.status = 'canceled'
      nat.canceled_at = '2026-12-17T04:10:00.000Z'
      state.cancelPosts.push({ orderId: id, status: 200 })
      return sendJson(200, { order: structuredClone(nat) })
    }

    // Native Medusa POST /admin/payments/:payment_id/refund (STRICT native-order-boundary.ts + Medusa 2.23.2!)
    const natRefundMatch = /^\/admin\/payments\/([^/]+)\/refund$/.exec(pathname)
    if (natRefundMatch && method === 'POST') {
      if (!isSuper) return sendJson(403, { code: 'FORBIDDEN', message: 'Super admin required' })
      const paymentId = decodeURIComponent(natRefundMatch[1])
      const body = await readJsonBody(req)
      const headerKey =
        typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null

      const allowedKeys = new Set(['amount', 'note', 'refund_reason_id', 'idempotency_key'])
      for (const k of Object.keys(body)) {
        if (!allowedKeys.has(k)) {
          state.refundPosts.push({ paymentId, status: 400, body, headerKey })
          return sendJson(400, { code: 'INVALID_DATA', message: `Unrecognized key "${k}"` })
        }
      }

      // Enforce order-commands.ts:50 note constraint (<=256 chars, no control chars/newlines)
      if (body.note !== undefined) {
        if (
          typeof body.note !== 'string' ||
          body.note.length > 256 ||
          /[\x00-\x1f\x7f]/.test(body.note)
        ) {
          state.refundPosts.push({ paymentId, status: 409, body, headerKey })
          return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Invalid refund note' })
        }
      }

      if (state.holdNextRefundFor === paymentId) {
        state.holdNextRefundFor = null
        heldRefundStartedResolve?.()
        await new Promise<void>(resolve => {
          heldRefundResolve = resolve
        })
      }

      if (state.delayNextRefundMs > 0) {
        const ms = state.delayNextRefundMs
        state.delayNextRefundMs = 0
        await new Promise(r => setTimeout(r, ms))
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
      if (foundPayment.provider_id.includes('ocean')) {
        state.refundPosts.push({ paymentId, status: 409, body, headerKey })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Oceanpayment refund API is not enabled' })
      }

      const idempKey = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : ''
      if (!idempKey) {
        state.refundPosts.push({ paymentId, status: 409, body, headerKey })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Refund requires an idempotency key' })
      }

      if (state.failNextRefund503) {
        state.failNextRefund503 = false
        state.refundPosts.push({ paymentId, status: 503, body, headerKey })
        return sendJson(503, { code: 'ORDER_SOURCE_UNAVAILABLE', message: 'Gateway timeout (503)' })
      }

      if (state.failNextRefund409) {
        state.failNextRefund409 = false
        state.refundPosts.push({ paymentId, status: 409, body, headerKey })
        return sendJson(409, {
          code: 'ORDER_ACTION_CONFLICT',
          message: 'Refund action still in flight',
        })
      }

      if (state.return202OnNextRefund) {
        state.return202OnNextRefund = false
        state.refundPosts.push({ paymentId, status: 202, body, headerKey })
        return sendJson(202, { payment: structuredClone(foundPayment) }, { 'Idempotency-Key': idempKey })
      }

      const amount = Number(body.amount)
      if (!Number.isFinite(amount) || amount <= 0) {
        state.refundPosts.push({ paymentId, status: 409, body, headerKey })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Invalid amount' })
      }

      // Replay deduplication by idempotency_key
      const existingReplay = foundPayment.refunds.find(r => r.idempotency_key === idempKey)
      if (existingReplay) {
        state.refundPosts.push({ paymentId, status: 200, body, headerKey })
        return sendJson(200, { payment: structuredClone(foundPayment) }, { 'Idempotency-Key': idempKey })
      }

      const capturedCents = foundPayment.captures.reduce((s, c) => s + Math.round(c.amount * 100), 0)
      const refundedCents = foundPayment.refunds.reduce((s, r) => s + Math.round(r.amount * 100), 0)
      const requestedCents = Math.round(amount * 100)
      if (requestedCents > capturedCents - refundedCents) {
        state.refundPosts.push({ paymentId, status: 409, body, headerKey })
        return sendJson(409, { code: 'ORDER_ACTION_CONFLICT', message: 'Exceeds refundable balance' })
      }

      foundPayment.refunds.push({
        id: `ref_created_${++refSeq}`,
        amount,
        note: typeof body.note === 'string' ? body.note : undefined,
        idempotency_key: idempKey,
        created_at: '2026-12-17T04:15:00.000Z',
      })
      ownerOrder.summary.refunded_total = Number(((refundedCents + requestedCents) / 100).toFixed(2))
      state.refundPosts.push({ paymentId, status: 200, body, headerKey })
      return sendJson(200, { payment: structuredClone(foundPayment) }, { 'Idempotency-Key': idempKey })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` })
  })

  return { server, state }
}

test('Phase 4 Lane 4A E2E (All P0 & P1 Regressions): cross-order stale-response isolation, cross-reopen idempotency + HTTP 202, post-write 503 hard-lock, mandatory location_id + partial qty, ?openId= custom isolation, allowed_actions + Oceanpayment + 256-char note, non-superadmin readonly', async () => {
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
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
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

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await signIn(page, 'wilson@365d4u.com', 'SuperSecret123!')

    // 1. P1-3: Direct `?openId=ord_custom_99` custom order isolation (orders/page.tsx guesses kind='standard'!)
    state.nativeOrderGetIds.length = 0
    await page.goto(`http://127.0.0.1:${adminPort}/orders?openId=ord_custom_99`, {
      waitUntil: 'networkidle',
    })
    await page.waitForSelector('[data-testid="sheet-authoritative-stages"]')
    assert.equal(
      state.nativeOrderGetIds.includes('ord_custom_99'),
      false,
      'Custom order opened via ?openId= MUST NEVER trigger GET /admin/orders/ord_custom_99'
    )
    assert.equal(await page.locator('[data-testid="native-order-actions"]').count(), 0)
    assert.equal(await page.locator('[data-testid="native-refund-open-btn"]').count(), 0)
    const customSheetHeader = await page.locator('[data-testid="order-detail-sheet"]').textContent()
    assert.ok(customSheetHeader?.includes('定制单'), 'Direct ?openId= custom order must show 定制单 badge')
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // Navigate cleanly to /orders
    await page.goto(`http://127.0.0.1:${adminPort}/orders`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="order-row-#9101"]')

    // 2. Initial 503 honest error + Retry on #9101 + zero Medusa Admin link + zero backdrop-filter
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-order-error"]')
    await page.click('[data-testid="native-order-retry-btn"]')
    await page.waitForSelector('[data-testid="native-order-actions"]')

    const sheetText = await page.locator('[data-testid="order-detail-sheet"]').textContent()
    assert.equal(/在 Medusa 底层查看|Open in Medusa Admin/.test(sheetText || ''), false)
    assert.equal(await page.locator('[data-testid="order-detail-sheet"] a[href*="/app/orders"]').count(), 0)
    const hasBackdropFilter = await page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="order-detail-sheet"]')
      if (!sheet) return false
      return [sheet, ...Array.from(sheet.querySelectorAll('*'))].some(el => {
        const bf = window.getComputedStyle(el).backdropFilter
        return bf && bf !== 'none'
      })
    })
    assert.equal(hasBackdropFilter, false)

    // P1-4: Paid-unfulfilled #9101 MUST disable Cancel button (allowed_actions lacks 'cancel')
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), true)
    const paidCancelReason = await page.locator('[data-testid="native-cancel-disabled-reason"]').textContent()
    assert.match(paidCancelReason || '', /已支付/)

    // 3. P1-2: Mandatory location_id + partial fulfillment (1 of 2 units) on #9101
    await page.waitForSelector('[data-testid="native-ship-location-select"]')
    await page.click('[data-testid="native-ship-location-select"]')
    await page.getByRole('option', { name: /LA Studio Vault/ }).click()
    await page.fill('[data-testid="native-fulfill-qty-orli_9101_a"]', '1')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-PARTIAL-01')
    await page.fill('[data-testid="native-ship-tracking-url"]', 'https://track.dhl.com/DHL-PARTIAL-01')

    state.delayNextFulfillMs = 200
    const shipBtn = page.locator('[data-testid="native-ship-submit-btn"]')
    await Promise.all([shipBtn.click(), shipBtn.click().catch(() => {})])

    await page.waitForSelector('[data-testid="native-tracking-list"]')
    const partialTrackText = await page.locator('[data-testid="native-tracking-list"]').textContent()
    assert.ok(partialTrackText?.includes('DHL-PARTIAL-01'))
    assert.equal(state.fulfillmentPosts.length, 1, 'Double-click mutex must allow only 1 fulfillment POST')
    assert.equal(state.fulfillmentPosts[0].status, 200)
    assert.equal(state.fulfillmentPosts[0].body.location_id, 'sloc_la')
    assert.deepEqual(state.fulfillmentPosts[0].body.items, [{ id: 'orli_9101_a', quantity: 1 }])
    // Remaining 1 unit must still be shown for partial fulfillment
    const remainingQtyValue = await page.locator('[data-testid="native-fulfill-qty-orli_9101_a"]').inputValue()
    assert.equal(remainingQtyValue, '1')
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 4. P0-1: Delayed shipment on #9102 closed -> open #9101 -> release #9102 response -> MUST NOT contaminate #9101!
    await page.click('[data-testid="order-row-#9102"]')
    await page.waitForSelector('[data-testid="native-unshipped-fulfillments"]')
    // P1-2 honest existing-package UX: NO fake carrier dropdown, displays recorded carrier DHL read-only
    assert.equal(await page.locator('[data-testid="native-ship-carrier"]').count(), 0)
    const recordedCarrier = await page.locator('[data-testid="native-existing-package-carrier"]').textContent()
    assert.ok(recordedCarrier?.includes('DHL'))

    state.armHoldNextShipment('ord_std_packed')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'FDX-CROSS-GUARD')
    await page.click('[data-testid="native-ship-submit-btn"]')
    await state.heldShipmentStartedPromise

    // R2 P0-1: While shipment is in flight on #9102, Refund button on #9102 MUST be disabled (unified per-order write mutex)!
    assert.equal(
      await page.locator('[data-testid="native-refund-open-btn"]').isDisabled(),
      true,
      'Unified per-order write mutex must disable refund while shipment is in flight on the same order!'
    )

    // Close #9102 while its shipment POST is in flight, then open #9101!
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-payment-row-pay_9101_paypal"]')

    // Release #9102's delayed shipment response NOW
    state.releaseHeldShipment()
    await page.waitForTimeout(300)

    // Verify #9101 was NEVER overwritten with #9102 (`pay_9102_stripe` must NOT exist, `pay_9101_paypal` MUST stay!)
    assert.equal(await page.locator('[data-testid="native-payment-row-pay_9101_paypal"]').count(), 1)
    assert.equal(await page.locator('[data-testid="native-payment-row-pay_9102_stripe"]').count(), 0)
    // Also verify #9102 shipment POST did NOT send fake metadata.carrier
    const packedShipPost = state.shipmentPosts.find(p => p.orderId === 'ord_std_packed')
    assert.ok(packedShipPost)
    assert.equal('metadata' in packedShipPost.body, false, 'Existing fulfillment shipment must omit metadata')

    // 5. P0-2 + P1-4: Cross-reopen persistent sessionStorage idempotency key + 256-char single-line note + HTTP 202 + P1-1 refresh 503 hard-lock
    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')

    // Note input MUST be single-line <input maxlength="256"> (no <textarea>)
    const noteTag = await page
      .locator('[data-testid="native-refund-note-input"]')
      .evaluate(el => ({ tag: el.tagName, maxLength: (el as HTMLInputElement).maxLength }))
    assert.equal(noteTag.tag, 'INPUT')
    assert.equal(noteTag.maxLength, 256)

    // Attempt $20.50 refund -> first attempt hits 503
    await page.fill('[data-testid="native-refund-amount-input"]', '20.50')
    await page.fill('[data-testid="native-refund-note-input"]', 'Goodwill credit')
    state.failNextRefund503 = true
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.waitForSelector('[data-testid="native-refund-error"]')

    // CLOSE dialog AND CLOSE sheet completely, then REOPEN #9101!
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="native-refund-dialog"]').waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-refund-pending-banner"]')

    // Reopen refund dialog, enter SAME $20.50 + SAME note -> inject ambiguous HTTP 409 ORDER_ACTION_CONFLICT first!
    // R2 P0-2: Ambiguous 409 MUST preserve idempotency_key (NOT drop it!) and guide reconciliation.
    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')
    await page.fill('[data-testid="native-refund-amount-input"]', '20.50')
    await page.fill('[data-testid="native-refund-note-input"]', 'Goodwill credit')
    state.failNextRefund409 = true
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.waitForSelector('[data-testid="native-refund-error"]')
    const conflict409Err = await page.locator('[data-testid="native-refund-error"]').textContent()
    assert.match(conflict409Err || '', /409/)

    // Now retry third time (200 OK) + inject post-write refresh 503 on GET /admin/orders/ord_std_1 to verify P1-1 hard write-lock!
    state.failNextNativeOrderGet503For = 'ord_std_1'
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.locator('[data-testid="native-refund-dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })

    // Verify P0-2: ALL THREE attempts (503 -> reopen + 409 -> 200) reused the EXACT SAME idempotency_key!
    assert.equal(state.refundPosts.length, 3)
    assert.equal(state.refundPosts[0].paymentId, 'pay_9101_paypal')
    assert.equal(state.refundPosts[1].paymentId, 'pay_9101_paypal')
    assert.equal(state.refundPosts[2].paymentId, 'pay_9101_paypal')
    assert.equal(state.refundPosts[0].status, 503)
    assert.equal(state.refundPosts[1].status, 409)
    assert.equal(state.refundPosts[2].status, 200)
    assert.equal(
      state.refundPosts[0].body.idempotency_key,
      state.refundPosts[1].body.idempotency_key,
      'Cross-reopen retry MUST reuse exact same persisted idempotency_key!'
    )
    assert.equal(
      state.refundPosts[1].body.idempotency_key,
      state.refundPosts[2].body.idempotency_key,
      'Ambiguous 409 MUST preserve exact same persisted idempotency_key!'
    )
    assert.equal(state.refundPosts[2].body.amount, 20.5)

    // Verify P1-1: Post-write refresh 503 triggered hard write-lock + Reload button!
    await page.waitForSelector('[data-testid="native-refresh-lock-banner"]')
    assert.equal(await page.locator('[data-testid="native-refund-open-btn"]').isDisabled(), true)
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(), true)
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), true)

    // Click Reload -> fresh balance ($219.50 refundable) loads and unlocks writes
    await page.click('[data-testid="native-refresh-reload-btn"]')
    await page.locator('[data-testid="native-refresh-lock-banner"]').waitFor({ state: 'hidden' })
    const refreshedPayText = await page
      .locator('[data-testid="native-payment-row-pay_9101_paypal"]')
      .textContent()
    assert.ok(refreshedPayText?.includes('$20.50'))
    assert.ok(refreshedPayText?.includes('$219.50'))

    // 6. P0-2: HTTP 202 Accepted handling -> shows pending confirmation banner & preserves idempotency key!
    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')
    await page.fill('[data-testid="native-refund-amount-input"]', '10.00')
    await page.fill('[data-testid="native-refund-note-input"]', 'Async provider refund')
    state.return202OnNextRefund = true
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.locator('[data-testid="native-refund-dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })

    await page.waitForSelector('[data-testid="native-refund-pending-banner"]')
    const pendingBannerText = await page
      .locator('[data-testid="native-refund-pending-banner"]')
      .textContent()
    assert.match(pendingBannerText || '', /等待渠道确认|awaiting provider confirmation/)
    const storedAfter202 = await page.evaluate(() =>
      window.sessionStorage.getItem('d4u_admin_native_refund_intents_v1')
    )
    assert.ok(
      storedAfter202 && storedAfter202.includes('pending_confirmation'),
      'HTTP 202 Accepted MUST preserve idempotency_key in sessionStorage'
    )

    // 6b. R2 P0-2: sessionStorage QuotaExceededError MUST hard-block refund POST (ZERO network calls!)
    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')
    await page.fill('[data-testid="native-refund-amount-input"]', '12.00')
    await page.fill('[data-testid="native-refund-note-input"]', 'Quota fail test')
    const refundPostsBeforeQuota = state.refundPosts.length
    await page.evaluate(() => {
      const proto = Storage.prototype
      ;(window as unknown as Record<string, unknown>).__origSetItem = proto.setItem
      proto.setItem = function () {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      }
    })
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await page.waitForSelector('[data-testid="native-refund-error"]')
    const quotaErrText = await page.locator('[data-testid="native-refund-error"]').textContent()
    assert.match(quotaErrText || '', /会话存储|sessionStorage/)
    assert.equal(
      state.refundPosts.length,
      refundPostsBeforeQuota,
      'Refund POST MUST NOT be sent when sessionStorage persistence fails!'
    )
    await page.evaluate(() => {
      const orig = (window as unknown as Record<string, unknown>).__origSetItem as typeof Storage.prototype.setItem
      if (orig) Storage.prototype.setItem = orig
    })
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="native-refund-dialog"]').waitFor({ state: 'hidden' })

    // 6c. R3 P0-1: In-flight refund -> browser Back to Home (SPA unmount) -> return to /orders & reopen SAME #9101
    // -> release delayed refund 200 -> reopened sheet MUST automatically reload fresh balance ($45.50 refunded / $194.50 refundable)
    // and NEVER unlock with stale $20.50 refunded!
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.locator('a[href="/"]').first().click()
    await page.waitForURL(u => u.pathname === '/')
    await page.locator('[data-testid="nav-orders-all"]').click()
    await page.waitForURL(u => u.pathname === '/orders')
    await page.waitForSelector('[data-testid="order-row-#9101"]')
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-refund-open-btn"]')

    await page.click('[data-testid="native-refund-open-btn"]')
    await page.waitForSelector('[data-testid="native-refund-dialog"]')
    await page.fill('[data-testid="native-refund-amount-input"]', '25.00')
    await page.fill('[data-testid="native-refund-note-input"]', 'In-flight reopen guard')
    state.armHoldNextRefund('pay_9101_paypal')
    await page.click('[data-testid="native-refund-confirm-btn"]')
    await state.heldRefundStartedPromise

    // Browser Back to Home while refund POST is in flight (unmounts /orders & dialog/sheet!), then re-enter /orders and reopen #9101
    await page.goBack()
    await page.waitForURL(u => u.pathname === '/')
    await page.locator('[data-testid="nav-orders-all"]').click()
    await page.waitForSelector('[data-testid="order-row-#9101"]')
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-payment-row-pay_9101_paypal"]')

    // While refund is STILL in flight, reopened #9101 MUST keep refund button HARD-LOCKED!
    assert.equal(
      await page.locator('[data-testid="native-refund-open-btn"]').isDisabled(),
      true,
      'Reopened sheet while refund is in flight MUST keep refund button disabled!'
    )

    // Release delayed $25.00 refund 200 -> reopened sheet MUST auto-reload to $45.50 refunded & $194.50 refundable!
    state.releaseHeldRefund()
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-testid="native-payment-row-pay_9101_paypal"]')
      return Boolean(row && row.textContent?.includes('$45.50') && row.textContent?.includes('$194.50'))
    })
    assert.equal(
      await page.locator('[data-testid="native-refund-open-btn"]').isDisabled(),
      false,
      'After authoritative auto-reload completes, refund button unlocks with fresh $194.50 balance'
    )

    // 7. P0-1: Same-order close + reopen stale GET cannot overwrite newer balance
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    state.armHoldNextNativeGet('ord_std_1', 99) // Stale response says $99.00 refunded
    await page.click('[data-testid="order-row-#9101"]')
    await state.heldNativeGetStartedPromise
    // Close & reopen immediately so a newer GET succeeds with real $45.50 refunded
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="order-row-#9101"]')
    await page.waitForSelector('[data-testid="native-payment-row-pay_9101_paypal"]')
    state.releaseHeldNativeGet()
    await page.waitForTimeout(250)
    const afterStaleRelease = await page
      .locator('[data-testid="native-payment-row-pay_9101_paypal"]')
      .textContent()
    assert.ok(afterStaleRelease?.includes('$45.50'), 'Fresh balance must remain $45.50')
    assert.equal(afterStaleRelease?.includes('$99.00'), false, 'Stale reopen GET must be discarded')
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 8. P1-4: Oceanpayment order #9104 hides native refund & blocks unverified-address shipping
    await page.click('[data-testid="order-row-#9104"]')
    await page.waitForSelector('[data-testid="native-payment-unsupported-pay_9104_ocean"]')
    assert.equal(await page.locator('[data-testid="native-refund-open-btn"]').count(), 0)
    await page.waitForSelector('[data-testid="native-fulfill-blocked-reason"]')
    const addrBlocked = await page.locator('[data-testid="native-fulfill-blocked-reason"]').textContent()
    assert.match(addrBlocked || '', /收货地址尚未核验/)
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9. P1-4: Unpaid & unfulfilled order #9103 CAN be cancelled via high-risk confirmation dialog
    await page.click('[data-testid="order-row-#9103"]')
    await page.waitForSelector('[data-testid="native-cancel-open-btn"]')
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), false)
    await page.click('[data-testid="native-cancel-open-btn"]')
    await page.waitForSelector('[data-testid="native-cancel-dialog"]')
    await page.click('[data-testid="native-cancel-confirm-btn"]')
    await page.locator('[data-testid="native-cancel-dialog"]').waitFor({ state: 'hidden', timeout: 10_000 })
    assert.equal(state.cancelPosts.length, 1)
    assert.equal(state.cancelPosts[0].status, 200)
    assert.equal(await page.locator('[data-testid="native-cancel-open-btn"]').isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9b. R2/R3 P1-2: Missing finance/allocations blocks refund + create 200 omitting fulfillments -> follow-up GET 503
    // even across close & reopen while in flight MUST lock reopened sheet with Reload banner!
    await page.click('[data-testid="order-row-#9105"]')
    await page.waitForSelector('[data-testid="native-payment-evidence-pay_9105_paypal"]')
    assert.equal(
      await page.locator('[data-testid="native-refund-open-btn"]').count(),
      0,
      'Missing finance.allocations MUST fail-closed and disable native refund!'
    )
    await page.waitForSelector('[data-testid="native-ship-location-select"]')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-REFETCH-503')
    state.armHoldNextFulfill('ord_std_refetch503')
    state.omitFulfillmentsInCreateRespFor = 'ord_std_refetch503'
    const fulfillBefore503 = state.fulfillmentPosts.length
    await page.click('[data-testid="native-ship-submit-btn"]')
    await state.heldFulfillStartedPromise

    // Close & reopen #9105 WHILE create+refetch503 is in flight!
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="order-row-#9105"]')
    await page.waitForSelector('[data-testid="native-ship-submit-btn"]')
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(), true)

    // Arm follow-up GET 503 right before releasing held create 200 -> reopened #9105 MUST show hard-lock banner & stay disabled!
    state.failNextNativeOrderGet503For = 'ord_std_refetch503'
    state.releaseHeldFulfill()
    await page.waitForSelector('[data-testid="native-refresh-lock-banner"]')
    assert.equal(state.fulfillmentPosts.length, fulfillBefore503 + 1)
    assert.equal(
      await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(),
      true,
      'Follow-up GET 503 after fulfillment create MUST hard-lock reopened sheet to prevent duplicate packages!'
    )

    // Even closing & reopening #9105 while backend GET is still 503 MUST keep it locked (cannot bypass lock!)
    state.failNextNativeOrderGet503For = 'ord_std_refetch503'
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="order-row-#9105"]')
    await page.waitForSelector('[data-testid="native-order-error"]')
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').count(), 0)

    // Once backend GET recovers, clicking Retry loads fresh state showing the unshipped fulfillment!
    await page.click('[data-testid="native-order-retry-btn"]')
    await page.waitForSelector('[data-testid="native-unshipped-fulfillments"]')
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9c. R3 P1-1 & P1-2: First unit on #9106 held while closed+reopened -> auto-reloads with tracking & remaining=1;
    // then second unit has create omit fulfillments + follow-up GET returns unlabeled UPS (unshipped) + own DHL (ALREADY SHIPPED)
    // -> MUST NOT ship onto UPS and MUST hard-lock with Reload banner!
    await page.click('[data-testid="order-row-#9106"]')
    await page.waitForSelector('[data-testid="native-ship-location-select"]')
    await page.fill('[data-testid="native-fulfill-qty-orli_9106_a"]', '1')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-REOPEN-01')
    state.armHoldNextFulfill('ord_std_ambig')
    await page.click('[data-testid="native-ship-submit-btn"]')
    await state.heldFulfillStartedPromise

    // Close & reopen #9106 while first partial fulfillment is in flight
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })
    await page.click('[data-testid="order-row-#9106"]')
    await page.waitForSelector('[data-testid="native-ship-submit-btn"]')
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(), true)

    // Release delayed fulfillment -> reopened #9106 MUST auto-reload showing DHL-REOPEN-01 & remaining=1!
    state.releaseHeldFulfill()
    await page.waitForSelector('[data-testid="native-tracking-list"]')
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-testid="native-tracking-list"]')
      const qty = document.querySelector('[data-testid="native-fulfill-qty-orli_9106_a"]') as HTMLInputElement | null
      return Boolean(list?.textContent?.includes('DHL-REOPEN-01') && qty?.value === '1')
    })

    // Now test R3 P1-2 on remaining 1 unit: own DHL is already shipped, leaving only unlabeled UPS unshipped!
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-NEVER-ON-UPS')
    state.omitFulfillmentsInCreateRespFor = 'ord_std_ambig'
    state.injectAlreadyShippedWithOtherUpsFor = 'ord_std_ambig'
    const shipCountBeforeAlreadyShipped = state.shipmentPosts.length
    await page.click('[data-testid="native-ship-submit-btn"]')
    await page.waitForSelector('[data-testid="native-refresh-lock-banner"]')
    assert.equal(
      state.shipmentPosts.length,
      shipCountBeforeAlreadyShipped,
      'When own fulfillment is already shipped, MUST NEVER attach DHL tracking to remaining unlabeled UPS package!'
    )
    assert.equal(await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9d. R4 P1-1: Shipment 409 after concurrent UPS creation -> auto-reload switches target to UPS
    // and MUST immediately clear DHL trackingNumber & trackingUrl so retry CANNOT write DHL onto UPS!
    await page.click('[data-testid="order-row-#9107"]')
    await page.waitForSelector('[data-testid="native-ship-location-select"]')
    await page.fill('[data-testid="native-fulfill-qty-orli_9107_a"]', '1')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-LOST-1')
    await page.fill('[data-testid="native-ship-tracking-url"]', 'https://dhl.example.com/DHL-LOST-1')
    state.injectConcurrentUpsFor = 'ord_std_r4_conflict'
    state.conflictNextShipmentAlreadyShippedFor = 'ord_std_r4_conflict'
    const shipBeforeR4Conflict = state.shipmentPosts.length
    await page.click('[data-testid="native-ship-submit-btn"]')

    // Wait for auto-reload to switch target to UPS & show target-changed notice with CLEARED inputs!
    await page.waitForSelector('[data-testid="native-ship-target-changed-notice"]')
    await page.waitForSelector('[data-testid="native-ship-target-fulfillment"]')
    const targetFulText = await page.locator('[data-testid="native-ship-target-fulfillment"]').textContent()
    assert.ok(targetFulText?.includes('ful_ups_r4_conflict'))
    assert.equal(
      await page.locator('[data-testid="native-ship-tracking-number"]').inputValue(),
      '',
      'After 409 switches target from shipped DHL to UPS, tracking number MUST be cleared!'
    )
    assert.equal(
      await page.locator('[data-testid="native-ship-tracking-url"]').inputValue(),
      '',
      'After 409 switches target from shipped DHL to UPS, tracking URL MUST be cleared!'
    )
    // Clicking submit immediately MUST be blocked by empty tracking validation — ZERO shipment POST to UPS!
    assert.equal(state.shipmentPosts.length, shipBeforeR4Conflict + 1)
    assert.equal(state.shipmentPosts[state.shipmentPosts.length - 1].status, 409)
    await page.click('[data-testid="native-ship-submit-btn"]')
    await page.waitForSelector('[data-testid="native-ship-error"]')
    assert.equal(
      state.shipmentPosts.length,
      shipBeforeR4Conflict + 1,
      'Retry without re-entering tracking MUST NOT attach DHL tracking to UPS!'
    )
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 9e. R4 P1-2: Fulfillment create returns 200 on server, then browser response is DROPPED (Failed to fetch)!
    // Must lock writes, auto-reload dual-GET, discover the created fulfillment, clear tracking, and NEVER duplicate create!
    await page.click('[data-testid="order-row-#9108"]')
    await page.waitForSelector('[data-testid="native-ship-location-select"]')
    await page.fill('[data-testid="native-fulfill-qty-orli_9108_a"]', '1')
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-DROP-01')

    let droppedOnce = false
    const dropRoutePattern = '**/api/admin/orders/ord_std_r4_drop/fulfillments*'
    await page.route(dropRoutePattern, async route => {
      if (
        !droppedOnce &&
        route.request().method() === 'POST' &&
        !route.request().url().includes('/shipments')
      ) {
        droppedOnce = true
        // Forward to real mock backend so fulfillment IS committed on server, then drop response!
        await route.fetch()
        await route.abort('failed')
        return
      }
      await route.continue()
    })

    const r4DropFulBefore = state.fulfillmentPosts.filter(p => p.orderId === 'ord_std_r4_drop').length
    const r4DropShipBefore = state.shipmentPosts.filter(p => p.orderId === 'ord_std_r4_drop').length
    await page.click('[data-testid="native-ship-submit-btn"]')

    // Auto-reload MUST run after Failed to fetch and switch form to ship_existing for the committed package!
    await page.waitForSelector('[data-testid="native-unshipped-fulfillments"]')
    await page.waitForSelector('[data-testid="native-ship-target-changed-notice"]')
    assert.equal(
      state.fulfillmentPosts.filter(p => p.orderId === 'ord_std_r4_drop').length,
      r4DropFulBefore + 1
    )
    assert.equal(
      await page.locator('[data-testid="native-ship-tracking-number"]').inputValue(),
      '',
      'Tracking number MUST be cleared after uncertain create reload so operator verifies package!'
    )
    await page.unroute(dropRoutePattern)

    // Operator re-enters tracking & submits -> MUST ship existing fulfillment with ZERO duplicate create!
    await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-DROP-01')
    await page.click('[data-testid="native-ship-submit-btn"]')
    await page.waitForSelector('[data-testid="native-tracking-list"]')
    await page.waitForFunction(() =>
      Boolean(document.querySelector('[data-testid="native-tracking-list"]')?.textContent?.includes('DHL-DROP-01'))
    )
    assert.equal(
      state.fulfillmentPosts.filter(p => p.orderId === 'ord_std_r4_drop').length,
      r4DropFulBefore + 1,
      'MUST NEVER create a second duplicate fulfillment after response-lost create!'
    )
    assert.equal(
      state.shipmentPosts.filter(p => p.orderId === 'ord_std_r4_drop').length,
      r4DropShipBefore + 1
    )
    await page.keyboard.press('Escape')
    await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'hidden' })

    // 10. Bilingual toggle zh-CN -> en via sidebar user avatar menu
    await page.click('[data-testid="staff-menu-trigger"]')
    await page.click('[data-testid="pref-lang-en"]')
    await page.click('[data-testid="order-row-#9104"]')
    await page.waitForSelector('[data-testid="native-order-actions"]')
    const enText = await page.locator('[data-testid="native-order-actions"]').textContent()
    assert.ok(enText?.includes('Fulfillment & Tracking'))
    assert.ok(enText?.includes('Oceanpayment does not support automated native refunds'))
    assert.ok(enText?.includes('Shipping address must be verified before shipping'))
    await context.close()

    // 11. Non-superadmin read-only gate
    const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const staffPage = await staffContext.newPage()
    await signIn(staffPage, 'ada@365d4u.com', 'StaffPass123!')
    await staffPage.goto(`http://127.0.0.1:${adminPort}/orders`, { waitUntil: 'networkidle' })
    await staffPage.waitForSelector('[data-testid="order-row-#9101"]')
    await staffPage.click('[data-testid="order-row-#9101"]')
    await staffPage.waitForSelector('[data-testid="native-actions-readonly-notice"]')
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
