import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { AdminApiError } from '../../src/lib/api-client.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'
import {
  areShipmentItemSnapshotsEqual,
  deriveShipmentItemsForFulfillment,
  extractExactFulfillmentItems,
  isUncertainFulfillmentMutationError,
  NativeOrderPartialFulfillError,
  validateExactFulfillmentItems,
} from '../../src/lib/phase4-orders-api.ts'
import {
  buildShippingBillPaymentCardItem,
  canChangeManualInvoice,
  buildShippingBillRefundSignature,
  clearShippingBillRefundKey,
  extractUnpaidShippingBillWarning,
  generateLowercaseUuid,
  getOrCreateShippingBillRefundKey,
  getTodayBeijingDate,
  invoiceContactConflictMessage,
  isInvoiceVersionConflictError,
  isLowercaseUuid,
  isValidShippingBillRefundSignature,
  normalizeNativeSourceOrderNo,
  parseShippingBillUsdToCents,
  ShippingBillRefundStorageError,
  translateManualInvoiceStatus,
  translateShippingBillStatus,
  translateSourceOrderType,
  validateCreateShippingBillDraft,
  validateManualInvoiceDraft,
} from '../../src/lib/shipping-bills-helpers.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

test('BFF proxy guard allowlists shipping-fee-bills and invoices and route enables manual invoice writes', () => {
  const shpRes = validateAdminProxySegments(['shipping-fee-bills', 'shp_01', 'refund'])
  assert.equal(shpRes.ok, true)
  if (shpRes.ok) {
    assert.equal(shpRes.prefix, 'shipping-fee-bills')
    assert.equal(shpRes.adminPath, '/admin/shipping-fee-bills/shp_01/refund')
  }

  const invRes = validateAdminProxySegments(['invoices', '9001', 'resend'])
  assert.equal(invRes.ok, true)
  if (invRes.ok) {
    assert.equal(invRes.prefix, 'invoices')
    assert.equal(invRes.adminPath, '/admin/invoices/9001/resend')
  }

  const traversal = validateAdminProxySegments(['shipping-fee-bills', '..', 'users'])
  assert.equal(traversal.ok, false)

  const routeSource = readFileSync(
    path.join(ADMIN_ROOT, 'src/app/api/admin/[...path]/route.ts'),
    'utf8'
  )
  assert.equal(
    /LEGACY_INVOICE_READ_ONLY/.test(routeSource),
    false,
    'BFF proxy route must no longer block POST /api/admin/invoices'
  )
})

