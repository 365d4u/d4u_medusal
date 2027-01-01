// Release JS, isolated Unix socket and fixture-only transports.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {execFileSync,spawn}=require('node:child_process')
const {mkdtempSync,rmSync}=require('node:fs')
const {once}=require('node:events')
const {setTimeout:wait}=require('node:timers/promises')
const {runOnce}=require('graphile-worker')
const {nativeReadFixture}=require('./order-center-fixture.ts')
const {initializeCustomizationSchema}=require('../.medusa/server/src/modules/customization/schema-v1')
const {fundsSchema}=require('../.medusa/server/src/modules/payment-shared/schema')
const {freezePaymentContact}=require('../.medusa/server/src/modules/payment-shared/payment-contact')
const {database}=require('../.medusa/server/src/modules/payment-shared/security')
const {plans}=require('../.medusa/server/src/modules/oceanpayment/installments')
const {websiteTasks}=require('../.medusa/server/src/worker/registry')
const {runnerPreset}=require('../.medusa/server/src/worker/runtime')
const {PAID_TASK}=require('../.medusa/server/src/lib/paid-notifications-queue')
const {notifyInvoiceHold}=require('../.medusa/server/src/lib/invoice-hold-email')
const {notifyInstallmentChange}=require('../.medusa/server/src/lib/klarna-notifications')
const {reconcilePaidNotifications}=require('../.medusa/server/src/lib/paid-notifications')
const paidTasks=db=>Object.keys(websiteTasks(db)).filter(k=>k.startsWith('paid_notifications.'))
const scheduled=reconcilePaidNotifications
const subscriber=require('../.medusa/server/src/subscribers/paid-notifications').default
const pg=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8',env:{...process.env,LC_ALL:'C'}})

