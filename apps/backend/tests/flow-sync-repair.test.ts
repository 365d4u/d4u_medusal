import assert from 'node:assert/strict'
import { test,type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { localSite } from './flow-sync-fixture'
import { flowBatch } from '../src/shared/contracts'
import type { Connection } from '../src/modules/customization/store'
import { applyFlowBatch } from '../src/modules/customer-account/flow-sync'
import { insertSilentCustomers } from '../src/modules/customer-account/silent-accounts'
import { customerOrderAccess } from '../src/modules/customer-account/customer-root'
import { manualProgressOrders,progressOwner,type ProgressOrder } from '../src/modules/customer-account/progress-owner'
import { accountSchemaV7 } from '../src/modules/customer-account/schema-v7'
import { accountSchemaV8 } from '../src/modules/customer-account/schema-v8'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import { Migration20261223052301 } from '../src/modules/customer-account/migrations/Migration20261223052301'
import { Migration20261225021500 } from '../src/modules/customer-account/migrations/Migration20261225021500'

const blocked=['password','google','session','credential','otp','auth','native','history','unowned',
  'verified','unknown','multiple','extra']
const pairs=[
  ['free','CUS001771','CUS014164'],['kept','CUS001836','CUS001829'],
  ['shell','CUS014481','CUS014495'],['same','CUS100000','CUS100001'],
  ...blocked.map((key,n)=>[key,'CUS2000'+n,'CUS3000'+n]),
].map(([key,old,cus])=>({key,old,cus,email:key+'@example.test'}))

async function exercise(t:TestContext,db:Connection,exec:(sql:string)=>Promise<unknown>,
  apply:(input:object,status?:number)=>Promise<unknown>) {
  const one=async(sql:string,...args:string[])=>(await db.query(sql,args)).rows[0]
  const read=async()=> (await db.query(`SELECT customer_no,i.status,i.medusa_customer_id,p.audit_status,p.primary_medusa_customer_id
    FROM d4u_customer_identity i JOIN d4u_customer_profile p USING(customer_no) ORDER BY customer_no`)).rows
  const state=()=>one(`SELECT ${['customer','d4u_customer_identity','d4u_customer_profile','d4u_order',
    'd4u_flow_customer_email','provider_identity','d4u_customer_auth_identity'].map(table=>
    `(SELECT md5(string_agg(row_to_json(r)::text,',' ORDER BY row_to_json(r)::text)) FROM ${table} r) AS ${table}`).join(',')}`)
  await insertSilentCustomers(db,pairs.filter(p=>p.key!=='free').map(({key,email,cus,old})=>({
    id:key,email,cus:['same','kept'].includes(key)?cus:old,
  })),'fixture-982','flow-sync-v1')
  for (const {key,old,cus,email} of pairs) {
    const prior=['free','kept'].includes(key)?null:key
    const owner=['same','kept'].includes(key)?key:null
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status,primary_medusa_customer_id)
      VALUES ($1,'legacy_flow_migration',CASE WHEN $3='kept' THEN 'clean' ELSE 'no_email' END,
        CASE WHEN $3 IN ('same','unknown') THEN NULL ELSE $4 END),
        ($2,'legacy_flow_migration',CASE WHEN $3='kept' THEN 'clean' ELSE 'conflict_multi_cus' END,$5)`,
      [old,cus,key,prior,owner])
    await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source,medusa_customer_id,verified_at)
      VALUES ('CID_'||upper(md5($1)),$1,$3,CASE WHEN $6='multiple' THEN 'conflict' ELSE 'revoked' END,
        'flow',$4,CASE WHEN $6='verified' THEN now() END),
        ('CID_'||upper(md5($2)),$2,$3,'conflict','flow',$5,NULL)`,[old,cus,email,prior,owner,key])
  }
  const old=(key:string)=>pairs.find(p=>p.key===key)!.old
  await exec(`
    INSERT INTO d4u_customer_profile(customer_no,source,audit_status) VALUES
      ('CUS000529','legacy_flow_migration','clean'),('CUS001725','legacy_flow_migration','clean'),
      ('CUS999','legacy_flow_migration','no_email'),('LOCAL','website','clean');
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status,source,medusa_customer_id)
      VALUES ('CID_'||upper(md5('extra')),'CUS999','extra@example.test','revoked','flow','different');
    INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status)
      VALUES ('CUS014481','no_email'),('CUS014495','conflict_multi_cus');
    INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status,linked_customer_id)
      SELECT 'FCE_'||upper(md5(customer_no)),customer_no,email_normalized,'conflict_multi_cus',medusa_customer_id
      FROM d4u_customer_identity WHERE email_normalized='shell@example.test';
    UPDATE customer SET metadata=NULL WHERE id='unknown';
    INSERT INTO auth_identity(id,app_metadata) VALUES ('login','{"customer_id":"password"}'),('jwt','{"customer_id":"auth"}');
    INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata)
      VALUES ('pass','password@example.test','customer-emailpass','login','{"password":"keep"}');
    INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
      VALUES ('google','google','google','keep','google@example.test');
    INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash) VALUES ('s','session','f','h');
    INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source) VALUES ('credential','account_verified');
    INSERT INTO d4u_customer_auth_otp(id,email_normalized,purpose,code_hash,consumed_at,expires_at)
      VALUES ('otp','otp@example.test','login','h',now(),now());
    INSERT INTO "order"(id,customer_id,currency_code) VALUES ('native','native','usd');
    INSERT INTO d4u_order(id,order_no,origin,title,status,customer_no,deleted_at)
      SELECT n,n,'legacy_flow',n,CASE WHEN n='cancelled' THEN n ELSE 'active' END,
        CASE WHEN n='history' THEN '${old('history')}' WHEN n LIKE 'kept%' THEN 'CUS001836' ELSE 'CUS014481' END,
        CASE WHEN n='deleted' THEN now() END
      FROM unnest(ARRAY['kept1','kept2','kept3','cancelled','deleted','history']) n;
    INSERT INTO d4u_order(id,order_no,origin,title,status,detail_json)
      SELECT n,n,'legacy_flow',n,'active',jsonb_build_object('flow_customer_no',cus,'preserve',1)
      FROM (VALUES ('CD26DEC1649','CUS014495'),('CD26DEC1646','CUS014495'),('CD26DEC1698','CUS014495'),
        ('A','CUS014164'),('CD26APR1177','CUS000529'),('CD26DEC1688','CUS001725'),
        ('unowned','${old('unowned')}'),('denied','${pairs.find(p=>p.key==='password')!.cus}'),('local','LOCAL'),
        ('dupe','CUS000529'),(' DUPE ','CUS000529'),('empty',NULL)) v(n,cus)`)
  const snapshot={expected_watermark:null,conflict_snapshot:{snapshot_at:new Date().toISOString(),
    conflict_emails:['multiple@example.test'],owners:pairs.map(({key,email,cus,old})=>({
      email,customer_nos:key==='multiple'?[old,cus]:[cus],
    }))}}
  const before=await state()
  await apply({...snapshot,shipping_media:[{order_no:'MISSING',source_url:'https://img.365d4u.cn/no.jpg'}]},409)
  assert.deepEqual(await state(),before)
  await apply(snapshot)
  const first=await read()
  await t.test('A and B preserve independent orders and existing IDs, C releases only the silent shell',async()=>{
    for (const {key,cus,old} of pairs.slice(0,4)) {
      const winner=first.find(r=>r.customer_no===cus)!,peer=first.find(r=>r.customer_no===old)!
      assert.equal(winner.status,'active',key)
      assert.equal(winner.audit_status,key==='kept'?'clean':'ok')
      assert.ok(winner.medusa_customer_id)
      assert.equal(winner.medusa_customer_id,winner.primary_medusa_customer_id)
      if (key!=='free') assert.equal(winner.medusa_customer_id,key)
      assert.equal(peer.status,'revoked')
      assert.equal(peer.medusa_customer_id,key==='same'?'same':null)
      assert.equal(peer.primary_medusa_customer_id,null)
    }
    assert.equal((await one("SELECT count(*)::int n FROM d4u_order WHERE customer_no='CUS001836' AND version=1")).n,3)
    assert.equal((await one("SELECT linked_customer_id FROM d4u_flow_customer_email WHERE flow_cus_id='CUS014481'")).linked_customer_id,null)
    assert.equal((await customerOrderAccess(db,'shell','shell@example.test'))?.root_customer_no,'CUS014495')
    assert.equal((await one("SELECT count(*)::int n FROM d4u_order WHERE customer_no='CUS014495' AND version=2")).n,3)
    assert.equal((await one("SELECT customer_no FROM d4u_order WHERE id='A'")).customer_no,'CUS014164')
    assert.equal((await one("SELECT customer_no FROM d4u_order WHERE id='CD26APR1177'")).customer_no,null)
  })
  await t.test('all account traces, order history, extra reservations and active collisions veto promotion',async()=>{
    for (const {key,old,cus} of pairs.slice(4)) {
      const winner=first.find(r=>r.customer_no===cus)!,peer=first.find(r=>r.customer_no===old)!
      assert.equal(winner.status,'conflict',key)
      assert.equal(winner.audit_status,'conflict_multi_cus',key)
      assert.equal(peer.medusa_customer_id,key,key)
      assert.equal(peer.primary_medusa_customer_id,key==='unknown'?null:key,key)
    }
    assert.equal((await one("SELECT provider_metadata->>'password' value FROM provider_identity WHERE id='pass'")).value,'keep')
    assert.equal((await one("SELECT provider_subject FROM d4u_customer_auth_identity WHERE id='google'")).provider_subject,'keep')
  })
  await t.test('no-delta checkpoint repairs clean owners, keeps explicit removals, and replay is silent',async()=>{
    const checkpoint={stream_cursors:[{stream_key:'new_products',cursor_ts:'2026-01-01T00:00:00Z'}]}
    await apply(checkpoint)
    for (const [no,cus] of [['CD26APR1177','CUS000529'],['CD26DEC1688','CUS001725'],['CD26DEC1649','CUS014495']])
      assert.deepEqual(await one('SELECT customer_no,detail_json,version FROM d4u_order WHERE id=$1',no),
        {customer_no:cus,detail_json:{preserve:1},version:2})
    assert.equal((await one("SELECT count(*)::int n FROM d4u_order WHERE customer_no IS NULL")).n,6)
    const after=await state()
    await apply({...snapshot,expected_watermark:checkpoint.stream_cursors[0].cursor_ts})
    await apply(checkpoint)
    assert.deepEqual(await state(),after)
    assert.equal(await one('SELECT 1 FROM d4u_customer_auth_mail_outbox'),undefined)
  })
  await t.test('bounded sweep advances past denied rows at the same microsecond and wraps',async()=>{
    await exec(`INSERT INTO d4u_order(id,order_no,origin,title,status,detail_json,created_at)
      SELECT 'page'||n,'page'||n,'legacy_flow','test','active',
        jsonb_build_object('flow_customer_no',CASE WHEN n=1250 THEN 'CUS000529' ELSE 'LOCAL' END),
        '2030-12-27 12:34:56.123456+00' FROM generate_series(1000,1250) n`)
    const checkpoint={stream_cursors:[{stream_key:'new_products',cursor_ts:'2026-01-01T00:00:01Z'}]}
    const page=()=>one(`SELECT customer_no,last_stats#>>'{repair_after,id}' mark
      FROM d4u_order CROSS JOIN d4u_flow_sync_state WHERE id='page1250' AND stream_key='new_products'`)
    await apply(checkpoint)
    assert.deepEqual(await page(),{customer_no:null,mark:'page1249'})
    await apply(checkpoint)
    assert.deepEqual(await page(),{customer_no:'CUS000529',mark:null})
  })
}

