// Build first. All database traffic stays on a private PG17 Unix socket.
// Optionally point OUTBOX_WORKER_ROOT at a separate --omit=dev release.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {execFileSync,spawn}=require('node:child_process')
const {mkdtempSync,rmSync}=require('node:fs')
const {createHmac}=require('node:crypto')
const {EventEmitter,once}=require('node:events')
const {setTimeout:wait}=require('node:timers/promises')
const {Pool}=require('pg')
const {runOnce}=require('graphile-worker')
const {nativeReadFixture}=require('./order-center-fixture.ts')
const {initializeCustomizationSchema}=require('../.medusa/server/src/modules/customization/schema-v1')
const {fundsSchema}=require('../.medusa/server/src/modules/payment-shared/schema')
const {websiteTasks}=require('../.medusa/server/src/worker/registry')
const {runnerPreset}=require('../.medusa/server/src/worker/runtime')
const {CUSTOM_TASK,ORDER_TASK,deliveryRuntime}=require('../.medusa/server/src/modules/customization/outbox-queue')
const {CUSTOM_OUTBOX_REPAIR_CRON_TASK,ORDER_CENTER_RECONCILE_CRON_TASK}=require('../.medusa/server/src/worker/cron')
const {customOutbox,dispatchPendingCustomOutboxEvents,enqueueReceipt,enqueueDepositNotice,paymentEvent,retryOutboxEvent}=require('../.medusa/server/src/modules/customization/outbox')
const {recordOrderEvents,reconcileOrderEvents}=require('../.medusa/server/src/modules/customization/order-events')
const {dispatchOrderEvents,replayOrderEvent}=require('../.medusa/server/src/modules/customization/order-delivery')
const customSweep=c=>dispatchPendingCustomOutboxEvents(c.resolve('customizationRuntime'))
const orderSweep=async c=>{
  const rt=c.resolve('customizationRuntime'),logger=c.resolve('logger')
  try { await reconcileOrderEvents(rt,logger) }
  finally { await dispatchOrderEvents(rt,logger) }
}
const outboxTasks=db=>Object.keys(websiteTasks(db)).filter(k=>k.startsWith('custom_outbox.')||k.startsWith('order_center.'))
const subscriber=require('../.medusa/server/src/subscribers/order-center-events').default
const pg=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8',env:{...process.env,LC_ALL:'C'}})
const release=process.env.OUTBOX_WORKER_ROOT||process.cwd()
const custom='CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE',orders='ORDER_CENTER_EVENTS_DELIVERY_ENGINE'
const worker='graphile_worker',since='2020-01-01T00:00:00Z'

