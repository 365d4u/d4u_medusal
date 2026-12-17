import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MAX_ORDER_CENTS, orderEventId, parseOrderCommand } from '../src/shared/contracts'

test('the order center contract accepts staff actions for custom and native orders', () => {
  assert.equal(MAX_ORDER_CENTS, 100_000_000)
  const funds = { amount_minor: 5000, currency_code: 'usd', reason: 'Adjustment' }
  const shipment = { action: 'ship', carrier: 'DHL', tracking_number: 'DHL123456' }
  for (const action of [
    { action: 'verify_address' },
    { action: 'set_address', address: {
      first_name: 'Alice', last_name: 'Smith', address_1: '123 Main St', city: 'New York',
      province: 'NY', country_code: 'us', postal_code: '10001', phone: '+12125551234',
    } },
    { action: 'propose_quote', product_minor: 120050, shipping_minor: 0, reason: 'New design' },
    { action: 'confirm_quote', revision: 2, evidence: 'Customer confirmed Rev.2' },
    { action: 'void_quote', revision: 2, reason: 'Superseded by new design' },
    { action: 'record_payment', ...funds, reference: 'WIRE-001' },
    { action: 'refund', ...funds, allocation_id: 'tranche_02', offline_reference: 'OFFLINE-REF-88' },
    { action: 'refund', ...funds, allocation_id: 'pay_01' },
    { action: 'review_artifact', artifact_id: 'art_01', decision: 'approved', evidence: 'Approved by email' },
    { action: 'cancel', reason: 'Customer requested cancellation' },
    { action: 'fulfill', package_id: 'pkg_01', location_id: 'sloc_01', items: [{ id: 'ordli_1', quantity: 2 }] },
    shipment,
    { ...shipment, fulfillment_id: 'ful_01' },
    { action: 'complete' },
    { action: 'complete', fulfillment_id: 'ful_01' },
  ]) {
    const command = { ...action, version: 'a'.repeat(64), idempotency_key: randomUUID() }
    assert.deepEqual(parseOrderCommand(command), command)
  }
})

test('payment replay identifiers preserve long composite keys', () => {
  const order = 'order_' + 'o'.repeat(50)
  const allocation = 'p'.repeat(220)
  const id = orderEventId('test', order, 'order.payment_recorded', allocation)
  assert.equal(id.length, 308)
  assert.equal(id, orderEventId('test', order, { event_type: 'payment_recorded', allocation_id: allocation }))
})
