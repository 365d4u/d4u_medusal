// PATH must include PG17. Run node --require ts-node/register --test tests/live-chat-order-gate.pg.cjs
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {createHash,randomUUID} = require('node:crypto')
const {Pool} = require('pg')
const {verify} = require('jsonwebtoken')
const {accountFixture} = require('./account-fixture')
const {accountDatabase} = require('../src/modules/customer-account/database')
const {GET:profile} = require('../src/api/store/account/profile/route')
const {POST:session} = require('../src/api/store/account/chat-session/route')
const {GET:info} = require('../src/api/store/account/chat-notice/[token]/route')
const {POST:guest} = require('../src/api/store/account/chat-notice/[token]/guest-session/route')

test('PG17 order support eligibility and full vs guest sessions',async t=>{
  const pg = (cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
  assert.match(pg('initdb','--version'),/ 17\./)
  const dir = mkdtempSync('/tmp/chat-gate-')
  pg('initdb','-D',dir+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C','--no-sync')
  pg('pg_ctl','-D',dir+'/db','-l',dir+'/pg.log','-o',"-F -h '' -k "+dir,'-w','start')
  const db = new Pool({host:dir,user:'postgres',database:'postgres',port:5432})
  const env = {...process.env}
  t.after(async()=>{
    process.env = env
    await db.end()
    pg('pg_ctl','-D',dir+'/db','-m','immediate','stop')
    rmSync(dir,{recursive:true,force:true})
  })
  const secret = 'test-only'.repeat(6)
  Object.assign(process.env,{LIVE_CHAT_JWT_SECRET:secret,MEDUSA_INTERNAL_WEBHOOK_SECRET:secret,
    LIVE_CHAT_API_BASE_URL:'http://127.0.0.1:4123',LIVE_CHAT_INTERNAL_API_BASE_URL:''})
  const f = await accountFixture(db,secret)
  f.users[0].has_account = true
  f.deps.db = accountDatabase(db)
  await db.query(`CREATE TABLE customer(id text,email text,has_account bool,deleted_at timestamptz,metadata jsonb);
    INSERT INTO customer VALUES ('cus_account','pre@account.test',true),('child','child@example.test',true);
    CREATE TABLE d4u_custom_order(customer_id text,deleted_at timestamptz,status text,medusa_order_id text);
    CREATE TABLE "order"(id text,customer_id text,deleted_at timestamptz,is_draft_order bool,status text,metadata jsonb);
    CREATE TABLE provider_identity(auth_identity_id text,deleted_at timestamptz,provider text,entity_id text);
    CREATE TABLE auth_identity(id text,deleted_at timestamptz,app_metadata jsonb);
    CREATE TABLE d4u_payment_intent(customer_id text,owner_email text,payer_email text,status text,clearing_kind text)`)
  for (const version of ['20261223010000','20261223051700','20261223052300','20261229220000']) {
    const name = 'Migration'+version
    const Migration = require('../src/modules/customer-account/migrations/'+name)[name]
    const migration = new Migration(null,null)
    await migration.up()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  await db.query(`CREATE TABLE d4u_order(id text,customer_no text,deleted_at timestamptz,is_test bool DEFAULT false,
      status text,detail_json jsonb,origin text,medusa_order_id text);
    INSERT INTO d4u_customer_profile(customer_no,status,merged_into_customer_no)
      VALUES ('ROOT','active',null),('CHILD','merged','ROOT');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary)
      VALUES ('CID_'||repeat('A',32),'ROOT','pre@account.test','cus_account',true),
        ('CID_'||repeat('B',32),'CHILD','child@example.test','child',false)`)
  const token = 'x'.repeat(43)
  const hash = s=>createHash('sha256').update(s).digest('hex')
  async function call(route,expected=200) {
    const req = {scope:{resolve:k=>k==='accountDependencies'?f.deps:console},body:{},is:()=>true,
      params:{token},query:{guest:'1'}}
    if (route===session || route===profile)
      req.auth_context = {actor_type:'customer',actor_id:'cus_account',auth_identity_id:'native'}
    let status,body
    await route(req,{status(n){status=n;return this},json(v){body=v},setHeader(){}})
    assert.equal(status,expected,JSON.stringify(body))
    return body
  }
  async function check(eligible) {
    assert.equal((await call(profile)).live_chat_eligible,eligible)
    const result = await call(session,eligible?200:403)
    if (eligible) assert.equal(verify(result.token,secret).sub,'cus_account')
    else assert.deepEqual(result,{code:'LIVE_CHAT_ORDER_REQUIRED',
      message:'Order Support Chat is available for customers with an order.'})
  }
  delete process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED
  await check(true)
  process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED = 'true'
  await check(false)
  await db.query(`INSERT INTO d4u_order(customer_no,status,is_test,deleted_at) VALUES
    ('ROOT','draft',false,null),('ROOT',' Cancelled ',false,null),('ROOT','canceled',false,null),
    ('ROOT','review',false,null),('ROOT','hold',false,null),('ROOT','completed',true,null),
    ('ROOT','active',false,now()),('OTHER','active',false,null);
    INSERT INTO "order" VALUES ('n','cus_account',null,false,'canceled');
    INSERT INTO d4u_payment_intent VALUES ('child',null,'x@example.test','created'),
      ('other','other@example.test','pre@account.test','settled')`)
  await check(false)
  await db.query("INSERT INTO d4u_order(id,customer_no,status) VALUES ('o','CHILD','completed')")
  await check(true)
  await db.query("UPDATE d4u_customer_identity SET status='conflict' WHERE customer_no='CHILD'")
  await check(false)
  await db.query(`UPDATE d4u_customer_identity SET status='active';
    DELETE FROM d4u_order; UPDATE "order" SET customer_id='child',status='pending'`)
  await check(true)
  await db.query('DELETE FROM "order"; DELETE FROM d4u_payment_intent')
  for (const values of [['cus_account',null,'x@example.test','awaiting_clearing','ocean_80000'],
    ['child',null,'x@example.test','captured_pending_fulfillment',null],
    ['cc_gd_pending','pre@account.test','x@example.test','awaiting_clearing','ocean_80000'],
    [null,' CHILD@example.test ','x@example.test','settled',null],
    [null,null,'pre@account.test','settled',null]]) {
    await db.query('INSERT INTO d4u_payment_intent VALUES ($1,$2,$3,$4,$5)',values)
    await check(true)
    await db.query('DELETE FROM d4u_payment_intent')
  }
  await db.query(`INSERT INTO d4u_live_chat_outbound_delivery
    (id,idempotency_key,medusa_customer_id,automation_origin,order_id,payload_snapshot_json,status,
      chat_message_id,chat_external_message_id,sent_at)
    VALUES ('d','event','cus_account','order_progress_notice','o',
      '{"medusa_customer_id":"cus_account","automation_origin":"order_progress_notice","idempotency_key":"event"}',
      'sent','msg',$1,now())`,['wlc_sys_'+hash('event')])
  await check(true)
  await db.query("UPDATE d4u_live_chat_outbound_delivery SET status='queued'")
  await check(false)
  await db.query(`INSERT INTO d4u_chat_notice_link
    (id,token_hash,delivery_id,medusa_customer_id,chat_message_id,automation_origin,expires_at)
    VALUES ($1,$2,'d','cus_account','msg','order_progress_notice',now()+interval '7 days')`,[randomUUID(),hash(token)])
  await check(true)
  await db.query('UPDATE d4u_chat_notice_link SET revoked_at=now()')
  await check(false)
  process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED = 'false'
  await check(true)
  process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED = 'true'
  await db.query(`UPDATE d4u_chat_notice_link SET revoked_at=null;
    UPDATE d4u_live_chat_outbound_delivery SET status='sent';
    INSERT INTO d4u_order(id,customer_no,status) VALUES ('o','ROOT','active')`)
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:204}))
  assert.equal((await call(info)).guest_access_mode,'guest_ready')
  assert.equal(verify((await call(guest)).token,secret).purpose,'notice_guest_chat')
  await db.query("UPDATE d4u_order SET customer_no='OTHER'")
  assert.equal((await call(info)).guest_access_mode,'unavailable')
  assert.equal((await call(guest,409)).code,'NOTICE_UNAVAILABLE')
})
