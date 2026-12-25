import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPayInvoice, invoicePaymentState, installmentReturnSession } from '../src/lib/invoice-payment-status'
import { oceanFinality } from '../src/modules/payment-shared/ocean-finality'

const invoice = { amount: 10, payment_version: 1 }
const card = { id: 'card', provider_id: 'pp_oceanpayment_oceanpayment', status: 'pending', data: { invoice_payment_version: 1 } }
const paypal = { ...card, id: 'paypal', provider_id: 'pp_paypal_paypal' }

test('a return belongs only to the current Klarna trade and cannot confirm payment or block a later retry', () => {
  const binding = { session_id: 'klarna', trade_id: 'trade-1', method: 'Klarna' }
  const session = { ...card, id: binding.session_id, provider_id: 'pp_oceanpayment-klarna_oceanpayment',
    data: { ...card.data, mode: 'installment', binding } }
  const returned = { ...invoice, klarna_return_session_id: installmentReturnSession(invoice, [session]) }
  const order = (attempt = session) => ({status:'pending', payment_collections:[{payment_sessions:[attempt]}]})
  assert.equal(returned.klarna_return_session_id, session.id)
  assert.equal(invoicePaymentState(returned, order()).status, 'on_hold')
  assert.equal(invoicePaymentState(invoice, order()).status, 'unpaid')
  assert.equal(invoicePaymentState(returned, order({...session, id:'retry'})).status, 'unpaid')
  assert.equal(invoicePaymentState({...returned, payment_version:2}, order()).status, 'unpaid')
  assert.equal(invoicePaymentState(returned, {...order(),status:'canceled'}).status, 'canceled')
  assert.equal(installmentReturnSession({...invoice, payment_version:2}, [session]), undefined)
  assert.equal(installmentReturnSession(invoice, [{...session, id:'wrong'}]), undefined)
  for (const provider_id of [card.provider_id, paypal.provider_id, 'pp_oceanpayment-afterpay_oceanpayment']) {
    const other = {...session, provider_id}
    assert.equal(installmentReturnSession(invoice, [other]), undefined)
    assert.equal(invoicePaymentState(returned, order(other)).status, 'unpaid')
  }
})

test('Klarna preauthorization holds the invoice until the asynchronous success is posted', () => {
  const binding = { session_id: 'payses_hold', trade_id: 'trade-1', method: 'Klarna', amount: '10.00', currency: 'USD' }
  const session = {
    ...card, id: binding.session_id, provider_id: 'pp_oceanpayment-klarna_oceanpayment',
    data: { ...card.data, mode: 'installment', binding },
  }
  const receipt = {
    response_type: '1', notice_type: 'transaction', methods: binding.method,
    order_number: session.id, payment_id: binding.trade_id, order_amount: binding.amount, order_currency: binding.currency,
    payment_authType: '1', payment_status: '-1',
  }
  const collection = { payment_sessions: [session], captured_amount: 0 }
  const order = { status: 'pending', payment_collections: [collection] }
  assert.equal(invoicePaymentState(invoice, order).status, 'unpaid')
  const state = () => invoicePaymentState(invoice, {
    ...order, invoice_receipts: { ['ocean-receipt:' + session.id]: receipt },
  }).status
  assert.equal(oceanFinality('notification', receipt, binding), 'pending')
  assert.equal(state(), 'on_hold')
  assert.equal(canPayInvoice(state()), false)
  for (const payment_details of ['800001','180000','80000 pending','Declined:80000']) {
    Object.assign(receipt,{payment_details})
    assert.equal(state(),'on_hold')
  }
  for (const payment_details of ['80000','80000:Transaction Approved']) {
    Object.assign(receipt,{payment_details})
    assert.equal(state(),'approved')
    assert.equal(canPayInvoice(state()),false)
  }
  for (const invalid of [{order_currency:'EUR'},{order_amount:'1.00'},{response_type:'0'}, {methods:'Afterpay'},
    {payment_id:'wrong'},{order_number:'wrong'},{notice_type:'refund'},{payment_authType:'0'}]) {
    assert.notEqual(invoicePaymentState(invoice,{...order,invoice_receipts:{
      ['ocean-receipt:'+session.id]:{...receipt,...invalid},
    }}).status,'approved')
  }
  receipt.payment_status='0'
  assert.equal(state(),'failed')
  receipt.payment_status='-1'
  Object.assign(receipt,{payment_details:'Pending'})
  session.status = 'canceled'
  assert.equal(state(), 'failed')
  receipt.payment_status = '1'
  assert.equal(state(), 'on_hold')
  session.status = 'pending'
  assert.equal(oceanFinality('notification', receipt, binding), 'captured')
  assert.equal(oceanFinality('notification', receipt), 'pending')
  assert.equal(state(), 'on_hold')
  collection.captured_amount = invoice.amount
  assert.equal(state(), 'paid')
})

