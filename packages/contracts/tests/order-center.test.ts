import assert from 'node:assert/strict'
import test from 'node:test'
import { assertOrderCenterEvent, orderActions, orderAmounts, orderEventId, parseOrderId, parseOrderQuery, type OrderSummary } from '../src'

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
  const standard = { ...order, order_kind: 'standard', fulfillment_status: 'unfulfilled' } as const
  const ops = { ...staff, manage:false, finance:false, nativeFulfillment:true, nativeCancel:true, nativeRefund:true, hasRemaining:true, hasAddress:true }
  const allowed = orderActions(standard,ops).allowed_actions
  assert.ok(allowed.includes('fulfill') && allowed.includes('verify_address'))
  assert.ok(!allowed.includes('cancel') && !allowed.includes('refund'))
  assert.ok(!orderActions(standard,{...ops,finance:true}).allowed_actions.includes('refund'))
  assert.ok(!orderActions(standard,{...ops,customer:true}).allowed_actions.includes('fulfill'))
  const unpaid = { ...standard,payment_status:'unpaid',amounts:orderAmounts(225000,0,0) } as const
  assert.ok(orderActions(unpaid,ops).allowed_actions.includes('cancel'))
  assert.ok(!orderActions(unpaid,{...ops,nativeCancel:false}).allowed_actions.includes('cancel'))
  assert.ok(!orderActions(unpaid,ops).allowed_actions.includes('fulfill'))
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

test('OrderCenterEvent verifies scoped identity, cause, integer ledger and the outbound allowlist', () => {
  const base = { environment:'test', order_id:'order_82', order_no:'CO-82', order_kind:'custom', version:'v1',
    occurred_at:'2026-12-14T00:00:00.000Z', amounts:{currency_code:'usd',...orderAmounts(225000,225000,0)},
    crm_contact_id:'c', crm_channel:'inbox', crm_conversation_id:'chat', crm_agent_id:'agent' }
  const event = { ...base, event_type:'order.fully_paid', settlement_sequence:1,
    event_id:orderEventId('test',base.order_id,'order.fully_paid',1) }
  assert.equal(assertOrderCenterEvent(event),event)
  assert.equal(event.event_id,orderEventId('test',base.order_id,{event_type:'fully_paid',settlement_sequence:1}))
  for (const patch of [{ environment:'production' }, { settlement_sequence:2 }, { order_id:'other' }, { email:'private' },
    { occurred_at:'yesterday' }, { crm_contact_id:'' }, { amounts:{ ...base.amounts, currency_code:'US' } },
    { amounts:{ ...base.amounts, net_minor:1 } }, { amounts:{ ...base.amounts, total_minor:Number.MAX_SAFE_INTEGER+1 } }])
    assert.throws(() => assertOrderCenterEvent({...event,...patch}))
  for (const key of [0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1])
    assert.throws(() => orderEventId('test','order_82','order.fully_paid',key))
  const ids = new Set<string>()
  for (const cause of [
    {event_type:'order.payment_recorded',allocation_id:'x',amount_minor:100},
    {event_type:'order.fulfillment_ready',task_id:'x'},
    {event_type:'order.cancelled',cancellation_id:'x'},
    {event_type:'order.refund_settled',refund_id:'x',amount_minor:100,
      amounts:{currency_code:'usd',...orderAmounts(225000,225000,100)}},
  ] as const) {
    const event_id = orderEventId('test',base.order_id,cause.event_type,'x')
    ids.add(assertOrderCenterEvent({...base,...cause,event_id}).event_id)
    assert.throws(() => assertOrderCenterEvent({...base,...cause,event_id,amount_minor:0}))
  }
  assert.equal(ids.size,4)
  for (const field of ['crm_contact_id','crm_channel','crm_conversation_id','crm_agent_id']) {
    for (const value of ['person@example.test','HTTP://local','https://local/pay/x','/payit/x','/pay/x',
      'Bearer abc','access_token:abc','api-key.key','sk_live_x','inv_demo','abc\n','x'.repeat(201)])
      assert.throws(() => assertOrderCenterEvent({...event,[field]:value}),{code:'INVALID_EVENT_PAYLOAD'})
  }
  const ready = {...base,event_type:'order.fulfillment_ready',task_id:'x',
    event_id:orderEventId('test',base.order_id,'order.fulfillment_ready','x'),
    amounts:{currency_code:'usd',...orderAmounts(215000,225000,10000)}}
  assert.throws(() => assertOrderCenterEvent(ready))
  assert.throws(() => assertOrderCenterEvent({...ready,order_kind:'standard',reductions_only:true}))
  assert.ok(assertOrderCenterEvent({...ready,reductions_only:true}))
  assert.throws(() => assertOrderCenterEvent({...event,reductions_only:true}))
})
