import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { CardPaymentChannel, CardPaymentSubmittedContact } from '@d4u/contracts'
import {
  getOrderShippingEmptyLabel,
  normalizeAdminAddress,
  projectCardPaymentSubmittedContact,
  resolveOrderShippingAddressBadge,
  translateCardPaymentChannel,
} from '../../src/lib/card-payment-contact-helpers.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

const SAMPLE_SHIPPING = {
  first_name: 'Casey',
  last_name: 'Recipient',
  address_1: '3 Main St',
  address_2: 'Suite 4B',
  city: 'Seattle',
  province: 'WA',
  postal_code: '98101',
  country_code: 'us',
  phone: '2065550123',
} as const

const SAMPLE_BILLING = {
  first_name: 'Morgan',
  last_name: 'Payer',
  address_1: '99 Broadway',
  address_2: '',
  city: 'New York',
  province: 'NY',
  postal_code: '10006',
  country_code: 'us',
  phone: '2125550199',
} as const

test('projectCardPaymentSubmittedContact handles payment_card_frozen with same_address=true and shipping_address_differs=false (ZH & EN)', () => {
  const contact: CardPaymentSubmittedContact = {
    source: 'payment_card_frozen',
    email: 'payer.friend@example.test',
    shipping_address: SAMPLE_SHIPPING,
    billing_address: SAMPLE_SHIPPING,
    same_address: true,
    provider_id: 'paypal_ppcp',
    captured_at: '2026-12-21T03:30:15.000Z',
    payment_intent_id: 'cpi_01TESTINTENT001',
    shipping_address_differs: false,
  }

  const zh = projectCardPaymentSubmittedContact(contact, 'zh-CN')
  assert.equal(zh.kind, 'frozen')
  assert.equal(zh.email, 'payer.friend@example.test')
  assert.equal(zh.providerId, 'paypal_ppcp')
  assert.equal(zh.providerLabel, 'PayPal')
  assert.equal(zh.paymentIntentId, 'cpi_01TESTINTENT001')
  assert.equal(zh.sameAddress, true)
  assert.equal(zh.sameAddressLabel, '同收货地址')
  assert.equal(zh.billingAddress, null)
  assert.deepEqual(zh.billingLines, [])
  assert.equal(zh.shippingAddressDiffers, false)
  assert.ok(zh.capturedAtLabel.includes('11:30:15'), `Expected Shanghai UTC+8 time, got ${zh.capturedAtLabel}`)
  assert.deepEqual(zh.shippingLines, [
    'Casey Recipient',
    '3 Main St',
    'Suite 4B',
    'Seattle, WA, 98101',
    'US',
    '2065550123',
  ])

  const en = projectCardPaymentSubmittedContact(contact, 'en')
  assert.equal(en.kind, 'frozen')
  assert.equal(en.sameAddressLabel, 'Same as shipping')
  assert.equal(en.differsCalloutText, 'Differs from order shipping address — verify before shipping')
})

test('projectCardPaymentSubmittedContact handles payment_card_frozen with same_address=false and shipping_address_differs=true (ZH & EN)', () => {
  const contact: CardPaymentSubmittedContact = {
    source: 'payment_card_frozen',
    email: 'sponsor@example.test',
    shipping_address: SAMPLE_SHIPPING,
    billing_address: SAMPLE_BILLING,
    same_address: false,
    provider_id: 'ocean_card',
    captured_at: '2026-12-21T08:05:00.000Z',
    payment_intent_id: 'cpi_01TESTINTENT002',
    shipping_address_differs: true,
  }

  const zh = projectCardPaymentSubmittedContact(contact, 'zh-CN')
  assert.equal(zh.kind, 'frozen')
  assert.equal(zh.providerLabel, '银行卡')
  assert.equal(zh.sameAddress, false)
  assert.equal(zh.shippingAddressDiffers, true)
  assert.equal(zh.differsCalloutText, '与订单当前收货地址不同，发货前请与客户核对')
  assert.deepEqual(zh.billingLines, [
    'Morgan Payer',
    '99 Broadway',
    'New York, NY, 10006',
    'US',
    '2125550199',
  ])
  assert.notDeepEqual(zh.shippingLines, zh.billingLines)

  const en = projectCardPaymentSubmittedContact(contact, 'en')
  assert.equal(en.kind, 'frozen')
  assert.equal(en.providerLabel, 'Card')
  assert.equal(en.shippingAddressDiffers, true)
  assert.equal(en.differsCalloutText, 'Differs from order shipping address — verify before shipping')
})