test('A signed decline allows retry and a later attempt replaces the failure', () => {
  const order = {
    status: 'pending',
    payment_collections: [{ payment_sessions: [{ ...card, created_at: '2026-12-09T01:00:00Z' }] }],
    invoice_receipts: { 'ocean-receipt:card': { payment_status: '0' } },
  }
  const failed = invoicePaymentState(invoice, order)
  assert.deepEqual(failed, { status: 'failed' })
  assert.ok(canPayInvoice(failed.status))
  order.payment_collections[0].payment_sessions.push({ ...card, id: 'retry', created_at: '2026-12-09T02:00:00Z' })
  assert.deepEqual(invoicePaymentState(invoice, order), { status: 'unpaid' })
})

test('Pending eCheck cannot be paid again and a confirmed capture wins', () => {
  const collection = { payment_sessions: [paypal], captured_amount: 0 }
  const order = {
    status: 'pending', payment_collections: [collection],
    invoice_receipts: { 'paypal-receipt:paypal': { status: 'pending', reason: 'ECHECK' } },
  }
  const hold = invoicePaymentState(invoice, order)
  assert.deepEqual(hold, { status: 'on_hold', payment_reason: 'echeck' })
  assert.equal(canPayInvoice(hold.status), false)
  collection.captured_amount = 10
  assert.deepEqual(invoicePaymentState(invoice, order), { status: 'paid' })
})

test('A full refund closes the payment link and a partial refund keeps the order paid', () => {
  const collection = { captured_amount: '10.00', refunded_amount: '3.50' }
  const order = { status: 'completed', payment_collections: [collection] }
  assert.deepEqual(invoicePaymentState(invoice, order), { status: 'paid' })
  collection.refunded_amount = '10.00'
  const refunded = invoicePaymentState(invoice, order)
  assert.deepEqual(refunded, { status: 'refunded' })
  assert.equal(canPayInvoice(refunded.status), false)
})

test('verified customer cancellation reopens an unpaid invoice without hiding declines or funds', () => {
  for (const [provider_id, payment_details, expected] of [
    ['pp_oceanpayment-applepay_oceanpayment', '50008:Transaction canceled by customer', 'unpaid'],
    ['pp_oceanpayment-afterpay_oceanpayment', '80101:Customer canceled transaction', 'unpaid'],
    [card.provider_id, '80005:Cancelled', 'unpaid'],
    [card.provider_id, 'Transaction CANCELLED by buyer', 'unpaid'],
    [card.provider_id, '80010:Transaction Do Not Honour', 'failed'],
    [card.provider_id, 'Transaction declined', 'failed'],
  ]) {
    const order = (payment_status: string, captured_amount = 0) => ({
      status: 'pending', payment_collections: [{ captured_amount, payment_sessions: [{ ...card, provider_id, status: 'error' }] }],
      invoice_receipts: { 'ocean-receipt:card': { payment_status, payment_details, payment_authType: '0' } },
    })
    assert.equal(invoicePaymentState(invoice, order('0')).status, expected)
    assert.equal(invoicePaymentState(invoice, order('-1')).status, 'on_hold')
    assert.equal(invoicePaymentState(invoice, order('1')).status, 'on_hold')
    assert.equal(invoicePaymentState(invoice, order('0', 10)).status, 'paid')
  }
})
