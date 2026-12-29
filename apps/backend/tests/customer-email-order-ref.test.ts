import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { customEmailSender, receiptMail } from '../src/adapters/custom-outbox-email'
import {
  formatCustomerOrderLabel,
  formatCustomerOrderNo,
  formatCustomerShippingBillNo,
  formatCustomerTemplateOrderId,
  isInternalCustomerOrderRef,
  sanitizeCustomerItemLabel,
} from '../src/lib/customer-order-ref'
import { deliverBusinessEmail } from '../src/lib/comms/email'
import { retryMessage } from '../src/lib/installment-customer-mail'
import { database } from '../src/modules/payment-shared/security'

const origin = 'https://www.365d4u.com'
const recipient = 'buyer@example.test'

const INTERNAL_IDS = [
  'CO_550e8400-e29b-41d4-a716-446655440000',
  'CO_draft_2026',
  'co_item347_deposit_01',
  'CO-550e8400-e29b-41d4-a716-446655440000',
  'CC_02386586-53bb-49a7-908a-e9fedfc99dd5',
  'CC_card_01',
  'cc_ss_0123456789abcdef0123456789abcdef',
  'CC-02386586-53bb-49a7-908a-e9fedfc99dd5',
  '550e8400-e29b-41d4-a716-446655440000',
  '0195a1b2c3d47e8f9a0b1c2d3e4f5a6b',
  'ord_01JXYZ1234567890ABCDEFGHJK',
  'order_01JXYZ1234567890ABCDEFGHJK',
  'cart_01JXYZ1234567890ABCDEFGHJK',
  'payses_01JXYZ1234567890ABCDEFGHJK',
  'paycol_01JXYZ1234567890ABCDEFGHJK',
  'pi_3QxAbCdEfGhIjKlMnOpQrStU',
  'pay_01JXYZ1234567890ABCDEFGHJK',
  'shp_550e8400-e29b-41d4-a716-446655440000',
  'SHP_550e8400-e29b-41d4-a716-446655440000',
  'SHP-550e8400-e29b-41d4-a716-446655440000',
  'opi_550e8400-e29b-41d4-a716-446655440000',
  'upi_AbCdEf0123456789-_xyz',
  'd4u_pi_0123456789abcdef0123456789ab',
  'd4u_ci_550e8400-e29b-41d4-a716-446655440000',
  '01JXYZ1234567890ABCDEFGHJK',
  '#CO_550e8400-e29b-41d4-a716-446655440000',
]

function setEnv(t: TestContext, key: string, value?: string) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
}

function preheaderOf(html: string) {
  const match = html.match(/<div aria-hidden="true"[^>]*>([\s\S]*?)<\/div>/)
  assert.ok(match, 'expected preheader container')
  return match[1].replace(/\u200C\u00A0/g, '')
}