test('Permissions gate shipping bills, finance refunds, and manual invoice read/write accurately', () => {
  const ordersOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['orders'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(ordersOnly.canAccessShippingBills, true)
  assert.equal(ordersOnly.canRefundShippingBills, false)
  assert.equal(ordersOnly.canAccessManualInvoices, false)
  assert.equal(ordersOnly.canCreateManualInvoices, false)
  assert.equal(ordersOnly.canAccessPaymentWorkbench, true)

  const invoicesReadOnly = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['invoices'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(invoicesReadOnly.canAccessShippingBills, false)
  assert.equal(invoicesReadOnly.canAccessManualInvoices, true)
  assert.equal(invoicesReadOnly.canCreateManualInvoices, false)
  assert.equal(invoicesReadOnly.canAccessPaymentWorkbench, true)

  const invoicesWriter = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['invoices'],
    create_invoices: true,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(invoicesWriter.canCreateManualInvoices, true)

  const financeStaff = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['custom-orders'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'finance',
  })
  assert.equal(financeStaff.canAccessShippingBills, true)
  assert.equal(financeStaff.canRefundShippingBills, true)
})

test('buildShippingBillPaymentCardItem strictly omits amount_cents and suggested_amount_cents', () => {
  const item = buildShippingBillPaymentCardItem(' shp_123 ', true)
  assert.deepEqual(item, {
    shipping_fee_bill_id: 'shp_123',
    allow_customer_deselect: true,
  })
  assert.equal('amount_cents' in item, false)
  assert.equal('suggested_amount_cents' in item, false)
})

test('extractUnpaidShippingBillWarning extracts 409 warning and is NOT treated as uncertain fulfillment error', () => {
  const err409Warning = new AdminApiError(
    409,
    'Unpaid shipping bill exists',
    'UNPAID_SHIPPING_BILL_WARNING',
    undefined,
    {
      code: 'UNPAID_SHIPPING_BILL_WARNING',
      message: 'Unpaid shipping bill exists',
      unpaid_shipping_bills: [
        {
          id: 'shp_01',
          bill_no: 'SHP-20261217-AABBCCDDEEFF',
          status: 'unpaid',
          amount_cents: 3500,
          currency_code: 'usd',
          source_order_type: 'native_order',
          source_order_id: 'order_100',
          source_order_no: '1001',
          original_shipping_method: 'Standard Free',
          requested_shipping_method: 'DHL Express',
        },
      ],
    }
  )

  const extracted = extractUnpaidShippingBillWarning(err409Warning)
  assert.ok(extracted)
  assert.equal(extracted.unpaid_shipping_bills.length, 1)
  assert.equal(extracted.unpaid_shipping_bills[0].bill_no, 'SHP-20261217-AABBCCDDEEFF')
  assert.equal(isUncertainFulfillmentMutationError(err409Warning), false)

  const generic409 = new AdminApiError(409, 'Conflict', 'ORDER_ACTION_CONFLICT')
  assert.equal(extractUnpaidShippingBillWarning(generic409), null)
  assert.equal(isUncertainFulfillmentMutationError(generic409), true)
})

test('validateCreateShippingBillDraft enforces source_order_id for native/custom and allows null for legacy', () => {
  const nativeMissingId = validateCreateShippingBillDraft({
    source_order_type: 'native_order',
    source_order_id: '',
    source_order_no: '1001',
    customer_email: 'vip@example.com',
    original_shipping_method: 'Standard Free',
    requested_shipping_method: 'DHL Express',
    amount_usd: '35.00',
    note: '',
  })
  assert.equal(nativeMissingId.ok, false)

  const legacyOk = validateCreateShippingBillDraft({
    source_order_type: 'legacy_order',
    source_order_id: '',
    source_order_no: '55102',
    customer_email: 'VIP@Example.com',
    original_shipping_method: '',
    requested_shipping_method: 'FedEx Priority',
    amount_usd: '45.50',
    note: 'WC upgrade',
  })
  assert.equal(legacyOk.ok, true)
  if (legacyOk.ok) {
    assert.equal(legacyOk.payload.customer_email, 'vip@example.com')
    assert.equal(legacyOk.payload.amount_cents, 4550)
    assert.equal(legacyOk.payload.source_order_id, undefined)
    assert.equal(legacyOk.payload.original_shipping_method, undefined)
    assert.equal(legacyOk.payload.note, 'WC upgrade')
  }

  assert.equal(normalizeNativeSourceOrderNo(1042, '#1042'), '1042')
  assert.equal(normalizeNativeSourceOrderNo(undefined, '#1042'), '1042')
})

test('validateManualInvoiceDraft enforces item bounds, HTTPS thumbnail, $1,000,000 cap, and lowercase UUID', () => {
  const uuid = generateLowercaseUuid()
  assert.equal(isLowercaseUuid(uuid), true)
  assert.equal(uuid.length, 36)
  assert.equal(uuid, uuid.toLowerCase())

  assert.match(getTodayBeijingDate(new Date('2026-12-17T18:00:00Z')), /^2026-12-18$/)

  const badThumb = validateManualInvoiceDraft({
    items: [{ title: 'Ring', unit_price: '100', quantity: '1', thumbnail: 'http://insecure.com/a.jpg' }],
    email: '',
    note: '',
  })
  assert.equal(badThumb.ok, false)

  const overCap = validateManualInvoiceDraft({
    items: [{ title: 'Diamond', unit_price: '200000', quantity: '6', thumbnail: '' }],
    email: '',
    note: '',
  })
  assert.equal(overCap.ok, false)

  const valid = validateManualInvoiceDraft({
    items: [
      { title: '18K Upgrade', unit_price: '125.50', quantity: '2', thumbnail: 'https://img.365d4u.com/a.jpg' },
    ],
    email: 'Buyer@Example.com',
    note: 'Rush job',
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.totalCents, 25100)
    assert.equal(valid.payload.items[0].unit_price, 125.5)
    assert.equal(valid.payload.email, 'buyer@example.com')
    assert.equal(valid.payload.currency_code, 'usd')
  }
})

test('Invoice contact conflicts distinguish concurrent edits from payment status changes', () => {
  const stale = new AdminApiError(409, 'Version conflict', 'CONFLICT')
  assert.equal(isInvoiceVersionConflictError(stale), true)
  assert.match(invoiceContactConflictMessage(stale, 'en')!, /updated elsewhere/)
  assert.equal(
    isInvoiceVersionConflictError(
      new AdminApiError(400, 'Invoice details changed in another page. Refresh before saving.')
    ),
    true
  )
  for (const [code, en, zh] of [
    ['INVOICE_ON_HOLD', /pending/, /付款审核中/],
    ['INVOICE_PAID', /paid/, /已支付/],
    ['INVOICE_REFUNDED', /refunded/, /已退款/],
    ['INVOICE_CANCELED', /canceled/, /已作废/],
  ] as const) {
    const blocked = new AdminApiError(409, 'Conflict', code)
    assert.equal(isInvoiceVersionConflictError(blocked), false)
    assert.match(invoiceContactConflictMessage(blocked, 'en')!, en)
    assert.match(invoiceContactConflictMessage(blocked, 'zh-CN')!, zh)
  }
  assert.doesNotMatch(invoiceContactConflictMessage(new AdminApiError(409, 'Conflict'), 'en')!, /updated elsewhere/)
  assert.equal(invoiceContactConflictMessage(new AdminApiError(400, 'Invalid email'), 'en'), null)
})

test('Shipping bill refund idempotency key persists with strict read-back verification and NEVER swallows storage errors (P0-2)', () => {
  const store = new Map<string, string>()
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
  }

  const k1 = getOrCreateShippingBillRefundKey('shp_01', 3500, 'Customer cancel', fakeStorage)
  const k2 = getOrCreateShippingBillRefundKey('shp_01', 3500, '  Customer cancel  ', fakeStorage)
  const k3 = getOrCreateShippingBillRefundKey('shp_01', 2000, 'Customer cancel', fakeStorage)
  assert.equal(k1, k2)
  assert.notEqual(k1, k3)

  clearShippingBillRefundKey('shp_01', 3500, 'Customer cancel', fakeStorage)
  const k4 = getOrCreateShippingBillRefundKey('shp_01', 3500, 'Customer cancel', fakeStorage)
  assert.notEqual(k4, k1)

  // Null storage -> hard throw
  assert.throws(
    () => getOrCreateShippingBillRefundKey('shp_01', 500, 'test', null),
    (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_UNAVAILABLE'
  )

  // QuotaExceededError on setItem -> hard throw
  assert.throws(
    () =>
      getOrCreateShippingBillRefundKey('shp_01', 500, 'test', {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
      }),
    (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_WRITE_FAILED'
  )

  // Corrupted JSON -> hard throw
  assert.throws(
    () =>
      getOrCreateShippingBillRefundKey('shp_01', 500, 'test', {
        getItem: () => '{broken json',
        setItem: () => {},
      }),
    (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_CORRUPTED'
  )

  // Silent drop on setItem (read-back verification fails) -> hard throw
  assert.throws(
    () =>
      getOrCreateShippingBillRefundKey('shp_01', 500, 'test', {
        getItem: () => null,
        setItem: () => {},
      }),
    (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_WRITE_FAILED'
  )

  // R2 P0: Empty string or whitespace raw storage is corrupted (ONLY null is empty store!)
  for (const badRaw of ['', '   ', '\n\t']) {
    assert.throws(
      () =>
        getOrCreateShippingBillRefundKey('shp_01', 500, 'test', {
          getItem: () => badRaw,
          setItem: () => {},
        }),
      (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_CORRUPTED'
    )
  }

  // R2 P0: Existing map containing matching signature with null, empty, whitespace, or malformed value -> HARD-BLOCK!
  const sig = buildShippingBillRefundSignature('shp_01', 500, 'partial fee')
  for (const badVal of [null, '', '   ', 12345, 'not-a-valid-key', 'shpref_invalid']) {
    assert.throws(
      () =>
        getOrCreateShippingBillRefundKey('shp_01', 500, 'partial fee', {
          getItem: () => JSON.stringify({ [sig]: badVal }),
          setItem: () => {},
        }),
      (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_CORRUPTED'
    )
  }

  // R3 P0: Corrupted map KEYS (empty string, whitespace, bad amount, missing reason) -> HARD-BLOCK even with valid value!
  assert.equal(isValidShippingBillRefundSignature('shp_01::500::Customer cancel'), true)
  assert.equal(isValidShippingBillRefundSignature('shp_01::500::Reason::with::colons'), true)
  for (const badKey of ['', '   ', 'malformed', 'shp_01::0::reason', 'shp_01::-5::reason', 'shp_01::500::', '::500::reason', 'shp 01::500::reason']) {
    assert.equal(isValidShippingBillRefundSignature(badKey), false)
    assert.throws(
      () =>
        getOrCreateShippingBillRefundKey('shp_01', 500, 'partial fee', {
          getItem: () => JSON.stringify({ [badKey]: 'shpref_11111111-1111-4111-8111-111111111111' }),
          setItem: () => {},
        }),
      (err: unknown) => err instanceof ShippingBillRefundStorageError && err.code === 'STORAGE_CORRUPTED'
    )
  }
})

test('P2-3: Shipping bill amount accepts >$1,000,000 positive safe integer cents (matching contracts)', () => {
  assert.equal(parseShippingBillUsdToCents('1000000.01'), 100_000_001)
  assert.equal(parseShippingBillUsdToCents('0'), null)
  assert.equal(parseShippingBillUsdToCents('-10'), null)
  assert.equal(parseShippingBillUsdToCents('10.123'), null)

  const bigBill = validateCreateShippingBillDraft({
    source_order_type: 'legacy_order',
    source_order_id: '',
    source_order_no: 'WC-HIGH',
    customer_email: 'vip@example.com',
    original_shipping_method: '',
    requested_shipping_method: 'Armored Courier',
    amount_usd: '1000000.01',
    note: '',
  })
  assert.equal(bigBill.ok, true)
  if (bigBill.ok) {
    assert.equal(bigBill.payload.amount_cents, 100_000_001)
  }
})

test('P1-2: NativeOrderPartialFulfillError preserves unpaid_shipping_bills warning on step-2 shipment 409', () => {
  const warning = {
    code: 'UNPAID_SHIPPING_BILL_WARNING' as const,
    message: 'Unpaid shipping bill on shipment',
    unpaid_shipping_bills: [
      {
        id: 'shp_step2',
        bill_no: 'SHP-20261217-STEP2',
        status: 'unpaid' as const,
        amount_cents: 4000,
        currency_code: 'usd',
        source_order_type: 'native_order' as const,
        source_order_id: 'order_802',
        source_order_no: '802',
        original_shipping_method: 'Standard',
        requested_shipping_method: 'DHL Express',
      },
    ],
  }
  const err = new NativeOrderPartialFulfillError(
    409,
    warning.message,
    'UNPAID_SHIPPING_BILL_WARNING',
    'ful_802_1',
    null,
    {
      reason: 'shipment_unpaid_bill_warning',
      unpaidShippingBillWarning: warning,
      shipmentRequestSnapshot: {
        fulfillmentId: 'ful_802_1',
        items: [{ id: 'oli_802', quantity: 1 }],
        labels: [{ tracking_number: 'DHL-802', tracking_url: '', label_url: '' }],
      },
      createdNewFulfillment: true,
      data: warning,
    }
  )
  assert.equal(err.reason, 'shipment_unpaid_bill_warning')
  assert.equal(err.createdFulfillmentId, 'ful_802_1')
  assert.equal(err.unpaidShippingBillWarning?.unpaid_shipping_bills[0].bill_no, 'SHP-20261217-STEP2')
  assert.deepEqual(err.shipmentRequestSnapshot?.items, [{ id: 'oli_802', quantity: 1 }])
  assert.equal(err.createdNewFulfillment, true)
  assert.ok(extractUnpaidShippingBillWarning(err))

  // R2/R3 P1: Strict exact fulfillment item validator never silently filters null line_item_id or falls back to whole-order items
  assert.deepEqual(
    extractExactFulfillmentItems({
      id: 'ful_empty',
      items: [],
    }),
    []
  )
  assert.deepEqual(
    validateExactFulfillmentItems({
      id: 'ful_empty',
      items: [],
    }),
    { ok: false, reason: 'empty' }
  )
  assert.deepEqual(
    validateExactFulfillmentItems({
      id: 'ful_null_item',
      items: [
        { id: 'fi_1', line_item_id: 'oli_803', quantity: 1 },
        { id: 'fi_bad', line_item_id: null as unknown as string, quantity: 1 },
      ],
    }),
    { ok: false, reason: 'incomplete_item' }
  )
  assert.deepEqual(
    validateExactFulfillmentItems({
      id: 'ful_bad_qty',
      items: [{ id: 'fi_1', line_item_id: 'oli_803', quantity: 0 }],
    }),
    { ok: false, reason: 'incomplete_item' }
  )
  assert.deepEqual(
    deriveShipmentItemsForFulfillment(
      {
        id: 'ord_partial',
        status: 'pending',
        items: [{ id: 'oli_803', title: 'Bracelet', quantity: 2, unit_price: 310 }],
        fulfillments: [],
      },
      { id: 'ful_empty', items: [] }
    ),
    []
  )
  assert.deepEqual(
    extractExactFulfillmentItems({
      id: 'ful_partial',
      items: [{ id: 'fi_1', line_item_id: 'oli_803', quantity: 1 }],
    }),
    [{ id: 'oli_803', quantity: 1 }]
  )
  assert.equal(
    areShipmentItemSnapshotsEqual([{ id: 'oli_803', quantity: 1 }], [{ id: 'oli_803', quantity: 1 }]),
    true
  )
  assert.equal(
    areShipmentItemSnapshotsEqual([{ id: 'oli_803', quantity: 2 }], [{ id: 'oli_803', quantity: 1 }]),
    false
  )
  assert.equal(areShipmentItemSnapshotsEqual([], [{ id: 'oli_803', quantity: 1 }]), false)
})

test('Bilingual translators for shipping bills and manual invoices cover all enums', () => {
  assert.equal(translateShippingBillStatus('unpaid', 'zh-CN'), '待支付')
  assert.equal(translateShippingBillStatus('paid', 'en'), 'Paid')
  assert.equal(translateSourceOrderType('native_order', 'zh-CN'), '现货标品单')
  assert.equal(translateSourceOrderType('legacy_order', 'en'), 'Legacy Order')
  assert.equal(translateManualInvoiceStatus('canceled', 'zh-CN'), '已作废')
  assert.equal(translateManualInvoiceStatus('canceled', 'en'), 'Canceled')
})

test('Manual invoices allow changes after a failed payment and explain holds and refunds', () => {
  for (const status of ['unpaid', 'failed']) assert.ok(canChangeManualInvoice(status))
  for (const status of ['on_hold', 'refunded', 'paid', 'canceled', 'cancelled', 'unknown']) {
    assert.equal(canChangeManualInvoice(status), false)
  }
  assert.equal(translateManualInvoiceStatus('failed', 'zh-CN'), '支付失败')
  assert.equal(translateManualInvoiceStatus('failed', 'en'), 'Payment Failed')
  assert.equal(translateManualInvoiceStatus('on_hold', 'zh-CN'), '付款审核中')
  assert.equal(translateManualInvoiceStatus('on_hold', 'en'), 'Payment Pending')
  assert.equal(translateManualInvoiceStatus('on_hold', 'zh-CN', 'echeck'), 'PayPal 电子支票待清算')
  assert.equal(translateManualInvoiceStatus('on_hold', 'en', 'echeck'), 'PayPal eCheck Pending')
  assert.equal(translateManualInvoiceStatus('refunded', 'zh-CN'), '已退款')
  assert.equal(translateManualInvoiceStatus('refunded', 'en'), 'Refunded')
})
