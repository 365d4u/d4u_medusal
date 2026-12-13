import assert from 'node:assert/strict'
import test from 'node:test'
import { orderActions, orderAmounts, orderEventId, parseOrderId, parseOrderQuery, type OrderSummary } from '../src'

test('order filters are scalar and cannot inject owner, role, fields or SQL', () => {
  assert.deepEqual(parseOrderQuery({ q: ' CO-82 ', currency_code: 'USD', limit: '1', payment_status: 'partial' }),
    { q: 'CO-82', currency_code: 'usd', limit: 1, offset: 0, payment_status: 'partial' })
  for (const input of [{ limit: '0' }, { limit: '101' }, { offset: '-1' }, { q: ['a'] }, { customer_id: 'other' },
    { finance: 'true' }, { fields: '*' }, { order_kind: 'draft' }, { source: 'wordpress' }, { constructor: 'x' }])
    assert.throws(() => parseOrderQuery(input), { code: 'INVALID_ORDER_QUERY', httpStatus: 400 })
})

test('partial fulfillment filters and invalid path identifiers', () => {
  for (const status of ['partially_fulfilled','fulfilled','partially_shipped','partially_delivered'])
    assert.equal(parseOrderQuery({ fulfillment_status: status }).fulfillment_status,status)
  assert.equal(parseOrderId('order_01'),'order_01')
  for (const id of [null,'',' ', 'ord\0bad','\r','ab\t','ord/1','\x7f','a'.repeat(129)])
    assert.throws(()=>parseOrderId(id),{code:'INVALID_ORDER_QUERY',httpStatus:400})
})

test('integer minor units reconcile balances, allocated receipts and refunds', () => {
  assert.equal(orderAmounts(39900, 39900, 0).due_minor, 0)
  assert.equal(orderAmounts(70000, 70000, 0).net_minor + orderAmounts(6000, 10000, 4000).net_minor, 76000)
  assert.equal(orderAmounts(6000, 10000, 0).overpaid_minor, 4000)
  assert.equal(orderAmounts(10000, 10000, 4000).due_minor, 4000)
  assert.throws(() => orderAmounts(1.1, 1, 0))
  assert.throws(() => orderAmounts(1, Number.MAX_SAFE_INTEGER + 1, 0))
  assert.throws(() => orderAmounts(1, 0, 1))
})

test('review, fulfillment and financial capabilities are independent and fail closed', () => {
  const order = { order_kind: 'custom', source: 'crm_inbox', order_status: 'active', payment_status: 'settled',
    fulfillment_status: 'ready_to_ship', refund_status: 'none', risk_status: 'clear', amounts: orderAmounts(225000,225000,0) } as const
  const staff = { customer: false, manage: true, finance: true, pendingReview: false, refundable: 100, addressVerified: true }
  const customer = { ...staff, customer: true, pendingReview: true }
  assert.ok(orderActions(order,staff).allowed_actions.includes('ship'))
  assert.equal(orderActions(order,staff).blocked_actions.refund,'REFUND_LIMIT')
  assert.deepEqual(orderActions(order, customer).allowed_actions, ['review_artifact'])
  assert.equal(orderActions(order, { ...staff, addressVerified: false }).blocked_actions.ship, 'ADDRESS_UNVERIFIED')
  assert.equal(orderActions({ ...order, fulfillment_status: 'production' }, staff).blocked_actions.ship, 'FULFILLMENT_REQUIRED')
  const partial = { ...order, amounts: orderAmounts(225000,120000,0), payment_status: 'partial' } as const
  assert.equal(orderActions(partial, staff).blocked_actions.ship, 'FINAL_PAYMENT_REQUIRED')
  assert.deepEqual(orderActions(partial, customer).allowed_actions, ['pay','review_artifact'])
  for (const fulfillment_status of ['shipped','delivered'] as const)
    for (const actor of [customer,{ ...staff,pendingReview:true }])
      assert.equal(orderActions({...order,fulfillment_status},actor).blocked_actions.review_artifact,'CLOSED')
  const over = { ...order,payment_status:'overpaid',risk_status:'review',amounts:orderAmounts(6000,10000,0) } as const
  for (const approvedAdjustment of ['confirmed_reduction','cancellation'] as const) {
    const record = approvedAdjustment === 'cancellation' ? {...over,order_status:'cancelled' as const} : over
    const eligible = { ...staff,approvedAdjustment }
    assert.ok(orderActions(record,eligible).allowed_actions.includes('refund'))
    for (const actor of [staff,{...customer,approvedAdjustment},{...eligible,finance:false},{...eligible,refundable:0}])
      assert.ok(!orderActions(record,actor).allowed_actions.includes('refund'))
    for (const refund_status of ['pending','review','full'] as const)
      assert.deepEqual(orderActions({...record,refund_status},eligible).allowed_actions,[])
  }
  for (const change of [{ order_status: 'cancelled' }, { amounts: null }, { risk_status: 'review' },
    { refund_status: 'pending' }, { payment_status: 'review' }, { payment_status: 'overpaid' }] as Partial<OrderSummary>[]) {
    for (const actor of [staff, customer]) assert.deepEqual(orderActions({ ...partial, ...change }, actor).allowed_actions, [])
  }
})

test('stable event identities separate repeated settlements and cannot collide on separators', () => {
  const first = { event_type: 'fully_paid', settlement_sequence: 1 } as const
  const id = orderEventId('test', 'order_82', first)
  assert.equal(orderEventId('test', 'order_82', first), id)
  assert.notEqual(orderEventId('test', 'order_82', { ...first, settlement_sequence: 2 }), id)
  assert.notEqual(orderEventId('a:b', 'c', first), orderEventId('a', 'b:c', first))
  assert.notEqual(orderEventId('test', 'order_82', { event_type: 'payment_recorded', allocation_id: '1' }), id)
  assert.throws(() => orderEventId('test', 'order_82', { ...first, settlement_sequence: 0 }))
})