test('customer-order-ref classifies internal IDs vs customer-visible order and shipping bill refs', () => {
  for (const empty of [null, undefined, '', '   ', '—', '-']) {
    assert.equal(isInternalCustomerOrderRef(empty), true, `expected internal: ${String(empty)}`)
    assert.equal(formatCustomerOrderNo(empty), null)
    assert.equal(formatCustomerOrderLabel(empty), null)
    assert.equal(formatCustomerShippingBillNo(empty), null)
    assert.equal(formatCustomerTemplateOrderId(empty), '')
  }

  for (const raw of INTERNAL_IDS) {
    assert.equal(isInternalCustomerOrderRef(raw), true, `expected internal: ${raw}`)
    assert.equal(formatCustomerOrderNo(raw), null, `expected null order no: ${raw}`)
    assert.equal(formatCustomerOrderLabel(raw), null, `expected null order label: ${raw}`)
    assert.equal(formatCustomerShippingBillNo(raw), null, `expected null shipping bill: ${raw}`)
    assert.equal(formatCustomerTemplateOrderId(raw), '', `expected empty ORDER_ID: ${raw}`)
    assert.equal(sanitizeCustomerItemLabel(raw), null, `expected null label: ${raw}`)
  }

  assert.equal(formatCustomerOrderNo('200123'), '#200123')
  assert.equal(formatCustomerOrderNo(200123), '#200123')
  assert.equal(formatCustomerOrderNo('#200123'), '#200123')
  assert.equal(formatCustomerOrderNo('INV-200125'), '#200125')
  assert.equal(formatCustomerOrderNo('inv-200125'), '#200125')
  assert.equal(formatCustomerOrderNo('CD26DEC1649'), 'CD26DEC1649')
  assert.equal(formatCustomerOrderLabel('200123'), 'Order #200123')
  assert.equal(formatCustomerOrderLabel('INV-200125'), 'Order #200125')
  assert.equal(formatCustomerOrderLabel('CD26DEC1649'), 'Order CD26DEC1649')
  assert.equal(formatCustomerTemplateOrderId('200123'), '200123')
  assert.equal(formatCustomerTemplateOrderId('INV-200125'), '200125')
  assert.equal(formatCustomerTemplateOrderId('#200125'), '200125')
  assert.equal(formatCustomerTemplateOrderId('CD26DEC1649'), 'CD26DEC1649')

  // Aligned with apps/web isInternalPaymentRef: formal SHP-YYYYMMDD-HEX is a public shipping bill code,
  // never formatted as "Order SHP-...", while internal shp_<id> is hidden.
  const formalShippingBill = 'SHP-20261228-A1B2C3D4E5F6'
  assert.equal(isInternalCustomerOrderRef(formalShippingBill), false)
  assert.equal(formatCustomerShippingBillNo(formalShippingBill), formalShippingBill)
  assert.equal(formatCustomerOrderNo(formalShippingBill), null)
  assert.equal(formatCustomerOrderLabel(formalShippingBill), null)
  assert.equal(formatCustomerTemplateOrderId(formalShippingBill), formalShippingBill)
  assert.equal(sanitizeCustomerItemLabel('Custom 18K Gold Ring'), 'Custom 18K Gold Ring')
})

