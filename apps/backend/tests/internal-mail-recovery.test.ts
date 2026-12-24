import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import nodemailer from 'nodemailer'
import {fixture} from './customization-fixture'
import {nativeReadFixture} from './order-center-fixture'
import {database} from '../src/modules/payment-shared/security'
import {drainMailOutbox,sendMail,SmtpUnknown,smtpFailure} from '../src/lib/mail-outbox'
import runMailCommand,{reconcileInternalMail} from '../src/scripts/reconcile-internal-mail'
import {notificationTargets,saveInternalNotification} from '../src/lib/payment-notification-outbox'
import {listEmailLog} from '../src/lib/email-management'
import type {Row} from '../src/modules/customization/store'

test('real SMTP disconnect before MAIL and after DATA have different replay policies',async t=>{
  let bodies=0,connections=0
  const server=createServer(socket=>{
    const n=++connections
    socket.setEncoding('utf8')
    socket.write('220 localhost ESMTP\r\n')
    let data=false, buffer=''
    socket.on('data',chunk=>{
      buffer+=chunk
      while(buffer.includes('\r\n')){
        const line=buffer.slice(0,buffer.indexOf('\r\n'))
        buffer=buffer.slice(line.length+2)
        if(data){
          if(line!=='.')continue
          bodies++
          return socket.destroy()
        }
        if(n===1&&line.startsWith('MAIL FROM'))return socket.destroy()
        if(line==='DATA'){data=true;socket.write('354 continue\r\n')}
        else socket.write('250 localhost\r\n')
      }
    })
  })
  server.listen(0,'127.0.0.1')
  t.after(()=>{server.close()})
  await once(server,'listening')
  const address=server.address()
  assert.ok(address && typeof address!=='string')
  async function send(){
    const transport=nodemailer.createTransport({host:'127.0.0.1',port:(address as {port:number}).port,secure:false,socketTimeout:3000})
    const to='test@example.test'
    try { await sendMail(transport,{from:'no@example.test',to,text:'test'},to) }
    catch(error){return smtpFailure(error)}
    finally{transport.close()}
  }
  const before=await send()
  assert.equal(before?.state,'rejected')
  assert.equal(before?.smtp_error.body_read,false)
  const after=await send()
  assert.equal(after?.state,'uncertain')
  assert.equal(after?.smtp_error.body_read,true)
  assert.equal(bodies,1)
})

