import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { Pool } from 'pg'
import { websiteTasks } from '../src/worker/registry'
import { CUSTOM_OUTBOX_REPAIR_CRON_TASK, ORDER_CENTER_RECONCILE_CRON_TASK } from '../src/worker/cron'
import { CUSTOM_TASK, ORDER_TASK, queueCustom, queueOrder } from '../src/modules/customization/outbox-queue'

const outboxKeys = (db: Pool) =>
  Object.keys(websiteTasks(db)).filter((k) => k.startsWith('custom_outbox.') || k.startsWith('order_center.'))

test('outbox engines opt in independently and only publish typed delivery IDs',async t=>{
  const previous=process.env
  t.after(()=>{process.env=previous})
  const calls:any[][]=[]
  const tx={query:async (_sql:string,params:any[])=>{
    calls.push(params)
    return {rows:[{id:'1'}]}
  }} as unknown as Pool
  const custom='evt_'+randomUUID(),receipt='delivery_'+randomUUID(),order='odel_'+randomUUID()
  for (const value of [undefined,'','legacy','GRAPHILE_WORKER','graphile_worker ']) {
    process.env=value===undefined?{}:{CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE:value,ORDER_CENTER_EVENTS_DELIVERY_ENGINE:value}
    assert.deepEqual(outboxKeys(tx),[])
    await queueCustom(tx,receipt,'customer_email')
    await queueOrder(tx,order)
  }
  assert.equal(calls.length,0)
  process.env.CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE='graphile_worker'
  assert.deepEqual(outboxKeys(tx).sort(),[CUSTOM_TASK,CUSTOM_OUTBOX_REPAIR_CRON_TASK].sort())
  await queueOrder(tx,order)
  await queueCustom(tx,receipt,'customer_email')
  await queueCustom(tx,custom,'webhook')
  await queueCustom(tx,receipt,'amqp')
  await assert.rejects(queueCustom(tx,'user@example.test','customer_email'),/Invalid/)
  process.env.CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE='legacy'
  process.env.ORDER_CENTER_EVENTS_DELIVERY_ENGINE='graphile_worker'
  assert.deepEqual(outboxKeys(tx).sort(),[ORDER_TASK,ORDER_CENTER_RECONCILE_CRON_TASK].sort())
  await queueCustom(tx,receipt,'customer_email')
  await queueOrder(tx,order)
  await assert.rejects(queueOrder(tx,custom),/Invalid/)
  assert.deepEqual(calls.map(([task,payload,key,,priority])=>[task,JSON.parse(payload),key,priority]),[
    [CUSTOM_TASK,{event_id:receipt},'custom_outbox:'+receipt,10],
    [CUSTOM_TASK,{event_id:custom},'custom_outbox:'+custom,20],
    [CUSTOM_TASK,{event_id:receipt},'custom_outbox:'+receipt,20],
    [ORDER_TASK,{delivery_id:order},'order_center:'+order,20],
  ])
  process.env.CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE='graphile_worker'
  for (const [task,field,id] of [[CUSTOM_TASK,'event_id',custom],[ORDER_TASK,'delivery_id',order]]) {
    const handler=websiteTasks(tx)[task]!
    for (const payload of [null,{}, {[field]:'user@example.test'},{[field]:id,secret:'unexpected'}])
      await assert.rejects(async()=>handler(payload,{} as never),/Invalid .* job/)
  }
  assert.equal(calls.length,4)
})

test('Graphile receives only fixed error messages when the ledger cannot be read',async t=>{
  const previous=process.env
  t.after(()=>{process.env=previous})
  process.env={CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE:'graphile_worker',ORDER_CENTER_EVENTS_DELIVERY_ENGINE:'graphile_worker'}
  const db={query:async()=>{ throw new Error('driver diagnostic with credentials') }} as unknown as Pool
  const tasks=websiteTasks(db)
  await assert.rejects(async()=>tasks[CUSTOM_TASK]!({event_id:'evt_'+randomUUID()},{} as never),
    {message:'Custom outbox delivery failed'})
  await assert.rejects(async()=>tasks[ORDER_TASK]!({delivery_id:'odel_'+randomUUID()},{} as never),
    {message:'Order delivery failed'})
})