test('receiptMail self_serve_deposit formats INV-200125 and falls back to Custom Design Deposit on internal IDs', () => {
  const valid = receiptMail(
    {
      self_serve_deposit: true,
      recipient,
      currency_code: 'usd',
      items: [
        {
          order_id: 'co_deposit_1',
          order_no: 'INV-200125',
          label: '18K Gold Ring',
          amount_cents: 5000,
          total_paid_cents: 5000,
          grand_total_cents: 50000,
          stage: 0,
        },
      ],
    },
    origin,
  )
  assert.equal(valid.subject, '365D4U deposit received · Order #200125')
  assert.ok(valid.html.includes('Order #200125'))
  assert.ok(valid.text.includes('Order #200125'))
  assert.doesNotMatch(valid.subject + valid.html + valid.text, /INV-200125/)

  for (const internalId of [...INTERNAL_IDS, '', '—']) {
    const mail = receiptMail(
      {
        self_serve_deposit: true,
        recipient,
        currency_code: 'usd',
        items: [
          {
            order_id: 'co_deposit_2',
            order_no: internalId,
            label: internalId || 'Bespoke Necklace',
            amount_cents: 5000,
            total_paid_cents: 5000,
            grand_total_cents: 50000,
            stage: 0,
          },
        ],
      },
      origin,
    )
    assert.equal(mail.subject, '365D4U deposit received · Custom Design Deposit')
    assert.ok(mail.html.includes('Custom Design Deposit'))
    assert.ok(mail.text.includes('Custom Design Deposit'))
    if (internalId && internalId !== '—') {
      assert.equal(mail.subject.includes(internalId), false, internalId)
      assert.equal(preheaderOf(mail.html).includes(internalId), false, internalId)
      assert.equal(mail.html.includes(internalId), false, internalId)
      assert.equal(mail.text.includes(internalId), false, internalId)
    }
    assert.doesNotMatch(mail.subject + mail.html + mail.text, /Order #CO_|Order —|Order #CC_/)
  }
})

test('receiptMail custom_order and flow_order_milestone sanitize internal IDs and keep formal order numbers clean', () => {
  const formalCustom = receiptMail(
    {
      recipient,
      currency_code: 'usd',
      items: [
        {
          order_id: 'co_formal_1',
          order_no: 'CD26DEC1649',
          label: 'Emerald Pendant',
          amount_cents: 25000,
          total_paid_cents: 25000,
          grand_total_cents: 50000,
          stage: 1,
        },
        {
          order_id: 'co_formal_2',
          order_no: '200123',
          label: 'Signet Ring',
          amount_cents: 15000,
          total_paid_cents: 15000,
          grand_total_cents: 30000,
          stage: 2,
        },
      ],
    },
    origin,
  )
  for (const body of [formalCustom.html, formalCustom.text]) {
    assert.ok(body.includes('Order CD26DEC1649'))
    assert.ok(body.includes('Emerald Pendant'))
    assert.ok(body.includes('Order #200123'))
    assert.ok(body.includes('Signet Ring'))
    assert.doesNotMatch(body, /Order #CD26DEC1649|##200123/)
  }

  for (const internalId of INTERNAL_IDS) {
    const customWithLabel = receiptMail(
      {
        recipient,
        currency_code: 'usd',
        items: [
          {
            order_id: 'co_internal_1',
            order_no: internalId,
            label: 'Bespoke Diamond Ring',
            amount_cents: 20000,
            total_paid_cents: 20000,
            grand_total_cents: 80000,
            stage: 1,
          },
        ],
      },
      origin,
    )
    for (const part of [customWithLabel.subject, preheaderOf(customWithLabel.html), customWithLabel.html, customWithLabel.text]) {
      assert.equal(part.includes(internalId), false, `custom_order leaked ${internalId}`)
    }
    assert.ok(customWithLabel.html.includes('Bespoke Diamond Ring'))
    assert.ok(customWithLabel.text.includes('Bespoke Diamond Ring'))
    // Avoid duplicating the fallback label in both title and details.
    assert.equal(customWithLabel.text.split('Bespoke Diamond Ring').length - 1, 1)

    const customFallback = receiptMail(
      {
        recipient,
        currency_code: 'usd',
        items: [
          {
            order_id: 'co_internal_2',
            order_no: internalId,
            label: internalId,
            amount_cents: 20000,
            total_paid_cents: 20000,
            grand_total_cents: 80000,
            stage: 1,
          },
        ],
      },
      origin,
    )
    for (const part of [customFallback.subject, preheaderOf(customFallback.html), customFallback.html, customFallback.text]) {
      assert.equal(part.includes(internalId), false, `custom_order fallback leaked ${internalId}`)
    }
    assert.ok(customFallback.html.includes('Custom Order'))
    assert.ok(customFallback.text.includes('Custom Order'))

    const flowInternal = receiptMail(
      {
        recipient,
        currency_code: 'usd',
        items: [
          {
            item_type: 'flow_order_milestone',
            order_id: 'opi_flow_1',
            order_no: internalId,
            label: 'Casting Milestone',
            amount_cents: 30000,
          },
        ],
      },
      origin,
    )
    for (const part of [flowInternal.subject, preheaderOf(flowInternal.html), flowInternal.html, flowInternal.text]) {
      assert.equal(part.includes(internalId), false, `flow_order_milestone leaked ${internalId}`)
    }
    assert.ok(flowInternal.html.includes('Casting Milestone'))
    assert.ok(flowInternal.text.includes('Casting Milestone'))
  }

  const flowFormal = receiptMail(
    {
      recipient,
      currency_code: 'usd',
      items: [
        {
          item_type: 'flow_order_milestone',
          order_id: 'opi_flow_2',
          order_no: 'CD26DEC1649',
          label: 'Production Milestone',
          amount_cents: 30000,
        },
      ],
    },
    origin,
  )
  assert.ok(flowFormal.html.includes('Order CD26DEC1649'))
  assert.ok(flowFormal.text.includes('Order CD26DEC1649'))
})

test('receiptMail shipping_fee_bill masks internal source_order_no and internal bill_no while preserving formal SHP bill_no', () => {
  const coUuid = 'CO_550e8400-e29b-41d4-a716-446655440000'
  const shpFormal = 'SHP-20261228-A1B2C3D4E5F6'
  const shpInternal = 'shp_550e8400-e29b-41d4-a716-446655440000'

  // Formal SHP bill + internal CO_ source_order_no: keep SHP bill, drop Order #CO_...
  const maskedSource = receiptMail(
    {
      recipient,
      currency_code: 'usd',
      items: [
        {
          item_type: 'shipping_fee_bill',
          order_id: 'shp_1',
          order_no: shpFormal,
          source_order_no: coUuid,
          label: 'DHL Express',
          amount_cents: 3500,
        },
      ],
    },
    origin,
  )
  assert.equal(maskedSource.subject, '365D4U shipping payment received')
  for (const body of [maskedSource.html, maskedSource.text]) {
    assert.ok(body.includes('Shipping fee ' + shpFormal))
    assert.ok(body.includes('DHL Express'))
    assert.equal(body.includes(coUuid), false)
    assert.doesNotMatch(body, /Order #CO_/)
  }

  // Internal bill_no (shp_<uuid>) + formal CD source_order_no: fallback title to Shipping Fee, keep Order CD...
  const maskedBill = receiptMail(
    {
      recipient,
      currency_code: 'usd',
      items: [
        {
          item_type: 'shipping_fee_bill',
          order_id: 'shp_2',
          order_no: shpInternal,
          source_order_no: 'CD26DEC1649',
          label: 'FedEx Priority',
          amount_cents: 4000,
        },
      ],
    },
    origin,
  )
  for (const body of [maskedBill.html, maskedBill.text]) {
    assert.ok(body.includes('Shipping Fee'))
    assert.ok(body.includes('FedEx Priority'))
    assert.ok(body.includes('Order CD26DEC1649'))
    assert.equal(body.includes(shpInternal), false)
    assert.doesNotMatch(body, /Order #CD26DEC1649/)
  }

  // Formal SHP bill + numeric INV-200125 source_order_no
  const numericSource = receiptMail(
    {
      recipient,
      currency_code: 'usd',
      items: [
        {
          item_type: 'shipping_fee_bill',
          order_id: 'shp_3',
          order_no: shpFormal,
          source_order_no: 'INV-200125',
          label: 'DHL Express',
          amount_cents: 3500,
        },
      ],
    },
    origin,
  )
  for (const body of [numericSource.html, numericSource.text]) {
    assert.ok(body.includes('Shipping fee ' + shpFormal))
    assert.ok(body.includes('Order #200125'))
    assert.equal(body.includes('INV-200125'), false)
  }
})

test('retryMessage keeps cart and numeric/formal order refs intact and masks all internal IDs', () => {
  const klarna = 'pp_oceanpayment-klarna_oceanpayment'
  const afterpay = 'pp_oceanpayment-afterpay_oceanpayment'
  const link = origin + '/pay/' + 'a'.repeat(43)

  // Cart checkout
  const cartMail = retryMessage(
    { target_type: 'cart', provider_id: klarna, order_no: 'cart_01JXYZ1234567890ABCDEFGHJK', amount: '120.00', currency: 'USD' },
    origin + '/checkout',
  )
  assert.equal(cartMail.subject, 'Please retry your 365D4U payment')
  assert.ok(preheaderOf(cartMail.html).includes('your checkout'))
  assert.ok(cartMail.html.includes('your checkout'))
  assert.ok(cartMail.text.includes('your checkout'))
  assert.equal((cartMail.subject + cartMail.html + cartMail.text).includes('cart_'), false)

  // Numeric invoice
  const invoiceMail = retryMessage(
    { target_type: 'invoice', provider_id: klarna, order_no: '200123', amount: '450.00', currency: 'USD' },
    link,
  )
  assert.equal(invoiceMail.subject, 'Please retry payment for 365D4U Order #200123')
  assert.ok(preheaderOf(invoiceMail.html).includes('Order #200123'))
  assert.ok(invoiceMail.html.includes('Order #200123'))
  assert.ok(invoiceMail.text.includes('Order #200123'))

  // INV-200125 invoice
  const invPrefixMail = retryMessage(
    { target_type: 'invoice', provider_id: afterpay, order_no: 'INV-200125', amount: '100.00', currency: 'USD' },
    link,
  )
  assert.equal(invPrefixMail.subject, 'Please retry payment for 365D4U Order #200125')
  assert.ok(invPrefixMail.text.includes('Order #200125'))
  assert.equal((invPrefixMail.subject + invPrefixMail.html + invPrefixMail.text).includes('INV-200125'), false)

  // Formal CD order ref
  const formalCdMail = retryMessage(
    { target_type: 'custom_order', provider_id: klarna, order_no: 'CD26DEC1649', amount: '300.00', currency: 'USD' },
    link,
  )
  assert.equal(formalCdMail.subject, 'Please retry payment for 365D4U Order CD26DEC1649')
  assert.ok(formalCdMail.html.includes('Order CD26DEC1649'))
  assert.ok(formalCdMail.text.includes('Order CD26DEC1649'))
  assert.doesNotMatch(formalCdMail.subject + formalCdMail.html + formalCdMail.text, /Order #CD26DEC1649/)

  // Internal IDs + shipping bill ref across payment_card & custom_order: 0 leakage everywhere
  for (const targetType of ['payment_card', 'custom_order'] as const) {
    const expectedRef = targetType === 'custom_order' ? 'your custom order' : 'your order'
    for (const internalId of [...INTERNAL_IDS, 'SHP-20261228-A1B2C3D4E5F6', '', null]) {
      const mail = retryMessage(
        { target_type: targetType, provider_id: afterpay, order_no: internalId, amount: '200.00', currency: 'USD' },
        link,
      )
      assert.equal(mail.subject, 'Please retry your 365D4U payment', `${targetType}:${String(internalId)}`)
      const preheader = preheaderOf(mail.html)
      assert.ok(preheader.includes(expectedRef), `${targetType} preheader`)
      assert.ok(mail.html.includes(expectedRef), `${targetType} html`)
      assert.ok(mail.text.includes(expectedRef), `${targetType} text`)
      if (internalId) {
        for (const part of [mail.subject, preheader, mail.html, mail.text]) {
          assert.equal(part.includes(internalId), false, `${targetType} leaked ${internalId}`)
        }
      }
    }
  }
})

test('customEmailSender and deliverBusinessEmail sanitize ORDER_ID for customer templates without altering internal alerts', async (t) => {
  const dbUrl = 'postgres://' + randomUUID()
  setEnv(t, 'DATABASE_URL', dbUrl)
  setEnv(t, 'CUSTOM_ORDER_EMAIL_ENABLED', 'true')
  setEnv(t, 'CUSTOM_STOREFRONT_URL', origin)
  setEnv(t, 'PAID_SMTP_HOST', 'smtp.invalid')
  setEnv(t, 'PAID_SMTP_USER', 'user')
  setEnv(t, 'PAID_SMTP_PASSWORD', 'pass')
  setEnv(t, 'PAID_SMTP_FROM', 'orders@365d4u.com')

  const pool = database(dbUrl)
  t.after(() => pool.end())

  const customTemplates: Record<string, { subject: string; body_html: string; body_text: string }> = {
    custom_order_milestone: {
      subject: 'Receipt [{{ORDER_ID}}]',
      body_html: '<p>OrderRef={{ORDER_ID}}</p>',
      body_text: 'OrderRef={{ORDER_ID}}',
    },
    installment_payment_failed: {
      subject: 'Retry [{{ORDER_ID}}]',
      body_html: '<p>RetryRef={{ORDER_ID}}</p>',
      body_text: 'RetryRef={{ORDER_ID}}',
    },
    klarna_internal_alert: {
      subject: 'Internal [{{ORDER_ID}}]',
      body_html: '<p>InternalRef={{ORDER_ID}}</p>',
      body_text: 'InternalRef={{ORDER_ID}}',
    },
  }

  t.mock.method(pool, 'query', async (sql: string, args?: any[]) => {
    if (sql.includes('FROM d4u_comms_template')) {
      const key = args?.[1]
      const custom = key ? customTemplates[key] : undefined
      return {
        rows: custom
          ? [{ template_key: key, channel: 'email', enabled: true, is_customized: true, ...custom }]
          : [],
      }
    }
    return { rows: [] }
  })

  // 1) customEmailSender: CO_<uuid> -> ORDER_ID is '', INV-200125 -> ORDER_ID is '200125', CD26DEC1649 -> 'CD26DEC1649'
  const sentCustom: any[] = []
  const sendCustom = customEmailSender(process.env, () => ({
    close() {},
    async sendMail(msg: any) {
      sentCustom.push(msg)
      return { accepted: [recipient] }
    },
  }))!

  const coUuid = 'CO_550e8400-e29b-41d4-a716-446655440000'
  await sendCustom('msg-co', {
    recipient,
    currency_code: 'usd',
    items: [
      {
        order_id: 'co_1',
        order_no: coUuid,
        label: 'Bespoke Ring',
        amount_cents: 10000,
        total_paid_cents: 10000,
        grand_total_cents: 20000,
        stage: 1,
      },
    ],
  })
  assert.equal(sentCustom[0].subject, 'Receipt []')
  assert.equal(sentCustom[0].text, 'OrderRef=')
  assert.equal((sentCustom[0].subject + sentCustom[0].html + sentCustom[0].text).includes(coUuid), false)

  await sendCustom('msg-inv', {
    self_serve_deposit: true,
    recipient,
    currency_code: 'usd',
    items: [
      {
        order_id: 'co_2',
        order_no: 'INV-200125',
        label: 'Gold Band',
        amount_cents: 5000,
        total_paid_cents: 5000,
        grand_total_cents: 20000,
        stage: 0,
      },
    ],
  })
  assert.equal(sentCustom[1].subject, 'Receipt [200125]')
  assert.equal(sentCustom[1].text, 'OrderRef=200125')

  await sendCustom('msg-cd', {
    recipient,
    currency_code: 'usd',
    items: [
      {
        item_type: 'flow_order_milestone',
        order_id: 'opi_1',
        order_no: 'CD26DEC1649',
        label: 'Production',
        amount_cents: 20000,
      },
    ],
  })
  assert.equal(sentCustom[2].subject, 'Receipt [CD26DEC1649]')
  assert.equal(sentCustom[2].text, 'OrderRef=CD26DEC1649')

  // 2) deliverBusinessEmail: customer installment_payment_failed masks CC_<uuid>, keeps 200123;
  //    internal klarna_internal_alert retains raw CC_<uuid> for ops troubleshooting.
  const sentOutbox: any[] = []
  t.mock.method(require('nodemailer'), 'createTransport', () => ({
    close() {},
    async sendMail(msg: any) {
      sentOutbox.push(msg)
      return { accepted: [msg.to], messageId: msg.messageId }
    },
  }))

  const ccUuid = 'CC_02386586-53bb-49a7-908a-e9fedfc99dd5'
  await deliverBusinessEmail(
    { channel: 'customer_installment_failed', environment: 'test', order_no: ccUuid },
    recipient,
    { subject: 'base', html: '<p>base</p>', text: 'base', messageId: 'm1' },
  )
  assert.equal(sentOutbox[0].subject, 'Retry []')
  assert.equal(sentOutbox[0].text, 'RetryRef=')
  assert.equal((sentOutbox[0].subject + sentOutbox[0].html + sentOutbox[0].text).includes(ccUuid), false)

  await deliverBusinessEmail(
    { channel: 'customer_installment_failed', environment: 'test', order_no: '200123' },
    recipient,
    { subject: 'base', html: '<p>base</p>', text: 'base', messageId: 'm2' },
  )
  assert.equal(sentOutbox[1].subject, 'Retry [200123]')
  assert.equal(sentOutbox[1].text, 'RetryRef=200123')

  await deliverBusinessEmail(
    { channel: 'klarna_failed_email', environment: 'test', order_no: ccUuid },
    'ops@365d4u.top',
    { subject: 'base', html: '<p>base</p>', text: 'base', messageId: 'm3' },
  )
  assert.equal(sentOutbox[2].subject, `Internal [${ccUuid}]`)
  assert.equal(sentOutbox[2].text, `InternalRef=${ccUuid}`)
})