test('Flow repair unit scenarios with isolated SQL',async t=>{
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec(`CREATE TABLE customer(id text PRIMARY KEY,email text,has_account boolean,first_name text,last_name text,
      phone text,metadata jsonb,deleted_at timestamptz,updated_at timestamptz);
    CREATE TABLE auth_identity(id text,app_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE provider_identity(id text,provider text,entity_id text,auth_identity_id text,provider_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE "order"(id text,customer_id text,currency_code text,deleted_at timestamptz,is_draft_order boolean,status text,metadata jsonb);
    ${[...accountSchemaV7,...accountSchemaV8].join(';')}`)
  for (const Migration of [Migration20261223010000,Migration20261223051700,Migration20261223052300,
    Migration20261223052301,Migration20261225021500]) {
    const migration=new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  await exercise(t,db,sql=>db.exec(sql),async(input,status=200)=>{
    const run=db.transaction(tx=>applyFlowBatch(tx,flowBatch.parse(input)))
    if (status===409) await assert.rejects(run,{code:'FLOW_MEDIA_ORDER_MISSING'})
    else await run
  })
})

if (process.env.FLOW_SYNC_TEST_PG_DIR) test('PG17 Flow repair through the Medusa router',async t=>{
  const {db,request}=await localSite(t,'repair_982')
  await exercise(t,db,sql=>db.query(sql),(input,status)=>request('apply-batch',input,status))
  const {rows}=await db.query<ProgressOrder>(manualProgressOrders+" AND o.id='CD26DEC1649'")
  assert.equal((await progressOwner(db,rows)).customer_no,'CUS014495')
  const order={order_no:'CLEAN-DELTA',customer_no:'CUS000529',fulfillment_mode:'standard',title:'Ring',status:'active',
    current_stage:'production',product_total_cents:1200,shipping_total_cents:200,grand_total_cents:1400,total_paid_cents:100}
  for (let i=0;i<2;i++) await request('apply-batch',{orders:[order]})
  assert.deepEqual((await db.query("SELECT customer_no,version FROM d4u_order WHERE order_no='CLEAN-DELTA'")).rows,
    [{customer_no:'CUS000529',version:1}])
  for (const table of ['d4u_custom_outbox_event','d4u_tracking_outbox_event','notification'])
    assert.equal((await db.query('SELECT 1 FROM '+table)).rows.length,0)
})