test('projectCardPaymentSubmittedContact handles conflict and unavailable/omitted variants without ever inferring owner data', () => {
  const conflictZh = projectCardPaymentSubmittedContact({ source: 'conflict' }, 'zh-CN')
  assert.equal(conflictZh.kind, 'conflict')
  assert.equal(conflictZh.title, '付款资料核对异常，请人工核查')
  assert.ok(conflictZh.description.length > 0)

  const conflictEn = projectCardPaymentSubmittedContact({ source: 'conflict' }, 'en')
  assert.equal(conflictEn.kind, 'conflict')
  assert.equal(conflictEn.title, 'Payment contact conflict — manual review required')

  const unavailZh = projectCardPaymentSubmittedContact({ source: 'unavailable' }, 'zh-CN')
  assert.equal(unavailZh.kind, 'unavailable')
  assert.equal(unavailZh.explicit, true)
  assert.equal(unavailZh.label, '当时未采集付款地址')

  const unavailEn = projectCardPaymentSubmittedContact({ source: 'unavailable' }, 'en')
  assert.equal(unavailEn.kind, 'unavailable')
  assert.equal(unavailEn.explicit, true)
  assert.equal(unavailEn.label, 'Contact not collected for this payment')

  const omittedNull = projectCardPaymentSubmittedContact(null, 'zh-CN')
  assert.equal(omittedNull.kind, 'unavailable')
  assert.equal(omittedNull.explicit, false)
  assert.equal(omittedNull.label, '当时未采集付款地址')

  const omittedUndefined = projectCardPaymentSubmittedContact(undefined, 'en')
  assert.equal(omittedUndefined.kind, 'unavailable')
  assert.equal(omittedUndefined.explicit, false)
  assert.equal(omittedUndefined.label, 'Contact not collected for this payment')

  // Owner vs payer non-mixing guarantee: function signature accepts ONLY (contact, locale)
  assert.equal(projectCardPaymentSubmittedContact.length <= 2, true)
})

test('translateCardPaymentChannel translates all 6 Wave 1 channels cleanly in ZH and EN without raw enum leakage', () => {
  const channels: Array<[CardPaymentChannel, string, string]> = [
    ['paypal_ppcp', 'PayPal', 'PayPal'],
    ['paypal_pay_in_4', 'PayPal Pay in 4', 'PayPal Pay in 4'],
    ['ocean_card', '银行卡', 'Card'],
    ['ocean_applepay', 'Apple Pay', 'Apple Pay'],
    ['klarna', 'Klarna', 'Klarna'],
    ['afterpay', 'Afterpay', 'Afterpay'],
  ]
  for (const [channel, expectedZh, expectedEn] of channels) {
    assert.equal(translateCardPaymentChannel(channel, 'zh-CN'), expectedZh)
    assert.equal(translateCardPaymentChannel(channel, 'en'), expectedEn)
  }
  assert.equal(translateCardPaymentChannel(null, 'zh-CN'), '—')
  assert.equal(translateCardPaymentChannel('', 'en'), '—')
})

test('normalizeAdminAddress handles nullable SQL columns cleanly and rejects all-empty rows', () => {
  const normalized = normalizeAdminAddress({
    first_name: '  Alice ',
    last_name: 'Owner',
    company: null,
    address_1: '742 Evergreen Ter',
    address_2: '   ',
    city: 'Austin',
    province: 'TX',
    postal_code: '78701',
    country_code: 'us',
    phone: '+1 512-555-0144',
  })
  assert.deepEqual(normalized, {
    first_name: 'Alice',
    last_name: 'Owner',
    company: undefined,
    address_1: '742 Evergreen Ter',
    address_2: undefined,
    city: 'Austin',
    province: 'TX',
    postal_code: '78701',
    country_code: 'us',
    phone: '+1 512-555-0144',
    email: undefined,
  })

  assert.equal(
    normalizeAdminAddress({
      first_name: null,
      last_name: '  ',
      address_1: null,
      city: null,
    }),
    null
  )
  assert.equal(normalizeAdminAddress(null), null)
  assert.equal(normalizeAdminAddress(undefined), null)
})

