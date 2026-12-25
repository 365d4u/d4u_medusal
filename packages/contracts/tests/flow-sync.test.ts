import test from 'node:test'
import assert from 'node:assert/strict'
import { flowBatch,flowTransfer,flowStateQuery } from '../src/flow-sync'

test('Flow wire contract is bounded and accepts only explicit ownership and complete email snapshots',()=>{
  assert.equal(flowStateQuery.parse({}).media_limit,20)
  assert.equal(flowStateQuery.safeParse({media_limit:'101'}).success,false)
  for (const invalid of [{customers:[{customer_no:'A'}]},{orders:[{order_no:'A'}]},
    {deleted_order_nos:Array(251).fill('A')},{stream_cursors:[{stream_key:'unknown',cursor_ts:new Date().toISOString()}]},
    {shipping_media:[{order_no:'A',source_url:'https://user@invalid.test/file'}]}])
    assert.equal(flowBatch.safeParse(invalid).success,false)
  assert.equal(flowBatch.parse({customers:[{customer_no:' a ',emails:[]}]}).customers[0].customer_no,'A')
  const updated_at='2026-12-25T09:50:00.123456+08:00'
  assert.equal(flowBatch.parse({customers:[{customer_no:'A',emails:[],updated_at}]}).customers[0].updated_at,updated_at)
  assert.equal(flowBatch.safeParse({customers:[{customer_no:'A',emails:[],updated_at:'invalid'}]}).success,false)
  assert.equal(flowTransfer.safeParse({job_id:'job',status:'succeeded'}).success,false)
  assert.equal(flowTransfer.safeParse({job_id:'job',status:'failed'}).success,true)
})