async function setup(t:TestContext,approval=false) {
  const {pg}=await fixture()
  await nativeReadFixture(pg)
  const previous={...process.env}
  const url='postgres://'+randomUUID()
  Object.assign(process.env,{BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',DATABASE_URL:url,
    PAID_NOTIFICATIONS_ENABLED:'true',PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'noreply@example.test'})
  const pool=database(url)
  t.after(async()=>{process.env=previous;await pg.close();await pool.end()})
  t.mock.method(pool,'query',(q:string,params:any[])=>pg.query(q,params))
  await pg.exec(`ALTER TABLE d4u_content_record ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    UPDATE payment SET amount=399 WHERE id='p'`)
  const targets=notificationTargets(),order_no='10001',subject='Order Pay Success#10001'
  const email_body={subject,html:'<p>captured</p>'}
  await saveInternalNotification(pg,targets,'ordinary',{channel:'email',order_no,email_body,
    session_id:approval?'ps':undefined,payload:{transaction_id:'PRIVATE',amount:399,order_no,method:approval?'oceanpayment_klarana':'ppcp-gateway'}})
  await saveInternalNotification(pg,targets,'ordinary',{channel:'queue',order_no})
  if (approval) {
    await saveInternalNotification(pg,targets,'ordinary',{channel:'klarna_approved_email',order_no,session_id:'ps',email_body:{subject,html:'old approval'}})
    await pg.exec(`UPDATE payment SET provider_id='pp_oceanpayment-klarna_oceanpayment',data='{"ocean_payment_id":"PRIVATE"}' WHERE id='p';
      UPDATE d4u_content_record SET payload=payload||'{"state":"suppressed","last_error":"KLARNA_APPROVAL_NOTIFIED"}'
        WHERE payload->>'channel'='email'`)
  }
  const channel=approval?'klarna_approved_email':'email'
  const get=async()=> (await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE payload->>'channel'=$1",[channel])).rows[0].payload
  const {message_id:original}=await get()
  const sent:Row[]=[]
  t.mock.method(require('nodemailer'),'createTransport',()=>({close(){},async sendMail(mail:Row){
    sent.push(mail);return {accepted:[mail.to],messageId:mail.messageId}
  }}))
  const ago=(minutes:number)=>new Date(Date.now()-minutes*60000).toISOString()
  const proof={order_no,original,subject,recipient:targets.email,provider:'feishu',success_subject:subject,checked_at:ago(1),
    result:'confirmed_missing',subject_matches:0,original_matches:0,replacement_matches:0,alternative_matches:0,
    controls_matched:true,before:ago(70),after:ago(50)}
  const missing=async()=>pg.query(`UPDATE d4u_content_record SET payload=payload||'{"state":"uncertain","last_error":"SMTP_UNCONFIRMED"}',
    updated_at=now()-interval '1 hour' WHERE payload->>'channel'=$1`,[channel])
  const run=(overrides:Row={})=>reconcileInternalMail(pg,order_no,original,'send-confirmed-missing',{...proof,...overrides})
  return {pg,get,targets,sent,proof,missing,run,original,order_no,ago}
}

test('redacted SMTP diagnostics persist; missing ACK and expired send never retry',async t=>{
  const {pg,get,original}=await setup(t)
  await pg.exec("UPDATE d4u_content_record SET payload=payload||'{\"state\":\"sent\"}' WHERE payload->>'channel'='queue'")
  let calls=0
  const logs:string[]=[]
  const drain=()=>drainMailOutbox(pg,{prefix:'paid-notification',environment:'test',verify:async()=>null,
    logger:{warn:s=>logs.push(s)},deliver:async p=>{
      calls++
      return sendMail({sendMail:async()=>{
        if (calls===1) throw Object.assign(new Error('PRIVATE'),{code:'EENVELOPE',command:'RCPT TO PRIVATE',responseCode:451,response:'PRIVATE'})
        return {accepted:[]}
      }} as any,{},p.email)
    }})
  await drain()
  const first=await get()
  assert.equal(first.state,'retry')
  assert.equal(first.smtp_error.response_code,451)
  assert.equal(first.smtp_error.command,null)
  assert.equal(first.smtp_error.attempt,1)
  assert.doesNotMatch(JSON.stringify([logs,first.smtp_error]),/PRIVATE|@/)
  assert.ok(logs[0].includes(original))
  await pg.exec("UPDATE d4u_content_record SET updated_at=now()-interval '61 minutes',payload=payload||jsonb_build_object('next_at',now()-interval '1 minute')")
  await drain();await drain()
  assert.equal(calls,2)
  assert.equal((await get()).state,'uncertain')
  assert.equal((await get()).smtp_error.code,'MISSING_ACK')
  const result=await listEmailLog({q:'<'+original+'@testmedusa.365d4u.com>',state:'uncertain'})
  assert.equal(result.count,1)
  assert.equal(result.emails[0].smtp_error.attempt,2)
  await assert.rejects(sendMail({sendMail:async()=>{throw {accepted:['a@test.com'],responseCode:451}}} as any,{},'a@test.com'),SmtpUnknown)
})

test('only one retry after an hour, including jobs scheduled under the earlier policy; queue keeps its own backoff',async t=>{
  const {pg,get}=await setup(t)
  const calls:Record<string,number>={email:0,queue:0}
  const drain=()=>drainMailOutbox(pg,{prefix:'paid-notification',environment:'test',verify:async()=>null,deliver:async p=>{
    calls[p.channel]++
    if (p.channel==='queue') throw Error('queue failed')
    return sendMail({sendMail:async()=>{throw {responseCode:451,command:'RCPT TO'}}} as any,{},p.email)
  }})
  const started=Date.now()
  await drain()
  const first=await get()
  assert.equal(first.state,'retry')
  assert.ok(Date.parse(first.next_at)>=started+3600000 && Date.parse(first.next_at)<=Date.now()+3600000)
  const due=(minutes:number)=>pg.query(`UPDATE d4u_content_record SET updated_at=now()-$1::int*interval '1 minute',
    payload=payload||jsonb_build_object('next_at',now()-interval '1 second') WHERE key LIKE 'paid-notification:%'`,[minutes])
  await due(59);await drain()
  assert.deepEqual(calls,{email:1,queue:2})
  await due(61);await drain()
  assert.deepEqual(calls,{email:2,queue:3})
  assert.equal((await get()).state,'failed')
  assert.equal((await get()).attempts,2)
  assert.equal((await get()).next_at,null)
  await due(120);await drain()
  assert.equal(calls.email,2)
  await pg.exec(`UPDATE d4u_content_record SET payload=payload||'{"state":"retry","attempts":3}' WHERE payload->>'channel'='email'`)
  await drain()
  assert.equal(calls.email,2)
  assert.equal((await get()).state,'failed')
  assert.equal((await get()).attempts,3)
})

test('only a verified missing internal payment can be claimed once; no queue or customer job is touched',async t=>{
  const {pg,proof,order_no,original,missing,run,sent,get,targets,ago}=await setup(t)
  await missing()
  const before=await pg.query("SELECT payload FROM d4u_content_record WHERE payload->>'channel'='queue'")
  const preview=await reconcileInternalMail(pg,order_no,original,'preview')
  assert.equal(preview.state,'uncertain')
  for(const invalid of [{recipient:'customer@example.test'},{original:'wrong'},{checked_at:ago(18)},{original_matches:1},
    {result:'unknown'},{replacement_matches:1},{alternative_matches:1},{controls_matched:false},{after:ago(80)}]){
    await assert.rejects(run(invalid))
  }
  await assert.rejects(reconcileInternalMail(pg,order_no,(before.rows[0] as Row).payload.message_id,'send-confirmed-missing',proof))
  await pg.exec("UPDATE payment_collection SET refunded_amount=1 WHERE id='pc'")
  await assert.rejects(run(),/unrefunded/)
  await pg.exec("UPDATE payment_collection SET refunded_amount=0 WHERE id='pc'")
  assert.equal(sent.length,0)
  const runs=await Promise.allSettled([run(),run()])
  assert.equal(runs.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(sent.length,1)
  assert.equal(sent[0].to,targets.email)
  assert.equal(sent[0].messageId,'<'+preview.replacement+'@testmedusa.365d4u.com>')
  assert.equal((await get()).state,'uncertain')
  assert.equal((await get()).recovery.state,'sent')
  assert.equal((await listEmailLog({q:preview.replacement,state:'sent'})).count,1)
  assert.deepEqual((await pg.query("SELECT payload FROM d4u_content_record WHERE payload->>'channel'='queue'")).rows,before.rows)
  await assert.rejects(run())
})

test('Klarna uses the captured success mail only; lost ACK leaves a permanent guard',async t=>{
  const {pg,missing,run,get}=await setup(t,true)
  await missing()
  const sent:Row[]=[]
  t.mock.method(require('nodemailer'),'createTransport',()=>({close(){},async sendMail(mail:Row){
    sent.push(mail);throw Object.assign(new Error('PRIVATE'),{code:'ETIMEDOUT',command:'DATA'})
  }}))
  await assert.rejects(run(),SmtpUnknown)
  await assert.rejects(run())
  assert.equal(sent.length,1)
  assert.equal(sent[0].html,'<p>captured</p>')
  assert.equal((await get()).recovery.state,'uncertain')
  assert.equal((await get()).recovery.smtp_error.command,'DATA')
  assert.equal((await pg.query<Row>("SELECT payload FROM d4u_content_record WHERE payload->>'channel'='email'")).rows[0].payload.state,'suppressed')
})

test('recording confirmed delivery resolves the log without sending anything',async t=>{
  const {pg,proof,order_no,original,missing,run,sent,ago}=await setup(t)
  await missing()
  const result=await reconcileInternalMail(pg,order_no,original,'record-delivery',{...proof,
    result:'delivered_to_recipient_server',delivered_at:ago(59),delivered_id:original})
  assert.equal(result.state,'delivered')
  assert.equal((await listEmailLog({q:original,state:'delivered'})).count,1)
  await assert.rejects(run())
  assert.equal(sent.length,0)
})

test('Medusa numeric CLI argument records an external replacement once with no email or queue send',async t=>{
  const {pg,proof,order_no,original,missing,sent,ago}=await setup(t,true)
  await missing()
  const log:Row[]=[]
  const container={resolve:()=>({info:(s:string)=>log.push(JSON.parse(s))})}
  const invoke=(...args:(string|number)[])=>runMailCommand({container,args} as any)
  const number=Number(order_no)
  await assert.rejects(invoke(Number.MAX_SAFE_INTEGER+1,original,'preview'),/Unsafe order number/)
  await invoke(number,original,'preview')
  assert.equal(log[0].order_no,order_no)
  const dir=mkdtempSync(join(tmpdir(),'mail-proof-'))
  const file=join(dir,'receipt.json')
  const delivered_id=log[0].replacement
  writeFileSync(file,JSON.stringify({...proof,result:'delivered_to_recipient_server',delivered_at:ago(59),delivered_id}))
  t.after(()=>{unlinkSync(file);rmdirSync(dir)})
  const others=async()=> (await pg.query("SELECT payload FROM d4u_content_record WHERE payload->>'channel' IN ('queue','email') ORDER BY key")).rows
  const before=await others()
  await invoke(number,original,'record-delivery',file)
  assert.equal(log[1].state,'delivered')
  assert.equal((await listEmailLog({q:delivered_id,state:'delivered'})).count,1)
  await assert.rejects(invoke(number,original,'record-delivery',file))
  assert.deepEqual(await others(),before)
  assert.equal(sent.length,0)
})
