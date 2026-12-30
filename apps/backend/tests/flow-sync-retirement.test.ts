import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { customerOrderAccess } from '../src/modules/customer-account/customer-root'
import { insertSilentCustomers } from '../src/modules/customer-account/silent-accounts'
import { localSite } from './flow-sync-fixture'

if (process.env.FLOW_SYNC_TEST_PG_DIR) test('PG17 retired Flow shells through router and compiled CLI',async t=>{
  const {db,request}=await localSite(t,'retirement_1056')
  const seed=async(key:string,old:string,cus:string,mode:'hold'|'merged'|'active',mirror=false,linked=true)=>{
    const email=key+'@example.test',id=linked?key:null
    if (linked) await insertSilentCustomers(db,[{email,id:key,cus:old}],'test-1056','flow-sync-v1')
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status,status,merged_into_customer_no,primary_medusa_customer_id)
      VALUES ($1,'legacy_flow_migration','no_email','active',NULL,NULL),
        ($2,'legacy_flow_migration','ok',$3,CASE WHEN $3='merged' THEN $1 END,$4)`,[cus,old,mode,id])
    await db.query(`INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ($1),($2)`,[old,cus])
    await db.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,is_primary)
      VALUES ('FCE_'||upper(md5($1)),$1,$2,$3,true)`,[old,email,id])
    if (mirror) await db.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized)
      VALUES ('FCE_'||upper(md5($1)),$1,$2)`,[cus,email])
    await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,is_primary,source,source_id)
      VALUES ('CID_'||upper(md5($1)),$1,$2,$3,true,'legacy_flow_migration','FCE_'||upper(md5($1)))`,[old,email,id])
    await db.query(`INSERT INTO d4u_order(id,order_no,origin,title,status,customer_no)
      VALUES ($1,$1,'legacy_flow','ring','active',$2)`,[key,cus])
    return async()=>{
      const {rows}=await db.query(`SELECT i.status,e.email_status,i.medusa_customer_id account,p.audit_status,
          p.primary_medusa_customer_id primary_id,e.linked_customer_id mirror_id,i.is_primary
        FROM d4u_customer_identity i JOIN d4u_customer_profile p USING(customer_no)
        JOIN d4u_flow_customer_email e ON e.flow_cus_id=i.customer_no AND e.email_normalized=i.email_normalized
        WHERE i.email_normalized=$1 ORDER BY i.status`,[email])
      const account=id??rows[0].account
      assert.ok(account)
      assert.deepEqual(rows,[{status:'active',email_status:'active',account,audit_status:'ok',
        primary_id:account,mirror_id:account,is_primary:true},{status:'revoked',email_status:'revoked',account:null,
        audit_status:'ok',primary_id:null,mirror_id:null,is_primary:false}])
      assert.equal((await customerOrderAccess(db,account,email))?.root_customer_no,cus)
    }
  }
  const hold=await seed('hold','CUS101','CUS102','active',true)
  const merge=await seed('merge','CUS013167','CUS003468','active')
  const claim=await seed('claim','CUS201','CUS202','active',false,false)
  const late=await seed('late','CUS301','CUS302','active')
  const customers=[{customer_no:'CUS101',emails:[],is_deleted:true},
    {customer_no:'CUS013167',emails:[],merged_into_customer_no:'CUS003468'},
    {customer_no:'CUS201',emails:[],is_deleted:true},{customer_no:'CUS202',emails:['claim@example.test']},
    {customer_no:'CUS301',emails:[],is_deleted:true}]
  await request('apply-batch',{customers,shipping_media:[{order_no:'missing',source_url:'https://example.test/a.jpg'}]},409)
  assert.equal((await db.query("SELECT 1 FROM d4u_customer_identity WHERE status='revoked'")).rows.length,0)
  await request('apply-batch',{customers})
  await hold()
  await merge()
  await claim()
  assert.deepEqual((await request('state?conflicts=1')).conflict_emails,['late@example.test'])
  await request('apply-batch',{expected_watermark:null,conflict_snapshot:{snapshot_at:new Date().toISOString(),
    conflict_emails:[],owners:[{email:'late@example.test',customer_nos:['CUS302']}]}})
  await late()

  const delayed=await seed('delayed','CUS801','CUS802','active')
  await request('apply-batch',{customers:[{customer_no:'CUS801',emails:[],is_deleted:true}]})
  await request('apply-batch',{customers:[{customer_no:'CUS802',emails:['delayed@example.test']}]})
  await delayed()
  const contested=await seed('contested','CUS901','CUS902','active')
  await request('apply-batch',{customers:[{customer_no:'CUS901',emails:[],is_deleted:true},
    {customer_no:'CUS902',emails:['contested@example.test']},{customer_no:'CUS903',emails:['contested@example.test']}]})
  assert.equal((await db.query("SELECT 1 FROM d4u_customer_identity WHERE email_normalized='contested@example.test' AND status='active'")).rows.length,0)
  await request('apply-batch',{expected_watermark:null,conflict_snapshot:{snapshot_at:new Date().toISOString(),
    conflict_emails:[],owners:[{email:'contested@example.test',customer_nos:['CUS902']}]}})
  await contested()

  const historical=await seed('historical','CUS401','CUS402','merged')
  const unlinked=await seed('unlinked','CUS501','CUS502','hold',true,false)
  // Reproduce the historical cardinalities with synthetic addresses. Four
  // more merges, six holds, and a second address on one old profile.
  const targets=['CUS1001','CUS1002','CUS1003','CUS1004','CUS1005']
  await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,audit_status)
      SELECT n,'legacy_flow_migration','conflict_multi_cus' FROM unnest($1::text[]) n`,[targets])
  await db.query(`INSERT INTO d4u_order(id,order_no,origin,title,status,customer_no)
      SELECT n,n,'legacy_flow','ring','active',n FROM unnest($1::text[]) n`,[targets])
  await db.query(`INSERT INTO d4u_flow_customer_staging(flow_cus_id) SELECT unnest($1::text[])`,[targets])
  for (let n=0;n<11;n++) {
    const old='CUS11'+(n%10),cus=targets[n%5],key='shell'+n,email=key+'@example.test'
    if (n<10) {
      await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,status,merged_into_customer_no)
        VALUES ($1,'legacy_flow_migration',$2,$3)`,[old,n<4?'merged':'hold',n<4?cus:null])
      await db.query('INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ($1)',[old])
    }
    await insertSilentCustomers(db,[{id:key,email,cus:old}],'test-1056','flow-sync-v1')
    await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,source)
      VALUES ('CID_'||upper(md5($1)),$2,$3,$1,'legacy_flow_migration')`,[key,old,email])
    await db.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id)
      VALUES ('FCE_'||upper(md5($1)),$2,$3,$1)`,[key,old,email])
    if (n>=4 && n<10) await db.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized)
      VALUES ('FCE_'||upper(md5($1)),$2,$1)`,[email,cus])
  }
  const denied=['password','native','verified','otp','oauth','history','session','manual']
  for (const [n,key] of denied.entries()) await seed(key,'CUS60'+n,'CUS70'+n,'active')
  await db.query(`INSERT INTO auth_identity(id,app_metadata) VALUES ('login','{"customer_id":"password"}');
    INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata)
      VALUES ('password','password@example.test','customer-emailpass','login','{"password":"test"}');
    INSERT INTO "order"(id,customer_id,currency_code) VALUES ('native','native','usd');
    UPDATE d4u_customer_identity SET verified_at=now() WHERE medusa_customer_id='verified';
    INSERT INTO d4u_customer_auth_otp(id,email_normalized,purpose,code_hash,consumed_at,expires_at)
      VALUES ('otp','otp@example.test','login','h',now(),now());
    INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
      VALUES ('oauth','oauth','google','google','oauth@example.test');
    UPDATE d4u_order SET customer_no='CUS605' WHERE id='history';
    INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash) VALUES ('s','session','f','h');
    UPDATE d4u_flow_customer_email SET source='admin_manual' WHERE linked_customer_id='manual';
    UPDATE d4u_customer_identity SET source='flow' WHERE medusa_customer_id='native'`)
  await request('apply-batch',{customers:denied.map((_,n)=>({customer_no:'CUS60'+n,emails:[],is_deleted:true}))})
  const run=(mode:string)=>{
    const out=execFileSync(process.execPath,['.medusa/server/src/modules/customer-account/repair-flow-shells.js',mode],
      {encoding:'utf8'})
    assert.doesNotMatch(out,/@/)
    return JSON.parse(out)
  }
  const digest=async()=> (await db.query('SELECT '+['customer','d4u_customer_profile','d4u_customer_identity',
    'd4u_flow_customer_email','d4u_flow_customer_staging','d4u_order'].map(table=>
    "(SELECT md5(string_agg(row_to_json(r)::text,',' ORDER BY row_to_json(r)::text)) FROM "+table+" r) AS "+table).join(','))).rows[0]
  const before=await digest()
  assert.deepEqual(run('--dry-run'),{mode:'--dry-run',profiles:20,scanned:21,eligible:13,blocked:8,changed:0,restored:0,customers:0})
  assert.deepEqual(await digest(),before)
  assert.deepEqual(run('--apply'),{mode:'--apply',profiles:20,scanned:21,eligible:13,blocked:8,changed:13,restored:13,customers:7})
  await historical()
  await unlinked()
  assert.equal((await db.query(`SELECT 1 FROM d4u_customer_profile p JOIN d4u_customer_identity i USING(customer_no)
    WHERE p.customer_no=ANY($1) AND p.audit_status='ok' AND i.status='active' AND i.is_primary
      AND p.primary_medusa_customer_id=i.medusa_customer_id`,[targets])).rows.length,5)
  const after=await digest()
  assert.equal(run('--apply').changed,0)
  assert.deepEqual(await digest(),after)
  assert.equal((await db.query(`SELECT 1 FROM d4u_customer_identity i JOIN d4u_flow_customer_email e
    ON i.medusa_customer_id=e.linked_customer_id WHERE i.status='active' AND e.email_status='active'
    AND i.medusa_customer_id=ANY($1)`,[denied])).rows.length,denied.length)
  for (const table of ['d4u_customer_auth_mail_outbox','d4u_custom_outbox_event','d4u_tracking_outbox_event','notification'])
    assert.equal((await db.query('SELECT 1 FROM '+table)).rows.length,0)
})
