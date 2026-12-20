import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPayInvoice, invoicePaymentState } from '../src/lib/invoice-payment-status'

const invoice = { amount: 10, payment_version: 1 }
const card = { id: 'card', provider_id: 'pp_oceanpayment_oceanpayment', status: 'pending', data: { invoice_payment_version: 1 } }
const paypal = { ...card, id: 'paypal', provider_id: 'pp_paypal_paypal' }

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
