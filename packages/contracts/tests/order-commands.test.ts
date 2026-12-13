import assert from 'node:assert/strict'
import test from 'node:test'
import { parseOrderCommand, approvedDifference, orderActions, orderAmounts } from '../src'

test('commands require an opaque version, distinct item IDs and an exact allowlist',()=>{
  const input={version:'a'.repeat(64),idempotency_key:'abc',action:'fulfill',package_id:'A',location_id:'L',items:[{id:'i',quantity:1}]}
  assert.deepEqual(parseOrderCommand(input),input)
  for(const edit of [{version:1},{idempotency_key:''},{verified:true},{actor_id:'other'},{finance:true},
    {items:[...input.items,...input.items]},{items:[{id:'i',quantity:-1}]},{action:'__proto__'}])
    assert.throws(()=>parseOrderCommand({...input,...edit}),{httpStatus:400})
  assert.throws(()=>parseOrderCommand({action:'verify_address',version:input.version,idempotency_key:'a',addressVerified:true}))
})
test('approved differences are bounded by history, net receipts and reservations',()=>{
  assert.equal(approvedDifference(70000,100000,0,100000),30000)
  assert.equal(approvedDifference(70000,90000,5000,100000),15000)
  assert.equal(approvedDifference(70000,100001,0,100000),0)
  assert.equal(approvedDifference(70000,70000,0,100000),0)
})
test('pending reductions permit another proposal only against an approved and unfrozen surplus',()=>{
  const order={order_kind:'custom',source:'crm_inbox',order_status:'active',payment_status:'overpaid',refund_status:'none',
    fulfillment_status:'production',risk_status:'review',amounts:orderAmounts(60000,100000,0)} as const
  const actor={customer:false,finance:true,pendingReview:false,manage:true,addressVerified:true,refundable:100000,
    approvedAdjustment:'confirmed_reduction' as const}
  assert.ok(orderActions(order,actor).allowed_actions.includes('propose_quote'))
  for(const override of [{busy:true},{customer:true},{manage:false},{approvedAdjustment:undefined}])
    assert.ok(!orderActions(order,{...actor,...override}).allowed_actions.includes('propose_quote'))
})
test('ordinary cancellation uses the stage retention and the final stage requires finance',()=>{
  const order={order_kind:'custom',source:'crm_inbox',order_status:'active',payment_status:'settled',refund_status:'none',
    fulfillment_status:'production',risk_status:'clear',amounts:orderAmounts(100000,100000,0)} as const
  const actor={customer:false,finance:false,pendingReview:false,manage:true,addressVerified:false,refundable:100000}
  assert.ok(orderActions(order,actor).allowed_actions.includes('cancel'))
  assert.ok(!orderActions({...order,fulfillment_status:'ready_to_ship'},actor).allowed_actions.includes('cancel'))
  assert.ok(!orderActions(order,{...actor,customer:true}).allowed_actions.includes('cancel'))
})
test('partial shipments require cleared balance, verified address and employee authority',()=>{
  const order={order_kind:'standard',source:'storefront',order_status:'active',payment_status:'settled',
    refund_status:'none',fulfillment_status:'partially_shipped',risk_status:'clear',amounts:orderAmounts(39900,39900,0)} as const
  const actor={customer:false,finance:true,pendingReview:false,nativeAdmin:true,addressVerified:true,refundable:0,hasRemaining:true}
  assert.ok(orderActions(order,actor).allowed_actions.includes('fulfill'))
  for(const override of [{addressVerified:false},{nativeAdmin:false},{customer:true},{busy:true}])
    assert.ok(!orderActions(order,{...actor,...override}).allowed_actions.includes('fulfill'))
})
