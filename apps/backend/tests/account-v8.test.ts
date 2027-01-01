import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Socket } from 'node:net'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import nodemailer, { type SMTPTransportOptions } from 'nodemailer'
import { accountMailer, resetAccountEmailTransporterForTests } from '../src/adapters/account-email'
import { AccountMailFailure } from '../src/modules/customer-account/errors'
import { issueOtp } from '../src/modules/customer-account/otp'
import { decode } from 'jsonwebtoken'
import { accountFixture } from './account-fixture'
import { clerk, fixture } from './customization-fixture'
import { addCustomArtifact } from '../src/workflows/customization/orders'
import { completeCustomOrder, shipCustomOrder } from '../src/workflows/customization/fulfillment'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'
import { accountService } from '../src/modules/customer-account/account'
import { tokenHash, type AccountClaims } from '../src/modules/customer-account/sessions'
import type { Row } from '../src/modules/customization/store'
import { runCustomerAuthMaintenance } from '../src/modules/customer-account/maintenance'

async function setup(t: TestContext) {
  const { pg,draft,pay,rt } = await fixture()
  t.after(() => pg.close())
  const f = await accountFixture(pg,'local-only')
  const service = accountService(f.deps)
  async function mailbox(email: string) {
    await service.requestOtp({email},'local')
    return service.verifyOtp({email,code:f.messages.at(-1)!.code})
  }
  const row = async (sql: string,params: unknown[] = []) => (await pg.query<Row>(sql,params)).rows[0]
  const state = (id: string) => row('SELECT * FROM d4u_customer_credential_state WHERE customer_id=$1',[id])
  const queueReset = (email: string) => pg.transaction(tx=>issueOtp(tx,f.deps.secret,email,'password_reset','local'))
  return { pg,f,service,mailbox,state,draft,pay,row,queueReset,rt }
}

