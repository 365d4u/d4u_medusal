import test from 'node:test'
import assert from 'node:assert/strict'
import { flowProductType } from '../src/flow-product-type'
import { flowBatch,flowRepairBatch,flowTransfer,flowStateQuery } from '../src/flow-sync'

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

test('typed Flow orders normalize the five codes and reject contradictions without breaking older workers',()=>{
  const base={order_no:'A',customer_no:null,title:'Ring',status:'active',current_stage:null,
    product_total_cents:null,grand_total_cents:null,shipping_total_cents:0,total_paid_cents:0}
  for (const code of ['G0','G1','G2','G3','GX']) {
    const product_type=' '+code.toLowerCase()+' '
    const fulfillment_mode=['G0','G1'].includes(code)?'standard':'bespoke'
    assert.deepEqual(flowProductType(product_type),{product_type:code,fulfillment_mode})
    assert.equal(flowBatch.parse({orders:[{...base,product_type,fulfillment_mode}]}).orders[0].product_type,code)
    assert.equal(flowBatch.safeParse({orders:[{...base,product_type,
      fulfillment_mode:fulfillment_mode==='standard'?'bespoke':'standard'}]}).success,false)
  }
  const legacy={...base,fulfillment_mode:'standard'}
  assert.equal(flowBatch.parse({orders:[legacy]}).orders[0].product_type,undefined)
  for (const product_type of [null,'','  ']) {
    assert.equal(flowProductType(product_type),null)
    assert.equal(flowBatch.parse({orders:[{...legacy,product_type}]}).orders[0].product_type,null)
  }
  for (const product_type of ['G4','G1-other','__proto__']) {
    assert.equal(flowProductType(product_type),'unknown')
    assert.equal(flowBatch.safeParse({orders:[{...legacy,product_type}]}).success,false)
  }
})

test('classification repair has a closed, bounded shape with explicit opt-in for writes',()=>{
  const product={order_no:'A',product_type:'GX'}
  const request={action:'repair-fulfillment-mode',expected_watermark:null,products:[product]}
  assert.equal(flowRepairBatch.parse(request).apply,false)
  assert.equal(flowBatch.safeParse(request).success,false)
  for (const extra of [{orders:[]},{apply:'true'},{expected_watermark:undefined},{products:[]},
    {products:[product,{...product,order_no:' a '}]},{products:[{...product,total_paid_cents:10}]},
    ...[null,'','G9'].map(product_type=>({products:[{...product,product_type}]})),
    {products:Array.from({length:251},(_,i)=>({...product,order_no:String(i)}))}])
    assert.equal(flowRepairBatch.safeParse({...request,...extra}).success,false)
})