test('resolveOrderShippingAddressBadge NEVER mislabels an unverified auto-attached address as verified', () => {
  assert.equal(
    resolveOrderShippingAddressBadge({ hasAddress: false, orderStatus: 'active', canShip: true }, 'zh-CN'),
    null
  )

  // Auto-attached address on Stage 1-3 active order -> MUST be pending_verification
  const stage1 = resolveOrderShippingAddressBadge(
    { hasAddress: true, orderStatus: 'active', currentStage: 1, stageStarted: true, canShip: false },
    'zh-CN'
  )
  assert.equal(stage1?.state, 'pending_verification')
  assert.equal(stage1?.tone, 'amber')
  assert.equal(stage1?.label, '待员工核验')
  assert.ok(stage1?.hint?.includes('尚未完成员工核验'))

  // Stage 4 active order blocked by ADDRESS_UNVERIFIED or ORDER_NOT_READY_TO_SHIP -> pending_verification
  const stage4Blocked = resolveOrderShippingAddressBadge(
    {
      hasAddress: true,
      orderStatus: 'active',
      currentStage: 4,
      stageStarted: true,
      canShip: false,
      shipBlockedReason: 'ADDRESS_UNVERIFIED',
    },
    'en'
  )
  assert.equal(stage4Blocked?.state, 'pending_verification')
  assert.equal(stage4Blocked?.label, 'Verification Pending')

  // Self-serve deposit (no canShip attestation) -> MUST be pending_verification
  const depositPending = resolveOrderShippingAddressBadge(
    { hasAddress: true, orderStatus: 'active' },
    'zh-CN'
  )
  assert.equal(depositPending?.state, 'pending_verification')

  // Stage 4 active order where server explicitly confirmed can_ship === true -> verified_for_ship
  const stage4VerifiedZh = resolveOrderShippingAddressBadge(
    { hasAddress: true, orderStatus: 'active', currentStage: 4, stageStarted: true, canShip: true },
    'zh-CN'
  )
  assert.equal(stage4VerifiedZh?.state, 'verified_for_ship')
  assert.equal(stage4VerifiedZh?.tone, 'emerald')
  assert.equal(stage4VerifiedZh?.label, '已核验可发货')

  const stage4VerifiedEn = resolveOrderShippingAddressBadge(
    { hasAddress: true, orderStatus: 'active', currentStage: 4, stageStarted: true, canShip: true },
    'en'
  )
  assert.equal(stage4VerifiedEn?.state, 'verified_for_ship')
  assert.equal(stage4VerifiedEn?.label, 'Verified for Shipment')

  // Shipped & cancelled orders use neutral badges
  const shipped = resolveOrderShippingAddressBadge({ hasAddress: true, orderStatus: 'shipped' }, 'en')
  assert.equal(shipped?.state, 'shipped')
  assert.equal(shipped?.tone, 'zinc')

  const cancelled = resolveOrderShippingAddressBadge({ hasAddress: true, orderStatus: 'cancelled' }, 'zh-CN')
  assert.equal(cancelled?.state, 'closed')
  assert.equal(cancelled?.tone, 'zinc')

  assert.equal(getOrderShippingEmptyLabel('zh-CN'), '暂未登记收货地址')
  assert.equal(getOrderShippingEmptyLabel('en'), 'No shipping address on file yet')
})

test('Solid-surface visual guardrail: zero backdrop-blur or backdrop-filter in Wave 2B modified/added UI files', () => {
  const files = [
    path.join(ADMIN_SRC_DIR, 'lib/card-payment-contact-helpers.ts'),
    path.join(ADMIN_SRC_DIR, 'components/payment-bills/payment-contact-cards.tsx'),
    path.join(ADMIN_SRC_DIR, 'components/orders/custom-fulfillment-sheet.tsx'),
    path.join(ADMIN_SRC_DIR, 'components/payment-bills/payment-bill-detail-sheet.tsx'),
  ]
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter found in ${path.relative(ADMIN_SRC_DIR, file)}`
    )
  }
})