test('paid notification ledger and worker',async t=>{
  process.env={PATH:process.env.PATH,NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',
    PAID_NOTIFICATIONS_ENABLED:'true',PAID_NOTIFICATIONS_START_AT:'2020-01-01T00:00:00Z',CUSTOMER_PAID_EMAIL_START_AT:'2020-01-01T00:00:00Z',
    PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'sender@example.test',
    PAID_RABBIT_PUBLISH_URL:'https://medusa.365d4u.com/v1/order-paid-test',PAID_RABBIT_USER:'fixture',PAID_RABBIT_PASSWORD:'fixture'}
  assert.match(pg('initdb','--version'),/ 17\./)
  const root=mkdtempSync('/tmp/paid-worker-')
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
  db=database(process.env.DATABASE_URL)
  db.on('error',assert.fail)
  db.on('connect',client=>client.on('error',assert.fail))
  const sql=async(q,args)=>(await db.query(q,args)).rows
  // Share the order-center read fixtures across the pool in this private database.
  const fixture={exec:q=>db.query(q.replaceAll('CREATE TEMP TABLE','CREATE TABLE'))}
  await initializeCustomizationSchema(fixture)
  for(const q of fundsSchema) await db.query(q)
  await nativeReadFixture(fixture)
  await db.query(`ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz DEFAULT now(),
      ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    DELETE FROM payment WHERE id<>'i';
    UPDATE payment SET amount=150,data='{"capture_id":"fixture-capture"}';
    UPDATE d4u_content_record SET payload=payload||jsonb_build_object('token',repeat('a',64)) WHERE key='invoice:17'`)
  const payer='payer@example.test',buyer='buyer@example.test',staff='zsc@365d4u.top'
  const address={address_1:'Private street',city:'Boston',country_code:'us'}
  const contact=(session_id,provider_id)=>freezePaymentContact(db,{session_id,provider_id,collection_id:'invoice',
    target_type:'invoice',target_id:'bill',payment_version:'0',customer_id:'cus_b',owner_email:payer,email:buyer,
    amount:150,currency_code:'usd',shipping_address:address,billing_address:address})
  await contact('ip','pp_paypal_paypal')
  const order={id:'bill',display_id:17,email:payer,customer_id:'cus_b',status:'pending',currency_code:'usd',created_at:new Date(),
    metadata:{is_invoice:true},items:[],total:150,payment_collections:[{id:'invoice',captured_amount:150,payments:await sql('SELECT * FROM payment')}]}
  const container={resolve:name=>name==='query'?{graph:async()=>({data:[structuredClone(order)]})}:{warn(){}}}
  const trigger=(name='order.placed')=>subscriber({container,event:{name,data:{id:name==='order.placed'?'bill':'i'}}})
  const scan=()=>scheduled(container)
  const rows=()=>sql(`SELECT id,payload->>'channel' channel,payload->>'state' state,xmin::text xid
    FROM d4u_content_record WHERE key LIKE 'paid-notification:%' ORDER BY key`)
  const record=async channel=>(await sql("SELECT payload FROM d4u_content_record WHERE payload->>'channel'=$1",[channel]))[0].payload
  const jobs=()=>sql('SELECT key,payload,priority,xmin::text xid FROM graphile_worker._private_jobs')
  const run=async()=>{
    await runOnce({pgPool:db,taskList:websiteTasks(db),preset:runnerPreset(),noHandleSignals:true})
    assert.deepEqual(await jobs(),[])
  }
  const assertQueued=async()=>{
    const ledger=(await rows()).filter(r=>r.state==='pending')
    const pending=await jobs()
    assert.ok(ledger.length)
    assert.equal(pending.length,ledger.length)
    for(const {id,channel,xid} of ledger) assert.deepEqual(pending.find(j=>j.key==='paid_notification:'+id),
      {key:'paid_notification:'+id,payload:{record_id:id},priority:['queue','customer_email'].includes(channel)?10:20,xid})
  }
  const sent=[],requests=[]
  let smtp,relay
  t.mock.method(require('nodemailer'),'createTransport',()=>({use(){},close(){},async sendMail(mail){
    sent.push(mail)
    if(smtp==='unknown') throw Error('ambiguous private error')
    if(smtp==='offline') throw Object.assign(Error('offline'),{code:'ECONNECTION',command:'CONN'})
    return {accepted:[mail.to]}
  }}))
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,process.env.PAID_RABBIT_PUBLISH_URL)
    const body=JSON.parse(init.body)
    requests.push(body)
    if(relay==='offline') return new Response(null,{status:503})
    return Response.json({routed:relay!=='unrouted',message_id:relay==='wrong'?'wrong':body.properties.message_id})
  })
  const reset=async channel=>{
    sent.length=requests.length=0
    smtp=relay=undefined
    await sql("DELETE FROM d4u_content_record WHERE payload->>'channel'=$1",[channel])
    await trigger()
    assert.equal((await jobs()).length,1)
  }
  const due=channel=>sql(`UPDATE d4u_content_record SET updated_at=now()-interval '61 minutes',
    payload=payload||jsonb_build_object('next_at',now()-interval '1 second') WHERE payload->>'channel'=$1`,[channel])

  await t.test('legacy without schema, missing add_job rolls back, disabled subscribers do nothing',async()=>{
    assert.deepEqual(paidTasks(db),[])
    await trigger()
    assert.deepEqual((await rows()).map(r=>r.state),['sent','sent','sent'])
    assert.equal(sent.length,2)
    assert.equal(requests.length,1)
    await sql("DELETE FROM d4u_content_record WHERE key LIKE 'paid-notification:%'")
    sent.length=requests.length=0
    process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE='graphile_worker'
    await assert.rejects(trigger(),{code:'3F000'})
    assert.deepEqual(await rows(),[])
    pg(process.execPath,'.medusa/server/src/worker/migrate.js')
    process.env.PAID_NOTIFICATIONS_ENABLED='false'
    await trigger()
    await scan()
    assert.deepEqual(paidTasks(db),[])
    assert.deepEqual(await rows(),[])
    process.env.PAID_NOTIFICATIONS_ENABLED='true'
  })
  await t.test('ordinary subscriber excludes custom orders and captures before activation',async()=>{
    const metadata=order.metadata
    const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
    try {
      for (const flag of [{d4u_ledger_authority:'customization_module'},{order_kind:'custom_bespoke'},{custom_order_id:'co'}]) {
        order.metadata={...metadata,...flag}
        await trigger()
      }
      order.metadata=metadata
      process.env.PAID_NOTIFICATIONS_START_AT='2100-01-01T00:00:00Z'
      await trigger()
      assert.deepEqual(await rows(),[])
      assert.deepEqual(await jobs(),[])
      assert.deepEqual([sent,requests],[[],[]])
    } finally {
      order.metadata=metadata
      process.env.PAID_NOTIFICATIONS_START_AT=cutoff
    }
  })
  await t.test('rollback after the final add_job leaves neither jobs nor ledger',async sub=>{
    const api=require('../.medusa/server/src/worker/enqueue')
    const add=api.enqueueWebsiteJob
    let n=0
    sub.mock.method(api,'enqueueWebsiteJob',async(...args)=>{
      const id=await add(...args)
      if(++n===3) throw Error('abort group')
      return id
    })
    await assert.rejects(trigger(),/abort group/)
    assert.deepEqual(await rows(),[])
    assert.deepEqual(await jobs(),[])
  })
  await t.test('both subscribers and minute repair, atomic P10/P20, concurrent claims, real PDF',async()=>{
    await Promise.all([trigger(),trigger('payment.captured')])
    await scan()
    assert.deepEqual([sent,requests],[[],[]])
    assert.equal((await rows()).length,3)
    assert.equal(new Set((await rows()).map(r=>r.xid)).size,1)
    await assertQueued()
    const id=(await rows()).find(r=>r.channel==='customer_email').id
    const claim=()=>websiteTasks(db)[PAID_TASK]({record_id:id})
    await Promise.all([claim(),claim()])
    await run()
    await trigger()
    await scan()
    assert.deepEqual(await jobs(),[])
    assert.deepEqual((await rows()).map(r=>r.state),['sent','sent','sent'])
    assert.deepEqual(sent.map(m=>m.to),[buyer,staff])
    const [pdf]=sent[0].attachments
    assert.equal(Buffer.from(pdf.content,'base64').subarray(0,5).toString(),'%PDF-')
    assert.equal(requests.length,1)
    assert.equal((await record('queue')).receipt.message_id,requests[0].properties.message_id)
  })
  await t.test('scan recreates missing records and jobs, changed payer blocks delivery',async()=>{
    sent.length=requests.length=0
    await sql("DELETE FROM d4u_content_record WHERE payload->>'channel'='customer_email'")
    await scan()
    await assertQueued()
    const [{key}]=await jobs()
    await sql('SELECT graphile_worker.remove_job($1)',[key])
    await Promise.all([scan(),scan()])
    assert.equal((await jobs()).length,1)
    assert.deepEqual([sent,requests],[[],[]])
    await sql(`UPDATE "order" SET email='changed@example.test' WHERE id='bill'`)
    await run()
    assert.equal((await record('customer_email')).state,'suppressed')
    assert.deepEqual(sent,[])
    await sql('UPDATE "order" SET email=$1 WHERE id=\'bill\'',[payer])
  })
  await t.test('uncertain and expired SMTP enter review even if a job still exists',async()=>{
    for (const expired of [false,true]) {
      await reset('customer_email')
      const [{payload:{record_id:id}}]=await jobs()
      if (expired) {
        await sql(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object(
          'state','sending','attempts',1,'lease','abandoned','next_at',now()+interval '2 minutes') WHERE id=$1`,[id])
        await scan()
        assert.equal((await record('customer_email')).state,'sending')
        await due('customer_email')
        await scan()
        assert.equal((await record('customer_email')).state,'uncertain')
      } else smtp='unknown'
      await run()
      await scan()
      await trigger()
      assert.equal((await record('customer_email')).state,'uncertain')
      assert.deepEqual(await sql("SELECT state,reason FROM d4u_notification_review WHERE job='paid-delivery' AND source_id=$1",[id]),
        [{state:'quarantined',reason:expired?'LEASE_EXPIRED':'SMTP_UNCONFIRMED'}])
      assert.deepEqual(await jobs(),[])
      assert.equal(sent.length,expired?0:1)
    }
  })
  await t.test('lost sent write-back is fenced by the lease and the worker hides diagnostics',async sub=>{
    await reset('customer_email')
    const [{payload}]=await jobs()
    const query=db.query.bind(db)
    const stub=sub.mock.method(db,'query',(q,...args)=>{
      if(typeof q==='string' && q.includes("payload-'lease'")) throw Error('private diagnostic')
      return query(q,...args)
    })
    await assert.rejects(websiteTasks(db)[PAID_TASK](payload),/^Error: Paid notification delivery failed$/)
    stub.mock.restore()
    assert.equal((await record('customer_email')).state,'sending')
    await run()
    await due('customer_email')
    await scan()
    assert.equal((await record('customer_email')).state,'uncertain')
    assert.equal(sent.length,1)
    assert.deepEqual(await jobs(),[])
  })
  await t.test('connection retries keep the worker key, match ledger times and stop at five attempts',async()=>{
    await reset('customer_email')
    smtp='offline'
    const [{id}]=(await rows()).filter(r=>r.channel==='customer_email')
    for (const [index,seconds] of [15,60,300,900,null].entries()) {
      const start=Date.now()
      await runOnce({pgPool:db,taskList:websiteTasks(db),preset:runnerPreset(),noHandleSignals:true})
      const pending=await record('customer_email')
      assert.equal(pending.attempts,index+1)
      await scan()
      if (seconds===null) {
        assert.equal(pending.state,'failed')
        assert.deepEqual(await jobs(),[])
        break
      }
      assert.equal(pending.state,'retry')
      const next=Date.parse(pending.next_at)
      assert.ok(next>=start+seconds*1000 && next<=Date.now()+seconds*1000)
      const scheduled=await sql('SELECT key,priority,run_at FROM graphile_worker.jobs')
      assert.deepEqual(scheduled,[{key:'paid_notification:'+id,priority:10,run_at:new Date(next)}])
      await due('customer_email')
      if (index===0) {
        await sql('SELECT graphile_worker.remove_job($1)',[scheduled[0].key])
        await scan()
        assert.equal((await jobs()).length,1)
      } else await sql('UPDATE graphile_worker._private_jobs SET run_at=now() WHERE key=$1',[scheduled[0].key])
    }
    assert.equal(sent.length,5)
  })
  await t.test('relay requires routed and matching message_id, recovers, stops at six',async()=>{
    for (const recover of [true,false]) {
      await reset('queue')
      const outcomes=recover?['offline','unrouted','wrong','ok']:Array(6).fill('offline')
      for (const [index,outcome] of outcomes.entries()) {
        relay=outcome
        if (index) {
          await due('queue')
          await scan()
          assert.equal((await jobs())[0].priority,10)
        }
        await run()
        const p=await record('queue')
        assert.equal(p.attempts,index+1)
        assert.equal(p.state,outcome==='ok'?'sent':index===5?'failed':'retry')
        await scan()
        assert.deepEqual(await jobs(),[])
      }
      assert.equal(requests.length,outcomes.length)
      assert.equal(new Set(requests.map(m=>m.properties.message_id)).size,1)
    }
  })
  await t.test('legacy takes over outstanding jobs, returning worker skips terminal rows',async()=>{
    await reset('customer_email')
    process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE='legacy'
    assert.deepEqual(paidTasks(db),[])
    await scan()
    assert.equal((await jobs()).length,1)
    assert.deepEqual(sent.map(m=>m.to),[buyer])
    process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE='graphile_worker'
    await run()
    assert.equal(sent.length,1)
  })
  await t.test('hold and each installment outcome use the real trigger, validation and P20',async()=>{
    sent.length=requests.length=0
    await db.query(`DELETE FROM payment; DELETE FROM capture;
      UPDATE payment_collection SET captured_amount=0,authorized_amount=0,status='not_paid' WHERE id='invoice';
      UPDATE payment_session SET data='{"invoice_number":17}' WHERE id='ip';
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('hold','paypal-receipt:ip','{"status":"pending"}');
      UPDATE d4u_content_record SET payload='{"start_at":"2020-01-01T00:00:00Z"}' WHERE key='installment-customer-mail-start:test'`)
    await notifyInvoiceHold(db,'ip')
    await assertQueued()
    assert.deepEqual(sent,[])
    await run()
    assert.equal(sent[0].subject,'Order On Hold#17')
    for (const {id,method} of plans) {
      const session='test_'+method,trade='trade_'+method
      const binding={session_id:session,method,trade_id:trade,amount:'150.00',currency:'USD'}
      await sql(`INSERT INTO payment_session(id,payment_collection_id,provider_id,data) VALUES ($1,'invoice',$2,$3)`,
        [session,id,{invoice_number:17,mode:'installment',binding}])
      await contact(session,id)
      const approval={session_id:session,payment_id:trade,order_number:session,environment:'test',amount:'150.00',currency:'USD'}
      const receipt={methods:method,payment_id:trade,order_number:session,response_type:'1',notice_type:'transaction',
        payment_status:'-1',payment_details:'80000:Approved',payment_authType:'1',order_amount:'150.00',order_currency:'USD'}
      await sql(`INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3),($4,$5,$6)`,
        [session,method.toLowerCase()+'-approval:'+session,approval,trade,'ocean-receipt:'+session,receipt])
      for (const failed of [false,true]) {
        if (failed) await sql(`UPDATE d4u_content_record SET payload=payload||'{"payment_status":"0"}' WHERE id=$1`,[trade])
        sent.length=0
        await notifyInstallmentChange(db,session)
        await notifyInstallmentChange(db,session)
        assert.deepEqual([sent,requests],[[],[]])
        await assertQueued()
        assert.equal((await jobs()).length,failed?2:1)
        await run()
        assert.deepEqual(sent.map(m=>m.to).sort(),failed?[buyer,staff]:[staff])
        if (failed) assert.match(sent.find(m=>m.to===buyer).html,/payit\/17\/wc_order_/)
      }
    }
  })
  await t.test('self-serve scan and verification retain one relay and staff mail per tranche',async()=>{
    sent.length=requests.length=0
    await db.query(`UPDATE "order" SET metadata='{"custom_order_id":"co"}' WHERE id='ordinary';
      INSERT INTO d4u_custom_order(id,order_no,customer_id,customer_email,title,product_id,variant_id,sku,product_classification,
        product_total_cents,paid_total_cents,threshold_policy_code,threshold_policy_snapshot_json,
        spec_json,staff_id,medusa_order_id,status,source,promoted_at)
        VALUES ('co','CO','cus_a','buyer@example.test','Ring','p','v','sku','ring',10000,3000,'policy','{}','{}',
          'staff','ordinary','active','storefront_self_serve',now());
      INSERT INTO d4u_custom_payment_tranche(id,custom_order_id,currency_code,amount_cents,provider,provider_payment_id,
        status,paid_at,idempotency_key,metadata_json,payment_method,actor_type,actor_id)
        VALUES ('tr','co','usd',3000,'ocean_card','txn','captured',now(),'tr',
          '{"payment_intent_id":"intent","storefront_payment_sequence":1,"receipt":{"progress":{"is_fully_paid":false}}}',
          'card','staff','staff');
      INSERT INTO d4u_custom_payment_intent(id,intent_no,target_type,custom_order_id,customer_id,customer_email,currency_code,
        amount_cents,raw_amount_cents,payment_provider,payment_mode,payment_method,selected_order_ids_json,amount_overrides_json,
        order_versions_json,return_path,request_fingerprint,idempotency_key,payment_config_version,expires_at,provider_payment_id,
        status,settled_at,captured_at,settlement_receipt_json)
        VALUES ('intent','attempt','custom_order','co','cus_a','buyer@example.test','usd',3000,'{}','ocean_card','full','card',
          '[]','{}','{}','/','fp','key',1,now(),'txn','settled',now(),now(),'{"tranche_id":"tr"}');
      INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
        session_id,amount_minor,currency_code,allocation_status)
        VALUES ('test','ocean','txn','custom_order','co','attempt',3000,'usd','allocated')`)
    await scan()
    await scan()
    assert.deepEqual([sent,requests],[[],[]])
    await assertQueued()
    assert.deepEqual((await jobs()).map(j=>j.priority).sort(),[10,20])
    assert.equal(new Set((await jobs()).map(j=>j.xid)).size,1)
    await run()
    assert.deepEqual(sent.map(m=>m.to),[staff])
    assert.deepEqual(requests.map(r=>JSON.parse(r.payload).payment_tranche_id),['tr'])
  })
  await t.test('production entry consumes a terminal job without credentials and drains on SIGTERM',async()=>{
    const [{id}]=await rows()
    assert.ok((await rows()).every(r=>r.state==='sent'||r.state==='failed'))
    await sql('SELECT graphile_worker.add_job($1,$2)',[PAID_TASK,{record_id:id}])
    const child=spawn(process.execPath,['.medusa/server/src/worker/index.js'],{env:{
      PATH:process.env.PATH,NODE_ENV:'production',
      TRACKING_DELIVERY_ENGINE:'graphile_worker',CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE:'graphile_worker',DATABASE_URL:process.env.DATABASE_URL,
      BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:process.env.STOREFRONT_URL,PAID_NOTIFICATIONS_ENABLED:'true',
      PAID_NOTIFICATIONS_START_AT:process.env.PAID_NOTIFICATIONS_START_AT,PAID_NOTIFICATIONS_DELIVERY_ENGINE:'graphile_worker'}})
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
    } finally { if (child.exitCode===null) child.kill('SIGKILL') }
  })
})
