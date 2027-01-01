// Release JS, private PG17 socket and a fake transport. Never inherit credentials.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync,spawn} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {once} = require('node:events')
const {setTimeout:wait} = require('node:timers/promises')
const {runOnce} = require('graphile-worker')
const {websiteTasks} = require('../.medusa/server/src/worker/registry')
const {runnerPreset} = require('../.medusa/server/src/worker/runtime')
const {database} = require('../.medusa/server/src/modules/payment-shared/security')
const authority = require('../.medusa/server/src/modules/customization/order-authority')
const {enqueueInvoiceEmail,drainInvoiceEmails,reconcileInvoiceEmailsWorker} = require('../.medusa/server/src/lib/invoice-email')
const invoiceTasks = db => Object.keys(websiteTasks(db)).filter(k => k.startsWith('invoice.'))
const pg = (cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
const origin='https://testmedusa.365d4u.com'
const email='buyer@example.test'
const record={display_id:200001,order_id:'o',invoice_email_enabled:true,invoice_email_recipient:email}
const view={...record,email,amount:10,items:[],payment_url:origin+'/payit/200001/wc_order_Aa123456789Zz'}
const task='invoice.send_email'

test('invoice outbox and P20 worker',async t=>{
  assert.match(pg('initdb','--version'),/ 17\./)
  const root=mkdtempSync('/tmp/invoice-worker-')
  let started,db
  t.after(async()=>{
    await db?.end()
    if(started) pg('pg_ctl','-D',root+'/db','-m','fast','-w','stop')
    rmSync(root,{recursive:true})
  })
  pg('initdb','-D',root+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C')
  pg('pg_ctl','-D',root+'/db','-l',root+'/log','-o',`-F -p 5432 -h '' -k ${root}`,'-w','start')
  started=true
  process.env={PATH:process.env.PATH,NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:origin,
    DATABASE_URL:'postgresql://postgres@localhost/postgres?host='+root,INVOICE_EMAIL_ENABLED:'true',
    PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'sender@example.test'}
  db=database(process.env.DATABASE_URL)
  const sql=async(q,args)=>(await db.query(q,args)).rows
  const rows=()=>sql("SELECT id,payload->>'state' state FROM d4u_content_record WHERE key LIKE 'invoice-mail:%' ORDER BY payload->>'channel' DESC")
  const jobs=()=>sql('SELECT * FROM graphile_worker.jobs ORDER BY id')
  const enqueue=key=>enqueueInvoiceEmail(record,view,key)
  const scan=()=>reconcileInvoiceEmailsWorker(db,console)
  db.on('error',assert.fail)
  db.on('connect',client=>client.on('error',assert.fail))
  const run=async()=>{
    // runOnce can claim just one member of a named queue per pass.
    for(let i=0;i<10 && (await jobs()).length;i++)
      await runOnce({pgPool:db,preset:runnerPreset(),taskList:websiteTasks(db),noHandleSignals:true})
    assert.deepEqual(await jobs(),[])
  }
  await db.query(`CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX live ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE TABLE "order"(id text,email text,deleted_at timestamptz);
    CREATE TABLE d4u_notification_cursor(business_env text,job text,last_at timestamptz,last_id text,updated_at timestamptz,PRIMARY KEY(business_env,job));
    CREATE TABLE d4u_notification_review(business_env text,job text,source_id text,revision text,state text,next_at timestamptz)`)
  await sql('INSERT INTO "order" VALUES ($1,$2,NULL)',['o',email])
  await sql("INSERT INTO d4u_content_record VALUES ('i','invoice:200001',$1,now(),now(),NULL)",[record])
  t.mock.method(authority,'authoritativeOrder',async()=>({order_status:'active',order_kind:'invoice',
    display_id:'200001',payment_status:'unpaid',priced:true,reasons:[]}))
  const calls=[]
  let mode
  t.mock.method(require('nodemailer'),'createTransport',()=>({use(){},close(){},async sendMail({to}){
    calls.push(to)
    if(mode==='unknown') throw Error('ambiguous')
    if(mode==='connect') throw Object.assign(Error('offline'),{code:'ECONNECTION',command:'CONN'})
    return {accepted:[to]}
  }}))
  await t.test('legacy needs no schema, missing add_job rolls back new and resend',async()=>{
    assert.deepEqual(invoiceTasks(db),[])
    await enqueue()
    assert.equal((await rows()).length,2)
    await sql("DELETE FROM d4u_content_record WHERE key LIKE 'invoice-mail:%'")
    process.env.INVOICE_EMAIL_DELIVERY_ENGINE='graphile_worker'
    for(const key of [undefined,'resend']) await assert.rejects(enqueue(key),{code:'42P01'})
    assert.deepEqual(await rows(),[])
    pg(process.execPath,'.medusa/server/src/worker/migrate.js')
  })
  await t.test('failure after the second add_job rolls back both channels and jobs',async sub=>{
    const api=require('../.medusa/server/src/worker/enqueue')
    const add=api.enqueueWebsiteJob
    let queued=0
    sub.mock.method(api,'enqueueWebsiteJob',async(...args)=>{
      const result=await add(...args)
      if(++queued%2===0) throw Error('abort pair')
      return result
    })
    for(const key of [undefined,'resend']){
      await assert.rejects(enqueue(key),/abort pair/)
      assert.deepEqual(await rows(),[])
      assert.deepEqual(await jobs(),[])
    }
  })
  await t.test('atomic ID-only jobs, duplicate producers, main process never sends',async()=>{
    for(const key of [undefined,'resend']) await Promise.all([enqueue(key),enqueue(key)])
    await scan()
    await drainInvoiceEmails()
    assert.deepEqual(calls,[])
    const ledger=await rows()
    assert.equal(ledger.length,4)
    const pending=await sql('SELECT payload,key,priority FROM graphile_worker._private_jobs')
    assert.equal(pending.length,4)
    for(const {id} of ledger) assert.deepEqual(pending.find(j=>j.key==='invoice_email:'+id),
      {key:'invoice_email:'+id,payload:{record_id:id},priority:20})
    assert.ok((await jobs()).every(j=>j.task_identifier===task && j.queue_name==='invoice_email'))
    await run()
    assert.deepEqual(calls,[email,'zsc@365d4u.top',email,'zsc@365d4u.top'])
    assert.deepEqual(await jobs(),[])
  })
  const reset=async()=>{
    calls.length=0
    await sql("DELETE FROM d4u_content_record WHERE key LIKE 'invoice-mail:%'")
    await enqueue()
  }
  await t.test('duplicate claims and lost SMTP acknowledgement never resend',async()=>{
    await reset()
    mode='unknown'
    const [{id}]=await rows()
    await Promise.all([1,2].map(()=>websiteTasks(db)[task]({record_id:id})))
    await run()
    await scan()
    assert.deepEqual(await jobs(),[])
    assert.deepEqual((await rows()).map(r=>r.state),['uncertain','suppressed'])
    assert.deepEqual(calls,[email])
  })
  await t.test('expired sending lease is reviewed without another SMTP attempt',async()=>{
    await reset()
    await sql(`UPDATE d4u_content_record SET payload=payload||jsonb_build_object(
      'state','sending','attempts',1,'next_at',now()-interval '1 minute') WHERE payload->>'channel'='customer'`)
    await run()
    await scan()
    assert.deepEqual(await jobs(),[])
    assert.deepEqual((await rows()).map(r=>r.state),['uncertain','suppressed'])
    assert.deepEqual(calls,[])
  })
  await t.test('short backoff, orphan repair, customer before copy',async()=>{
    await reset()
    mode='connect'
    const start=Date.now()
    for(let i=0;i<2;i++)
      await runOnce({pgPool:db,preset:runnerPreset(),taskList:websiteTasks(db),noHandleSignals:true})
    await scan()
    const pending=await jobs()
    assert.equal(pending.length,1)
    assert.equal(pending[0].key,'invoice_email:'+(await rows())[0].id)
    assert.ok(+pending[0].run_at>=start+15000 && +pending[0].run_at<=Date.now()+15000)
    await sql('SELECT graphile_worker.remove_job($1)',[pending[0].key])
    assert.deepEqual((await rows()).map(r=>r.state),['retry','pending'])
    await sql(`UPDATE d4u_content_record SET updated_at=now()-interval '61 minutes',
      payload=payload||jsonb_build_object('next_at',now()-interval '1 minute') WHERE payload->>'state'='retry'`)
    mode='ok'
    await scan()
    await scan()
    assert.equal((await jobs()).length,1)
    assert.deepEqual(calls,[email])
    await run()
    await scan()
    await run()
    assert.deepEqual(calls,[email,email,'zsc@365d4u.top'])
  })
  await t.test('rollback resumes legacy, stale jobs are harmless',async()=>{
    await reset()
    process.env.INVOICE_EMAIL_DELIVERY_ENGINE='legacy'
    assert.deepEqual(invoiceTasks(db),[])
    await scan()
    assert.equal((await jobs()).length,2)
    process.env.INVOICE_EMAIL_DELIVERY_ENGINE='graphile_worker'
    await run()
    assert.deepEqual(calls,[email,'zsc@365d4u.top'])
  })
  await t.test('production entry registers invoice delivery and drains on SIGTERM',async()=>{
    // Only terminal rows exist. Verify actual task loading without live mail.
    const [{id}]=await rows()
    await sql("SELECT graphile_worker.add_job($1,$2)",[task,{record_id:id}])
    const child=spawn(process.execPath,['.medusa/server/src/worker/index.js'],{env:{...process.env,NODE_ENV:'production',
      TRACKING_DELIVERY_ENGINE:'graphile_worker',CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE:'graphile_worker'}})
    const closed=once(child,'close')
    let output=''
    child.stdout.on('data',chunk=>output+=chunk)
    try {
      for(let i=0;i<300 && !output.includes('"started"') && child.exitCode===null;i++) await wait(50)
      assert.match(output,/"started"/)
      for(let i=0;i<200 && (await jobs()).length;i++) await wait(50)
      assert.deepEqual(await jobs(),[])
      child.kill('SIGTERM')
      assert.deepEqual(await closed,[0,null])
      assert.match(output,/"draining"[\s\S]*"stopped"/)
    } finally { if(child.exitCode===null) child.kill('SIGKILL') }
  })
})
