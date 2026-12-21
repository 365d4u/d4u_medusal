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

interface MockBill {
  id: string
  bill_no: string
  status: 'unpaid' | 'paid' | 'cancelled' | 'refunded'
  source_order_type: 'native_order' | 'custom_order' | 'legacy_order'
  source_order_id: string | null
  source_order_no: string
  customer_email: string
  customer_id: string | null
  currency_code: 'usd'
  original_shipping_method: string | null
  requested_shipping_method: string
  amount_cents: number
  shipping_address_json: Record<string, unknown> | null
  note: string | null
  paid_total_cents: number
  refunded_total_cents: number
  paid_payment_card_id: string | null
  provider: string | null
  provider_payment_id: string | null
  paid_at: string | null
  cancelled_at: string | null
  cancelled_by_staff_id: string | null
  cancel_reason: string | null
  override_ship_audit_json: Array<{
    action: 'ship' | 'fulfill'
    action_id: string
    staff_id: string
    reason: string
    at: string
  }> | null
  created_by_staff_id: string
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

interface MockInvoice {
  id: string
  display_id: number
  created_at: string
  paid_at: string | null
  amount: number
  currency_code: string
  status: 'unpaid' | 'paid' | 'canceled' | 'on_hold' | 'refunded' | 'failed'
  payment_reason?: 'echeck'
  items: Array<{ title: string; unit_price: number; quantity: number; thumbnail?: string }>
  invoice_email: string
  email: string
  note: string
  customer_note: string
  contact_version: number
  created_by: string
  payment_path: string
  payment_url: string
  no_ocean_limit: boolean
  notifications: Array<Record<string, unknown>>
}

function createItem282MockMedusa() {
  let billSeq = 10
  let cardSeq = 10
  let customDraftSeq = 200
  let invoiceDisplaySeq = 9200
  let refundCalls = 0
  let invoiceCreateFailOnce = true
  let invoiceContactConflictOnce = true

  const state = {
    actorMode: 'superadmin' as 'superadmin' | 'products_only',
    delayNativeOrderGetId: null as string | null,
    releaseDelayedNativeOrderGet: null as (() => void) | null,
    delayCardPostOnce: false,
    releaseDelayedCardPost: null as (() => void) | null,
    delayInvoiceContactSaveNumber: null as string | null,
    releaseDelayedInvoiceContactSave: null as (() => void) | null,
    delayInvoiceContactSaveOkNumber: null as string | null,
    releaseDelayedInvoiceContactSaveOk: null as (() => void) | null,
    delayCustomOrdersForEmail: null as string | null,
    releaseDelayedCustomOrders: [] as Array<() => void>,
    delayDraftCreateOnce: false,
    releaseDelayedDraftCreate: null as (() => void) | null,
    delayBillCreateOnce: false,
    releaseDelayedBillCreate: null as (() => void) | null,
    returnPendingRefundOnceFor: null as string | null,
    stripFulfillmentItemsOnNextGetFor: null as string | null,
    appendNullLineItemOnNextGetFor: null as string | null,
    failOrderCenterGetOnceFor: null as string | null,
    failInvoiceDetailGetOnceFor: null as string | null,
    failShippingBillsForEmail: null as string | null,
    step2ShipmentWarningOnceFor: 'order_std_802' as string | null,
    inject13UnpaidBillsOnCustomOrderId: null as string | null,
    capturedCardPosts: [] as Array<Record<string, unknown>>,
    capturedBillCreates: [] as Array<Record<string, unknown>>,
    capturedBillCancels: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedBillRefunds: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedInvoiceCreates: [] as Array<{ key: string | null; body: Record<string, unknown> }>,
    capturedInvoiceContactUpdates: [] as Array<{ number: string; body: Record<string, unknown> }>,
    capturedInvoiceResends: [] as Array<{ number: string; key: string | null }>,
    capturedInvoiceVoids: [] as string[],
    capturedNativeFulfillPosts: [] as Array<{ orderId: string; body: Record<string, unknown> }>,
    capturedNativeShipPosts: [] as Array<{ orderId: string; fulfillmentId: string; body: Record<string, unknown> }>,
    capturedCustomShipPosts: [] as Array<Record<string, unknown>>,
  }

  const customOrders = [
    {
      id: 'co_vip_01',
      order_no: 'CO-20261217-101',
      bundle_group_no: null,
      medusa_order_id: 'order_custom_101',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: '18K Custom Diamond Pendant',
      status: 'active',
      current_stage: 4,
      stage_started: true,
      product_id: 'prod_custom',
      variant_id: 'var_custom',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 120000,
      shipping_fee_cents: 0,
      paid_total_cents: 120000,
      refunded_total_cents: 0,
      threshold_policy_code: 'POLICY_B',
      spec_json: { metal_type: '18K Yellow Gold' },
      staff_id: 'staff_super',
      version: 4,
      promoted_at: '2026-12-10T08:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-10T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
    },
    {
      id: 'co_vip_02',
      order_no: 'CO-20261217-102',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: '14K Iced Name Bracelet',
      status: 'draft',
      current_stage: 1,
      stage_started: false,
      product_id: 'prod_custom',
      variant_id: 'var_custom',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 60000,
      shipping_fee_cents: 0,
      paid_total_cents: 0,
      refunded_total_cents: 0,
      threshold_policy_code: 'POLICY_B',
      spec_json: null,
      staff_id: 'staff_super',
      version: 1,
      promoted_at: null,
      cancelled_at: null,
      created_at: '2026-12-16T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
    },
    {
      id: 'co_dup_a',
      order_no: 'CO-20261217-DUPA',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_dup_a',
      customer_email: 'dup@example.com',
      title: 'Duplicate Email Owner A Pendant',
      status: 'draft',
      current_stage: 1,
      stage_started: false,
      product_id: 'prod_custom',
      variant_id: 'var_custom',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 30000,
      shipping_fee_cents: 0,
      paid_total_cents: 0,
      refunded_total_cents: 0,
      threshold_policy_code: 'POLICY_B',
      spec_json: null,
      staff_id: 'staff_super',
      version: 1,
      promoted_at: null,
      cancelled_at: null,
      created_at: '2026-12-16T09:00:00.000Z',
      updated_at: '2026-12-16T09:00:00.000Z',
    },
    {
      id: 'co_many_bills',
      order_no: 'CO-20261217-MANY',
      bundle_group_no: null,
      medusa_order_id: null,
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      title: '18K Cuban Link 13-Bill Test',
      status: 'active',
      current_stage: 4,
      stage_started: true,
      product_id: 'prod_custom',
      variant_id: 'var_custom',
      sku: 'CUSTOM-JEWELRY-GENERIC',
      product_classification: 'physical',
      requires_shipping: true,
      is_billable_digital_good: false,
      currency_code: 'usd',
      product_total_cents: 90000,
      shipping_fee_cents: 0,
      paid_total_cents: 90000,
      refunded_total_cents: 0,
      threshold_policy_code: 'POLICY_B',
      spec_json: null,
      staff_id: 'staff_super',
      version: 2,
      promoted_at: '2026-12-10T08:00:00.000Z',
      cancelled_at: null,
      created_at: '2026-12-10T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
    },
  ]

  const nativeOrders: Array<Record<string, unknown>> = [
    {
      id: 'order_std_801',
      display_id: 801,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'marcus.j@gmail.com',
      currency_code: 'usd',
      total: 420,
      created_at: '2026-12-15T10:00:00.000Z',
      updated_at: '2026-12-15T10:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 420,
        refunded_total: 0,
        current_order_total: 420,
        pending_difference: 0,
      },
      customer: { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
      items: [
        {
          id: 'oli_801',
          title: 'S925 Moissanite Tennis Chain',
          quantity: 1,
          unit_price: 420,
          variant_sku: 'TC-S925-20',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Jordan',
        address_1: '888 Sunset Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90069',
        country_code: 'us',
        phone: '+1-310-555-0199',
      },
      fulfillments: [] as Array<Record<string, unknown>>,
      payment_collections: [],
    },
    {
      id: 'order_std_802',
      display_id: 802,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'marcus.j@gmail.com',
      currency_code: 'usd',
      total: 310,
      created_at: '2026-12-16T10:00:00.000Z',
      updated_at: '2026-12-16T10:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 310,
        refunded_total: 0,
        current_order_total: 310,
        pending_difference: 0,
      },
      customer: { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
      items: [
        {
          id: 'oli_802',
          title: 'S925 Iced Signet Ring',
          quantity: 1,
          unit_price: 310,
          variant_sku: 'SR-S925-9',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Jordan',
        address_1: '888 Sunset Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90069',
        country_code: 'us',
        phone: '+1-310-555-0199',
      },
      fulfillments: [] as Array<Record<string, unknown>>,
      payment_collections: [],
    },
    {
      id: 'order_std_803',
      display_id: 803,
      status: 'pending',
      fulfillment_status: 'partially_shipped',
      payment_status: 'captured',
      email: 'marcus.j@gmail.com',
      currency_code: 'usd',
      total: 620,
      created_at: '2026-12-16T09:00:00.000Z',
      updated_at: '2026-12-16T09:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 620,
        refunded_total: 0,
        current_order_total: 620,
        pending_difference: 0,
      },
      customer: { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
      items: [
        {
          id: 'oli_803',
          title: 'S925 Cuban Bracelet',
          quantity: 2,
          unit_price: 310,
          variant_sku: 'CB-S925-8',
          detail: { fulfilled_quantity: 1, shipped_quantity: 1, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Jordan',
        address_1: '888 Sunset Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90069',
        country_code: 'us',
        phone: '+1-310-555-0199',
      },
      fulfillments: [
        {
          id: 'ful_803_shipped',
          location_id: 'sloc_la',
          packed_at: '2026-12-16T09:10:00.000Z',
          shipped_at: '2026-12-16T09:20:00.000Z',
          delivered_at: null,
          canceled_at: null,
          items: [{ id: 'fi_803_1', line_item_id: 'oli_803', quantity: 1 }],
          labels: [{ tracking_number: 'DHL-803-PART1', tracking_url: '', label_url: '' }],
          metadata: { carrier: 'DHL' },
        },
      ] as Array<Record<string, unknown>>,
      payment_collections: [],
    },
    {
      id: 'order_std_804',
      display_id: 804,
      status: 'pending',
      fulfillment_status: 'not_fulfilled',
      payment_status: 'captured',
      email: 'marcus.j@gmail.com',
      currency_code: 'usd',
      total: 250,
      created_at: '2026-12-16T08:00:00.000Z',
      updated_at: '2026-12-16T08:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 250,
        refunded_total: 0,
        current_order_total: 250,
        pending_difference: 0,
      },
      customer: { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
      items: [
        {
          id: 'oli_804',
          title: 'S925 Moissanite Studs',
          quantity: 1,
          unit_price: 250,
          variant_sku: 'MS-S925-1',
          detail: { fulfilled_quantity: 0, shipped_quantity: 0, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Jordan',
        address_1: '888 Sunset Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90069',
        country_code: 'us',
        phone: '+1-310-555-0199',
      },
      fulfillments: [] as Array<Record<string, unknown>>,
      payment_collections: [],
    },
    {
      id: 'order_std_805',
      display_id: 805,
      status: 'pending',
      fulfillment_status: 'partially_shipped',
      payment_status: 'captured',
      email: 'marcus.j@gmail.com',
      currency_code: 'usd',
      total: 620,
      created_at: '2026-12-16T07:00:00.000Z',
      updated_at: '2026-12-16T07:00:00.000Z',
      canceled_at: null,
      summary: {
        paid_total: 620,
        refunded_total: 0,
        current_order_total: 620,
        pending_difference: 0,
      },
      customer: { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
      items: [
        {
          id: 'oli_805',
          title: 'S925 Rope Chain',
          quantity: 2,
          unit_price: 310,
          variant_sku: 'RC-S925-22',
          detail: { fulfilled_quantity: 1, shipped_quantity: 1, written_off_quantity: 0 },
        },
      ],
      shipping_address: {
        first_name: 'Marcus',
        last_name: 'Jordan',
        address_1: '888 Sunset Blvd',
        city: 'Los Angeles',
        province: 'CA',
        postal_code: '90069',
        country_code: 'us',
        phone: '+1-310-555-0199',
      },
      fulfillments: [
        {
          id: 'ful_805_shipped',
          location_id: 'sloc_la',
          packed_at: '2026-12-16T07:10:00.000Z',
          shipped_at: '2026-12-16T07:20:00.000Z',
          delivered_at: null,
          canceled_at: null,
          items: [{ id: 'fi_805_1', line_item_id: 'oli_805', quantity: 1 }],
          labels: [{ tracking_number: 'DHL-805-PART1', tracking_url: '', label_url: '' }],
          metadata: { carrier: 'DHL' },
        },
      ] as Array<Record<string, unknown>>,
      payment_collections: [],
    },
  ]

  const shippingBills: MockBill[] = [
    {
      id: 'shp_unpaid_native',
      bill_no: 'SHP-20261217-AA0011223344',
      status: 'unpaid',
      source_order_type: 'native_order',
      source_order_id: 'order_std_801',
      source_order_no: '801',
      customer_email: 'marcus.j@gmail.com',
      customer_id: 'cus_marcus',
      currency_code: 'usd',
      original_shipping_method: 'Standard Free',
      requested_shipping_method: 'DHL Express',
      amount_cents: 3500,
      shipping_address_json: null,
      note: 'Upgrade standard order #801 to DHL Express',
      paid_total_cents: 0,
      refunded_total_cents: 0,
      paid_payment_card_id: null,
      provider: null,
      provider_payment_id: null,
      paid_at: null,
      cancelled_at: null,
      cancelled_by_staff_id: null,
      cancel_reason: null,
      override_ship_audit_json: null,
      created_by_staff_id: 'staff_super',
      version: 1,
      created_at: '2026-12-17T08:00:00.000Z',
      updated_at: '2026-12-17T08:00:00.000Z',
      deleted_at: null,
    },
    {
      id: 'shp_unpaid_custom',
      bill_no: 'SHP-20261217-BB0011223344',
      status: 'unpaid',
      source_order_type: 'custom_order',
      source_order_id: 'co_vip_01',
      source_order_no: 'CO-20261217-101',
      customer_email: 'marcus.j@gmail.com',
      customer_id: 'cus_marcus',
      currency_code: 'usd',
      original_shipping_method: 'Standard Free',
      requested_shipping_method: 'FedEx Priority Overnight',
      amount_cents: 5000,
      shipping_address_json: null,
      note: 'Custom pendant rush delivery',
      paid_total_cents: 0,
      refunded_total_cents: 0,
      paid_payment_card_id: null,
      provider: null,
      provider_payment_id: null,
      paid_at: null,
      cancelled_at: null,
      cancelled_by_staff_id: null,
      cancel_reason: null,
      override_ship_audit_json: null,
      created_by_staff_id: 'staff_super',
      version: 1,
      created_at: '2026-12-17T08:30:00.000Z',
      updated_at: '2026-12-17T08:30:00.000Z',
      deleted_at: null,
    },
    {
      id: 'shp_paid_refundable',
      bill_no: 'SHP-20261216-CC0011223344',
      status: 'paid',
      source_order_type: 'native_order',
      source_order_id: 'order_std_801',
      source_order_no: '801',
      customer_email: 'marcus.j@gmail.com',
      customer_id: 'cus_marcus',
      currency_code: 'usd',
      original_shipping_method: 'Standard Free',
      requested_shipping_method: 'UPS Next Day Air',
      amount_cents: 4500,
      shipping_address_json: null,
      note: 'Paid upgrade ready for warehouse',
      paid_total_cents: 4500,
      refunded_total_cents: 0,
      paid_payment_card_id: 'pc_hist_01',
      provider: 'paypal_ppcp',
      provider_payment_id: 'CAP-998877',
      paid_at: '2026-12-16T12:00:00.000Z',
      cancelled_at: null,
      cancelled_by_staff_id: null,
      cancel_reason: null,
      override_ship_audit_json: null,
      created_by_staff_id: 'staff_super',
      version: 2,
      created_at: '2026-12-16T11:00:00.000Z',
      updated_at: '2026-12-16T12:00:00.000Z',
      deleted_at: null,
    },
    {
      id: 'shp_paid_partial',
      bill_no: 'SHP-20261216-DD0011223344',
      status: 'paid',
      source_order_type: 'native_order',
      source_order_id: 'order_std_802',
      source_order_no: '802',
      customer_email: 'marcus.j@gmail.com',
      customer_id: 'cus_marcus',
      currency_code: 'usd',
      original_shipping_method: 'Standard Free',
      requested_shipping_method: 'DHL Express',
      amount_cents: 4500,
      shipping_address_json: null,
      note: 'Bill for partial refund & storage test',
      paid_total_cents: 4500,
      refunded_total_cents: 0,
      paid_payment_card_id: 'pc_hist_01',
      provider: 'paypal_ppcp',
      provider_payment_id: 'CAP-PARTIAL-1',
      paid_at: '2026-12-16T12:00:00.000Z',
      cancelled_at: null,
      cancelled_by_staff_id: null,
      cancel_reason: null,
      override_ship_audit_json: null,
      created_by_staff_id: 'staff_super',
      version: 2,
      created_at: '2026-12-16T11:30:00.000Z',
      updated_at: '2026-12-16T12:00:00.000Z',
      deleted_at: null,
    },
    {
      id: 'shp_r2_corrupt',
      bill_no: 'SHP-20261216-R2CORRUPT111',
      status: 'paid',
      source_order_type: 'native_order',
      source_order_id: 'order_std_804',
      source_order_no: '804',
      customer_email: 'marcus.j@gmail.com',
      customer_id: 'cus_marcus',
      currency_code: 'usd',
      original_shipping_method: 'Standard Free',
      requested_shipping_method: 'FedEx Priority',
      amount_cents: 4500,
      shipping_address_json: null,
      note: 'R2 P0 corrupted key test',
      paid_total_cents: 4500,
      refunded_total_cents: 0,
      paid_payment_card_id: 'pc_hist_02',
      provider: 'paypal_ppcp',
      provider_payment_id: 'CAP-R2-1',
      paid_at: '2026-12-16T12:00:00.000Z',
      cancelled_at: null,
      cancelled_by_staff_id: null,
      cancel_reason: null,
      override_ship_audit_json: null,
      created_by_staff_id: 'staff_super',
      version: 2,
      created_at: '2026-12-16T11:45:00.000Z',
      updated_at: '2026-12-16T12:00:00.000Z',
      deleted_at: null,
    },
  ]
  const pagedCustomerBills: MockBill[] = Array.from({ length: 101 }, (_, idx) => ({
    id: `shp_paged_${idx + 1}`,
    bill_no: `SHP-20261217-PG${String(idx + 1).padStart(4, '0')}AABB`,
    status: 'unpaid',
    source_order_type: 'legacy_order',
    source_order_id: null,
    source_order_no: `WC-${50000 + idx + 1}`,
    customer_email: 'paged.bills@example.com',
    customer_id: null,
    currency_code: 'usd',
    original_shipping_method: null,
    requested_shipping_method: 'DHL Express',
    amount_cents: 2500,
    shipping_address_json: null,
    note: null,
    paid_total_cents: 0,
    refunded_total_cents: 0,
    paid_payment_card_id: null,
    provider: null,
    provider_payment_id: null,
    paid_at: null,
    cancelled_at: null,
    cancelled_by_staff_id: null,
    cancel_reason: null,
    override_ship_audit_json: null,
    created_by_staff_id: 'staff_super',
    version: 1,
    created_at: '2026-12-17T06:00:00.000Z',
    updated_at: '2026-12-17T06:00:00.000Z',
    deleted_at: null,
  }))

  const paymentCards: Array<Record<string, unknown>> = [
    {
      id: 'pc_hist_01',
      card_no: 'PC-20261216-001',
      customer_id: 'cus_marcus',
      customer_email: 'marcus.j@gmail.com',
      status: 'paid',
      effective_status: 'paid',
      currency_code: 'usd',
      total_amount_cents: 64500,
      settled_total_cents: 4500,
      deselected_order_ids: ['co_vip_02'],
      settled_items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id: 'shp_paid_refundable',
          bill_no: 'SHP-20261216-CC0011223344',
          source_order_type: 'native_order',
          source_order_id: 'order_std_801',
          source_order_no: '801',
          original_shipping_method: 'Standard Free',
          requested_shipping_method: 'UPS Next Day Air',
          allocated_amount_cents: 4500,
        },
      ],
      ocean_over_limit: false,
      allow_item_deselect: true,
      items: [
        {
          item_type: 'custom_order',
          custom_order_id: 'co_vip_02',
          custom_order_no: 'CO-20261217-102',
          amount_cents: 60000,
          suggested_amount_cents: 60000,
          allow_amount_edit: false,
          allow_customer_deselect: true,
        },
        {
          item_type: 'shipping_fee_bill',
          item_kind: 'shipping_fee_bill',
          target_type: 'shipping_fee_bill',
          shipping_fee_bill_id: 'shp_paid_refundable',
          bill_no: 'SHP-20261216-CC0011223344',
          source_order_type: 'native_order',
          source_order_id: 'order_std_801',
          source_order_no: '801',
          original_shipping_method: 'Standard Free',
          requested_shipping_method: 'UPS Next Day Air',
          amount_cents: 4500,
          suggested_amount_cents: 4500,
          allow_amount_edit: false,
          allow_customer_deselect: true,
        },
      ],
      expires_at: '2026-12-20T00:00:00.000Z',
      paid_at: '2026-12-16T12:00:00.000Z',
      created_at: '2026-12-16T11:30:00.000Z',
    },
  ]

  const manualInvoices: MockInvoice[] = [
    {
      id: 'order_inv_9101',
      display_id: 9101,
      created_at: '2026-12-17T02:00:00.000Z',
      paid_at: '2026-12-17T03:00:00.000Z',
      amount: 280,
      currency_code: 'usd',
      status: 'paid',
      items: [{ title: 'VIP Custom Chain Repair', unit_price: 280, quantity: 1 }],
      invoice_email: 'vip.paid@example.com',
      email: 'vip.paid@example.com',
      note: 'Paid on time',
      customer_note: 'Paid on time',
      contact_version: 0,
      created_by: 'staff_super',
      payment_path: '/pay/inv_70t.abc123',
      payment_url: 'https://365d4u.com/pay/inv_70t.abc123',
      no_ocean_limit: false,
      notifications: [],
    },
    {
      id: 'order_inv_9102',
      display_id: 9102,
      created_at: '2026-12-17T05:00:00.000Z',
      paid_at: null,
      amount: 150,
      currency_code: 'usd',
      status: 'unpaid',
      items: [{ title: 'Laser Engraving Fee', unit_price: 150, quantity: 1 }],
      invoice_email: 'pending.buyer@example.com',
      email: 'pending.buyer@example.com',
      note: 'Initial note',
      customer_note: 'Customer visible engraving note',
      contact_version: 2,
      created_by: 'staff_super',
      payment_path: '/pay/inv_70u.xyz789',
      payment_url: 'https://365d4u.com/pay/inv_70u.xyz789',
      no_ocean_limit: false,
      notifications: [],
    },
    {
      id: 'order_inv_9103',
      display_id: 9103,
      created_at: '2026-12-17T05:30:00.000Z',
      paid_at: null,
      amount: 95,
      currency_code: 'usd',
      status: 'unpaid',
      items: [{ title: 'Ring Resizing Fee', unit_price: 95, quantity: 1 }],
      invoice_email: 'resize.buyer@example.com',
      email: 'resize.buyer@example.com',
      note: 'Resize #9 to #10',
      customer_note: 'Resize #9 to #10',
      contact_version: 1,
      created_by: 'staff_super',
      payment_path: '/pay/inv_70v.resize',
      payment_url: 'https://365d4u.com/pay/inv_70v.resize',
      no_ocean_limit: false,
      notifications: [],
    },
    {
      id: 'order_inv_9105',
      display_id: 9105,
      created_at: '2026-12-17T06:00:00.000Z',
      paid_at: null,
      amount: 120,
      currency_code: 'usd',
      status: 'unpaid',
      items: [{ title: 'R3 Reopen Serialization Fee', unit_price: 120, quantity: 1 }],
      invoice_email: 'r3.old@example.com',
      email: 'r3.old@example.com',
      note: 'R3 reopen test',
      customer_note: 'R3 reopen test',
      contact_version: 1,
      created_by: 'staff_super',
      payment_path: '/pay/inv_70w.r3',
      payment_url: 'https://365d4u.com/pay/inv_70w.r3',
      no_ocean_limit: false,
      notifications: [],
    },
  ]

  for (const [index, status] of (['failed', 'on_hold', 'refunded'] as const).entries()) {
    const number = 9110 + index
    manualInvoices.push({
      ...manualInvoices[1], id: 'order_inv_' + number, display_id: number, status,
      payment_reason: status === 'on_hold' ? 'echeck' : undefined,
    })
  }

  const allBills = () => [...shippingBills, ...pagedCustomerBills]

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    // Password login & staff session
    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      return sendJson(200, { token: 'jwt_super_admin_token' })
    }
    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: false,
        console_iam_enabled: false,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
      })
    }
    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'staff_super', email: 'super@365d4u.com', first_name: 'Wilson', last_name: 'Admin' },
      })
    }
    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      const isProductsOnly = state.actorMode === 'products_only'
      return sendJson(200, {
        authenticated: true,
        grant: isProductsOnly
          ? {
              enabled: true,
              super_admin: false,
              pages: ['products'],
              create_invoices: false,
              manage_payment_limit: false,
              custom_order_role: 'staff',
            }
          : {
              enabled: true,
              super_admin: true,
              pages: ['orders', 'custom-orders', 'invoices', 'products', 'customers'],
              create_invoices: true,
              manage_payment_limit: true,
              custom_order_role: 'admin',
            },
        auth_provider: 'password_emergency',
        iam_profile: {
          subject: 'staff_super',
          display_name: 'Wilson Admin',
          email: 'super@365d4u.com',
          avatar_url: null,
        },
        pages: isProductsOnly
          ? [{ id: 'products', label: 'Products' }]
          : [
              { id: 'orders', label: 'Orders' },
              { id: 'custom-orders', label: 'Custom Orders' },
              { id: 'invoices', label: 'Invoices' },
            ],
      })
    }

    if (pathname === '/admin/custom-orders/context' && method === 'GET') {
      return sendJson(200, {
        actor: {
          staff_id: 'staff_super',
          role: 'admin',
          is_superadmin: true,
          can_override_stage_1_to_3: true,
          can_override_stage_4: true,
          can_exempt_ocean: true,
          can_finance: true,
          can_admin: true,
        },
        ocean_policy: { enabled: true, limit_cents: 100000, currency_code: 'usd' },
        policies: [],
        default_sku: 'CUSTOM-JEWELRY-GENERIC',
        storefront_origin: 'https://365d4u.com',
      })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products: [], count: 0 })
    }

    if (pathname === '/admin/customers' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase()
      const all = [
        { id: 'cus_marcus', email: 'marcus.j@gmail.com', first_name: 'Marcus', last_name: 'Jordan' },
        { id: 'cus_paged', email: 'paged.bills@example.com', first_name: 'Paged', last_name: 'Bills' },
        { id: 'cus_dup_a', email: 'dup@example.com', first_name: 'Dup', last_name: 'OwnerA' },
        { id: 'cus_dup_b', email: 'dup@example.com', first_name: 'Dup', last_name: 'OwnerB' },
      ]
      return sendJson(200, {
        customers: all.filter(c => !q || c.email.includes(q) || c.first_name.toLowerCase().includes(q)),
      })
    }

    // Custom Orders
    if (pathname === '/admin/custom-orders' && method === 'GET') {
      const email = (url.searchParams.get('customer_email') || '').toLowerCase()
      if (state.delayCustomOrdersForEmail && email === state.delayCustomOrdersForEmail) {
        await new Promise<void>(resolve => {
          state.releaseDelayedCustomOrders.push(resolve)
        })
      }
      const list = email ? customOrders.filter(o => o.customer_email === email) : customOrders
      return sendJson(200, { orders: list, count: list.length, limit: 100, offset: 0 })
    }

    if (pathname === '/admin/custom-orders' && method === 'POST') {
      const body = await readJsonBody(req)
      customDraftSeq += 1
      const email = String(body.customer_email || '').trim().toLowerCase()
      const totalCents = Number(body.estimated_product_total_cents || 0)
      const created = {
        id: `co_draft_${customDraftSeq}`,
        order_no: `CO-20261217-${customDraftSeq}`,
        bundle_group_no: null,
        medusa_order_id: null,
        customer_id: String(body.customer_id || `cus_auto_${customDraftSeq}`),
        customer_email: email,
        title: String(body.title || 'Custom Draft'),
        status: 'draft',
        current_stage: 1,
        stage_started: false,
        product_id: 'prod_custom',
        variant_id: 'var_custom',
        sku: String(body.sku || 'CUSTOM-JEWELRY-GENERIC'),
        product_classification: 'physical',
        requires_shipping: true,
        is_billable_digital_good: false,
        currency_code: 'usd',
        product_total_cents: totalCents,
        shipping_fee_cents: 0,
        paid_total_cents: 0,
        refunded_total_cents: 0,
        threshold_policy_code: 'POLICY_B',
        spec_json: null,
        staff_id: 'staff_super',
        version: 1,
        promoted_at: null,
        cancelled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        intended_deposit_cents:
          body.intended_deposit_cents !== undefined ? Number(body.intended_deposit_cents) : null,
      }
      customOrders.unshift(created)
      if (state.delayDraftCreateOnce) {
        state.delayDraftCreateOnce = false
        await new Promise<void>(resolve => {
          state.releaseDelayedDraftCreate = resolve
        })
      }
      return sendJson(201, created)
    }

    const customDetailMatch = /^\/admin\/custom-orders\/([^/]+)$/.exec(pathname)
    if (customDetailMatch && method === 'GET') {
      const order = customOrders.find(o => o.id === customDetailMatch[1])
      if (!order) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, {
        can_ship: order.status === 'active' && order.current_stage === 4,
        ship_blocked_reason: null,
        order,
        progress: {
          custom_order_id: order.id,
          total_paid_cents: order.paid_total_cents,
          grand_total_cents: order.product_total_cents,
          remaining_balance_cents: Math.max(0, order.product_total_cents - order.paid_total_cents),
          overpaid_cents: 0,
          paid_ratio_bps: 10000,
          paid_percentage: 100,
          is_fully_paid: true,
          is_promoted_from_draft: true,
          current_unlocked_stage: 4,
          next_stage_no: null,
          next_stage_shortfall_cents: 0,
          can_auto_unlock_next_stage: false,
          highest_threshold_met_stage_no: 4,
          can_ship: true,
          stages: [1, 2, 3, 4].map(n => ({
            stage_no: n,
            stage_code: `s${n}`,
            label: `Stage 0${n}`,
            unlock_threshold_cents: 30000 * n,
            is_already_unlocked: true,
            is_threshold_met: true,
            is_underfunded_after_repricing: false,
            shortfall_cents: 0,
            previous_stage_artifact_approved: true,
            has_supervisor_override: false,
            can_auto_unlock: false,
            blocking_reasons: [],
            shortfall_message: null,
          })),
        },
        artifacts: [],
        quote_revisions: [],
        stage_overrides: [],
        payments: [],
      })
    }

    const customShipMatch = /^\/admin\/custom-orders\/([^/]+)\/ship$/.exec(pathname)
    if (customShipMatch && method === 'POST') {
      const order = customOrders.find(o => o.id === customShipMatch[1])
      if (!order) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readJsonBody(req)
      state.capturedCustomShipPosts.push(body)
      if (state.inject13UnpaidBillsOnCustomOrderId === order.id && !body.force_ship_with_unpaid_shipping_bill) {
        return sendJson(409, {
          code: 'UNPAID_SHIPPING_BILL_WARNING',
          message: '13 unpaid shipping fee bills exist.',
          unpaid_shipping_bills: Array.from({ length: 13 }, (_, idx) => ({
            id: `shp_many_${idx + 1}`,
            bill_no: `SHP-20261217-MANY${String(idx + 1).padStart(2, '0')}AABB`,
            status: 'unpaid',
            amount_cents: 1500 + idx * 100,
            currency_code: 'usd',
            source_order_type: 'custom_order',
            source_order_id: order.id,
            source_order_no: order.order_no,
            original_shipping_method: 'Standard Free',
            requested_shipping_method: `DHL Express #${idx + 1}`,
          })),
        })
      }
      const unpaid = shippingBills.filter(
        b => b.source_order_type === 'custom_order' && b.source_order_id === order.id && b.status === 'unpaid'
      )
      if (unpaid.length > 0 && !body.force_ship_with_unpaid_shipping_bill) {
        return sendJson(409, {
          code: 'UNPAID_SHIPPING_BILL_WARNING',
          message: 'Unpaid shipping fee bills exist for this custom order.',
          unpaid_shipping_bills: unpaid.map(b => ({
            id: b.id,
            bill_no: b.bill_no,
            status: b.status,
            amount_cents: b.amount_cents,
            currency_code: b.currency_code,
            source_order_type: b.source_order_type,
            source_order_id: b.source_order_id,
            source_order_no: b.source_order_no,
            original_shipping_method: b.original_shipping_method,
            requested_shipping_method: b.requested_shipping_method,
          })),
        })
      }
      if (unpaid.length > 0 && body.force_ship_with_unpaid_shipping_bill) {
        for (const b of unpaid) {
          b.override_ship_audit_json = [
            ...(b.override_ship_audit_json || []),
            {
              action: 'ship',
              action_id: 'act_custom_ship_1',
              staff_id: 'staff_super',
              reason: String(body.force_ship_reason || ''),
              at: '2026-12-17T10:00:00.000Z',
            },
          ]
        }
      }
      order.status = 'shipped'
      order.version += 1
      return sendJson(200, { order })
    }

    // Order Center & Native Orders
    if (pathname === '/admin/order-center/orders' && method === 'GET') {
      const orderKind = url.searchParams.get('order_kind')
      const rows = nativeOrders.map(nat => ({
        order_id: String(nat.id),
        order_no: `#${nat.display_id}`,
        order_kind: 'standard',
        source: 'medusa',
        order_status: 'active',
        payment_status: 'settled',
        refund_status: 'none',
        fulfillment_status: (nat.fulfillments as Array<Record<string, unknown>>).some(f => Boolean(f.shipped_at))
          ? 'shipped'
          : (nat.fulfillments as Array<unknown>).length > 0
            ? 'fulfilled'
            : 'unfulfilled',
        risk_status: 'clear',
        currency_code: 'usd',
        minor_digits: 2,
        amounts: {
          total_minor: Number(nat.total) * 100,
          captured_minor: Number(nat.total) * 100,
          refunded_minor: 0,
          net_minor: Number(nat.total) * 100,
          due_minor: 0,
          overpaid_minor: 0,
        },
        custom_stage: null,
        allowed_actions: ['fulfill', 'ship'],
        blocked_actions: {},
        version: '1',
        created_at: String(nat.created_at),
        updated_at: String(nat.updated_at),
      }))
      const filtered = orderKind ? rows.filter(r => r.order_kind === orderKind) : rows
      return sendJson(200, { orders: filtered, count: filtered.length, limit: 20, offset: 0 })
    }

    const ocNativeMatch = /^\/admin\/order-center\/orders\/(order_std_\d+)$/.exec(pathname)
    if (ocNativeMatch && method === 'GET') {
      if (state.failOrderCenterGetOnceFor === ocNativeMatch[1]) {
        state.failOrderCenterGetOnceFor = null
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary 503 refreshing order center' })
      }
      const nat = nativeOrders.find(o => o.id === ocNativeMatch[1])
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      const fulList = nat.fulfillments as Array<Record<string, unknown>>
      const natItems = nat.items as Array<{
        quantity: number
        detail: { fulfilled_quantity: number }
      }>
      const allItemsFulfilled = natItems.every(i => i.detail.fulfilled_quantity >= i.quantity)
      const allFulfillmentsShipped = fulList.length > 0 && fulList.every(f => Boolean(f.shipped_at))
      const shipped = allItemsFulfilled && allFulfillmentsShipped
      const packed = fulList.length > 0
      return sendJson(200, {
        order: {
          order_id: String(nat.id),
          order_no: `#${nat.display_id}`,
          order_kind: 'standard',
          source: 'medusa',
          order_status: 'active',
          payment_status: 'settled',
          refund_status: 'none',
          fulfillment_status: shipped ? 'shipped' : packed ? 'fulfilled' : 'unfulfilled',
          risk_status: 'clear',
          currency_code: 'usd',
          minor_digits: 2,
          amounts: {
            total_minor: Number(nat.total) * 100,
            captured_minor: Number(nat.total) * 100,
            refunded_minor: 0,
            net_minor: Number(nat.total) * 100,
            due_minor: 0,
            overpaid_minor: 0,
          },
          custom_stage: null,
          custom: null,
          aliases: [],
          review_reasons: [],
          allowed_actions: shipped ? [] : ['fulfill', 'ship'],
          blocked_actions: {},
          version: '1',
          created_at: String(nat.created_at),
          updated_at: String(nat.updated_at),
        },
      })
    }

    const nativeGetMatch = /^\/admin\/orders\/(order_std_\d+)$/.exec(pathname)
    if (nativeGetMatch && method === 'GET') {
      const nat = nativeOrders.find(o => o.id === nativeGetMatch[1])
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      if (state.delayNativeOrderGetId === nat.id) {
        await new Promise<void>(resolve => {
          state.releaseDelayedNativeOrderGet = resolve
        })
      }
      if (state.stripFulfillmentItemsOnNextGetFor === nat.id) {
        state.stripFulfillmentItemsOnNextGetFor = null
        const cloned = JSON.parse(JSON.stringify(nat)) as typeof nat
        for (const f of cloned.fulfillments as Array<Record<string, unknown>>) {
          if (!f.shipped_at) f.items = []
        }
        return sendJson(200, { order: cloned })
      }
      if (state.appendNullLineItemOnNextGetFor === nat.id) {
        state.appendNullLineItemOnNextGetFor = null
        const cloned = JSON.parse(JSON.stringify(nat)) as typeof nat
        for (const f of cloned.fulfillments as Array<Record<string, unknown>>) {
          if (!f.shipped_at && Array.isArray(f.items)) {
            f.items.push({ id: 'fi_null_line', line_item_id: null, quantity: 1 })
          }
        }
        return sendJson(200, { order: cloned })
      }
      return sendJson(200, { order: nat })
    }

    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, { stock_locations: [{ id: 'sloc_la', name: 'LA Warehouse' }] })
    }
    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, { stores: [{ id: 'store_1', default_location_id: 'sloc_la' }] })
    }

    const nativeFulfillMatch = /^\/admin\/orders\/(order_std_\d+)\/fulfillments$/.exec(pathname)
    if (nativeFulfillMatch && method === 'POST') {
      const targetId = nativeFulfillMatch[1]
      const nat = nativeOrders.find(o => o.id === targetId)
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readJsonBody(req)
      state.capturedNativeFulfillPosts.push({ orderId: targetId, body })
      const unpaid = shippingBills.filter(
        b => b.source_order_type === 'native_order' && b.source_order_id === targetId && b.status === 'unpaid'
      )
      if (unpaid.length > 0 && !body.force_ship_with_unpaid_shipping_bill) {
        return sendJson(409, {
          code: 'UNPAID_SHIPPING_BILL_WARNING',
          message: `Unpaid shipping fee bill exists for order #${nat.display_id}`,
          unpaid_shipping_bills: unpaid.map(b => ({
            id: b.id,
            bill_no: b.bill_no,
            status: b.status,
            amount_cents: b.amount_cents,
            currency_code: b.currency_code,
            source_order_type: b.source_order_type,
            source_order_id: b.source_order_id,
            source_order_no: b.source_order_no,
            original_shipping_method: b.original_shipping_method,
            requested_shipping_method: b.requested_shipping_method,
          })),
        })
      }
      if (unpaid.length > 0 && body.force_ship_with_unpaid_shipping_bill) {
        for (const b of unpaid) {
          b.override_ship_audit_json = [
            ...(b.override_ship_audit_json || []),
            {
              action: 'fulfill',
              action_id: `ful_${nat.display_id}_1`,
              staff_id: 'staff_super',
              reason: String(body.force_ship_reason || ''),
              at: '2026-12-17T10:15:00.000Z',
            },
          ]
        }
      }
      const meta = (body.metadata as Record<string, unknown>) || {}
      const fulList = nat.fulfillments as Array<Record<string, unknown>>
      const fulId = `ful_${nat.display_id}_${fulList.length + 1}`
      const lineItems = nat.items as Array<{
        id: string
        quantity: number
        detail: { fulfilled_quantity: number; shipped_quantity: number; written_off_quantity: number }
      }>
      const reqItems = Array.isArray(body.items)
        ? (body.items as Array<{ id: string; quantity: number }>)
        : lineItems.map(li => ({ id: li.id, quantity: Math.max(1, li.quantity - li.detail.fulfilled_quantity) }))
      for (const reqItem of reqItems) {
        const li = lineItems.find(x => x.id === reqItem.id)
        if (li) {
          li.detail.fulfilled_quantity = Math.min(li.quantity, li.detail.fulfilled_quantity + Number(reqItem.quantity || 0))
        }
      }
      nat.fulfillment_status = 'fulfilled'
      fulList.push({
        id: fulId,
        location_id: String(body.location_id || 'sloc_la'),
        packed_at: '2026-12-17T10:15:00.000Z',
        shipped_at: null,
        delivered_at: null,
        canceled_at: null,
        items: reqItems.map((ri, idx) => ({
          id: `fi_${nat.display_id}_${fulList.length + 1}_${idx}`,
          line_item_id: ri.id,
          quantity: Number(ri.quantity || 1),
        })),
        labels: [],
        metadata: meta,
      })
      return sendJson(200, { order: nat })
    }

    const nativeShipMatch = /^\/admin\/orders\/(order_std_\d+)\/fulfillments\/([^/]+)\/shipments$/.exec(pathname)
    if (nativeShipMatch && method === 'POST') {
      const [, targetId, fulId] = nativeShipMatch
      const nat = nativeOrders.find(o => o.id === targetId)
      if (!nat) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readJsonBody(req)
      state.capturedNativeShipPosts.push({ orderId: targetId, fulfillmentId: fulId, body })

      if (state.step2ShipmentWarningOnceFor === targetId && !body.force_ship_with_unpaid_shipping_bill) {
        state.step2ShipmentWarningOnceFor = null
        return sendJson(409, {
          code: 'UNPAID_SHIPPING_BILL_WARNING',
          message: 'Unpaid shipping bill created before shipment confirmation',
          unpaid_shipping_bills: [
            {
              id: 'shp_step2_802',
              bill_no: 'SHP-20261217-STEP2802AABB',
              status: 'unpaid',
              amount_cents: 3800,
              currency_code: 'usd',
              source_order_type: 'native_order',
              source_order_id: targetId,
              source_order_no: String(nat.display_id),
              original_shipping_method: 'Standard Free',
              requested_shipping_method: 'DHL Express',
            },
          ],
        })
      }

      const ful = (nat.fulfillments as Array<Record<string, unknown>>).find(f => f.id === fulId)
      if (ful) {
        ful.shipped_at = '2026-12-17T10:16:00.000Z'
        ful.labels = body.labels || []
      }
      nat.fulfillment_status = 'shipped'
      return sendJson(200, { order: nat })
    }

    // Shipping Fee Bills endpoints
    if (pathname === '/admin/shipping-fee-bills' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const status = url.searchParams.get('status')
      const sourceType = url.searchParams.get('source_order_type')
      const sourceOrderId = url.searchParams.get('source_order_id')
      const customerEmail = (url.searchParams.get('customer_email') || '').trim().toLowerCase()
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)

      if (state.failShippingBillsForEmail && customerEmail === state.failShippingBillsForEmail) {
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Shipping bills temporarily down' })
      }

      const pool = customerEmail === 'paged.bills@example.com' ? pagedCustomerBills : shippingBills
      const filtered = pool.filter(b => {
        if (status && b.status !== status) return false
        if (sourceType && b.source_order_type !== sourceType) return false
        if (sourceOrderId && b.source_order_id !== sourceOrderId) return false
        if (customerEmail && b.customer_email.toLowerCase() !== customerEmail) return false
        if (q) {
          const hay = `${b.bill_no} ${b.source_order_no} ${b.customer_email} ${b.requested_shipping_method}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      return sendJson(200, {
        bills: filtered.slice(offset, offset + limit),
        count: filtered.length,
        limit,
        offset,
      })
    }

    if (pathname === '/admin/shipping-fee-bills' && method === 'POST') {
      if (state.delayBillCreateOnce) {
        state.delayBillCreateOnce = false
        await new Promise<void>(resolve => {
          state.releaseDelayedBillCreate = resolve
        })
      }
      const body = await readJsonBody(req)
      state.capturedBillCreates.push(body)
      billSeq += 1
      const created: MockBill = {
        id: `shp_new_${billSeq}`,
        bill_no: `SHP-20261217-NEW${String(billSeq).padStart(9, '0')}`,
        status: 'unpaid',
        source_order_type: body.source_order_type as MockBill['source_order_type'],
        source_order_id: body.source_order_id ? String(body.source_order_id) : null,
        source_order_no: String(body.source_order_no),
        customer_email: String(body.customer_email).toLowerCase(),
        customer_id: body.customer_id ? String(body.customer_id) : null,
        currency_code: 'usd',
        original_shipping_method: body.original_shipping_method
          ? String(body.original_shipping_method)
          : null,
        requested_shipping_method: String(body.requested_shipping_method),
        amount_cents: Number(body.amount_cents),
        shipping_address_json: null,
        note: body.note ? String(body.note) : null,
        paid_total_cents: 0,
        refunded_total_cents: 0,
        paid_payment_card_id: null,
        provider: null,
        provider_payment_id: null,
        paid_at: null,
        cancelled_at: null,
        cancelled_by_staff_id: null,
        cancel_reason: null,
        override_ship_audit_json: null,
        created_by_staff_id: 'staff_super',
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      }
      shippingBills.unshift(created)
      return sendJson(201, { bill: created })
    }

    const billCancelMatch = /^\/admin\/shipping-fee-bills\/([^/]+)\/cancel$/.exec(pathname)
    if (billCancelMatch && method === 'POST') {
      const bill = allBills().find(b => b.id === billCancelMatch[1])
      if (!bill) return sendJson(404, { code: 'NOT_FOUND' })
      if (bill.status !== 'unpaid') return sendJson(409, { code: 'CONFLICT', message: 'Only unpaid bills can be cancelled' })
      const body = await readJsonBody(req)
      state.capturedBillCancels.push({ id: bill.id, body })
      bill.status = 'cancelled'
      bill.cancelled_at = new Date().toISOString()
      bill.cancelled_by_staff_id = 'staff_super'
      bill.cancel_reason = String(body.reason || '')
      bill.version += 1
      return sendJson(200, { bill })
    }

    const billRefundMatch = /^\/admin\/shipping-fee-bills\/([^/]+)\/refund$/.exec(pathname)
    if (billRefundMatch && method === 'POST') {
      const bill = allBills().find(b => b.id === billRefundMatch[1])
      if (!bill) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readJsonBody(req)
      state.capturedBillRefunds.push({ id: bill.id, body })
      refundCalls += 1
      const amountCents = Number(body.amount_cents)
      // 1st refund call (or explicitly requested bill) returns HTTP 200 with refund.status = 'pending'
      if (refundCalls === 1 || state.returnPendingRefundOnceFor === bill.id) {
        if (state.returnPendingRefundOnceFor === bill.id) {
          state.returnPendingRefundOnceFor = null
        }
        return sendJson(200, {
          bill,
          refund: {
            id: 'ref_shp_1',
            refund_no: 'REF-SHP-001',
            shipping_fee_bill_id: bill.id,
            custom_order_id: null,
            tranche_id: null,
            payment_intent_id: 'pi_1',
            amount_cents: amountCents,
            currency_code: 'usd',
            provider: 'paypal_ppcp',
            provider_refund_id: 'PP-REF-PENDING-1',
            status: 'pending',
            failure_reason: null,
            completed_at: null,
          },
        })
      }
      bill.refunded_total_cents += amountCents
      if (bill.refunded_total_cents >= bill.paid_total_cents) {
        bill.status = 'refunded'
      }
      bill.version += 1
      return sendJson(200, {
        bill,
        refund: {
          id: 'ref_shp_1',
          refund_no: 'REF-SHP-001',
          shipping_fee_bill_id: bill.id,
          custom_order_id: null,
          tranche_id: null,
          payment_intent_id: 'pi_1',
          amount_cents: amountCents,
          currency_code: 'usd',
          provider: 'paypal_ppcp',
          provider_refund_id: 'PP-REF-DONE-1',
          status: 'succeeded',
          failure_reason: null,
          completed_at: new Date().toISOString(),
        },
      })
    }

    const billDetailMatch = /^\/admin\/shipping-fee-bills\/([^/]+)$/.exec(pathname)
    if (billDetailMatch && method === 'GET') {
      const bill = allBills().find(b => b.id === billDetailMatch[1])
      if (!bill) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, { bill })
    }

    // Payment Cards
    if (pathname === '/admin/payment-cards' && method === 'GET') {
      return sendJson(200, {
        payment_cards: paymentCards,
        count: paymentCards.length,
        limit: 20,
        offset: 0,
      })
    }

    if (pathname === '/admin/payment-cards' && method === 'POST') {
      if (state.delayCardPostOnce) {
        state.delayCardPostOnce = false
        await new Promise<void>(resolve => {
          state.releaseDelayedCardPost = resolve
        })
      }
      const body = await readJsonBody(req)
      state.capturedCardPosts.push(body)
      cardSeq += 1
      const rawItems = (body.items as Array<Record<string, unknown>>) || []
      const builtItems = rawItems.map(item => {
        if (item.shipping_fee_bill_id) {
          const bill = allBills().find(b => b.id === item.shipping_fee_bill_id)
          const amount = bill ? bill.amount_cents : 3500
          return {
            item_type: 'shipping_fee_bill',
            item_kind: 'shipping_fee_bill',
            target_type: 'shipping_fee_bill',
            shipping_fee_bill_id: String(item.shipping_fee_bill_id),
            bill_no: bill?.bill_no || 'SHP-MOCK',
            source_order_type: bill?.source_order_type || 'legacy_order',
            source_order_id: bill?.source_order_id ?? null,
            source_order_no: bill?.source_order_no || '55102',
            original_shipping_method: bill?.original_shipping_method ?? null,
            requested_shipping_method: bill?.requested_shipping_method || 'DHL Express',
            amount_cents: amount,
            suggested_amount_cents: amount,
            allow_amount_edit: false,
            allow_customer_deselect: item.allow_customer_deselect !== false,
          }
        }
        const amount = Number(item.suggested_amount_cents || 0)
        return {
          item_type: 'custom_order',
          custom_order_id: String(item.custom_order_id),
          custom_order_no: String(item.label || item.custom_order_id).split(' ')[0],
          amount_cents: amount,
          suggested_amount_cents: amount,
          allow_amount_edit: false,
          allow_customer_deselect: item.allow_customer_deselect !== false,
        }
      })
      const totalCents = builtItems.reduce((sum, i) => sum + i.amount_cents, 0)
      const token = `tok_282_${cardSeq}`
      const card = {
        id: `pc_282_${cardSeq}`,
        card_no: `PC-20261217-0${cardSeq}`,
        customer_id: String(body.customer_id || 'cus_marcus'),
        customer_email: String(body.customer_email || ''),
        status: 'open',
        effective_status: 'open',
        currency_code: 'usd',
        total_amount_cents: totalCents,
        settled_total_cents: null,
        ocean_over_limit: totalCents >= 100000,
        allow_item_deselect: true,
        items: builtItems,
        expires_at: String(body.expires_at || '2026-12-20T00:00:00.000Z'),
        paid_at: null,
        created_at: new Date().toISOString(),
        access_token: token,
        share_path: `/pay/${token}`,
        payment_url: `https://365d4u.com/pay/${token}`,
      }
      paymentCards.unshift(card)
      return sendJson(201, card)
    }

    // Manual Invoices
    if (pathname === '/admin/invoices' && method === 'GET') {
      const search = (url.searchParams.get('search') || '').trim().replace(/^#/, '')
      const date = url.searchParams.get('date') || '2026-12-17'
      const paidOnly = url.searchParams.get('paid_only') === 'true'
      const limit = Number(url.searchParams.get('limit') || 20)
      const offset = Number(url.searchParams.get('offset') || 0)

      const filtered = manualInvoices.filter(inv => {
        if (search && String(inv.display_id) !== search && inv.id !== search) return false
        if (paidOnly && inv.status !== 'paid') return false
        return true
      })
      const paidList = manualInvoices.filter(inv => inv.status === 'paid')
      return sendJson(200, {
        invoices: filtered.slice(offset, offset + limit),
        count: filtered.length,
        limit,
        offset,
        summary: {
          date,
          time_zone: 'Asia/Shanghai',
          currency_code: 'usd',
          paid_count: paidList.length,
          total: paidList.reduce((s, i) => s + i.amount, 0),
        },
      })
    }

    if (pathname === '/admin/invoices' && method === 'POST') {
      const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null
      const body = await readJsonBody(req)
      state.capturedInvoiceCreates.push({ key, body })
      // Fail first attempt with 503 so retry tests Idempotency-Key reuse!
      if (invoiceCreateFailOnce) {
        invoiceCreateFailOnce = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Transient error, please retry' })
      }
      invoiceDisplaySeq += 1
      const items = (body.items as Array<{ title: string; unit_price: number; quantity: number; thumbnail?: string }>) || []
      const amount = items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
      const created: MockInvoice = {
        id: `order_inv_${invoiceDisplaySeq}`,
        display_id: invoiceDisplaySeq,
        created_at: new Date().toISOString(),
        paid_at: null,
        amount,
        currency_code: 'usd',
        status: 'unpaid',
        items,
        invoice_email: String(body.email || ''),
        email: String(body.email || ''),
        note: String(body.note || ''),
        customer_note: String(body.note || ''),
        contact_version: 0,
        created_by: 'staff_super',
        payment_path: `/pay/inv_${invoiceDisplaySeq}.tok`,
        payment_url: `https://365d4u.com/pay/inv_${invoiceDisplaySeq}.tok`,
        no_ocean_limit: false,
        notifications: [],
      }
      manualInvoices.unshift(created)
      return sendJson(201, { invoice: created })
    }

    const invResendMatch = /^\/admin\/invoices\/(\d+)\/resend$/.exec(pathname)
    if (invResendMatch && method === 'POST') {
      const inv = manualInvoices.find(i => String(i.display_id) === invResendMatch[1])
      if (!inv) return sendJson(404, { code: 'NOT_FOUND' })
      const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null
      state.capturedInvoiceResends.push({ number: invResendMatch[1], key })
      inv.notifications.unshift({
        type: 'Invoice email',
        channel: 'customer',
        recipient: inv.invoice_email,
        state: 'queued',
        sent_at: null,
        attempts: 1,
        last_error: null,
      })
      return sendJson(202, { invoice: inv, queued: true })
    }

    const invVoidMatch = /^\/admin\/invoices\/(\d+)\/void$/.exec(pathname)
    if (invVoidMatch && method === 'POST') {
      const inv = manualInvoices.find(i => String(i.display_id) === invVoidMatch[1])
      if (!inv) return sendJson(404, { code: 'NOT_FOUND' })
      state.capturedInvoiceVoids.push(invVoidMatch[1])
      inv.status = 'canceled'
      return sendJson(200, { invoice: inv })
    }

    const invNumberMatch = /^\/admin\/invoices\/(\d+)$/.exec(pathname)
    if (invNumberMatch && method === 'GET') {
      if (state.failInvoiceDetailGetOnceFor === invNumberMatch[1]) {
        state.failInvoiceDetailGetOnceFor = null
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary 503 refreshing invoice' })
      }
      const inv = manualInvoices.find(i => String(i.display_id) === invNumberMatch[1])
      if (!inv) return sendJson(404, { code: 'NOT_FOUND' })
      return sendJson(200, {
        invoice: inv,
        payments: inv.status === 'paid' ? [{ id: 'pay_inv_1', provider_id: 'pp_paypal_paypal', amount: inv.amount, currency_code: 'usd', status: 'captured', transaction_id: 'CAP-INV-9101' }] : [],
        attempts: [],
        captured_amount: inv.status === 'paid' ? inv.amount : 0,
        refunded_amount: 0,
        refunds: [],
        notifications: inv.notifications,
        history: {
          events: [{ id: 1, operation: 'CREATE', actor: 'staff_super', actor_name: 'Wilson Admin', occurred_at: inv.created_at }],
          next_cursor: null,
        },
        time_zone: 'Asia/Shanghai',
      })
    }

    if (invNumberMatch && method === 'POST') {
      const inv = manualInvoices.find(i => String(i.display_id) === invNumberMatch[1])
      if (!inv) return sendJson(404, { code: 'NOT_FOUND' })
      const body = await readJsonBody(req)
      state.capturedInvoiceContactUpdates.push({ number: invNumberMatch[1], body })
      if (inv.display_id === 9110) {
        inv.status = 'on_hold'
        return sendJson(409, { code: 'INVOICE_ON_HOLD', message: 'Payment is awaiting confirmation.' })
      }
      if (state.delayInvoiceContactSaveNumber === invNumberMatch[1]) {
        state.delayInvoiceContactSaveNumber = null
        await new Promise<void>(resolve => {
          state.releaseDelayedInvoiceContactSave = resolve
        })
        return sendJson(409, { code: 'CONFLICT', message: 'Delayed 409 conflict on closed invoice' })
      }
      if (state.delayInvoiceContactSaveOkNumber === invNumberMatch[1]) {
        state.delayInvoiceContactSaveOkNumber = null
        await new Promise<void>(resolve => {
          state.releaseDelayedInvoiceContactSaveOk = resolve
        })
      }
      // Trigger a 409 conflict once on #9102 to verify auto-refresh!
      if (inv.display_id === 9102 && invoiceContactConflictOnce) {
        invoiceContactConflictOnce = false
        inv.contact_version = 3
        inv.note = 'Concurrent edit note v3'
        return sendJson(409, { code: 'CONFLICT', message: 'Invoice details changed in another page.' })
      }
      if (Number(body.contact_version) !== inv.contact_version) {
        return sendJson(409, { code: 'CONFLICT', message: 'Version mismatch' })
      }
      inv.invoice_email = String(body.email || '')
      inv.note = String(body.note || '')
      inv.customer_note = inv.note
      inv.contact_version += 1
      return sendJson(200, { invoice: inv })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled mock path ${method} ${pathname}` })
  })

  return { server, state }
}

test('Item 282 Admin E2E: 3-Tab Payment & Billing Workbench + Order Drawers Soft-Guard Override', async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const baseUrl = `http://localhost:${adminPort}`
  const { server: mockServer, state } = createItem282MockMedusa()

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: baseUrl,
        NEXT_PUBLIC_STOREFRONT_URL: 'https://365d4u.com',
        ADMIN_CONSOLE_PASSWORD_LOGIN_ENABLED: 'true',
      },
      stdio: 'pipe',
    })

    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()

    // Login via password emergency mode
    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]')
    const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
    if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
      await toggle.click()
      await page.waitForSelector('#login-email')
    }
    await page.fill('#login-email', 'super@365d4u.com')
    await page.fill('#login-password', 'password123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForURL(u => !u.pathname.includes('/login'), { timeout: 15_000 })

    await t.test('1. Tab 1: no shipping input on draft form, customer loads custom orders + unpaid shipping bills (>100 paginated), inline bill create, mixed & legacy standalone cards', async () => {
      await page.goto(`${baseUrl}/orders/payment-cards`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="payment-workbench-tabs"]')
      await page.waitForSelector('[data-testid="inline-draft-form"]')

      // Verify draft-shipping-input is completely removed
      assert.equal(await page.locator('[data-testid="draft-shipping-input"]').count(), 0)

      // Verify payment card history displays mixed items & settled sum after deselection
      const histText = await page.locator('[data-testid="payment-cards-history-table"]').textContent()
      assert.ok(histText?.includes('SHP-20261216-CC0011223344'))
      assert.ok(histText?.includes('$45.00'))

      // Select Marcus -> loads BOTH custom draft CO-20261217-102 AND unpaid shipping bills
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payable-check-CO-20261217-102"]')
      await page.waitForSelector('[data-testid="payable-check-SHP-20261217-AA0011223344"]')
      await page.waitForSelector('[data-testid="payable-check-SHP-20261217-BB0011223344"]')

      // Capture 2x DPR Light mode screenshot of 3-Tab workbench
      await page.screenshot({ path: '/tmp/item282-admin-tabs.png', fullPage: false })

      // Issue mixed card (CO-20261217-102 + SHP-20261217-AA0011223344 + SHP-20261217-BB0011223344)
      await page.click('[data-testid="issue-payment-card-btn"]')
      await page.waitForSelector('[data-testid="issued-card-result"]')

      const mixedPost = state.capturedCardPosts[0]
      const mixedItems = mixedPost.items as Array<Record<string, unknown>>
      const shpItem = mixedItems.find(i => i.shipping_fee_bill_id === 'shp_unpaid_native')
      assert.ok(shpItem, 'Mixed card must include shipping_fee_bill_id')
      assert.equal('amount_cents' in shpItem, false, 'Shipping bill item MUST omit amount_cents')
      assert.equal(
        'suggested_amount_cents' in shpItem,
        false,
        'Shipping bill item MUST omit suggested_amount_cents'
      )

      // Inline create legacy shipping bill in Tab 1 -> auto-selects & issues standalone legacy card
      await page.click('[data-testid="tab1-create-shipping-bill-btn"]')
      await page.waitForSelector('[data-testid="create-shipping-bill-dialog"]')
      await page.click('[data-testid="shipping-bill-source-type-select"]')
      await page.getByRole('option', { name: /老系统历史单|Legacy Order/i }).click()
      await page.fill('[data-testid="shipping-bill-source-no-input"]', '55102')
      await page.fill('[data-testid="shipping-bill-email-input"]', 'legacy.buyer@example.com')
      await page.fill('[data-testid="shipping-bill-requested-method-input"]', 'DHL Express')
      await page.fill('[data-testid="shipping-bill-amount-input"]', '42.00')
      await page.click('[data-testid="shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="selected-customer-banner"]')
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="selected-customer-banner"]')?.textContent || '').includes(
          'legacy.buyer@example.com'
        )
      )

      await page.click('[data-testid="issue-payment-card-btn"]')
      await page.waitForSelector('[data-testid="issued-card-result"]')
      const legacyCardPost = state.capturedCardPosts[1]
      const legacyItems = legacyCardPost.items as Array<Record<string, unknown>>
      assert.equal(legacyItems.length, 1)
      assert.ok(legacyItems[0].shipping_fee_bill_id)
      assert.equal('amount_cents' in legacyItems[0], false)

      // Verify >100 unpaid shipping bills pagination by count
      await page.fill('[data-testid="card-customer-search-input"]', 'paged')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-paged.bills@example.com"]')
      await page.waitForSelector('[data-testid="payable-check-SHP-20261217-PG0101AABB"]')
    })

    await t.test('2. Tab 2: Shipping Bills create, standalone card, cancel with reason, and finance refund with pending->succeeded idempotency', async () => {
      await page.click('[data-testid="tab-shipping-bills"]')
      await page.waitForSelector('[data-testid="shipping-bills-table"]')

      // Create native shipping bill via Tab 2 dialog
      await page.click('[data-testid="shipping-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-shipping-bill-dialog"]')
      await page.click('[data-testid="shipping-bill-order-search-btn"]')
      await page.click('[data-testid="shipping-bill-order-option-order_std_801"]')
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="shipping-bill-email-input"]') as HTMLInputElement | null)
            ?.value === 'marcus.j@gmail.com'
      )
      await page.fill('[data-testid="shipping-bill-original-method-input"]', 'Standard Free')
      await page.fill('[data-testid="shipping-bill-requested-method-input"]', 'UPS Express')
      await page.fill('[data-testid="shipping-bill-amount-input"]', '28.50')
      await page.click('[data-testid="shipping-bill-submit-btn"]')
      await page.waitForTimeout(300)
      const createdBillNo = (await page.locator('[data-testid="shipping-bills-table"]').textContent()) || ''
      assert.ok(createdBillNo.includes('UPS Express'))
      assert.ok(createdBillNo.includes('$28.50'))

      // Standalone card issue for SHP-20261217-AA0011223344
      await page.click('[data-testid="bill-issue-card-SHP-20261217-AA0011223344"]')
      await page.waitForSelector('[data-testid="bill-issued-card-dialog"]')
      const shareUrl = await page.inputValue('[data-testid="bill-issued-card-url"]')
      assert.ok(shareUrl.includes('/pay/tok_282_'))
      await page.keyboard.press('Escape')

      // Cancel newly created bill with reason
      const latestBill = state.capturedBillCreates[state.capturedBillCreates.length - 1]
      assert.equal(latestBill.amount_cents, 2850)
      const cancelBtn = page.locator('[data-testid^="bill-cancel-SHP-20261217-NEW"]').first()
      await cancelBtn.click()
      await page.waitForSelector('[data-testid="cancel-shipping-bill-dialog"]')
      await page.fill('[data-testid="cancel-shipping-bill-reason-input"]', 'Customer opted out')
      await page.click('[data-testid="cancel-shipping-bill-confirm-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedBillCancels[0].body.reason, 'Customer opted out')

      // Finance refund on paid bill: 1st returns pending (keeps key), 2nd retry reuses EXACT idempotency_key & succeeds!
      await page.click('[data-testid="bill-refund-SHP-20261216-CC0011223344"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-dialog"]')
      await page.fill('[data-testid="refund-shipping-bill-reason-input"]', 'Express dispatch failed')
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-outcome"]')
      const pendingText = await page.locator('[data-testid="refund-shipping-bill-outcome"]').textContent()
      assert.ok(
        pendingText?.includes('处理中') || pendingText?.includes('Pending'),
        `Expected pending status display, got: ${pendingText}`
      )

      // Retry with identical params -> must reuse exact same idempotency_key AND auto-close dialog on succeeded (P0-2)!
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.locator('[data-testid="refund-shipping-bill-dialog"]').waitFor({ state: 'detached' })
      assert.equal(state.capturedBillRefunds.length, 2)
      assert.equal(
        state.capturedBillRefunds[0].body.idempotency_key,
        state.capturedBillRefunds[1].body.idempotency_key,
        'Retry with identical refund params MUST reuse sessionStorage idempotency_key'
      )

      // Switch to Dark mode and capture 2x DPR screenshot of Shipping Bills workbench
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-theme-dark"]')
      await page.waitForTimeout(250)
      await page.screenshot({ path: '/tmp/item282-admin-dark.png', fullPage: false })
      // Restore Light mode for remaining tests
      await page.click('[data-testid="staff-menu-trigger"]')
      await page.click('[data-testid="pref-theme-light"]')
      await page.waitForTimeout(150)
    })

    await t.test('3. Tab 3: Manual Invoices summary, create with UUID Idempotency-Key retry, detail edit with 409 refresh, resend, void', async () => {
      await page.click('[data-testid="tab-manual-invoices"]')
      await page.waitForSelector('[data-testid="manual-invoices-table"]')
      assert.match(await page.getByTestId('manual-invoice-row-9102').innerText(), /INV-9102/)

      // Verify summary strip
      assert.equal(await page.locator('[data-testid="manual-invoices-paid-count"]').textContent(), '1')
      assert.equal(await page.locator('[data-testid="manual-invoices-paid-total"]').textContent(), '$280.00')

      // Create invoice with 2 dynamic items -> 1st attempt fails 503, 2nd retry reuses exact lowercase UUID Idempotency-Key!
      await page.click('[data-testid="manual-invoices-new-btn"]')
      await page.waitForSelector('[data-testid="create-manual-invoice-dialog"]')
      await page.fill('[data-testid="manual-invoice-item-title-0"]', '18K Clasp Upgrade')
      await page.fill('[data-testid="manual-invoice-item-price-0"]', '125.50')
      await page.fill('[data-testid="manual-invoice-item-qty-0"]', '2')
      await page.click('[data-testid="manual-invoice-add-item-btn"]')
      await page.fill('[data-testid="manual-invoice-item-title-1"]', 'Gift Box')
      await page.fill('[data-testid="manual-invoice-item-price-1"]', '19.00')
      await page.fill('[data-testid="manual-invoice-item-qty-1"]', '1')
      assert.equal(await page.locator('[data-testid="manual-invoice-live-total"]').textContent(), '$270.00')

      await page.fill('[data-testid="manual-invoice-email-input"]', 'new.inv@example.com')
      await page.fill('[data-testid="manual-invoice-note-input"]', 'Manual billing test')

      // 1st click fails with 503
      await page.click('[data-testid="manual-invoice-create-submit"]')
      await page.waitForSelector('[data-testid="manual-invoice-create-error"]')

      // 2nd click retries and succeeds -> detail sheet opens
      await page.click('[data-testid="manual-invoice-create-submit"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')

      assert.equal(state.capturedInvoiceCreates.length, 2)
      const uuidKey = state.capturedInvoiceCreates[0].key
      assert.ok(uuidKey && /^[a-f0-9-]{36}$/.test(uuidKey), `Expected lowercase UUID key, got ${uuidKey}`)
      assert.equal(uuidKey, state.capturedInvoiceCreates[1].key, 'Retry must reuse exact Idempotency-Key')

      // Close detail sheet, open #9102 to test 409 contact_version conflict auto-refresh, save, resend, void
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      await page.click('[data-testid="manual-invoice-row-9102"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')
      assert.equal(
        await page.inputValue('[data-testid="manual-invoice-detail-link"]'),
        'https://365d4u.com/pay/inv_70u.xyz789'
      )

      // 1st contact save hits 409 -> auto-refreshes to version 3 with 'Concurrent edit note v3'
      await page.fill('[data-testid="manual-invoice-edit-email-input"]', 'updated.buyer@example.com')
      await page.fill('[data-testid="manual-invoice-edit-note-input"]', 'My updated note')
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="manual-invoice-edit-note-input"]') as HTMLTextAreaElement | null)
            ?.value === 'Concurrent edit note v3'
      )

      // 2nd contact save succeeds with updated version 3
      await page.fill('[data-testid="manual-invoice-edit-email-input"]', 'updated.buyer@example.com')
      await page.fill('[data-testid="manual-invoice-edit-note-input"]', 'Final confirmed note')
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="manual-invoice-detail-sheet"]')?.textContent || '').includes('v4')
      )

      // Resend email with lowercase UUID Idempotency-Key
      await page.click('[data-testid="manual-invoice-resend-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedInvoiceResends.length, 1)
      assert.match(state.capturedInvoiceResends[0].key || '', /^[a-f0-9-]{36}$/)

      // Void invoice with confirmation dialog
      await page.click('[data-testid="manual-invoice-void-btn"]')
      await page.waitForSelector('[data-testid="void-manual-invoice-dialog"]')
      await page.click('[data-testid="void-manual-invoice-confirm-btn"]')
      await page.waitForTimeout(250)
      assert.deepEqual(state.capturedInvoiceVoids, ['9102'])
      await page.keyboard.press('Escape')
    })

    await t.test('Manual invoice list and detail show payment outcomes and only failed payments allow changes', async () => {
      for (const [number, label, editable] of [
        [9110, /支付失败|Payment Failed/, true],
        [9111, /PayPal 电子支票待清算|PayPal eCheck Pending/, false],
        [9112, /已退款|Refunded/, false],
      ] as const) {
        const row = page.getByTestId('manual-invoice-row-' + number)
        await row.getByText(label).waitFor()
        await row.click()
        const sheet = page.getByTestId('manual-invoice-detail-sheet')
        await sheet.getByRole('heading', { name: 'INV-' + number }).locator('..').getByText(label).waitFor()
        for (const action of ['edit-email-input', 'edit-note-input', 'save-contact-btn', 'resend-btn', 'void-btn']) {
          const control = sheet.getByTestId('manual-invoice-' + action)
          if (editable) assert.ok(await control.isEnabled())
          else assert.equal(await control.count(), 0)
        }
        if (editable) {
          await sheet.getByTestId('manual-invoice-void-btn').click()
          await page.getByTestId('void-manual-invoice-dialog').waitFor()
          await page.keyboard.press('Escape')
          await page.getByTestId('void-manual-invoice-dialog').waitFor({ state: 'detached' })
        }
        await page.keyboard.press('Escape')
        await sheet.waitFor({ state: 'detached' })
      }
    })

    await t.test('Saving during payment confirmation explains the hold and refreshes the read-only invoice', async () => {
      const row = page.getByTestId('manual-invoice-row-9110')
      await row.click()
      const sheet = page.getByTestId('manual-invoice-detail-sheet')
      await sheet.getByTestId('manual-invoice-edit-note-input').fill('Edit during payment')
      await sheet.getByTestId('manual-invoice-save-contact-btn').click()
      await page.locator('[data-sonner-toast]').filter({ hasText: /付款审核中，请等待确认|Payment is pending/ }).waitFor()
      const pending = /^(付款审核中|Payment Pending)$/
      await sheet.getByText(pending).waitFor()
      await row.getByText(pending).waitFor()
      for (const action of ['save-contact-btn', 'resend-btn', 'void-btn']) {
        assert.equal(await sheet.getByTestId('manual-invoice-' + action).count(), 0)
      }
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
    })

    await t.test('4. Native OrderDetailSheet & CustomFulfillmentSheet: linked shipping bills + 409 UNPAID_SHIPPING_BILL_WARNING force-ship override & audit refresh', async () => {
      // A. Native Order Drawer (/orders)
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="orders-table"]')
      await page.locator('[data-testid="orders-table"] tbody tr').first().click()
      await page.waitForSelector('[data-testid="order-detail-sheet"]')
      await page.waitForSelector('[data-testid="linked-shipping-bill-SHP-20261217-AA0011223344"]')

      // Fill tracking number & submit -> hits 409 UNPAID_SHIPPING_BILL_WARNING -> opens override dialog!
      await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-801-OVERRIDE')
      await page.click('[data-testid="native-ship-submit-btn"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      const warnList = await page.locator('[data-testid="unpaid-shipping-bills-warning-list"]').textContent()
      assert.ok(warnList?.includes('SHP-20261217-AA0011223344'))

      await page.fill('[data-testid="force-ship-reason-input"]', 'Supervisor approved standard dispatch for #801')
      await page.click('[data-testid="confirm-force-ship-btn"]')
      await page.waitForSelector('[data-testid="override-audit-SHP-20261217-AA0011223344"]')

      assert.equal(state.capturedNativeFulfillPosts.length, 2)
      assert.equal(state.capturedNativeFulfillPosts[0].body.force_ship_with_unpaid_shipping_bill, undefined)
      assert.equal(state.capturedNativeFulfillPosts[1].body.force_ship_with_unpaid_shipping_bill, true)
      assert.equal(
        state.capturedNativeFulfillPosts[1].body.force_ship_reason,
        'Supervisor approved standard dispatch for #801'
      )
      // P1-1: exact client_fulfillment_ref MUST be preserved across step-1 409 retry!
      const ref0 = (state.capturedNativeFulfillPosts[0].body.metadata as Record<string, unknown> | undefined)
        ?.client_fulfillment_ref
      const ref1 = (state.capturedNativeFulfillPosts[1].body.metadata as Record<string, unknown> | undefined)
        ?.client_fulfillment_ref
      assert.ok(typeof ref0 === 'string' && ref0.length > 0, 'Expected non-empty client_fulfillment_ref')
      assert.equal(ref1, ref0, 'Step-1 409 override retry MUST preserve identical client_fulfillment_ref')
      // P1-2: step-1 override MUST NOT be blindly forwarded to step-2 shipment POST!
      assert.equal(state.capturedNativeShipPosts.length, 1)
      assert.equal(state.capturedNativeShipPosts[0].body.force_ship_with_unpaid_shipping_bill, undefined)

      // B. Custom Fulfillment Drawer (/orders/custom?orderId=co_vip_01)
      await page.goto(`${baseUrl}/orders/custom?orderId=co_vip_01`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
      await page.waitForSelector('[data-testid="linked-shipping-bill-SHP-20261217-BB0011223344"]')

      // Submit Stage 4 ship -> hits 409 UNPAID_SHIPPING_BILL_WARNING -> confirm override -> audit appears!
      await page.locator('[data-testid="stage4-ship-form"] input').nth(1).fill('FDX-CO-101')
      await page.click('[data-testid="ship-order-submit"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      await page.fill('[data-testid="force-ship-reason-input"]', 'Customer waived FedEx upgrade on call')
      await page.click('[data-testid="confirm-force-ship-btn"]')
      await page.waitForSelector('[data-testid="override-audit-SHP-20261217-BB0011223344"]')

      assert.equal(state.capturedCustomShipPosts.length, 2)
      assert.equal(state.capturedCustomShipPosts[0].force_ship_with_unpaid_shipping_bill, undefined)
      assert.equal(state.capturedCustomShipPosts[1].force_ship_with_unpaid_shipping_bill, true)
      assert.equal(
        state.capturedCustomShipPosts[1].force_ship_reason,
        'Customer waived FedEx upgrade on call'
      )
    })

    await t.test('5. P0-1 & P2-1: Cross-invoice 409 void isolation + 503 conflict refresh lock + visible invoice.id & customer_note', async () => {
      await page.goto(`${baseUrl}/orders/payment-cards?tab=manual-invoices`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="manual-invoices-table"]')

      // Open #9103 first to verify P2-1 visible invoice.id & customer_note
      await page.click('[data-testid="manual-invoice-row-9103"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')
      const idText = (await page.locator('[data-testid="manual-invoice-detail-id"]').textContent()) || ''
      assert.ok(idText.includes('order_inv_9103'), `Expected invoice.id in detail sheet, got: ${idText}`)
      const customerNoteText = (await page.locator('[data-testid="manual-invoice-customer-note"]').textContent()) || ''
      assert.ok(customerNoteText.includes('Resize #9 to #10'), `Expected customer_note display, got: ${customerNoteText}`)

      // Trigger delayed 409 on #9103 contact save, close #9103, open #9104 (newly created in Test 3)
      state.delayInvoiceContactSaveNumber = '9103'
      await page.fill('[data-testid="manual-invoice-edit-note-input"]', 'Stale edit on 9103')
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForTimeout(150)

      // Close #9103 while save is in flight and open #9201 (created in Test 3)
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="manual-invoice-detail-sheet"]').waitFor({ state: 'detached' })
      await page.click('[data-testid="manual-invoice-row-9201"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')
      assert.ok(((await page.locator('[data-testid="manual-invoice-detail-id"]').textContent()) || '').includes('order_inv_9201'))

      // Release delayed 409 from #9103 -> MUST NOT overwrite #9201 detail or void target!
      const releaseSave1 = state.releaseDelayedInvoiceContactSave
      state.releaseDelayedInvoiceContactSave = null
      releaseSave1?.()
      await page.waitForTimeout(250)
      assert.ok(((await page.locator('[data-testid="manual-invoice-detail-id"]').textContent()) || '').includes('order_inv_9201'))

      // Void #9201 -> must void 9201, never 9103
      await page.click('[data-testid="manual-invoice-void-btn"]')
      await page.waitForSelector('[data-testid="void-manual-invoice-dialog"]')
      await page.click('[data-testid="void-manual-invoice-confirm-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedInvoiceVoids[state.capturedInvoiceVoids.length - 1], '9201')

      // P2-1: 409 conflict followed by 503 on refresh GET must keep Save locked until Retry succeeds!
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="manual-invoice-detail-sheet"]').waitFor({ state: 'detached' })
      await page.click('[data-testid="manual-invoice-row-9103"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')
      state.delayInvoiceContactSaveNumber = '9103'
      state.failInvoiceDetailGetOnceFor = '9103'
      await page.fill('[data-testid="manual-invoice-edit-note-input"]', 'Trigger 409 then 503')
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForTimeout(150)
      const releaseSave2 = state.releaseDelayedInvoiceContactSave as (() => void) | null
      state.releaseDelayedInvoiceContactSave = null
      releaseSave2?.()

      await page.waitForSelector('[data-testid="manual-invoice-conflict-refresh-error"]')
      assert.equal(
        await page.locator('[data-testid="manual-invoice-save-contact-btn"]').isDisabled(),
        true,
        'Save button MUST remain locked while conflict refresh failed'
      )

      // Retry succeeds -> error clears and Save unlocks
      await page.click('[data-testid="manual-invoice-conflict-retry-btn"]')
      await page.locator('[data-testid="manual-invoice-conflict-refresh-error"]').waitFor({ state: 'detached' })
      assert.equal(await page.locator('[data-testid="manual-invoice-save-contact-btn"]').isDisabled(), false)
      await page.keyboard.press('Escape')
    })

    await t.test('6. P0-2: QuotaExceededError hard-blocks refund POST + partial refund auto-closes dialog', async () => {
      await page.goto(`${baseUrl}/orders/payment-cards?tab=shipping-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="shipping-bills-table"]')

      const refundsBefore = state.capturedBillRefunds.length
      await page.click('[data-testid="bill-refund-SHP-20261216-DD0011223344"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-dialog"]')
      await page.fill('[data-testid="refund-shipping-bill-amount-input"]', '5.00')
      await page.fill('[data-testid="refund-shipping-bill-reason-input"]', 'Partial fee adjustment')

      // Simulate QuotaExceededError in sessionStorage.setItem
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        w.__origSetItem = Storage.prototype.setItem
        Storage.prototype.setItem = function () {
          const err = new Error('QuotaExceededError')
          err.name = 'QuotaExceededError'
          throw err
        }
      })

      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-error"]')
      assert.equal(
        state.capturedBillRefunds.length,
        refundsBefore,
        'Refund POST MUST NOT fire when sessionStorage persistence fails'
      )

      // Restore sessionStorage -> partial $5.00 refund succeeds and immediately closes dialog!
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        if (typeof w.__origSetItem === 'function') {
          Storage.prototype.setItem = w.__origSetItem as Storage['setItem']
        }
      })
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.locator('[data-testid="refund-shipping-bill-dialog"]').waitFor({ state: 'detached' })
      assert.equal(state.capturedBillRefunds.length, refundsBefore + 1)
      assert.equal(state.capturedBillRefunds[state.capturedBillRefunds.length - 1].body.amount_cents, 500)
    })

    await t.test('7. P1-2: Native order step-2 shipment 409 warning preserves created fulfillment & retries ONLY step 2', async () => {
      state.step2ShipmentWarningOnceFor = 'order_std_802'
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="orders-table"]')
      // Row 2 is #802
      await page.locator('[data-testid="orders-table"] tbody tr').nth(1).click()
      await page.waitForSelector('[data-testid="order-detail-sheet"]')

      const fulfillBefore = state.capturedNativeFulfillPosts.filter(p => p.orderId === 'order_std_802').length
      const shipBefore = state.capturedNativeShipPosts.filter(p => p.orderId === 'order_std_802').length

      await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-802-STEP2')
      await page.click('[data-testid="native-ship-submit-btn"]')

      // Step 1 succeeded (ful_802_1 created), step 2 hit 409 UNPAID_SHIPPING_BILL_WARNING!
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      const warnText = (await page.locator('[data-testid="unpaid-shipping-bills-warning-list"]').textContent()) || ''
      assert.ok(warnText.includes('SHP-20261217-STEP2802AABB'), `Expected step-2 bill in warning dialog, got: ${warnText}`)

      // Wait until reload lock clears so confirm button is enabled, then confirm step-2 override
      await page.fill('[data-testid="force-ship-reason-input"]', 'Step 2 supervisor override for #802')
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="confirm-force-ship-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })
      await page.click('[data-testid="confirm-force-ship-btn"]')
      await page.locator('[data-testid="unpaid-shipping-bill-override-dialog"]').waitFor({ state: 'detached' })
      await page.waitForTimeout(300)

      const fulfill802 = state.capturedNativeFulfillPosts.filter(p => p.orderId === 'order_std_802')
      const ship802 = state.capturedNativeShipPosts.filter(p => p.orderId === 'order_std_802')
      assert.equal(fulfill802.length - fulfillBefore, 1, 'Step-2 override MUST NOT recreate a duplicate fulfillment!')
      assert.equal(ship802.length - shipBefore, 2, 'Step-2 should have been called twice (409 then override)')
      assert.equal(ship802[0].body.force_ship_with_unpaid_shipping_bill, undefined)
      assert.equal(ship802[1].body.force_ship_with_unpaid_shipping_bill, true)
      assert.equal(ship802[1].body.force_ship_reason, 'Step 2 supervisor override for #802')
      assert.equal(ship802[1].fulfillmentId, 'ful_802_1')
    })

    await t.test('8. P1-3, P1-4, P1-5, P2-2: Stale dialog lookup abort, direct new-email $10/$100 deposit, dup customer_id guard, shipping-bills 503 banner', async () => {
      // A. P1-3: Create Shipping Bill Dialog stale order lookup must NOT overwrite manual legacy input
      await page.goto(`${baseUrl}/orders/payment-cards?tab=shipping-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="shipping-bills-new-btn"]')
      await page.click('[data-testid="shipping-bills-new-btn"]')
      await page.waitForSelector('[data-testid="create-shipping-bill-dialog"]')

      state.delayNativeOrderGetId = 'order_std_801'
      await page.click('[data-testid="shipping-bill-order-search-btn"]')
      await page.waitForSelector('[data-testid="shipping-bill-order-option-order_std_801"]')
      await page.click('[data-testid="shipping-bill-order-option-order_std_801"]')
      await page.waitForTimeout(100)

      // Switch immediately to legacy_order and enter manual fields while #801 GET is still in flight
      await page.click('[data-testid="shipping-bill-source-type-select"]')
      await page.getByRole('option', { name: /老系统历史单|Legacy/i }).click()
      await page.fill('[data-testid="shipping-bill-source-no-input"]', '55111')
      await page.fill('[data-testid="shipping-bill-email-input"]', 'manual.legacy@example.com')

      // Release delayed #801 lookup -> must NOT overwrite 55111 or manual.legacy@example.com!
      state.delayNativeOrderGetId = null
      state.releaseDelayedNativeOrderGet?.()
      state.releaseDelayedNativeOrderGet = null
      await page.waitForTimeout(200)
      assert.equal(await page.inputValue('[data-testid="shipping-bill-source-no-input"]'), '55111')
      assert.equal(await page.inputValue('[data-testid="shipping-bill-email-input"]'), 'manual.legacy@example.com')
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="create-shipping-bill-dialog"]').waitFor({ state: 'detached' })

      // B. P1-5: Direct new email custom draft ($10 deposit on $100 total) preserves $10.00!
      await page.click('[data-testid="tab-custom-cards"]')
      await page.waitForSelector('[data-testid="draft-create-submit"]')
      await page.fill('[data-testid="card-customer-search-input"]', 'new.deposit@example.com')
      await page.fill('[data-testid="draft-title-input"]', '18K Pendant Custom Deposit')
      await page.fill('[data-testid="draft-total-input"]', '100.00')
      await page.fill('[data-testid="draft-deposit-input"]', '10.00')
      await page.click('[data-testid="draft-create-submit"]')

      // Wait for new draft row to load and verify suggested deposit input stayed 10.00 (NOT overwritten to 100.00!)
      const depositAmountInput = page.locator('[data-testid="payable-amount-CO-20261217-201"]')
      await depositAmountInput.waitFor({ state: 'visible' })
      await page.waitForTimeout(300)
      assert.equal(await depositAmountInput.inputValue(), '10.00', 'Explicit $10 deposit MUST NOT be overwritten to $100')

      // C. P2-2: Unpaid shipping bills 503 failure surfaces visible error banner + Retry
      state.failShippingBillsForEmail = 'broken.bills@example.com'
      await page.fill('[data-testid="card-customer-search-input"]', 'broken.bills@example.com')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.waitForSelector('[data-testid="payables-shipping-bills-error"]')
      state.failShippingBillsForEmail = null
      await page.click('[data-testid="payables-shipping-bills-retry-btn"]')
      await page.locator('[data-testid="payables-shipping-bills-error"]').waitFor({ state: 'detached' })

      // D. P1-4: Duplicate email customer_id mismatch prevents cross-customer card issuance
      await page.fill('[data-testid="card-customer-search-input"]', 'dup@example.com')
      await page.click('[data-testid="card-customer-search-btn"]')
      const dupOptions = page.locator('[data-testid="customer-option-dup@example.com"]')
      await dupOptions.nth(1).waitFor({ state: 'visible' })
      await dupOptions.nth(1).click()
      const dupCheckbox = page.locator('[data-testid="payable-check-CO-20261217-DUPA"]')
      await dupCheckbox.waitFor({ state: 'visible' })
      // co_dup_a belongs to cus_dup_a so it must NOT be auto-checked under cus_dup_b
      assert.equal(
        await dupCheckbox.getAttribute('aria-checked'),
        'false',
        'Order belonging to cus_dup_a must not auto-select for cus_dup_b'
      )
      // Even if manually checked, issue-payment-card-btn must stay disabled due to customer_id mismatch!
      await dupCheckbox.click()
      assert.equal(await page.locator('[data-testid="issue-payment-card-btn"]').isDisabled(), true)
    })

    await t.test('9. P1-6, P1-7, P2-4: Stale clipboard guard on order switch, zero-tab RBAC no-loop, 13-bill dialog button visible in 900px viewport', async () => {
      // A. P1-6: Stale clipboard write guard on order switch
      await page.goto(`${baseUrl}/orders/custom?orderId=co_vip_01`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="linked-shipping-bill-SHP-20261217-BB0011223344"]')
      await page.evaluate(() => {
        const w = window as unknown as { __clipboardWrites?: string[] }
        w.__clipboardWrites = []
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              w.__clipboardWrites?.push(text)
            },
          },
        })
      })

      state.delayCardPostOnce = true
      await page.click('[data-testid="drawer-issue-card-SHP-20261217-BB0011223344"]')
      await page.waitForTimeout(150)

      // Navigate away to another order while POST /admin/payment-cards is still in flight
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      state.releaseDelayedCardPost?.()
      state.releaseDelayedCardPost = null
      await page.waitForTimeout(250)

      const writes = await page.evaluate(() => (window as unknown as { __clipboardWrites?: string[] }).__clipboardWrites || [])
      assert.equal(writes.length, 0, 'Unmounted/switched drawer MUST NOT write stale payment URL to clipboard')

      // B. P2-4: 13 unpaid shipping bills dialog keeps confirm button visible inside 900px viewport
      state.inject13UnpaidBillsOnCustomOrderId = 'co_many_bills'
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`${baseUrl}/orders/custom?orderId=co_many_bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="custom-fulfillment-sheet"]')
      await page.locator('[data-testid="stage4-ship-form"] input').nth(1).fill('FDX-MANY-13')
      await page.click('[data-testid="ship-order-submit"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      const confirmBox = await page.locator('[data-testid="confirm-force-ship-btn"]').boundingBox()
      assert.ok(confirmBox, 'Confirm force-ship button must have a bounding box')
      assert.ok(
        confirmBox.y + confirmBox.height <= 900,
        `Confirm button must fit inside 900px viewport, got bottom=${confirmBox.y + confirmBox.height}`
      )
      state.inject13UnpaidBillsOnCustomOrderId = null
      await page.keyboard.press('Escape')

      // C. P1-7: Zero-tab RBAC renders clean permission-denied empty state with no infinite loop
      state.actorMode = 'products_only'
      await page.goto(`${baseUrl}/orders/payment-cards`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="payment-workbench-denied"]')
      await page.waitForTimeout(300)
      assert.equal(await page.locator('[data-testid="payment-workbench-denied"]').isVisible(), true)
      state.actorMode = 'superadmin'
    })

    await t.test('10. R2 Codex Regressions: corrupted refund key hard-block, re-search preserves $10 deposit, step-2 missing-items stop, 503 refresh modal escape+retry, delayed inline bill isolation, resend unsaved guard & void-200 + GET-503', async () => {
      // 1. R2 P0: Corrupted existing refund key (null / empty string) MUST hard-block retry instead of minting a fresh key!
      await page.goto(`${baseUrl}/orders/payment-cards?tab=shipping-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="shipping-bills-table"]')
      state.returnPendingRefundOnceFor = 'shp_r2_corrupt'
      const refundsBeforeP0 = state.capturedBillRefunds.length
      await page.click('[data-testid="bill-refund-SHP-20261216-R2CORRUPT111"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-dialog"]')
      await page.fill('[data-testid="refund-shipping-bill-amount-input"]', '5.00')
      await page.fill('[data-testid="refund-shipping-bill-reason-input"]', 'R2 corrupt test')
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-outcome"]')
      assert.equal(state.capturedBillRefunds.length, refundsBeforeP0 + 1)

      // Corrupt the matching signature value in sessionStorage to null -> retry MUST be hard-blocked (ZERO 2nd POST)!
      await page.evaluate(() => {
        const key = 'd4u_admin_shipping_bill_refund_keys_v1'
        const raw = window.sessionStorage.getItem(key)
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
        for (const k of Object.keys(parsed)) {
          if (k.startsWith('shp_r2_corrupt::')) {
            parsed[k] = null
          }
        }
        window.sessionStorage.setItem(key, JSON.stringify(parsed))
      })
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-error"]')
      assert.equal(
        state.capturedBillRefunds.length,
        refundsBeforeP0 + 1,
        'Corrupted null refund key MUST NOT fire a second refund POST with a fresh key'
      )

      // Also test empty-string raw storage -> MUST hard-block!
      await page.evaluate(() => {
        window.sessionStorage.setItem('d4u_admin_shipping_bill_refund_keys_v1', '   ')
      })
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-error"]')
      assert.equal(state.capturedBillRefunds.length, refundsBeforeP0 + 1)
      await page.evaluate(() => window.sessionStorage.removeItem('d4u_admin_shipping_bill_refund_keys_v1'))
      await page.keyboard.press('Escape')

      // 2. R2 P1-1: Re-searching the SAME email while first GET is in flight MUST preserve $10.00 deposit (not reset to $100.00)!
      await page.click('[data-testid="tab-custom-cards"]')
      await page.waitForSelector('[data-testid="draft-create-submit"]')
      state.delayCustomOrdersForEmail = 'r2.deposit@example.com'
      state.releaseDelayedCustomOrders = []
      await page.fill('[data-testid="card-customer-search-input"]', 'r2.deposit@example.com')
      await page.fill('[data-testid="draft-title-input"]', 'R2 Custom Deposit Guard')
      await page.fill('[data-testid="draft-total-input"]', '100.00')
      await page.fill('[data-testid="draft-deposit-input"]', '10.00')
      await page.click('[data-testid="draft-create-submit"]')
      await page.waitForTimeout(150)

      // Re-search same email BEFORE the first GET returns!
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.waitForTimeout(150)

      // Release all held GETs -> amount input MUST still be '10.00' (NOT '100.00')!
      state.delayCustomOrdersForEmail = null
      for (const rel of state.releaseDelayedCustomOrders) rel()
      state.releaseDelayedCustomOrders = []

      const r2DepositInput = page.locator('[data-testid="payable-amount-CO-20261217-202"]')
      await r2DepositInput.waitFor({ state: 'visible' })
      await page.waitForTimeout(200)
      assert.equal(
        await r2DepositInput.inputValue(),
        '10.00',
        'Re-searching same email before GET completes MUST preserve explicit $10.00 deposit'
      )

      // 3. R2 P1-4: Late POST /admin/shipping-fee-bills after Esc-closing dialog & switching to Customer B MUST NOT overwrite B's list!
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payables-list"]')

      await page.click('[data-testid="tab1-create-shipping-bill-btn"]')
      await page.waitForSelector('[data-testid="create-shipping-bill-dialog"]')
      await page.click('[data-testid="shipping-bill-source-type-select"]')
      await page.getByRole('option', { name: /老系统历史单|Legacy/i }).click()
      await page.fill('[data-testid="shipping-bill-source-no-input"]', '55999')
      await page.fill('[data-testid="shipping-bill-email-input"]', 'marcus.j@gmail.com')
      await page.fill('[data-testid="shipping-bill-amount-input"]', '25.00')

      state.delayBillCreateOnce = true
      await page.click('[data-testid="shipping-bill-submit-btn"]')
      await page.waitForTimeout(150)

      // Close dialog via Esc and switch to Customer B (paged.bills@example.com with 101 bills!)
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="create-shipping-bill-dialog"]').waitFor({ state: 'detached' })
      await page.fill('[data-testid="card-customer-search-input"]', 'paged.bills@example.com')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-paged.bills@example.com"]')
      await page.waitForSelector('[data-testid="payable-shipping-bill-SHP-20261217-PG0101AABB"]')

      // Release Marcus's late POST -> Customer B's banner & 101st bill MUST remain untouched!
      const releaseBill = state.releaseDelayedBillCreate as (() => void) | null
      state.releaseDelayedBillCreate = null
      releaseBill?.()
      await page.waitForTimeout(300)
      const activeBanner = (await page.locator('[data-testid="selected-customer-banner"]').textContent()) || ''
      assert.ok(
        activeBanner.includes('paged.bills@example.com'),
        `Active customer must remain Customer B, got: ${activeBanner}`
      )
      assert.equal(
        await page.locator('[data-testid="payable-shipping-bill-SHP-20261217-PG0101AABB"]').count(),
        1,
        'Late bill create callback MUST NOT overwrite Customer B payables list'
      )

      // 4. R2 P1-2: Partial 1-of-2 native package step-2 409 followed by missing package items after refresh MUST STOP override (never expand qty 1 -> 2)!
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="orders-table"]')
      // Row 3 is #803 (2 qty, 1 already shipped, 1 remaining)
      await page.locator('[data-testid="orders-table"] tbody tr').nth(2).click()
      await page.waitForSelector('[data-testid="order-detail-sheet"]')
      await page.waitForSelector('[data-testid="native-ship-tracking-number"]')

      // Arm step-2 409 AND post-409 missing package items ONLY AFTER initial drawer load completed!
      state.step2ShipmentWarningOnceFor = 'order_std_803'
      state.stripFulfillmentItemsOnNextGetFor = 'order_std_803'
      await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-803-PART2')
      await page.click('[data-testid="native-ship-submit-btn"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      await page.fill('[data-testid="force-ship-reason-input"]', 'Attempt override after missing pkg items')
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="confirm-force-ship-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })

      const ship803BeforeConfirm = state.capturedNativeShipPosts.filter(p => p.orderId === 'order_std_803').length
      assert.equal(ship803BeforeConfirm, 1)
      // Verify original step-2 sent exact quantity 1 (not 2)
      const origItems = state.capturedNativeShipPosts.find(p => p.orderId === 'order_std_803')?.body.items as Array<{ quantity: number }>
      assert.equal(origItems[0].quantity, 1)

      // Confirm -> because refreshed fulfillment has missing items: [], override MUST stop cleanly with ZERO 2nd POST!
      await page.click('[data-testid="confirm-force-ship-btn"]')
      await page.locator('[data-testid="unpaid-shipping-bill-override-dialog"]').waitFor({ state: 'detached' })
      await page.waitForTimeout(250)
      assert.equal(
        state.capturedNativeShipPosts.filter(p => p.orderId === 'order_std_803').length,
        1,
        'Missing refreshed package items MUST stop step-2 override instead of recomputing qty 2!'
      )

      // 5. R2 P1-3: Step-2 409 followed by 503 Order Center refresh MUST NOT trap user in modal; Cancel/Esc enabled + Retry Reload works!
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="order-detail-sheet"]').waitFor({ state: 'detached' })
      // Row 4 is #804
      await page.locator('[data-testid="orders-table"] tbody tr').nth(3).click()
      await page.waitForSelector('[data-testid="order-detail-sheet"]')
      await page.waitForSelector('[data-testid="native-ship-tracking-number"]')

      // Arm step-2 409 AND post-409 Order Center 503 ONLY AFTER initial drawer load completed!
      state.step2ShipmentWarningOnceFor = 'order_std_804'
      state.failOrderCenterGetOnceFor = 'order_std_804'
      await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-804-503')
      await page.click('[data-testid="native-ship-submit-btn"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      await page.waitForSelector('[data-testid="override-reload-pending-banner"]')

      // Verify Cancel is NOT disabled and Confirm does NOT say "提交中..." / "Submitting..."
      assert.equal(await page.locator('[data-testid="cancel-force-ship-btn"]').isDisabled(), false)
      const confirmTxt = (await page.locator('[data-testid="confirm-force-ship-btn"]').textContent()) || ''
      assert.ok(!confirmTxt.includes('提交中') && !confirmTxt.includes('Submitting'), `Should not be stuck submitting, got: ${confirmTxt}`)

      // Retry reload inside dialog -> unlocks confirm & clears banner!
      await page.click('[data-testid="override-retry-reload-btn"]')
      await page.locator('[data-testid="override-reload-pending-banner"]').waitFor({ state: 'detached' })
      // Cancel/Esc dismisses dialog cleanly without getting trapped!
      await page.click('[data-testid="cancel-force-ship-btn"]')
      await page.locator('[data-testid="unpaid-shipping-bill-override-dialog"]').waitFor({ state: 'detached' })

      // 6. R2 P1-5 & P2: Manual invoice Resend disabled on unsaved email / in-flight save + Void 200 applied immediately on detail GET 503!
      await page.goto(`${baseUrl}/orders/payment-cards?tab=manual-invoices`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="manual-invoices-table"]')
      await page.click('[data-testid="manual-invoice-row-9103"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')

      // Saved recipient is clearly displayed
      const savedRecip = (await page.locator('[data-testid="manual-invoice-saved-recipient"]').textContent()) || ''
      assert.ok(savedRecip.includes('resize.buyer@example.com'), `Expected saved recipient display, got: ${savedRecip}`)
      assert.equal(await page.locator('[data-testid="manual-invoice-resend-btn"]').isDisabled(), false)

      // Typing a new unsaved email immediately disables Resend!
      await page.fill('[data-testid="manual-invoice-edit-email-input"]', 'new.r2.buyer@example.com')
      assert.equal(
        await page.locator('[data-testid="manual-invoice-resend-btn"]').isDisabled(),
        true,
        'Resend MUST be disabled when email input has unsaved changes'
      )

      // Trigger delayed contact save -> Resend MUST stay disabled while save is in flight!
      state.delayInvoiceContactSaveOkNumber = '9103'
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForTimeout(150)
      assert.equal(
        await page.locator('[data-testid="manual-invoice-resend-btn"]').isDisabled(),
        true,
        'Resend MUST be disabled while contact save is in flight'
      )
      const releaseSaveOk = state.releaseDelayedInvoiceContactSaveOk as (() => void) | null
      state.releaseDelayedInvoiceContactSaveOk = null
      releaseSaveOk?.()
      await page.waitForFunction(() => {
        const saved =
          document.querySelector('[data-testid="manual-invoice-saved-recipient"]')?.textContent || ''
        const resendBtn = document.querySelector(
          '[data-testid="manual-invoice-resend-btn"]'
        ) as HTMLButtonElement | null
        return saved.includes('new.r2.buyer@example.com') && Boolean(resendBtn && !resendBtn.disabled)
      })
      assert.equal(await page.locator('[data-testid="manual-invoice-resend-btn"]').isDisabled(), false)

      // R2 P2: Void returns 200 canceled while follow-up detail GET returns 503 -> MUST apply canceled immediately & show refresh-error + Retry!
      state.failInvoiceDetailGetOnceFor = '9103'
      await page.click('[data-testid="manual-invoice-void-btn"]')
      await page.waitForSelector('[data-testid="void-manual-invoice-dialog"]')
      await page.click('[data-testid="void-manual-invoice-confirm-btn"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-refresh-error"]')

      const sheetTextAfterVoid = (await page.locator('[data-testid="manual-invoice-detail-sheet"]').textContent()) || ''
      assert.ok(
        sheetTextAfterVoid.includes('已作废') || sheetTextAfterVoid.includes('Canceled'),
        `Detail sheet must immediately show canceled status after Void 200, got: ${sheetTextAfterVoid}`
      )
      assert.equal(
        await page.locator('[data-testid="manual-invoice-void-btn"]').count(),
        0,
        'Void button must disappear immediately after Void 200 even if detail GET returned 503'
      )

      // Clicking Retry clears the refresh error banner cleanly
      await page.click('[data-testid="manual-invoice-detail-refresh-retry-btn"]')
      await page.locator('[data-testid="manual-invoice-detail-refresh-error"]').waitFor({ state: 'detached' })
      await page.keyboard.press('Escape')
    })

    await t.test('11. R3 Codex Regressions: corrupted map key block, delayed draft POST + 2-draft deposit preservation, null line_item_id + normal Add Shipment block, and per-invoice close/reopen write serialization', async () => {
      // 1. R3 P0: Corrupted empty signature KEY in sessionStorage with valid shpref_... value MUST hard-block refund POST!
      await page.goto(`${baseUrl}/orders/payment-cards?tab=shipping-bills`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="shipping-bills-table"]')
      const refundsBeforeR3P0 = state.capturedBillRefunds.length
      await page.click('[data-testid="bill-refund-SHP-20261216-R2CORRUPT111"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-dialog"]')
      await page.fill('[data-testid="refund-shipping-bill-amount-input"]', '5.00')
      await page.fill('[data-testid="refund-shipping-bill-reason-input"]', 'R3 bad key test')

      await page.evaluate(() => {
        window.sessionStorage.setItem(
          'd4u_admin_shipping_bill_refund_keys_v1',
          JSON.stringify({ '': 'shpref_11111111-1111-4111-8111-111111111111' })
        )
      })
      await page.click('[data-testid="refund-shipping-bill-submit-btn"]')
      await page.waitForSelector('[data-testid="refund-shipping-bill-error"]')
      assert.equal(
        state.capturedBillRefunds.length,
        refundsBeforeR3P0,
        'Corrupted empty signature key MUST hard-block refund POST'
      )
      await page.evaluate(() => window.sessionStorage.removeItem('d4u_admin_shipping_bill_refund_keys_v1'))
      await page.keyboard.press('Escape')

      // 2A. R3 P1-2: Delayed draft POST (already persisted in DB) + same-customer re-select MUST still apply $10.00 deposit!
      await page.click('[data-testid="tab-custom-cards"]')
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payables-list"]')

      state.delayDraftCreateOnce = true
      await page.fill('[data-testid="draft-title-input"]', 'R3 Delayed POST Deposit')
      await page.fill('[data-testid="draft-total-input"]', '100.00')
      await page.fill('[data-testid="draft-deposit-input"]', '10.00')
      await page.click('[data-testid="draft-create-submit"]')
      await page.waitForTimeout(150)

      // Re-select SAME customer (cus_marcus) while POST response is still delayed!
      // The GET picks up the persisted draft CO-20261217-203 before POST resolves.
      await page.fill('[data-testid="card-customer-search-input"]', 'marcus')
      await page.click('[data-testid="card-customer-search-btn"]')
      await page.click('[data-testid="customer-option-marcus.j@gmail.com"]')
      await page.waitForSelector('[data-testid="payable-amount-CO-20261217-203"]')
      // Issue button must be disabled while creatingDraft is in flight!
      assert.equal(await page.locator('[data-testid="issue-payment-card-btn"]').isDisabled(), true)

      // Release delayed POST -> deposit MUST update to 10.00 (NOT stay 100.00)!
      const releaseDraft = state.releaseDelayedDraftCreate as (() => void) | null
      state.releaseDelayedDraftCreate = null
      releaseDraft?.()
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="payable-amount-CO-20261217-203"]') as HTMLInputElement | null)
            ?.value === '10.00'
      )

      // 2B. R3 P1-2: Brand-new email, hold first GET, create Draft #1 ($100/$10), re-search, create Draft #2 ($100/$10) -> BOTH stay 10.00!
      state.delayCustomOrdersForEmail = 'r3.two@example.com'
      state.releaseDelayedCustomOrders = []
      await page.fill('[data-testid="card-customer-search-input"]', 'r3.two@example.com')
      await page.fill('[data-testid="draft-title-input"]', 'R3 Two Draft #1')
      await page.fill('[data-testid="draft-total-input"]', '100.00')
      await page.fill('[data-testid="draft-deposit-input"]', '10.00')
      await page.click('[data-testid="draft-create-submit"]')
      await page.waitForTimeout(150)

      await page.click('[data-testid="card-customer-search-btn"]')
      await page.waitForTimeout(150)

      await page.fill('[data-testid="draft-title-input"]', 'R3 Two Draft #2')
      await page.fill('[data-testid="draft-total-input"]', '100.00')
      await page.fill('[data-testid="draft-deposit-input"]', '10.00')
      await page.click('[data-testid="draft-create-submit"]')
      await page.waitForTimeout(150)

      state.delayCustomOrdersForEmail = null
      for (const rel of state.releaseDelayedCustomOrders) rel()
      state.releaseDelayedCustomOrders = []

      await page.waitForSelector('[data-testid="payable-amount-CO-20261217-204"]')
      await page.waitForSelector('[data-testid="payable-amount-CO-20261217-205"]')
      assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261217-204"]'), '10.00')
      assert.equal(await page.inputValue('[data-testid="payable-amount-CO-20261217-205"]'), '10.00')

      // 3. R3 P1-3: Null line_item_id in refreshed package MUST stop BOTH step-2 override AND normal Add Shipment!
      await page.goto(`${baseUrl}/orders`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="orders-table"]')
      // Row 5 is #805 (2 qty, 1 shipped, 1 remaining)
      await page.locator('[data-testid="orders-table"] tbody tr').nth(4).click()
      await page.waitForSelector('[data-testid="order-detail-sheet"]')
      await page.waitForSelector('[data-testid="native-ship-tracking-number"]')

      state.step2ShipmentWarningOnceFor = 'order_std_805'
      state.appendNullLineItemOnNextGetFor = 'order_std_805'
      await page.fill('[data-testid="native-ship-tracking-number"]', 'DHL-805-NULLITEM')
      await page.click('[data-testid="native-ship-submit-btn"]')
      await page.waitForSelector('[data-testid="unpaid-shipping-bill-override-dialog"]')
      await page.fill('[data-testid="force-ship-reason-input"]', 'Try override with null line_item_id')
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="confirm-force-ship-btn"]') as HTMLButtonElement | null
        return Boolean(btn && !btn.disabled)
      })
      await page.click('[data-testid="confirm-force-ship-btn"]')
      await page.locator('[data-testid="unpaid-shipping-bill-override-dialog"]').waitFor({ state: 'detached' })
      await page.waitForTimeout(200)

      // Override MUST have stopped (only 1 POST /shipments) AND normal Add Shipment MUST ALSO be disabled with incomplete-package banner!
      assert.equal(
        state.capturedNativeShipPosts.filter(p => p.orderId === 'order_std_805').length,
        1,
        'Refreshed fulfillment with null line_item_id MUST block step-2 override'
      )
      await page.waitForSelector('[data-testid="native-ship-incomplete-package-error"]')
      assert.equal(
        await page.locator('[data-testid="native-ship-submit-btn"]').isDisabled(),
        true,
        'Normal Add Shipment MUST also be disabled when existing package items are incomplete'
      )

      // 4. R3 P1-6 & P2-6: Close & reopen invoice #9105 while contact save is in flight MUST keep Save/Resend/Void disabled until save settles & refreshes!
      await page.goto(`${baseUrl}/orders/payment-cards?tab=manual-invoices`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="manual-invoices-table"]')
      await page.click('[data-testid="manual-invoice-row-9105"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')

      state.delayInvoiceContactSaveOkNumber = '9105'
      await page.fill('[data-testid="manual-invoice-edit-email-input"]', 'r3.new@example.com')
      await page.click('[data-testid="manual-invoice-save-contact-btn"]')
      await page.waitForTimeout(150)

      // Close #9105 via Esc while save is still in flight, then IMMEDIATELY reopen #9105!
      await page.keyboard.press('Escape')
      await page.locator('[data-testid="manual-invoice-detail-sheet"]').waitFor({ state: 'detached' })
      await page.click('[data-testid="manual-invoice-row-9105"]')
      await page.waitForSelector('[data-testid="manual-invoice-detail-sheet"]')
      await page.waitForSelector('[data-testid="manual-invoice-resend-btn"]')

      // ALL THREE actions MUST remain disabled while the in-flight save for #9105 has not settled!
      assert.equal(await page.locator('[data-testid="manual-invoice-save-contact-btn"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="manual-invoice-resend-btn"]').isDisabled(), true)
      assert.equal(await page.locator('[data-testid="manual-invoice-void-btn"]').isDisabled(), true)

      // Release delayed save -> #9105 updates to r3.new@example.com, refreshes, and cleanly unlocks!
      const releaseR3Save = state.releaseDelayedInvoiceContactSaveOk as (() => void) | null
      state.releaseDelayedInvoiceContactSaveOk = null
      releaseR3Save?.()
      await page.waitForFunction(() => {
        const recip = document.querySelector('[data-testid="manual-invoice-saved-recipient"]')?.textContent || ''
        const resendBtn = document.querySelector('[data-testid="manual-invoice-resend-btn"]') as HTMLButtonElement | null
        return recip.includes('r3.new@example.com') && Boolean(resendBtn && !resendBtn.disabled)
      })
      assert.equal(await page.locator('[data-testid="manual-invoice-void-btn"]').isDisabled(), false)
      await page.keyboard.press('Escape')
    })

    await context.close()
  } finally {
    await browser.close()
    if (nextProc) nextProc.kill('SIGTERM')
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
