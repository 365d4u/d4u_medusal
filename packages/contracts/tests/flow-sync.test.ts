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

test('conflict snapshots require one complete, consistent ownership set per key and a watermark',()=>{
  const email='case@example.test',snapshot_at=new Date().toISOString()
  const parse=(owners:unknown[],conflict_emails?:string[])=>flowBatch.safeParse({
    expected_watermark:null,conflict_snapshot:{snapshot_at,owners,conflict_emails},
  }).success
  const single={email,customer_nos:['CUS1']}
  const multiple={email,customer_nos:['CUS1','CUS2']}
  assert.ok(parse([single],[]))
  assert.ok(parse([{email,customer_nos:[]}],[]))
  assert.ok(parse([multiple],[email]))
  assert.ok(!parse([single]))
  assert.ok(!parse([single],[email]))
  assert.ok(!parse([multiple],[]))
  assert.ok(!parse([{email}],[]))
  assert.ok(!parse([single,{...single,email:email.toUpperCase()}],[]))
  assert.ok(!parse([{email,customer_nos:['cus1','CUS1']}],[email]))
  const conflict_snapshot={snapshot_at,owners:[single],conflict_emails:[]}
  assert.ok(!flowBatch.safeParse({conflict_snapshot}).success)
  assert.ok(!flowBatch.safeParse({conflict_snapshot,expected_watermark:new Date(Date.parse(snapshot_at)+1).toISOString()}).success)
})
