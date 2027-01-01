import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { decode } from 'jsonwebtoken'
import { fixture } from './customization-fixture'
import { accountFixture } from './account-fixture'
import { accountService } from '../src/modules/customer-account/account'
import type { Row } from '../src/modules/customization/store'
import type { AccountDatabase } from '../src/modules/customer-account/database'
import type { AccountClaims } from '../src/modules/customer-account/sessions'
import { scryptPasswordOps } from '../src/lib/auth/scrypt-password'
import { issueOtp } from '../src/modules/customer-account/otp'

async function setup(t:TestContext) {
  const { pg }=await fixture()
  t.after(()=>pg.close())
  const f=await accountFixture(pg,'local-only')
  const { id,email }=f.users[0]
  const service=accountService(f.deps)
  const resetProof=()=>pg.transaction(tx=>issueOtp(tx,f.deps.secret,email,'password_reset','fixture'))
  const cool=()=>pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'")
  return {pg,f,service,id,email,resetProof,cool}
}

test('every anonymous password branch runs the configured scrypt check, including dummy checks',async t=>{
  const {f,service,id,email}=await setup(t)
  const check=t.mock.method(scryptPasswordOps,'verifyScryptPassword')
  const denied={status:401,code:'INVALID_CREDENTIALS',message:'INVALID_CREDENTIALS'}
  const login=(email:string)=>service.login({email,password:'Wrong123'})
  await assert.rejects(login('missing@example.test'),denied)
  await assert.rejects(login(email),denied)
  await f.wordpress('archived@example.test','Wrong123')
  await assert.rejects(login('archived@example.test'),denied)
  await f.deps.native.writePassword(id,email,'RealPass123')
  await assert.rejects(login(email),denied)
  f.users.push({...f.users[0],id:'duplicate'})
  await assert.rejects(service.login({email,password:'RealPass123'}),denied)
  assert.equal(check.mock.callCount(),5)
  for (const call of check.mock.calls.slice(0,3)) assert.equal(call.arguments[0],undefined)
  assert.ok(typeof check.mock.calls[3].arguments[0] === 'string')
  const find=t.mock.method(f.deps.native,'find')
  await assert.rejects(service.reset({email,code:'000000',new_password:'Other123'}),{code:'INVALID_OR_EXPIRED_CODE'})
  assert.equal(find.mock.callCount(),0)
})

test('owner drift and a failing revocation transaction leave the reset proof and prior session intact',async t=>{
  const {pg,f,id,email,service,resetProof}=await setup(t)
  await f.deps.native.writePassword(id,email,'Original123')
  const before=await service.login({email,password:'Original123'})
  const {code}=await resetProof()
  const input={email,code,new_password:'ResetPass123'}
  const drift=t.mock.method(f.deps.native,'ensure',async()=>({id:'different',has_account:true}))
  await assert.rejects(service.reset(input),{code:'IDENTITY_CONFLICT'})
  drift.mock.restore()
  await pg.exec(`CREATE FUNCTION fail_revoke() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER fail_revoke BEFORE UPDATE ON d4u_customer_refresh_session FOR EACH ROW EXECUTE FUNCTION fail_revoke()`)
  await assert.rejects(service.reset(input),/injected/)
  assert.equal((await pg.query<Row>('SELECT consumed_at FROM d4u_customer_auth_otp')).rows[0].consumed_at,null)
  await service.checkAccess(decode(before.access_token) as AccountClaims)
  await pg.exec('ALTER TABLE d4u_customer_refresh_session DISABLE TRIGGER fail_revoke')
  assert.equal((await service.reset(input)).customer.id,id)
  await assert.rejects(service.checkAccess(decode(before.access_token) as AccountClaims),{code:'SESSION_REVOKED'})
  await assert.rejects(service.login({email,password:'Original123'}),{code:'INVALID_CREDENTIALS'})
})

test('provider failure keeps a blank native identity passwordless and a fresh first-password proof can retry',async t=>{
  const {f,email,id,service,cool}=await setup(t)
  await service.requestOtp({email},'fixture')
  const old=await service.verifyOtp({email,code:f.messages.at(-1)!.code})
  const family=(decode(old.access_token) as AccountClaims).app_metadata!.d4u_family_id
  await service.passwordOtp(id,'fixture')
  const input={code:f.messages.at(-1)!.code,new_password:'FirstPass123',keep_current_device:true}
  const origQuery=f.nativePg.query.bind(f.nativePg)
  const fault=t.mock.method(f.nativePg,'query',async (sql:string,params?:unknown[])=>{
    if (sql.includes('UPDATE public.provider_identity')) return {rows:[]}
    return origQuery(sql,params)
  })
  await assert.rejects(service.changePassword(id,input,family),{code:'IDENTITY_UNAVAILABLE'})
  fault.mock.restore()
  assert.equal((await service.profile(id)).has_password,false)
  await service.checkAccess(decode(old.access_token) as AccountClaims)
  await assert.rejects(service.changePassword(id,input,family),{code:'INVALID_OR_EXPIRED_CODE'})
  await assert.rejects(service.passwordOtp(id,'fixture'),{status:429})
  await cool()
  await service.passwordOtp(id,'fixture')
  await service.changePassword(id,{...input,code:f.messages.at(-1)!.code},family)
  assert.equal((await service.login({email,password:input.new_password})).customer.id,id)
  assert.equal(f.providers.length,1)
})

test('a lost credential ledger acknowledgement retries safely, failed changes and session issuance remain recoverable',async t=>{
  const {f,email,id,service,resetProof,cool}=await setup(t)
  let lost=0
  const db:AccountDatabase={run:fn=>f.deps.db.run(work=>fn({...work,async query<T extends Row>(sql:string,params?:any[]){
    const result=await work.query<T>(sql,params)
    if (sql.includes('password_verified_at') && lost++===0) throw new Error('lost acknowledgement')
    return result
  }}))}
  const first=await accountService({...f.deps,db}).reset({email,code:(await resetProof()).code,new_password:'Original123'})
  assert.equal(lost,2)
  const origQuery=f.nativePg.query.bind(f.nativePg)
  const fault=t.mock.method(f.nativePg,'query',async (sql:string,params?:unknown[])=>{
    if (sql.includes('UPDATE public.provider_identity')) return {rows:[]}
    return origQuery(sql,params)
  })
  const change={current_password:'Original123',new_password:'Changed123'}
  await assert.rejects(service.changePassword(id,change),{code:'IDENTITY_UNAVAILABLE'})
  fault.mock.restore()
  await assert.rejects(service.refresh({refresh_token:first.refresh_token}),{code:'SESSION_REVOKED'})
  await service.login({email,password:change.current_password})
  await service.changePassword(id,change)
  const active=await service.login({email,password:change.new_password})
  await cool()
  const input={email,code:(await resetProof()).code,new_password:'AfterReset123'}
  const jwt=t.mock.method(f.deps.native,'jwt',async()=>{throw new Error('injected signing failure')})
  await assert.rejects(service.reset(input),/injected signing failure/)
  jwt.mock.restore()
  await assert.rejects(service.reset(input),{code:'INVALID_OR_EXPIRED_CODE'})
  await assert.rejects(service.refresh({refresh_token:active.refresh_token}),{code:'SESSION_REVOKED'})
  const recovered=await service.login({email,password:input.new_password})
  assert.equal(recovered.customer.active_session_count,1)
})
