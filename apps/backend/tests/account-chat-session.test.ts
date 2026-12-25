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
  const {pg} = await fixture()
  t.after(()=>pg.close())
  const f = await accountFixture(pg,'local-test')
  Object.assign(f.users[0],{has_account:true,first_name:'Ali'})
  const service = accountService(f.deps)
  await service.requestOtp({email:'pre@account.test'},'local')
  const login = await service.verifyOtp({email:'pre@account.test',code:f.messages.at(-1)!.code})
  await pg.exec(`CREATE VIEW customer AS SELECT 'cus_account'::text id,'pre@account.test'::text email,
    true has_account,NULL::timestamptz deleted_at,NULL::jsonb metadata`)
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.exec(String(sql))
  }
  const secret = 'test-only'.repeat(6)
  process.env.LIVE_CHAT_JWT_SECRET = secret
  process.env.LIVE_CHAT_API_BASE_URL = 'https://example.test/chat'
  let calls = 0
  const deps = {...f.deps,lookupChatCrm:async()=>{ calls++; return null }}
  const auth = decode(login.access_token)
  async function request(expected:number,claims:unknown=auth) {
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
    assert.ok(session.enabled)
    const decoded = liveChatClaims.parse(verify(session.token,secret,{algorithms:['HS256']}))
    assert.equal(decoded.exp-decoded.iat,600)
    assert.equal(decoded.sub,'cus_account')
    assert.equal(decoded.verified_email,'pre@account.test')
    return decoded
  }
  await t.test('guest and preview actors rejected',async()=>{
    await request(401,null)
    await request(401,{actor_type:'user',actor_id:'admin'})
    await request(403,{actor_type:'customer',actor_id:'cus_account',app_metadata:{}})
  })
  await t.test('verified web-only customer has null CRM',async()=>{
    assert.equal((await request(200))?.flow_crm_id,null)
    assert.equal(calls,1)
  })
  await pg.exec(`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('CUS1','84001');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id)
      VALUES ('CID_'||repeat('A',32),'CUS1','pre@account.test','cus_account')`)
  await t.test('existing family signs its sole approved ID',async()=>{
    const claims = await request(200)
    assert.equal(claims?.flow_crm_id,'84001')
    assert.equal(claims?.cus_code,'CUS1')
  })
  await t.test('conflict, revoked identity and cleared staging ID never fall back to new customer',async()=>{
    await pg.exec("UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus'")
    await request(409)
    await pg.exec("UPDATE d4u_customer_profile SET audit_status='ok'; UPDATE d4u_customer_identity SET status='revoked'")
    await request(409)
    await pg.exec("UPDATE d4u_customer_identity SET status='active'; INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS1')")
    await request(409)
    await pg.exec("UPDATE d4u_customer_profile SET crm_id=NULL")
    await request(409)
    await pg.exec("UPDATE d4u_customer_profile SET crm_id='84001'")
    assert.equal(calls,1)
    assert.equal((await pg.query<{crm_id:string}>('SELECT crm_id FROM d4u_customer_profile')).rows[0].crm_id,'84001')
  })
})