test('verified mailbox takes over an unverified native password and revokes previous account and native access',async t=>{
  const { f,service,mailbox,state } = await setup(t)
  const { email,id } = f.users[0]
  f.users[0].metadata = { source: 'wordpress', legacy_id: '99' }
  await f.deps.native.writePassword(id,email,'OldPass123')
  const original = await service.login({email,password:'OldPass123'})
  await assert.rejects(service.changePassword(id,{current_password:'OldPass123',new_password:'OtherPass123'}),{code:'PASSWORD_EMAIL_VERIFICATION_REQUIRED'})
  const owner = await mailbox(email)
  assert.equal(owner.customer.has_password,false)
  const takeover = await state(id)
  assert.equal(takeover.password_verified_source,'account_verified')
  assert.ok(takeover.tokens_revoked_before && takeover.session_version === 2)
  assert.equal((await f.deps.native.passwordProviders(id)).length,0)
  await assert.rejects(service.login({email,password:'OldPass123'}),{status:401,code:'INVALID_CREDENTIALS'})
  await assert.rejects(service.refresh({refresh_token:original.refresh_token}),{code:'SESSION_REVOKED'})
  await assert.rejects(service.checkAccess(decode(original.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  await service.checkAccess(decode(owner.access_token) as AccountClaims)
  await service.passwordOtp(id,'local')
  await f.setMfa(id,true)
  await assert.rejects(service.changePassword(id,{code:f.messages.at(-1)!.code,new_password:'SafePass123'}),{code:'MFA_REQUIRED'})
  assert.deepEqual(await state(id),takeover)
  await f.setMfa(id,false)
  await service.changePassword(id,{code:f.messages.at(-1)!.code,new_password:'SafePass123'})
  const record = await state(id)
  assert.ok(record.password_verified_at && record.wp_password_retired_at)
  await f.deps.db.run(w=>w.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'"))
  await mailbox(email)
  assert.equal((await service.login({email,password:'SafePass123'})).customer.id,id)
})

test('historical hashes remain archived through OTP login, first password and subsequent changes',async t=>{
  const { f,service,mailbox,state } = await setup(t)
  assert.equal((await mailbox(f.users[0].email)).customer.has_password,false)
  const email = 'import@wp.test'
  await f.wordpress(email,'OldPass123')
  const archived = structuredClone(f.providers[0])
  await assert.rejects(service.login({email,password:'OldPass123'}),{status:401,code:'INVALID_CREDENTIALS'})
  const wp = await mailbox(email)
  assert.equal(wp.customer.has_password,false)
  await service.passwordOtp(wp.customer.id,'local')
  await service.changePassword(wp.customer.id,{code:f.messages.at(-1)!.code,new_password:'Verified123'})
  assert.equal((await service.login({email,password:'Verified123'})).customer.has_password,true)
  assert.equal((await state(wp.customer.id)).password_verified_source,'account_verified')
  await service.changePassword(wp.customer.id,{current_password:'Verified123',new_password:'NativePass123'})
  await assert.rejects(service.login({email,password:'OldPass123'}),{code:'INVALID_CREDENTIALS'})
  assert.equal((await service.login({email,password:'NativePass123'})).customer.id,wp.customer.id)
  assert.deepEqual(f.providers[0],archived)
})

test('a stored wp_imported source cannot vouch for a native password, even alongside a genuine import',async t=>{
  const { f,service,mailbox,pg,state } = await setup(t)
  const email = 'mixed@wp.test'
  await f.wordpress(email,'Imported123')
  const customer = (await f.deps.native.find(email))!
  const [wp] = await f.deps.native.passwordProviders(customer.id)
  await pg.query("INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source) VALUES($1,'wp_imported')",[customer.id])
  await f.auth.createProviderIdentities({entity_id:email,provider:'customer-emailpass',auth_identity_id:wp.auth_identity_id})
  await f.auth.updateProvider('customer-emailpass',{entity_id:email,password:'OldNative123'})
  const old = await service.login({email,password:'OldNative123'})
  await assert.rejects(service.changePassword(customer.id,{current_password:'OldNative123',new_password:'Unverified123'}),{status:403})
  await mailbox(email)
  assert.deepEqual((await f.deps.native.passwordProviders(customer.id)).map(p=>p.provider),['wordpress'])
  const takeover = await state(customer.id)
  assert.equal(takeover.password_verified_source,'account_verified')
  const claims = {actor_type:'customer',actor_id:customer.id,auth_identity_id:wp.auth_identity_id,
    iat:Math.floor(new Date(takeover.tokens_revoked_before).getTime()/1000)+1}
  await assert.rejects(service.checkAccess({...claims,auth_provider:'customer-emailpass'}),{code:'SESSION_REVOKED'})
  await assert.rejects(service.checkAccess({...claims,auth_provider:'wordpress'}),{code:'SESSION_REVOKED'})
  await assert.rejects(service.checkAccess(decode(old.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  await assert.rejects(service.login({email,password:'OldNative123'}),{status:401})
  await assert.rejects(service.login({email,password:'Imported123'}),{code:'INVALID_CREDENTIALS'})
})

test('mailbox verification ignores a tombstoned WordPress provider left by an interrupted password update',async t=>{
  const { f,service,mailbox,pg,state } = await setup(t)
  const email = 'retired@wp.test'
  await f.wordpress(email,'Retired123')
  const { id } = (await f.deps.native.find(email))!
  await pg.query("INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source,wp_password_retired_at) VALUES($1,'wp_imported',now())",[id])
  const identity = f.providers.find(p=>p.entity_id===email)!.auth_identity_id
  for (const auth_provider of ['wordpress',undefined]) {
    const claims = {actor_type:'customer',actor_id:id,auth_identity_id:identity,auth_provider}
    await assert.rejects(service.checkAccess(claims),{status:401,code:'SESSION_REVOKED'})
    await assert.rejects(service.checkAccess({...claims,actor_id:''}),{status:401,code:'SESSION_REVOKED'})
    await assert.rejects(service.checkAccess({...claims,actor_id:''},true),{status:401,code:'SESSION_REVOKED'})
  }
  assert.equal((await mailbox(email)).customer.has_password,false)
  assert.deepEqual((await f.deps.native.passwordProviders(id)).map(p=>p.provider),['wordpress'])
  assert.equal((await state(id)).password_verified_source,'wp_imported')
})

test('MFA preserves the OTP, native password, sessions and Google binding on mailbox login or first linking',async t=>{
  const { f,service,state,row } = await setup(t)
  const { id,email } = f.users[0]
  await f.deps.native.writePassword(id,email,'Original123')
  const original = await service.login({email,password:'Original123'})
  await service.requestOtp({email},'local')
  const code = f.messages.at(-1)!.code
  const before = await state(id)
  const providers = structuredClone(f.providers)
  await f.setMfa(id,true)
  const thirdParty = accountService({...f.deps,google:async()=>({subject:'other',email,allow_nonce_less_native:true,email_authoritative:false,hosted_domain:null})})
  for (const attempt of [() => service.verifyOtp({email,code}), () => service.google({id_token:'first'}),
    () => thirdParty.google({id_token:'third',code})]) {
    await assert.rejects(attempt(),{status:403,code:'MFA_REQUIRED'})
    assert.deepEqual(await row('SELECT consumed_at,attempt_count FROM d4u_customer_auth_otp'),{consumed_at:null,attempt_count:0})
    assert.equal(await row('SELECT id FROM d4u_customer_auth_identity'),undefined)
    assert.deepEqual(await state(id),before)
    assert.deepEqual(f.providers,providers)
    await service.checkAccess(decode(original.access_token) as AccountClaims)
  }
  await f.setMfa(id,false)
  await service.refresh({refresh_token:original.refresh_token})
  await service.login({email,password:'Original123'})
  await service.verifyOtp({email,code})
})

test('MFA blocks a verified reset before consuming the challenge, updating credentials or revoking any session',async t=>{
  const { f,service,row,state,queueReset } = await setup(t)
  const { id,email } = f.users[0]
  await f.deps.native.writePassword(id,email,'Original123')
  const original = await service.login({email,password:'Original123'})
  const { code } = await queueReset(email)
  const before = await state(id)
  await f.setMfa(id,true)
  await assert.rejects(service.reset({email,code,new_password:'Updated123'}),{code:'MFA_REQUIRED'})
  assert.equal((await row('SELECT consumed_at FROM d4u_customer_auth_otp')).consumed_at,null)
  assert.deepEqual(await state(id),before)
  await service.checkAccess(decode(original.access_token) as AccountClaims)
  await f.setMfa(id,false)
  await service.refresh({refresh_token:original.refresh_token})
  await service.login({email,password:'Original123'})
  await service.reset({email,code,new_password:'Updated123'})
})

test('reset retries respect the OTP lifetime and never retry auth failure or missing acknowledgement',async t=>{
  const { f,pg,row,queueReset } = await setup(t)
  const { email } = f.users[0]
  for (const reason of ['smtp_connect_timeout','smtp_auth_failed',null] as const) {
    const service=accountService({...f.deps,mailer:()=>async()=>{ throw new AccountMailFailure(reason) }})
    await pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes' WHERE purpose='password_reset'")
    const {id}=await queueReset(email)
    for (const seconds of reason==='smtp_connect_timeout' ? [15,60,300,null] : [null]) {
      await pg.query('UPDATE d4u_customer_auth_mail_outbox SET next_retry_at=now() WHERE id=$1',[id])
      assert.equal(await service.drainAuthMailOutbox(),1)
      const m=await row('SELECT * FROM d4u_customer_auth_mail_outbox WHERE id=$1',[id])
      assert.equal(m.status,seconds ? 'pending' : 'failed')
      if (seconds) assert.equal(+m.next_retry_at - +m.updated_at,seconds*1000)
      else assert.equal(m.payload_ciphertext,null)
    }
  }
})

test('durable outbox delivers outside checked-out connections, fences retries and erases terminal ciphertext',async t=>{
  const { f,pg,row,queueReset } = await setup(t)
  const { id,email } = f.users[0]
  let held = 0, count = 0, fail = false
  const db = { run: async <T>(fn: Parameters<typeof f.deps.db.run<T>>[0]) => {
    held++
    try { return await f.deps.db.run(fn) } finally { held-- }
  } }
  const deps = {...f.deps,db,mailer:()=>async()=>{
    assert.equal(held,0)
    count++
    if (fail) throw new Error('private mail error')
  }}
  const first = accountService(deps)
  await first.requestOtp({email},'local')
  await first.passwordOtp(id,'local')
  assert.equal(count,2)
  assert.equal((await row('SELECT count(*) n FROM d4u_customer_auth_mail_outbox WHERE payload_ciphertext IS NOT NULL')).n,0)
  fail=true
  await assert.rejects(first.requestOtp({email:'retry@local.test'},'local'),{code:'EMAIL_DELIVERY_UNAVAILABLE'})
  const failed=await row("SELECT * FROM d4u_customer_auth_mail_outbox WHERE status='failed'")
  assert.equal(failed.payload_ciphertext,null)
  assert.equal(failed.last_error_code,'DELIVERY_UNAVAILABLE')
  fail=false
  await first.requestOtp({email:'retry@local.test'},'local')
  // Persist without a wakeup, as when a process exits immediately after commit.
  await queueReset(email)
  const pending = await row("SELECT * FROM d4u_customer_auth_mail_outbox WHERE email_normalized=$1 AND status='pending'",[email])
  assert.match(pending.payload_ciphertext,/^[\w-]+$/)
  const restarted = accountService(deps)
  fail=true
  await restarted.drainAuthMailOutbox()
  const retry = await row('SELECT * FROM d4u_customer_auth_mail_outbox WHERE id=$1',[pending.id])
  assert.ok(retry.payload_ciphertext && retry.status==='pending' && retry.attempts===1)
  assert.ok(new Date(retry.next_retry_at)>new Date(retry.updated_at))
  fail=false
  await pg.query('UPDATE d4u_customer_auth_mail_outbox SET next_retry_at=now() WHERE id=$1',[pending.id])
  assert.equal(await restarted.drainAuthMailOutbox(),1)
  const sent=await row('SELECT * FROM d4u_customer_auth_mail_outbox WHERE id=$1',[pending.id])
  assert.ok(sent.status==='sent' && sent.attempts===2 && sent.payload_ciphertext===null)
  assert.equal(count,6)
  await pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes' WHERE purpose='password_reset'")
  await queueReset(email)
  fail=true
  for (let i=0;i<3;i++) {
    // Include the restart interval after a worker claimed the row and exited before sending.
    if (!i) await pg.query("UPDATE d4u_customer_auth_mail_outbox SET status='sending' WHERE status='pending'")
    await pg.query("UPDATE d4u_customer_auth_mail_outbox SET next_retry_at=now() WHERE status IN ('pending','sending')")
    await accountService(deps).drainAuthMailOutbox()
  }
  const exhausted=await row("SELECT * FROM d4u_customer_auth_mail_outbox WHERE purpose='password_reset' AND status='failed'")
  assert.ok(exhausted.attempts===3 && exhausted.payload_ciphertext===null && exhausted.last_error_code==='DELIVERY_UNAVAILABLE')
  // A terminal reset failure must not reveal mailbox existence by releasing
  // its anonymous resend cooldown earlier than a skipped delivery.
  await assert.rejects(queueReset(email),{status:429,code:'RATE_LIMITED'})
  await queueReset('expired@local.test')
  await pg.query("UPDATE d4u_customer_auth_mail_outbox SET expires_at=now() WHERE status='pending'")
  await restarted.drainAuthMailOutbox()
  assert.equal((await row("SELECT payload_ciphertext FROM d4u_customer_auth_mail_outbox WHERE status='expired'")).payload_ciphertext,null)
})

test('reset wakes a single dispatcher after commit and returns the receipt while SMTP is pending',async t=>{
  const { f,row } = await setup(t)
  let sends = 0
  let start!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  const service = accountService({...f.deps,mailer:()=>async()=>{ sends++; start(); await blocked }})
  const {email} = f.users[0]
  const second = 'second@local.test'
  f.users.push({id:'second',email:second})
  const receipt = await service.requestOtp({email,purpose:'password_reset'},'local')
  try {
    await Promise.race([started, wait(950).then(()=>{ throw new Error('Missing immediate reset dispatch') })])
    await service.requestOtp({email:second,purpose:'password_reset'},'local')
    const unknown = await service.requestOtp({email:'unknown@local.test',purpose:'password_reset'},'local')
    assert.deepEqual(receipt,unknown)
    assert.equal((await row("SELECT status FROM d4u_customer_auth_mail_outbox WHERE email_normalized=$1",[email])).status,'sending')
    assert.equal((await row("SELECT status FROM d4u_customer_auth_mail_outbox WHERE email_normalized=$1",[second])).status,'pending')
  } finally { release() }
  for (let i=0;i<100;i++) {
    if ((await row("SELECT count(*) AS n FROM d4u_customer_auth_mail_outbox WHERE status IN ('sent','skipped')")).n === 3) break
    await wait(10)
  }
  assert.equal((await row("SELECT count(*) AS n FROM d4u_customer_auth_mail_outbox WHERE status='sent' AND payload_ciphertext IS NULL AND sent_at IS NOT NULL")).n,2)
  assert.equal((await row("SELECT count(*) AS n FROM d4u_customer_auth_mail_outbox WHERE status='skipped' AND payload_ciphertext IS NULL AND sent_at IS NULL")).n,1)
  assert.equal(sends,2)
})

test('maintenance and a reset wakeup share a dispatcher while the first delivery is pending',async t=>{
  const { f,queueReset,row } = await setup(t)
  const email = f.users[0].email, second = 'queued@account.test'
  f.users.push({id:'queued',email:second})
  await queueReset(email)
  const deliveries: string[] = []
  let started!: () => void, release!: () => void
  const firstDelivery = new Promise<void>(resolve => { started = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  const deps = {...f.deps,mailer:()=>async (address: string)=>{
    deliveries.push(address)
    if (address===email) { started(); await blocked }
  }}
  const job = runCustomerAuthMaintenance(undefined, {
    db: deps.db,
    secret: deps.secret,
    mailer: deps.mailer,
    exists: deps.native.exists,
  })
  let joined!: Promise<number>
  try {
    await firstDelivery
    const request = accountService(deps)
    await request.requestOtp({email:second,purpose:'password_reset'},'local')
    joined = request.scheduleOutboxDrain()
    assert.equal((await row('SELECT status FROM d4u_customer_auth_mail_outbox WHERE email_normalized=$1',[second])).status,'pending')
  } finally { release(); await job }
  assert.equal(await joined,2) // Both callers observed the batch already delivering the first row.
  assert.deepEqual(deliveries,[email,second])
  assert.equal((await row("SELECT count(*) n FROM d4u_customer_auth_mail_outbox WHERE status='sent' AND attempts=1")).n,2)
})

test('login starts a fresh delivery budget after the lock and commit',async t=>{
  const { f } = await setup(t)
  const now = Date.now
  let delay = 0
  t.mock.method(Date,'now',()=>now()+delay)
  const db = f.deps.db
  const previous = process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS
  process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS = '13000'
  t.after(()=>{ if (previous === undefined) delete process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS
    else process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS = previous })
  let remaining = 0
  const service = accountService({...f.deps,
    db:{run:fn=>db.run(work=>fn({...work,lock:async()=>{ delay += 1000 }}))},
    mailer:()=>async(_email,_purpose,_code,_signal,deadline)=>{ remaining = deadline - Date.now() },
  })
  await service.requestOtp({email:f.users[0].email},'local')
  assert.equal(delay,1000)
  assert.ok(remaining>12500 && remaining<=13000)
})

test('login and set-password cancel at 15s and 6s respectively and release failed OTPs and cooldowns',async t=>{
  const { f,row,service } = await setup(t)
  const previous = process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS
  delete process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS
  t.after(()=>{ if (previous !== undefined) process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS=previous })
  const signals: AbortSignal[] = []
  const timeouts: Record<string, number> = {}
  const slow = accountService({...f.deps,mailer:()=>async(_email,purpose,_code,signal,deadline)=>{
    signals.push(signal)
    timeouts[purpose] = deadline - Date.now()
    await new Promise<void>(()=>{})
  }})
  const { id,email } = f.users[0]
  await Promise.all([slow.requestOtp({email},'local'),slow.passwordOtp(id,'local')].map(request =>
    assert.rejects(request,{status:503,code:'EMAIL_DELIVERY_UNAVAILABLE'})))
  assert.equal(signals.length,2)
  assert.ok(signals.every(signal=>signal.aborted))
  assert.ok(timeouts.login>14000 && timeouts.login<=15000)
  assert.ok(timeouts.set_password>5000 && timeouts.set_password<=6000)
  assert.equal((await row("SELECT count(*) n FROM d4u_customer_auth_otp WHERE consumed_at IS NOT NULL AND deleted_at IS NOT NULL")).n,2)
  assert.equal((await row("SELECT count(*) n FROM d4u_customer_auth_mail_outbox WHERE status='failed' AND payload_ciphertext IS NULL")).n,2)
  await service.requestOtp({email},'local')
  await service.passwordOtp(id,'local')
})

test('Nodemailer receives the delivery signal and closes an in-flight SMTP connection on abort',async t=>{
  t.after(resetAccountEmailTransporterForTests)
  const socket = new Socket()
  const original = nodemailer.createTransport
  let options: SMTPTransportOptions | undefined
  let messageSignal: AbortSignal | undefined
  let connected!: () => void
  const ready = new Promise<void>(resolve => { connected = resolve })
  t.mock.method(nodemailer,'createTransport',(opts: SMTPTransportOptions)=>{
    options = opts
    const transport = original({...opts,secure:false,getSocket(_opts,callback) {
      callback(null,{connection:socket})
      setImmediate(connected)
    }})
    transport.use('compile',(mail,next)=>{ messageSignal = mail.data.signal; next() })
    return transport
  })
  const env = {PAID_SMTP_HOST:'localhost',PAID_SMTP_USER:'test',PAID_SMTP_PASSWORD:'test',PAID_SMTP_FROM:'test@local.test'}
  for (const [key,value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(()=>{ if (previous === undefined) delete process.env[key]; else process.env[key]=previous })
  }
  const controller = new AbortController()
  const sending = accountMailer()('mail@local.test','login','123456',controller.signal,Date.now()+1500)
  await ready
  assert.equal(socket.destroyed,false)
  controller.abort()
  await assert.rejects(sending,{code:'EMAIL_DELIVERY_UNAVAILABLE'})
  assert.ok(messageSignal?.aborted)
  assert.ok(socket.destroyed)
  // Shared phase limits do not inherit an individual short caller deadline.
  assert.equal(options?.connectionTimeout,10000)
  assert.equal(options?.greetingTimeout,10000)
  assert.ok(options?.socketTimeout && options.socketTimeout>60000)
})

test('a separate Node process recovers the committed same-device response nine seconds into grace',async t=>{
  const directory = await mkdtemp(join(tmpdir(),'account-rotation-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const pg = new PGlite(directory)
  let retry: string
  try {
    await initializeCustomizationSchema(pg)
    const { deps,users } = await accountFixture(pg,'local-only')
    const service = accountService(deps)
    const original = await service.google({id_token:'first',device_id:'phone'})
    const input = {refresh_token:original.refresh_token,device_id:'phone'}
    retry = JSON.stringify({directory,input,users,expected:await service.refresh(input)})
  } finally { await pg.close() }
  execFileSync(process.execPath,['--require','ts-node/register',require.resolve('./account-refresh-retry')],{input:retry,timeout:30_000})
})

test('bound family receipts replay across instances only inside grace and logout erases them',async t=>{
  const { f,service,row,pg } = await setup(t)
  const another = accountService({...f.deps})
  for (const variant of ['other-device','unbound','expired','logout']) {
    const s = await service.google({id_token:'first',device_id:'phone'})
    const input = {refresh_token:s.refresh_token,device_id:'phone'}
    const rotated = await another.refresh(input)
    assert.equal(rotated.refresh_expires_at,s.refresh_expires_at)
    assert.deepEqual(await service.refresh(input),rotated)
    const stored = await row(`SELECT *,extract(epoch FROM rotation_grace_until-rotated_at) AS grace
      FROM d4u_customer_refresh_session WHERE token_hash=$1`,[tokenHash(s.refresh_token)])
    assert.ok(stored.rotation_receipt_ciphertext && stored.device_id_hash!=='phone')
    assert.equal(Number(stored.grace),15)
    if (variant==='expired') await pg.query("UPDATE d4u_customer_refresh_session SET rotation_grace_until=now()-interval '1 second' WHERE id=$1",[stored.id])
    if (variant==='logout') await another.logout({refresh_token:rotated.refresh_token})
    await assert.rejects(another.refresh({refresh_token:s.refresh_token,device_id:variant==='unbound'?undefined:variant==='other-device'?'other':'phone'}),{code:'SESSION_REVOKED'})
    await assert.rejects(service.checkAccess(decode(rotated.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
    const cleared = await row('SELECT * FROM d4u_customer_refresh_session WHERE id=$1',[stored.id])
    assert.ok(cleared.revoked_at && cleared.rotation_receipt_ciphertext===null && cleared.rotation_grace_until===null)
  }
  const unbound = await service.google({id_token:'first'})
  const input = {refresh_token:unbound.refresh_token,device_id:'phone'}
  const successor = await another.refresh(input)
  const parent = await row('SELECT rotation_receipt_ciphertext,rotation_grace_until FROM d4u_customer_refresh_session WHERE token_hash=$1',[tokenHash(input.refresh_token)])
  assert.deepEqual(parent,{rotation_receipt_ciphertext:null,rotation_grace_until:null})
  await assert.rejects(service.refresh(input),{code:'SESSION_REVOKED'})
  await assert.rejects(another.refresh({refresh_token:successor.refresh_token,device_id:'phone'}),{code:'SESSION_REVOKED'})
})

test('persisted deadlines erase secrets without another request or loss of the active successor',async t=>{
  const { f,service,row,pg,queueReset } = await setup(t)
  const session=await service.google({id_token:'first',device_id:'phone'})
  const rotated=await service.refresh({refresh_token:session.refresh_token,device_id:'phone'})
  const {email}=f.users[0]
  await queueReset(email)
  await pg.query("UPDATE d4u_customer_refresh_session SET rotation_grace_until=now()+interval '0.1 seconds' WHERE rotated_at IS NOT NULL")
  await pg.query("UPDATE d4u_customer_auth_mail_outbox SET expires_at=now()+interval '0.1 seconds' WHERE status='pending'")
  accountService({...f.deps}).resumeExpiryTimers()
  await wait(350)
  const old=await row('SELECT * FROM d4u_customer_refresh_session WHERE token_hash=$1',[tokenHash(session.refresh_token)])
  assert.ok(old.rotated_at && old.rotation_receipt_ciphertext===null && old.rotation_grace_until===null)
  const mail=await row("SELECT status,payload_ciphertext FROM d4u_customer_auth_mail_outbox WHERE purpose='password_reset'")
  assert.deepEqual(mail,{status:'expired',payload_ciphertext:null})
  await service.checkAccess(decode(rotated.access_token) as AccountClaims)
})

test('maintenance bounds each batch and preserves replay evidence of an active family',async t=>{
  const { service,pg,row } = await setup(t)
  await pg.exec(`INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at,rotated_at)
    VALUES ('parent','c','alive','h1',now()-interval '1 day',now()),('child','c','alive','h2',now()+interval '1 day',null),
    ('old-1','c','ended','h3',now()-interval '1 day',now()),('old-2','c','ended','h4',now()-interval '1 day',null);
    INSERT INTO d4u_customer_auth_otp(id,email_normalized,purpose,code_hash,expires_at)
    SELECT id,'fixture@local.test','login','hash',now()-interval '1 day' FROM (VALUES ('a'),('b')) t(id);
    INSERT INTO d4u_customer_auth_mail_outbox(id,email_normalized,purpose,status,expires_at)
    SELECT id,'fixture@local.test','login','sent',now()-interval '1 day' FROM (VALUES ('a'),('b')) t(id)`)
  const options={now:new Date(),batchSize:1}
  for (let i=0;i<2;i++) assert.deepEqual(await service.purgeExpiredAccountRecords(options),{receipts:0,otps:1,mail:1,sessions:1})
  assert.equal((await row("SELECT count(*) n FROM d4u_customer_refresh_session WHERE family_id='alive'")).n,2)
})

test('shipped work and remaining pending artifacts never re-enter active account counts or actions',async t=>{
  const { f,service,draft,pay,pg,rt } = await setup(t)
  await nativeReadFixture(pg)
  const user = f.users[0]
  const create = async (amount: number) => {
    const o = await draft({customer_id:user.id,customer_email:user.email})
    await pay(o.id,amount,'account-'+o.id)
    await linkPromotions(pg)
    await addCustomArtifact(rt,{id:o.id,actor:clerk,body:{stage:1,kind:'other',url:'https://example.test/extra'}})
    return o.id
  }
  const summary = async () => (await service.profile(user.id)).custom_orders_summary
  const id = await create(153500)
  const cmd = {id,actor:clerk}
  const actions = async () => {
    const result = await readOrderCenter(pg,{customerId:user.id,finance:false,kinds:['custom']},
      {limit:10,offset:0},'order_'+id)
    assert.ok('order' in result)
    return result.order.allowed_actions
  }
  for (const stage of [1,2,3]) await addCustomArtifact(rt,{...cmd,body:{stage,kind:'other',
    url:'https://example.test/approved',review:{decision:'approved',crm_message_ref:'accepted'}}})
  assert.ok((await actions()).includes('review_artifact'))
  await pg.query("UPDATE fixture_native_order SET verified=true WHERE id=$1",['order_'+id])
  await shipCustomOrder(rt,{...cmd,body:{shipping_carrier:'Local',tracking_number:'TEST'}})
  assert.deepEqual(await actions(),[])
  assert.equal((await summary()).active_count,0)
  assert.equal((await summary()).pending_review_count,0)
  await create(10000)
  const mixed = await summary()
  assert.equal(mixed.active_count,1)
  assert.equal(mixed.pending_review_count,1)
  assert.equal(mixed.unpaid_balance_cents,143500)
  await completeCustomOrder(rt,{...cmd,body:{}})
  assert.deepEqual(await actions(),[])
  assert.deepEqual(await summary(),mixed)
  await pg.exec("UPDATE d4u_custom_order SET paid_total_cents=1 WHERE status='active'")
  assert.equal((await summary()).pending_review_count,0)
})

test('overview groups positive balances by currency and duplicate native customers return a private conflict',async t=>{
  const { f,service,draft,pay,pg } = await setup(t)
  const user = f.users[0]
  await nativeReadFixture(pg)
  await draft({customer_id:user.id,customer_email:user.email})
  for (const [currency,amount] of [['USD',150],['EUR',250],['EUR',20],['USD',0]] as const) {
    const order=await draft({customer_id:user.id,customer_email:user.email,currency_code:currency,
      product_total_cents:amount+100,shipping_fee_cents:0})
    await pay(order.id,100,'account-deposit')
  }
  await linkPromotions(pg)
  const {custom_orders_summary:summary} = await service.profile(user.id)
  assert.deepEqual(summary.unpaid_balances_by_currency,[{currency_code:'EUR',amount_cents:270},{currency_code:'USD',amount_cents:150}])
  assert.equal(summary.unpaid_balance_cents,undefined)
  assert.equal(summary.active_count,4)
  await pg.exec(`UPDATE d4u_custom_order SET paid_total_cents=1 WHERE currency_code='usd';
    UPDATE "order" SET customer_id='different' WHERE currency_code='eur'`)
  const reviewed = (await service.profile(user.id)).custom_orders_summary
  assert.deepEqual(reviewed.unpaid_balances_by_currency,[])
  assert.equal(reviewed.active_count,2)
  f.users.push({...user,id:'private-duplicate'})
  await assert.rejects(service.google({id_token:'first'}),{status:409,code:'IDENTITY_CONFLICT',message:'IDENTITY_CONFLICT'})
})
