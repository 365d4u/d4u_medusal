import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderProgressFocusStages, defaultProgressMilestoneLabels, progressMilestoneLabels, shortLinkCode, shortLinkNamespaces, STAFF_PERMISSION_CODES,
  type AdminOrderProgressCreateRequest } from '../src'

test('short link vocabulary, code boundaries and staff grants', () => {
  assert.deepEqual(shortLinkNamespaces, ['p', 'pay', 'g'])
  assert.ok(STAFF_PERMISSION_CODES.includes('short-links'))
  for (const code of ['a-_','A12','9'.repeat(32)]) assert.ok(shortLinkCode.test(code))
  for (const code of ['ab','_abc','-abc','a/b','abc ','9'.repeat(33)]) assert.ok(!shortLinkCode.test(code))
})

test('custom and legacy progress amounts retain cents, including zero', () => {
  const request: AdminOrderProgressCreateRequest = {items:[
    {order_id:'A',amount_cents:30000}, {order_id:'B',next_amount_cents:20000}, {order_no:'C',next_amount_cents:0},
  ]}
  assert.equal(request.items.reduce((n, i) => n + (i.amount_cents ?? i.next_amount_cents), 0), 50000)
})

test('all five galleries map to accepted milestone labels', () => {
  assert.deepEqual(orderProgressFocusStages,['sketch','cad','wax','casting','finished'])
  const labels=orderProgressFocusStages.map(stage=>defaultProgressMilestoneLabels[stage])
  assert.deepEqual(labels,['3D Design Payment','Production Deposit','Progress Payment','Progress Payment','Final Balance'])
  assert.ok(labels.every(label=>progressMilestoneLabels.includes(label)))
})
