import { fixture } from './customization-fixture'
import { decode } from 'jsonwebtoken'
import { accountFixture } from './account-fixture'
import { accountService } from '../src/modules/customer-account/account'
import { GET } from '../src/api/store/account/chat-history/route'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { chatHistory, chatMedia } from '../src/adapters/chat-history'
import type { ChatSources } from '../src/adapters/chat-sources'
import { resolveLocalChatOwner } from '../src/modules/customer-account/chat-owner'
import { accountDatabase } from '../src/modules/customer-account/database'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import { chatFixtureSql } from './chat-fixture'

const url = process.env.CHAT_OWNER_TEST_PG_URL
test('chat ownership across customer and preview reads on '+(url?'PG17':'PGlite'),async t=>{
  // Use a fresh, empty local test database. No native Medusa tables are needed.
  if (url) assert.match(url,/^postgres:\/\/\w+@127\.0\.0\.1:\d{5}\/chat_owner_629$/)
  const pg = url ? new Pool({connectionString:url}) : new PGlite()
  t.after(async()=>{ if (pg instanceof Pool) await pg.end(); else await pg.close() })
  if (pg instanceof Pool) assert.match((await pg.query('SHOW server_version')).rows[0].server_version,/^17\./)
  const exec = async (sql:string) => {
    if (pg instanceof Pool) await pg.query(sql)
    else await pg.exec(sql)
  }
  await exec(`CREATE VIEW customer AS SELECT id,id||'@example.test' AS email,true AS has_account,
    NULL::timestamptz AS deleted_at,NULL::jsonb AS metadata FROM (VALUES ('main'),('alias'),('child'),('old')) v(id)`)
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await exec(String(sql))
  }
  await exec(chatFixtureSql)
  const pool = pg instanceof Pool ? pg : {connect:async()=>({query:pg.query.bind(pg),release(){}})} as unknown as Pool
  let calls = 0
  const source:ChatSources = {workspace:'1',directory:accountDatabase(pool),crm:pg,
    crmId:async()=>{ calls++; return '84002' }}
  const actor = (id:string,audience:'customer'|'staff-preview'='customer')=>({
    id,email:id+'@example.test',family:audience+'-session',audience,secret:'x'.repeat(64),
  })
  const seed = async()=>exec(`
    TRUNCATE d4u_customer_identity,d4u_customer_profile,d4u_flow_order_staging,
      d4u_flow_customer_email,d4u_flow_customer_staging CASCADE;
    INSERT INTO d4u_customer_profile(customer_no,crm_id,status,merged_into_customer_no)
      VALUES ('ROOT','84001','active',null),('CHILD',null,'merged','ROOT');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary,source)
      VALUES ('CID_'||repeat('A',32),'ROOT','main@example.test','main',true,'legacy_flow_migration'),
        ('CID_'||repeat('B',32),'ROOT','alias@example.test',null,false,'admin_manual'),
        ('CID_'||repeat('C',32),'CHILD','child@example.test','child',false,'admin_manual')`)
  await seed()
  for (const audience of ['customer','staff-preview'] as const) for (const id of ['main','alias','child']) {
    await t.test(audience+' '+id+' uses the sole family ID for list, page and media',async()=>{
      const user = actor(id,audience)
      const page = await chatHistory(user,{},source)
      assert.equal(page.messages.length,30)
      assert.doesNotMatch(JSON.stringify(page),/private/)
      const older = await chatHistory(user,{thread:page.selected!,earlier:page.earlier!},source)
      assert.equal(older.messages.length,4)
      const key = page.messages.at(-1)!.media![0].key
      assert.equal((await chatMedia(user,key,source)).type,'image')
      await assert.rejects(chatMedia(actor('old'),key,source),{status:404})
      assert.equal(calls,0)
    })
  }
  await t.test('store route verifies OTP session before reading the local secondary identity',async()=>{
    const {pg:auth} = await fixture()
    try {
      const f = await accountFixture(auth,'login-test')
      Object.assign(f.users[0],{id:'alias',email:'alias@example.test',has_account:true})
      const service = accountService(f.deps)
      await service.requestOtp({email:'alias@example.test'},'local')
      const login = await service.verifyOtp({email:'alias@example.test',code:f.messages.at(-1)!.code})
      const deps = {...f.deps,readChats:(...args:Parameters<typeof chatHistory>)=>chatHistory(args[0],args[1],source)}
      const req = {scope:{resolve:()=>deps},headers:{},query:{},auth_context:decode(login.access_token)}
      let status = 0
      let result:unknown
      const res = {status(value:number){status=value;return this},json(value:unknown){result=value}}
      await GET(req as never,res as never)
      assert.equal(status,200)
      assert.equal((result as {messages:unknown[]}).messages.length,30)
      assert.equal(calls,0)
    } finally { await auth.close() }
  })
  const user = actor('main')
  const key = (await chatHistory(user,{},source)).messages.at(-1)!.media![0].key
  for (const audit of ['clean','no_email','bad_email']) await t.test(audit+' allows verified family mailboxes',async()=>{
    await seed()
    await exec(`UPDATE d4u_customer_profile SET audit_status='${audit}';
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id,audit_status)
        VALUES ('ROOT','84001','${audit==='clean'?'ok':audit}')`)
    for (const id of ['main','alias','child']) {
      const login = actor(id)
      const page = await chatHistory(login,{},source)
      assert.equal(page.messages.length,30)
      assert.equal((await chatMedia(login,page.messages.at(-1)!.media![0].key,source)).type,'image')
    }
    assert.equal(calls,0)
  })
  await t.test('resolved C1 retains revoked rows on another CUS and bypasses stale C1_MULTI_CUS staging snapshot',async()=>{
    for (const audit of ['ok','clean'] as const) {
      await seed()
      await exec(`UPDATE d4u_customer_profile SET audit_status='${audit}' WHERE customer_no='ROOT';
        INSERT INTO d4u_customer_profile(customer_no,crm_id,audit_status) VALUES ('OLD','84002','no_email');
        INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status)
          VALUES ('CID_'||repeat('D',32),'OLD','main@example.test','main','revoked');
        INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84001'),('OLD','84002');
        INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status,crm_id)
          VALUES ('FCE_'||repeat('A',32),'ROOT','main@example.test','main','active','84001'),
            ('FCE_'||repeat('B',32),'OLD','main@example.test','main','revoked','84002');
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,flow_email_normalized,audit_bucket,link_source,issue_flags)
          VALUES ('FS_'||repeat('A',32),'a','a','OLD','a','a','main@example.test','C1_MULTI_CUS','hold','["multi_cus_same_email"]')`)
      assert.deepEqual(
        await resolveLocalChatOwner(source.directory!,{id:'main',email:'main@example.test'}),
        {crm_id:'84001',cus_code:'ROOT'}
      )
      for (const audience of ['customer','staff-preview'] as const) {
        const page = await chatHistory(actor('main',audience),{},source)
        assert.equal(page.messages.length,30)
        assert.doesNotMatch(JSON.stringify(page),/private/)
      }
      assert.equal((await chatMedia(user,key,source)).type,'image')
    }
    // Revoking the active CUS mirror row must still immediately deny.
    await exec("UPDATE d4u_flow_customer_email SET email_status='revoked' WHERE flow_cus_id='ROOT'")
    assert.equal(await resolveLocalChatOwner(source.directory!,{id:'main',email:'main@example.test'}),null)
    assert.deepEqual((await chatHistory(user,{},source)).threads,[])
    await assert.rejects(chatMedia(user,key,source),{status:404})
    assert.equal(calls,0)
  })
  await t.test('unresolved C1 conflicts and non-ok/clean or legacy mailboxes still fail closed',async()=>{
    for (const [name,sql] of Object.entries({
      twoActiveMirrorCus:`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('OLD','84002');
        INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84001'),('OLD','84002');
        INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status,crm_id)
          VALUES ('FCE_'||repeat('A',32),'ROOT','main@example.test','main','active','84001'),
            ('FCE_'||repeat('B',32),'OLD','main@example.test',null,'active','84002');
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
          VALUES ('FS_'||repeat('A',32),'a','a','a','a','main@example.test','C1_MULTI_CUS')`,
      rivalConflictIdentity:`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('OLD','84002');
        INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
          VALUES ('CID_'||repeat('D',32),'OLD','main@example.test','conflict');
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
          VALUES ('FS_'||repeat('A',32),'a','a','a','a','main@example.test','C1_MULTI_CUS')`,
      rootAuditConflict:`UPDATE d4u_customer_profile SET audit_status='conflict' WHERE customer_no='ROOT';
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
          VALUES ('FS_'||repeat('A',32),'a','a','a','a','main@example.test','C1_MULTI_CUS')`,
      rootAuditNoEmailWithC1:`UPDATE d4u_customer_profile SET audit_status='no_email' WHERE customer_no='ROOT';
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
          VALUES ('FS_'||repeat('A',32),'a','a','a','a','main@example.test','C1_MULTI_CUS')`,
    })) {
      await seed()
      await exec(sql)
      assert.equal(await resolveLocalChatOwner(source.directory!,{id:'main',email:'main@example.test'}),null,name)
      for (const audience of ['customer','staff-preview'] as const)
        assert.deepEqual((await chatHistory(actor('main',audience),{},source)).threads,[],name)
      await assert.rejects(chatMedia(user,key,source),{status:404})
      assert.equal(calls,0)
    }
    // Unmigrated/legacy mailbox with C1_MULTI_CUS must never fall through to Flow.
    await seed()
    await exec(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
      VALUES ('FS_'||repeat('B',32),'b','b','b','b','old@example.test','C1_MULTI_CUS')`)
    assert.equal(await resolveLocalChatOwner(source.directory!,{id:'old',email:'old@example.test'}),null)
    assert.deepEqual((await chatHistory(actor('old'),{},source)).threads,[])
    assert.equal(calls,0)
  })
  await t.test('authoritative master crm_id overrides stale staging/fce mappings on root or revoked secondary CUS',async()=>{
    for (const audit of ['ok','clean'] as const) {
      await seed()
      await exec(`UPDATE d4u_customer_profile SET audit_status='${audit}' WHERE customer_no='ROOT';
        INSERT INTO d4u_customer_profile(customer_no,crm_id,audit_status) VALUES ('OLD',NULL,'no_email');
        INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status)
          VALUES ('CID_'||repeat('D',32),'OLD','main@example.test','main','revoked');
        INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id,audit_status)
          VALUES ('ROOT','84002','ok'),('OLD','84001','no_email');
        INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status,crm_id)
          VALUES ('FCE_'||repeat('A',32),'ROOT','main@example.test','main','active','84002'),
            ('FCE_'||repeat('B',32),'OLD','main@example.test','main','revoked','84001')`)
      assert.deepEqual(
        await resolveLocalChatOwner(source.directory!,{id:'main',email:'main@example.test'}),
        {crm_id:'84001',cus_code:'ROOT'}
      )
      for (const audience of ['customer','staff-preview'] as const) {
        const page = await chatHistory(actor('main',audience),{},source)
        assert.equal(page.messages.length,30)
        assert.doesNotMatch(JSON.stringify(page),/private/)
      }
      assert.equal((await chatMedia(user,key,source)).type,'image')
      assert.equal(calls,0)
    }
  })
  await t.test('another active unmerged profile holding the same crm_id strictly fails closed',async()=>{
    await seed()
    await exec(`UPDATE d4u_customer_profile SET audit_status='clean' WHERE customer_no='ROOT';
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84002')`)
    // Drop the partial unique index temporarily to prove chat-owner.ts itself fails closed
    // whenever another active unmerged profile outside the family holds the same crm_id.
    await exec('DROP INDEX IF EXISTS public.idx_d4u_customer_profile_crm')
    try {
      await exec(`INSERT INTO d4u_customer_profile(customer_no,crm_id,status,merged_into_customer_no,audit_status)
        VALUES ('RIVAL','84001','active',NULL,'ok')`)
      assert.equal(await resolveLocalChatOwner(source.directory!,{id:'main',email:'main@example.test'}),null)
      for (const audience of ['customer','staff-preview'] as const) {
        assert.deepEqual((await chatHistory(actor('main',audience),{},source)).threads,[])
      }
      await assert.rejects(chatMedia(user,key,source),{status:404})
      assert.equal(calls,0)
    } finally {
      await exec("DELETE FROM d4u_customer_profile WHERE customer_no='RIVAL'")
      await exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_customer_profile_crm
        ON public.d4u_customer_profile(crm_id) WHERE crm_id IS NOT NULL AND status <> 'merged'`)
    }
  })
  await t.test('clearing the live family ID invalidates profile access and outstanding media',async()=>{
    await seed()
    await exec("INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('CHILD','84001')")
    const file = await chatMedia(user,key,source)
    await exec("UPDATE d4u_flow_customer_staging SET crm_id=null WHERE flow_cus_id='CHILD'")
    await assert.rejects(file.recheck(),{status:404})
    await assert.rejects(chatMedia(user,key,source),{status:404})
    assert.deepEqual((await chatHistory(user,{},source)).threads,[])
    assert.equal(calls,0)
  })
  for (const [name,sql] of Object.entries({
    conflict:"UPDATE d4u_customer_identity SET status='conflict' WHERE is_primary",
    revoked:"UPDATE d4u_customer_identity SET status='revoked' WHERE is_primary",
    hold:"UPDATE d4u_customer_profile SET status='hold' WHERE customer_no='ROOT'",
    audit:"UPDATE d4u_customer_profile SET audit_status='unknown' WHERE customer_no='CHILD'",
    cycle:"UPDATE d4u_customer_profile SET status='merged',merged_into_customer_no='CHILD' WHERE customer_no='ROOT'",
    divergent:"UPDATE d4u_customer_profile SET crm_id='84002' WHERE customer_no='CHILD'",
    invalid:"UPDATE d4u_customer_profile SET crm_id='0' WHERE customer_no='ROOT'",
    reassigned:"UPDATE d4u_customer_identity SET medusa_customer_id='old' WHERE is_primary",
    profileConflict:"UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus'",
    profileOverflow:"UPDATE d4u_customer_profile SET audit_status='multi_email_overflow'",
    mirrorConflict:"INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status,crm_id) VALUES ('ROOT','conflict_multi_cus','84001')",
    mirrorOverflow:"INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status,crm_id) VALUES ('ROOT','multi_email_overflow','84001')",
    pending:"UPDATE d4u_customer_identity SET status='pending' WHERE is_primary",
    familyRevocation:`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
      VALUES ('CID_'||repeat('D',32),'CHILD','main@example.test','revoked')`,
    reusedId:`INSERT INTO d4u_customer_profile(customer_no) VALUES ('OLD');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status)
      VALUES ('CID_'||repeat('D',32),'OLD','old@example.test','main','revoked')`,
    mixedMirror:`UPDATE d4u_customer_profile SET crm_id=null;
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84001'),('CHILD','84002')`,
    mirror:`UPDATE d4u_customer_profile SET audit_status='no_email' WHERE customer_no='ROOT';
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84002')`,
    otherRoot:"INSERT INTO d4u_customer_profile(customer_no,primary_medusa_customer_id) VALUES ('OTHER','main')",
    c1UnresolvedMirror:`INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('OLD','84002');
      INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('ROOT','84001'),('OLD','84002');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status,crm_id)
        VALUES ('FCE_'||repeat('A',32),'ROOT','main@example.test','active','84001'),
          ('FCE_'||repeat('B',32),'OLD','main@example.test','conflict_multi_cus','84002');
      INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,order_no,status,flow_email_normalized,audit_bucket)
        VALUES ('FS_'||repeat('A',32),'a','a','a','a','main@example.test','C1_MULTI_CUS')`,
  })) await t.test(name+' denies without fallback',async()=>{
    await seed()
    const file = await chatMedia(user,key,source)
    await exec(sql)
    await assert.rejects(file.recheck(),{status:404})
    for (const audience of ['customer','staff-preview'] as const)
      assert.deepEqual((await chatHistory(actor('main',audience),{},source)).threads,[])
    await assert.rejects(chatMedia(user,key,source),{status:404})
    assert.equal(calls,0)
  })
  await seed()
  await t.test('sole retained child ID works but cannot belong to another root',async()=>{
    await exec("UPDATE d4u_customer_profile SET crm_id=CASE WHEN customer_no='CHILD' THEN '84001' END")
    assert.equal((await chatHistory(user,{},source)).messages.length,30)
    await exec("INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('OTHER','84001')")
    assert.deepEqual((await chatHistory(user,{},source)).threads,[])
    assert.equal(calls,0)
  })
  await seed()
  await t.test('revocation while the CRM query is in flight discards the page',async()=>{
    const crm:ChatSources['crm'] = {async query<T extends Record<string,unknown>>(sql:string,params?:unknown[]) {
      const page = await source.crm.query<T>(sql,params)
      await exec("UPDATE d4u_customer_identity SET status='revoked' WHERE is_primary")
      return page
    }}
    assert.deepEqual((await chatHistory(user,{},{...source,crm})).threads,[])
    assert.equal(calls,0)
  })
  await seed()
  await exec("UPDATE d4u_customer_profile SET crm_id=null")
  for (const id of ['main','old']) await t.test(id+' clean fallback uses only current mailbox',async()=>{
    const before = calls
    const login = actor(id)
    const fallback = {...source,crmId:async (email:string)=>{calls++;assert.equal(email,login.email);return '84001'}}
    assert.equal((await chatHistory(login,{},fallback)).messages.length,30)
    assert.equal(calls,before+1)
    for (const crmId of [async()=>null,async()=>{throw new Error('offline')}])
      assert.deepEqual((await chatHistory(login,{},{...source,crmId})).threads,[])
  })
  await exec("INSERT INTO d4u_customer_profile(customer_no,crm_id) VALUES ('OTHER','84002')")
  assert.deepEqual((await chatHistory(user,{},source)).threads,[])
})
