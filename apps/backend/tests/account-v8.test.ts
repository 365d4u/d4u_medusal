import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { decode } from 'jsonwebtoken'
import { importHistoricalPassword } from '../src/scripts/import-history'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'
import { accountService } from '../src/modules/customer-account/account'
import { tokenHash, type AccountClaims } from '../src/modules/customer-account/sessions'
import type { Row } from '../src/modules/customization/store'

async function setup(t: TestContext) {
  const { pg,draft } = await fixture()
  t.after(() => pg.close())
  const f = await accountFixture(pg,'local-only')
  const service = accountService(f.deps)
  async function mailbox(email: string) {
    await service.requestOtp({email},'local')
    return service.verifyOtp({email,code:f.messages.at(-1)!.code})
  }
  const row = async (sql: string,params: unknown[] = []) => (await pg.query<Row>(sql,params)).rows[0]
  const state = (id: string) => row('SELECT * FROM d4u_customer_credential_state WHERE customer_id=$1',[id])
  return { pg,f,service,mailbox,state,draft,row }
}

test('verified mailbox takes over an unverified native password and revokes previous account and native access',async t=>{
  const { f,service,mailbox,state } = await setup(t)
  const { email,id } = f.users[0]
  await f.deps.native.writePassword(id,email,'OldPass123')
  const original = await service.login({email,password:'OldPass123'})
  await assert.rejects(service.changePassword(id,{current_password:'OldPass123',new_password:'OtherPass123'}),{code:'PASSWORD_EMAIL_VERIFICATION_REQUIRED'})
  const owner = await mailbox(email)
  assert.equal(owner.customer.has_password,false)
  assert.equal((await state(id)).password_verified_source,'account_verified')
  await assert.rejects(service.login({email,password:'OldPass123'}),{code:'INVALID_CREDENTIALS'})
  await assert.rejects(service.refresh({refresh_token:original.refresh_token}),{code:'SESSION_REVOKED'})
  await assert.rejects(service.checkAccess(decode(original.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  await service.checkAccess(decode(owner.access_token) as AccountClaims)
  await service.passwordOtp(id,'local')
  await service.changePassword(id,{code:f.messages.at(-1)!.code,new_password:'SafePass123'})
  const record = await state(id)
  assert.ok(record.password_verified_at && record.wp_password_retired_at)
  await f.deps.db.run(w=>w.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'"))
  await mailbox(email)
  assert.equal((await service.login({email,password:'SafePass123'})).customer.id,id)
})

test('verified mailbox preserves imported credentials and leaves a passwordless preorder alone',async t=>{
  const { f,service,mailbox,state } = await setup(t)
  assert.equal((await mailbox(f.users[0].email)).customer.has_password,false)
  await f.wordpress('import@wp.test','OldPass123')
  const wp = await mailbox('import@wp.test')
  assert.equal((await state(wp.customer.id)).password_verified_source,'wp_imported')
  assert.ok(wp.customer.has_password)
  const migrated = await service.login({email:'import@wp.test',password:'OldPass123'})
  assert.ok(migrated.migrated_legacy_password)
  assert.ok((await state(wp.customer.id)).wp_password_retired_at)
  await service.changePassword(wp.customer.id,{current_password:'OldPass123',new_password:'NativePass123'})
  const restore = () => f.deps.db.run(work => importHistoricalPassword(work,f.deps.native,f.auth as any,wp.customer.id,'import@wp.test','retired'))
  await restore()
  assert.equal(f.providers.some(p=>p.provider==='wordpress' && p.entity_id==='import@wp.test'),false)
  await assert.rejects(service.login({email:'import@wp.test',password:'OldPass123'}),{code:'INVALID_CREDENTIALS'})
  await service.login({email:'import@wp.test',password:'NativePass123'})
  await f.deps.native.removeNativePassword(wp.customer.id)
  await restore()
  assert.equal(f.providers.some(p=>p.entity_id==='import@wp.test'),false)
  const marked = {id:'marked',email:'historical@wp.test',metadata:{source:'wordpress',legacy_id:82}}
  f.users.push(marked)
  await f.deps.native.writePassword(marked.id,marked.email,'Already123')
  assert.equal((await mailbox(marked.email)).customer.has_password,true)
  assert.equal((await state(marked.id)).password_verified_source,'wp_imported')
})

test('MFA blocks a verified reset before consuming the challenge, updating credentials or revoking any session',async t=>{
  const { f,service,row,state } = await setup(t)
  const { id,email } = f.users[0]
  await f.deps.native.writePassword(id,email,'Original123')
  const original = await service.login({email,password:'Original123'})
  await service.requestOtp({email,purpose:'password_reset'},'local')
  await service.drainAuthMailOutbox()
  const code = f.messages.at(-1)!.code
  const before = await state(id)
  const mfa = t.mock.method(f.auth,'listAuthMfa',async()=>[{id:'enabled'}])
  await assert.rejects(service.reset({email,code,new_password:'Updated123'}),{code:'MFA_REQUIRED'})
  assert.equal((await row('SELECT consumed_at FROM d4u_customer_auth_otp')).consumed_at,null)
  assert.deepEqual(await state(id),before)
  await service.checkAccess(decode(original.access_token) as AccountClaims)
  mfa.mock.restore()
  await service.refresh({refresh_token:original.refresh_token})
  await service.login({email,password:'Original123'})
  await service.reset({email,code,new_password:'Updated123'})
})

test('durable outbox delivers outside checked-out connections, fences retries and erases terminal ciphertext',async t=>{
  const { f,pg,row } = await setup(t)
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
  const receipt = await first.requestOtp({email,purpose:'password_reset'},'local')
  assert.deepEqual(await first.requestOtp({email:'unknown@local.test',purpose:'password_reset'},'local'),receipt)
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
  await first.requestOtp({email,purpose:'password_reset'},'local')
  fail=true
  for (let i=0;i<3;i++) {
    // Include the restart interval after a worker claimed the row and exited before sending.
    if (!i) await pg.query("UPDATE d4u_customer_auth_mail_outbox SET status='sending' WHERE status='pending'")
    await pg.query("UPDATE d4u_customer_auth_mail_outbox SET next_retry_at=now() WHERE status IN ('pending','sending')")
    await accountService(deps).drainAuthMailOutbox()
  }
  const exhausted=await row("SELECT * FROM d4u_customer_auth_mail_outbox WHERE purpose='password_reset' AND status='failed'")
  assert.ok(exhausted.attempts===3 && exhausted.payload_ciphertext===null && exhausted.last_error_code==='DELIVERY_UNAVAILABLE')
  await first.requestOtp({email:'expired@local.test',purpose:'password_reset'},'local')
  await pg.query("UPDATE d4u_customer_auth_mail_outbox SET expires_at=now() WHERE status='pending'")
  await restarted.drainAuthMailOutbox()
  assert.equal((await row("SELECT payload_ciphertext FROM d4u_customer_auth_mail_outbox WHERE status='expired'")).payload_ciphertext,null)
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
    assert.equal(Number(stored.grace),5)
    if (variant==='expired') await pg.query("UPDATE d4u_customer_refresh_session SET rotation_grace_until=now()-interval '1 second' WHERE id=$1",[stored.id])
    if (variant==='logout') await another.logout({refresh_token:rotated.refresh_token})
    await assert.rejects(another.refresh({refresh_token:s.refresh_token,device_id:variant==='unbound'?undefined:variant==='other-device'?'other':'phone'}),{code:'SESSION_REVOKED'})
    await assert.rejects(service.checkAccess(decode(rotated.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
    const cleared = await row('SELECT * FROM d4u_customer_refresh_session WHERE id=$1',[stored.id])
    assert.ok(cleared.revoked_at && cleared.rotation_receipt_ciphertext===null && cleared.rotation_grace_until===null)
  }

})

test('persisted deadlines erase secrets without another request or loss of the active successor',async t=>{
  const { f,service,row,pg } = await setup(t)
  const session=await service.google({id_token:'first',device_id:'phone'})
  const rotated=await service.refresh({refresh_token:session.refresh_token,device_id:'phone'})
  const {email}=f.users[0]
  await service.requestOtp({email,purpose:'password_reset'},'local')
  await pg.query("UPDATE d4u_customer_auth_mail_outbox SET expires_at=now()+interval '0.1 seconds' WHERE status='pending'")
  accountService({...f.deps}).resumeExpiryTimers()
  await wait(5200)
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

test('overview groups positive balances by currency and duplicate native customers return a private conflict',async t=>{
  const { f,service,draft,pg } = await setup(t)
  const user = f.users[0]
  for (const [currency,amount] of [['USD',150],['EUR',250],['EUR',20],['CAD',0]] as const) {
    const order=await draft({customer_id:user.id,customer_email:user.email})
    await pg.query('UPDATE d4u_custom_order SET currency_code=$2,product_total_cents=$3,shipping_fee_cents=0 WHERE id=$1',[order.id,currency,amount || 1])
    if (!amount) await pg.query('UPDATE d4u_custom_order SET paid_total_cents=1 WHERE id=$1',[order.id])
  }
  const {custom_orders_summary:summary} = await service.profile(user.id)
  assert.deepEqual(summary.unpaid_balances_by_currency,[{currency_code:'EUR',amount_cents:270},{currency_code:'USD',amount_cents:150}])
  assert.equal(summary.unpaid_balance_cents,undefined)
  f.users.push({...user,id:'private-duplicate'})
  await assert.rejects(service.google({id_token:'first'}),{status:409,code:'IDENTITY_CONFLICT',message:'IDENTITY_CONFLICT'})
})
