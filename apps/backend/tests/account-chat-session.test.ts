import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode, verify } from 'jsonwebtoken'
import { fixture } from './customization-fixture'
import { accountFixture } from './account-fixture'
import { accountService } from '../src/modules/customer-account/account'
import { POST } from '../src/api/store/account/chat-session/route'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import { liveChatClaims, chatSessionResponse } from '../src/shared/contracts/live-chat'

test('POST /store/account/chat-session verifies the actor and keeps Flow decisions read-only',async t=>{
  const env = {...process.env}
  t.after(()=>{ process.env = env })
  const {pg} = await fixture()
  t.after(()=>pg.close())
  const f = await accountFixture(pg,'local-test')
  Object.assign(f.users[0],{email:'demo.phase4@test.365d4u.com',has_account:true,first_name:'Ali'})
  const service = accountService(f.deps)
  await service.requestOtp({email:'demo.phase4@test.365d4u.com'},'local')
  const login = await service.verifyOtp({email:'demo.phase4@test.365d4u.com',code:f.messages.at(-1)!.code})
  await pg.exec(`CREATE VIEW customer AS SELECT 'cus_account'::text id,'demo.phase4@test.365d4u.com'::text email,
    true has_account,NULL::timestamptz deleted_at,NULL::jsonb metadata`)
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.exec(String(sql))
  }
  const secret = 'test-only'.repeat(6)
  process.env.LIVE_CHAT_JWT_SECRET = secret
  process.env.LIVE_CHAT_API_BASE_URL = 'https://example.test/chat'
  delete process.env.FLOW_STUDIO_ORDERS_TOKEN
  const http = t.mock.method(globalThis,'fetch',async()=>assert.fail('Unexpected HTTP request'))
  const deps = f.deps
  const auth = decode(login.access_token)
  async function request(expected:number,claims:unknown=auth,enabled=true) {
    const req = {scope:{resolve:(key:string)=>key==='logger'?console:deps},auth_context:claims,body:{medusa_customer_id:'another'}}
    let status = 0
    let body:unknown
    const res = {status(n:number){status=n;return this},json(v:unknown){body=v},setHeader(k:string,v:string){
      assert.equal(k,'Cache-Control'); assert.match(v,/no-store/)
    }}
    await POST(req as never,res as never)
    assert.equal(status,expected,JSON.stringify(body))
    if (expected!==200) { assert.doesNotMatch(JSON.stringify(body),/token/); return }
    const session = chatSessionResponse.parse(body)
    assert.equal(session.enabled,enabled)
    if (!session.enabled) return
    const decoded = liveChatClaims.parse(verify(session.token,secret,{algorithms:['HS256']}))
    assert.equal(decoded.exp-decoded.iat,600)
    assert.equal(decoded.sub,'cus_account')
    assert.equal(decoded.login_email,'demo.phase4@test.365d4u.com')
    assert.equal(decoded.verified_email,decoded.allow_crm_history?'demo.phase4@test.365d4u.com':null)
    return decoded
  }
  async function restricted(claims:unknown=auth) {
    const result = await request(200,claims)
    assert.equal(result?.allow_crm_history,false)
    assert.equal(result?.flow_crm_id,null)
    assert.equal(result?.cus_code,null)
    assert.equal(result?.verified_email,null)
  }
  await t.test('guest and preview actors rejected',async()=>{
    await request(401,null)
    await request(401,{actor_type:'user',actor_id:'admin'})
    await request(401,{actor_type:'customer',actor_id:'cus_account',app_metadata:{d4u_account_access:true}})
    await restricted({actor_type:'customer',actor_id:'cus_account',auth_identity_id:'native',app_metadata:{}})
  })
  await t.test('unverified native login exposes only the normalized login email for display',async()=>{
    const previous = f.users[0].email
    try {
      f.users[0].email = ' Demo.Phase4@TEST.365D4U.COM '
      await restricted({actor_type:'customer',actor_id:'cus_account',auth_identity_id:'native',app_metadata:{}})
    } finally { f.users[0].email = previous }
  })
  await t.test('only a fully unconfigured service is disabled',async()=>{
    delete process.env.LIVE_CHAT_JWT_SECRET
    await request(503)
    delete process.env.LIVE_CHAT_API_BASE_URL
    await request(200,auth,false)
    process.env.LIVE_CHAT_JWT_SECRET = secret
    await request(503)
    process.env.LIVE_CHAT_API_BASE_URL = 'http://example.test/chat'
    await request(503)
    process.env.LIVE_CHAT_API_BASE_URL = 'https://example.test/chat'
  })
  await t.test('verified web-only customer has null CRM',async()=>{
    const claims = await request(200)
    assert.equal(claims?.flow_crm_id,null)
    assert.equal(claims?.cus_code,null)
    assert.equal(claims?.allow_crm_history,true)
    assert.equal(http.mock.callCount(),0)
  })
  await pg.exec(`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('CUS1',NULL);
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id)
      VALUES ('CID_'||repeat('A',32),'CUS1','demo.phase4@test.365d4u.com','cus_account')`)
  await t.test('unverified emailpass cannot grant history, verified new account needs no Flow token',async()=>{
    await f.deps.native.writePassword('cus_account','demo.phase4@test.365d4u.com','Test-password-123')
    await restricted()
    await pg.exec(`INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source,password_verified_at)
      VALUES ('cus_account','account_verified',now()) ON CONFLICT(customer_id)
      DO UPDATE SET password_verified_source='account_verified',password_verified_at=now()`)
    const claims = await request(200)
    assert.equal(claims?.allow_crm_history,true)
    assert.equal(claims?.flow_crm_id,null)
    assert.equal(claims?.cus_code,null)
    assert.equal(http.mock.callCount(),0)
  })
  await t.test('existing family signs its sole approved ID',async()=>{
    await pg.exec("UPDATE d4u_customer_profile SET crm_id='84001'")
    const claims = await request(200)
    assert.equal(claims?.allow_crm_history,true)
    assert.equal(claims?.flow_crm_id,'84001')
    assert.equal(claims?.cus_code,'CUS1')
  })
  await t.test('an unverified linked mailbox with a valid local CRM id is web-only',async()=>{
    await pg.exec(`INSERT INTO d4u_customer_auth_identity
      (id,customer_id,provider,provider_subject,email_normalized,email_verified)
      VALUES ('test','cus_account','google','subject','demo.phase4@test.365d4u.com',false)`)
    await restricted()
    await pg.exec("UPDATE d4u_customer_auth_identity SET email_verified=true WHERE id='test'")
  })
  await t.test('resolved C1 ignores stale C1_MULTI_CUS order staging while unresolved conflicts stay web-only',async()=>{
    await pg.exec(`UPDATE d4u_customer_profile SET crm_id='84001',audit_status='clean' WHERE customer_no='CUS1';
      INSERT INTO d4u_customer_profile(customer_no,crm_id,audit_status) VALUES ('CUS_OLD','84002','no_email');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status)
        VALUES ('CID_'||repeat('B',32),'CUS_OLD','demo.phase4@test.365d4u.com','cus_account','revoked');
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('CUS1','84001'),('CUS_OLD','84002');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status,crm_id)
        VALUES ('FCE_'||repeat('A',32),'CUS1','demo.phase4@test.365d4u.com','cus_account','active','84001'),
          ('FCE_'||repeat('B',32),'CUS_OLD','demo.phase4@test.365d4u.com','cus_account','revoked','84002');
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,flow_email_normalized,audit_bucket,link_source,issue_flags)
        VALUES ('FS_'||repeat('A',32),'stale-c1','p1','CUS_OLD','CD1','New','demo.phase4@test.365d4u.com','C1_MULTI_CUS','hold','["multi_cus_same_email"]')`)
    const resolved = await request(200)
    assert.equal(resolved?.allow_crm_history,true)
    assert.equal(resolved?.flow_crm_id,'84001')
    assert.equal(resolved?.cus_code,'CUS1')

    await pg.exec("UPDATE d4u_customer_identity SET status='conflict' WHERE customer_no='CUS_OLD'")
    await restricted()
    await pg.exec("UPDATE d4u_customer_identity SET status='revoked' WHERE customer_no='CUS_OLD'")
    await pg.exec("UPDATE d4u_flow_customer_email SET email_status='active' WHERE flow_cus_id='CUS_OLD'")
    await restricted()
    await pg.exec("DELETE FROM d4u_flow_order_staging; DELETE FROM d4u_flow_customer_email; DELETE FROM d4u_flow_customer_staging; DELETE FROM d4u_customer_identity WHERE customer_no='CUS_OLD'; DELETE FROM d4u_customer_profile WHERE customer_no='CUS_OLD'; UPDATE d4u_customer_profile SET audit_status='ok' WHERE customer_no='CUS1'")
  })
  await t.test('conflict, revoked identity and cleared staging ID only grant web chat',async()=>{
    await pg.exec("UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus'")
    await restricted()
    await pg.exec("UPDATE d4u_customer_profile SET audit_status='ok'; UPDATE d4u_customer_identity SET status='revoked'")
    await restricted()
    await pg.exec("UPDATE d4u_customer_identity SET status='active'; INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS1')")
    await restricted()
    await pg.exec("UPDATE d4u_customer_profile SET crm_id=NULL")
    await restricted()
    await pg.exec("UPDATE d4u_customer_profile SET crm_id='84001'")
    assert.equal(http.mock.callCount(),0)
    assert.equal((await pg.query<{crm_id:string}>('SELECT crm_id FROM d4u_customer_profile')).rows[0].crm_id,'84001')
  })
  await t.test('revoked session remains unauthorized even for web-only chat',async()=>{
    await pg.exec('UPDATE d4u_customer_refresh_session SET revoked_at=now()')
    await request(401)
  })
})