test('transactional custom and order-center outboxes',async t=>{
  process.env={PATH:process.env.PATH,NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',
    CUSTOM_ORDER_NOTIFY_SINCE:since,CUSTOM_ORDER_EMAIL_ENABLED:'true',
    CUSTOM_ORDER_WEBHOOK_URL:'https://custom.invalid',CUSTOM_ORDER_WEBHOOK_SECRET:'private-custom',
    CUSTOM_ORDER_FEISHU_WEBHOOK_URL:'https://open.feishu.cn/open-apis/bot/v2/hook/fixture',
    STAFF_CONSOLE_ORIGIN:'https://staff.invalid',CUSTOM_STOREFRONT_URL:'https://shop.invalid',
    CUSTOM_ORDER_AMQP_QUEUE:'custom.test',CUSTOM_ORDER_AMQP_URL:'amqps://user:private@mq.invalid/test',
    PAID_SMTP_HOST:'mail.invalid',PAID_SMTP_USER:'user',PAID_SMTP_PASSWORD:'private-smtp',PAID_SMTP_FROM:'orders@example.test',
    ORDER_CENTER_EVENTS_START_AT:since,ORDER_CENTER_WEBHOOK_URL:'https://orders.invalid',
    ORDER_CENTER_WEBHOOK_SECRET:'private-orders',ORDER_CENTER_AMQP_QUEUE:'center.test',
    ORDER_CENTER_AMQP_URL:'amqps://user:private@mq.invalid/test'}
  assert.match(pg('initdb','--version'),/ 17\./)
  const root=mkdtempSync('/tmp/outbox-worker-')
  let started,db
  t.after(async()=>{
    try { await db?.end() } finally {
      if (started) pg('pg_ctl','-D',root+'/db','-m','fast','-w','stop')
      rmSync(root,{recursive:true})
    }
  })
  pg('initdb','-D',root+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C')
  pg('pg_ctl','-D',root+'/db','-l',root+'/log','-o',`-F -p 5432 -h '' -k ${root}`,'-w','start')
  started=true
  process.env.DATABASE_URL='postgresql://postgres@localhost/postgres?host='+root
  db=new Pool({connectionString:process.env.DATABASE_URL})
  db.on('error',assert.fail)
  db.on('connect',client=>client.on('error',assert.fail))
  const sql=async(q,args)=>(await db.query(q,args)).rows
  const fixture={exec:q=>db.query(q.replaceAll('CREATE TEMP TABLE','CREATE TABLE'))}
  await initializeCustomizationSchema(fixture)
  for (const q of fundsSchema) await db.query(q)
  await db.query(`CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz,
    updated_at timestamptz DEFAULT now())`)
  await nativeReadFixture(fixture)
  await db.query(`CREATE TABLE customer(id text,email text,deleted_at timestamptz,first_name text,last_name text,phone text);
    CREATE TABLE product_variant(id text,sku text,variant_rank int,product_id text,deleted_at timestamptz);
    INSERT INTO customer(id,email) VALUES ('cus_a','buyer@example.test');
    INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
      product_total_cents,paid_total_cents,threshold_policy_code,threshold_policy_snapshot_json,spec_json,staff_id,status,source)
      VALUES ('co','CO','cus_a','buyer@example.test','Ring','p','v','sku','ring',10000,3000,'policy','{}','{}',
        'staff','active','storefront_self_serve');
    INSERT INTO d4u_custom_payment_tranche(id,custom_order_id,currency_code,amount_cents,provider,provider_payment_id,
      status,paid_at,idempotency_key,metadata_json,payment_method,actor_type,actor_id)
      VALUES ('tr','co','usd',3000,'ocean_card','txn','captured',now(),'tr','{}','card','staff','staff');
    INSERT INTO d4u_shipping_fee_bill(id,bill_no,customer_id,customer_email,source_order_type,source_order_id,
      source_order_no,requested_shipping_method,amount_cents,raw_amount_cents,created_by_staff_id,
      paid_total_cents,status,paid_payment_card_id)
      VALUES ('bill1','SHP-1','cus_a','buyer@example.test','custom_order','co','CO','Express',500,'{}','staff',500,'paid','card')`)
  const rt=deliveryRuntime(db)
  const container={resolve:name=>name==='customizationRuntime'?rt:{warn(){}}}
  const trigger=()=>subscriber({container,event:{name:'order.placed',data:{id:'ordinary'}}})
  const jobs=()=>sql('SELECT key,payload,priority,xmin::text xid FROM graphile_worker._private_jobs ORDER BY key')
  const customRows=()=>sql('SELECT id,delivery_channel,event_type,status,attempts,last_error,xmin::text xid FROM d4u_custom_outbox_event')
  const orderRows=()=>sql(`SELECT d.id,d.event_id,d.target,d.state,d.attempts,d.last_error,
    d.xmin::text xid,e.xmin::text event_xid FROM d4u_order_delivery d JOIN d4u_order_event e USING(event_id)`)
  const run=async()=>{
    await runOnce({pgPool:db,taskList:websiteTasks(db),preset:runnerPreset(),noHandleSignals:true})
    assert.deepEqual(await jobs(),[])
  }
  const sent=[],signed=[],confirmed=[]
  let smtp,customFailure,orderFailure
  t.mock.method(require('nodemailer'),'createTransport',()=>({close(){},async sendMail(m){
    sent.push('smtp')
    if (smtp) throw Error('private-smtp')
    return {accepted:[m.to.address]}
  }}))
  t.mock.method(globalThis,'fetch',async(url,{headers,body})=>{
    if (url===process.env.CUSTOM_ORDER_FEISHU_WEBHOOK_URL) {
      sent.push('feishu')
      return Response.json({code:0})
    }
    const center=url===process.env.ORDER_CENTER_WEBHOOK_URL
    const key=center?process.env.ORDER_CENTER_WEBHOOK_SECRET:process.env.CUSTOM_ORDER_WEBHOOK_SECRET
    const msg=headers['X-Event-Timestamp']+'.'+headers['X-Event-Key']+'.'+body
    signed.push(headers['X-Event-Signature']==='sha256='+createHmac('sha256',key).update(msg).digest('hex'))
    sent.push(center?'order-http':'custom-http')
    if (center && orderFailure==='unknown') throw Error('private-orders')
    return new Response(null,{status:(center?orderFailure:customFailure)?503:204})
  })
  t.mock.method(require('amqplib'),'connect',async()=>Object.assign(new EventEmitter(),{
    async close(){},async createConfirmChannel(){
      let center
      return Object.assign(new EventEmitter(),{
        async assertQueue(){},
        sendToQueue(queue,body,opts){
          center=queue==='center.test'
          sent.push(center?'order-mq':'custom-mq')
          assert.equal(opts.messageId,JSON.parse(body).event_id)
        },
        async waitForConfirms(){
          confirmed.push(center?'order':'custom')
          if (center && orderFailure==='unknown') throw Error('private-broker')
          if (!center && customFailure) throw Error('nacked')
        },
      })
    },
  }))
  const event=paymentEvent('custom_payment_card','card','custom_payment_card.settled','card-settled:card',
    {total_charged_cents:500,currency_code:'usd',shipping_fee_cents:500})
  const receipt={recipient:'buyer@example.test',currency_code:'usd',paid_at:new Date().toISOString(),
    items:[{item_type:'shipping_fee_bill',order_id:'bill1',order_no:'SHP-1',source_order_no:'CO',label:'Express',amount_cents:500}]}
  const insert=async tx=>{
    await customOutbox.append(tx,[event])
    await enqueueReceipt(tx,event,receipt)
  }
  const clear=async()=>{
    await db.query('TRUNCATE d4u_custom_outbox_event,d4u_order_replay,d4u_order_delivery,d4u_order_event')
    sent.length=signed.length=confirmed.length=0
  }

  await t.test('legacy dispatch works without Graphile and missing add_job rolls both writers back',async()=>{
    assert.deepEqual(outboxTasks(db),[])
    await rt.transaction(insert)
    await trigger()
    await customSweep(container)
    await orderSweep(container)
    for (const target of ['smtp','custom-mq','custom-http','order-mq','order-http']) assert.ok(sent.includes(target),target)
    await clear()
    process.env[custom]=worker
    await assert.rejects(rt.transaction(insert),{code:'3F000'})
    assert.deepEqual(await customRows(),[])
    await trigger()
    assert.ok((await orderRows()).length)
    await clear()
    process.env[orders]=worker
    await assert.rejects(rt.transaction(tx=>recordOrderEvents(tx,'ordinary')),{code:'3F000'})
    assert.deepEqual(await orderRows(),[])
    assert.deepEqual(await sql('SELECT * FROM d4u_order_event'),[])
    pg(process.execPath,'.medusa/server/src/worker/migrate.js')
  })

  await t.test('custom transaction publishes only row IDs and skips afterCommit and direct sweep sends',async()=>{
    const observers=[]
    await rt.transaction(async client=>{
      const tx={query:client.query.bind(client),afterCommit:fn=>observers.push(fn)}
      await insert(tx)
      await enqueueDepositNotice(tx,event,'co','tr',receipt.paid_at,event.idempotency_key)
      assert.deepEqual(await jobs(),[])
      assert.deepEqual(await customRows(),[])
    })
    assert.deepEqual(observers,[])
    const ledger=await customRows()
    assert.equal(ledger.length,4)
    const expected=ledger.map(({id,delivery_channel,xid})=>({key:'custom_outbox:'+id,payload:{event_id:id},
      priority:delivery_channel==='customer_email'?10:20,xid})).sort((a,b)=>a.key.localeCompare(b.key))
    assert.deepEqual(await jobs(),expected)
    await rt.transaction(insert)
    await Promise.all([customSweep(container),customSweep(container)])
    assert.deepEqual(await jobs(),expected)
    assert.deepEqual(sent,[])
    const email=ledger.find(r=>r.delivery_channel==='customer_email')
    smtp=customFailure=true
    const send=()=>websiteTasks(db)[CUSTOM_TASK]({event_id:email.id})
    await Promise.all([send(),send(),send()])
    assert.deepEqual(sent,['smtp'])
    await run()
    assert.deepEqual(sent.sort(),['custom-http','custom-mq','feishu','smtp'])
    const rows=await customRows()
    assert.ok(rows.every(r=>r.attempts===1))
    assert.ok(rows.some(r=>r.id===email.id && r.status==='suppressed' && r.last_error==='SMTP_UNCONFIRMED'))
    assert.equal(rows.filter(r=>r.status==='pending').length,2)
    await customSweep(container)
    assert.deepEqual(await jobs(),[])
    await sql("UPDATE d4u_custom_outbox_event SET next_retry_at=now() WHERE status='pending'")
    smtp=customFailure=false
    await Promise.all([customSweep(container),customSweep(container)])
    assert.equal((await jobs()).length,2)
    assert.equal(sent.length,4)
    await run()
    await send()
    assert.equal(sent.length,6)
    assert.ok((await customRows()).every(r=>r.id===email.id?r.status==='suppressed':r.status==='delivered'))
    assert.deepEqual(signed,[true,true])
    assert.deepEqual(confirmed,['custom','custom'])
    await clear()
  })

  await t.test('expired SMTP leases are fenced even with locked jobs, and activation is enforced',async()=>{
    await rt.transaction(async tx=>{
      await enqueueReceipt(tx,event,receipt)
      await enqueueReceipt(tx,{...event,idempotency_key:'captured:early'},{...receipt,paid_at:'2019-01-01T00:00:00Z'})
    })
    const [{id}]=await sql(`UPDATE d4u_custom_outbox_event SET status='processing',attempts=1,
      locked_at=now()-interval '3 minutes',lock_token='old' WHERE event_key=$1 RETURNING id`,[event.idempotency_key])
    await sql("UPDATE graphile_worker._private_jobs SET locked_at=now(),locked_by='fixture' WHERE key=$1",['custom_outbox:'+id])
    await customSweep(container)
    assert.ok((await customRows()).some(r=>r.id===id && r.status==='suppressed' && r.last_error==='SMTP_UNCONFIRMED'))
    await sql('UPDATE graphile_worker._private_jobs SET locked_at=NULL,locked_by=NULL')
    await run()
    assert.ok((await customRows()).some(r=>r.status==='suppressed' && r.last_error==='SUPPRESS_BEFORE_CUTOFF'))
    assert.deepEqual(sent,[])
    await clear()
  })

  await t.test('a locked stale webhook skips recovery until released, then only one signed send wins',async()=>{
    await rt.transaction(tx=>customOutbox.append(tx,[event]))
    const [{id}]=await sql(`UPDATE d4u_custom_outbox_event SET status='processing',attempts=1,
      locked_at=now()-interval '3 minutes',lock_token='old' WHERE delivery_channel='webhook' RETURNING id`)
    const send=()=>websiteTasks(db)[CUSTOM_TASK]({event_id:id})
    const lock=await db.connect()
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM d4u_custom_outbox_event WHERE id=$1 FOR UPDATE',[id])
      await customSweep(container)
      await send()
      assert.deepEqual(sent,[])
      assert.ok((await customRows()).some(r=>r.id===id && r.status==='processing'))
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
    }
    await Promise.all([send(),send(),send()])
    assert.deepEqual(sent,['custom-http'])
    assert.deepEqual(signed,[true])
    await run()
    assert.deepEqual(sent,['custom-http','custom-mq'])
    assert.ok((await customRows()).some(r=>r.id===id && r.status==='delivered' && r.attempts===2))
    await clear()
  })

  await t.test('custom dead letters stay closed until an authorized retry queues just that channel',async()=>{
    await rt.transaction(tx=>customOutbox.append(tx,[event]))
    await sql("UPDATE d4u_custom_outbox_event SET max_attempts=1 WHERE delivery_channel='webhook'")
    customFailure=true
    await run()
    const dead=(await customRows()).find(r=>r.status==='dead_letter')
    assert.equal(dead.last_error,'HTTP_503')
    assert.deepEqual(sent.sort(),['custom-http','custom-mq'])
    await customSweep(container)
    assert.deepEqual(await jobs(),[])
    const result=await retryOutboxEvent(rt,{id:dead.id,actor:{type:'staff',id:'admin',role:'admin',is_superadmin:true}})
    assert.equal(result.status,'pending')
    const [job]=await jobs()
    assert.deepEqual(job.payload,{event_id:dead.id})
    assert.equal(job.xid,(await customRows()).find(r=>r.id===dead.id).xid)
    customFailure=false
    await run()
    assert.equal(sent.at(-1),'custom-http')
    await sql("UPDATE d4u_custom_outbox_event SET next_retry_at=now() WHERE status='pending'")
    await customSweep(container)
    await run()
    assert.ok((await customRows()).every(r=>r.status==='delivered'))
    await clear()
  })

  await t.test('subscriber and repair project events atomically, one job per target and no direct sends',async()=>{
    await trigger()
    const rows=await orderRows()
    assert.ok(rows.length>=4)
    assert.ok(rows.every(r=>r.xid===r.event_xid && r.state==='pending'))
    const expected=rows.map(({id,xid})=>({key:'order_center:'+id,payload:{delivery_id:id},priority:20,xid}))
      .sort((a,b)=>a.key.localeCompare(b.key))
    await trigger()
    assert.deepEqual(await jobs(),expected)
    await sql('DELETE FROM graphile_worker._private_jobs WHERE key=$1',[expected[0].key])
    await sql('DELETE FROM d4u_order_delivery WHERE id=$1',[expected[0].payload.delivery_id])
    await sql('DELETE FROM graphile_worker._private_jobs WHERE key=$1',[expected[1].key])
    await orderSweep(container)
    const repaired=await orderRows()
    assert.ok(repaired.length>rows.length) // also backfilled the invoice
    assert.deepEqual((await jobs()).map(j=>j.payload.delivery_id).sort(),repaired.map(r=>r.id).sort())
    assert.deepEqual(sent,[])
    const first=repaired.find(r=>r.target==='webhook')
    const send=()=>websiteTasks(db)[ORDER_TASK]({delivery_id:first.id})
    await Promise.all([send(),send(),send()])
    assert.deepEqual(sent,['order-http'])
    await run()
    await send()
    assert.equal(sent.length,repaired.length)
    assert.ok((await orderRows()).every(r=>r.state==='sent' && r.attempts===1))
    assert.ok(signed.every(Boolean))
    assert.equal(signed.length,confirmed.length)
    assert.equal(confirmed.length*2,repaired.length)
  })

  await t.test('lost HTTP responses, lost confirms and abandoned leases require manual replay',async()=>{
    await clear()
    await trigger()
    const rows=await orderRows()
    const stale=rows[0]
    await sql("UPDATE d4u_order_delivery SET state='sending',next_at=now(),lease='old',attempts=1 WHERE id=$1",[stale.id])
    orderFailure='unknown'
    await websiteTasks(db)[ORDER_TASK]({delivery_id:stale.id})
    assert.ok((await orderRows()).some(r=>r.id===stale.id && r.state==='held'))
    await orderSweep(container)
    await run()
    const held=await orderRows()
    assert.ok(held.every(r=>r.state==='held' && r.last_error==='DELIVERY_OUTCOME_UNKNOWN'))
    assert.equal(sent.length,held.length-1)
    assert.ok(sent.includes('order-http') && sent.includes('order-mq'))
    await orderSweep(container)
    await trigger()
    assert.deepEqual(await jobs(),[])
    const {event_id,target,id}=held.find(r=>r.target==='webhook')
    const replay={environment:'test',event_id,target,reason:'fixture checked',
      from:new Date(Date.now()-3600000).toISOString(),to:new Date(Date.now()+3600000).toISOString()}
    await replayOrderEvent(rt,'staff',replay)
    const [job]=await jobs()
    assert.deepEqual(job.payload,{delivery_id:id})
    assert.equal(job.xid,(await orderRows()).find(r=>r.id===id).xid)
    orderFailure='503'
    for (let n=1;n<=8;n++) {
      await run()
      const row=(await orderRows()).find(r=>r.id===id)
      assert.equal(row.attempts,n)
      assert.equal(row.state,n===8?'dead_letter':'pending')
      await orderSweep(container)
      assert.deepEqual(await jobs(),[])
      await sql('UPDATE d4u_order_delivery SET next_at=now() WHERE id=$1',[id])
      await orderSweep(container)
      assert.equal((await jobs()).length,n===8?0:1)
    }
    assert.equal(sent.length,held.length-1+8)
    orderFailure=null
    await clear()
  })

  await t.test('activation and changed destinations stay held, rollback resumes only pending rows',async()=>{
    process.env.ORDER_CENTER_EVENTS_START_AT='2099-01-01T00:00:00Z'
    await trigger()
    assert.ok((await orderRows()).every(r=>r.state==='held' && r.last_error==='BEFORE_ACTIVATION'))
    assert.deepEqual(await jobs(),[])
    process.env.ORDER_CENTER_EVENTS_START_AT=since
    await clear()
    await trigger()
    const url=process.env.ORDER_CENTER_WEBHOOK_URL
    process.env.ORDER_CENTER_WEBHOOK_URL='https://changed.invalid'
    await run()
    assert.ok((await orderRows()).filter(r=>r.target==='webhook').every(r=>r.state==='held' && r.last_error==='TARGET_CHANGED'))
    assert.ok(!sent.includes('order-http'))
    process.env.ORDER_CENTER_WEBHOOK_URL=url
    await clear()
    await rt.transaction(insert)
    await trigger()
    const pending=await jobs()
    process.env[custom]='legacy'
    assert.deepEqual(outboxTasks(db).sort(),[ORDER_TASK,ORDER_CENTER_RECONCILE_CRON_TASK].sort())
    await customSweep(container)
    assert.deepEqual(sent.sort(),['custom-http','custom-mq','smtp'])
    process.env[orders]='legacy'
    assert.deepEqual(outboxTasks(db),[])
    await orderSweep(container)
    assert.ok(sent.includes('order-http') && sent.includes('order-mq'))
    assert.deepEqual(await jobs(),pending)
    assert.ok((await orderRows()).every(r=>r.state==='sent'))
    assert.ok((await customRows()).every(r=>r.status==='delivered'))
  })

  await t.test('production entry acknowledges terminal jobs and drains on SIGTERM',async()=>{
    const pending=await jobs()
    assert.ok(pending.some(j=>j.payload.delivery_id) && pending.some(j=>j.payload.event_id))
    const child=spawn(process.execPath,['.medusa/server/src/worker/index.js'],{cwd:release,env:{
      PATH:process.env.PATH,NODE_ENV:'production',BUSINESS_ENVIRONMENT:'test',DATABASE_URL:process.env.DATABASE_URL,
      [custom]:worker,[orders]:worker}})
    const closed=once(child,'close')
    let output=''
    child.stdout.on('data',chunk=>output+=chunk)
    try {
      for (let i=0;i<400 && child.exitCode===null && (await jobs()).length;i++) await wait(50)
      assert.deepEqual(await jobs(),[])
      assert.match(output,/"started"/)
      child.kill('SIGTERM')
      assert.deepEqual(await closed,[0,null])
      assert.match(output,/"draining"[\s\S]*"stopped"/)
      assert.doesNotMatch(output,/private|buyer|smtp|https:|amqps:/)
    } finally { if (child.exitCode===null) child.kill('SIGKILL') }
  })
})
