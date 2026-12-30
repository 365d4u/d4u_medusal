// After medusa build, with PG17 on PATH: node --test tests/flow-account-mirror.pg.cjs
const assert=require('node:assert/strict')
const {test}=require('node:test')
const {execFileSync}=require('node:child_process')
const {mkdtempSync,rmSync,writeFileSync}=require('node:fs')
const {Client}=require('pg')
const src='../.medusa/server/src/'
const account=src+'modules/customer-account/'
const {listProgressQueue}=require(account+'progress-queue-read')
const {listProgressNotices}=require(account+'progress-notice-read')
const {applyFlowBatch}=require(account+'flow-sync')
const {flowBatch}=require(src+'shared/contracts')

async function setup(t) {
  const pg=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8'})
  assert.match(pg('initdb','--version'),/ 17\./)
  const dir=mkdtempSync('/tmp/flow-account-pg17-')
  pg('initdb','-D',dir+'/db','-A','trust','-U','postgres','-E','UTF8','--locale=C','--no-sync')
  pg('pg_ctl','-D',dir+'/db','-l',dir+'/pg.log','-o',"-F -h '' -k "+dir,'-w','start')
  const connectionString='postgres://postgres@localhost:5432/postgres?host='+encodeURIComponent(dir)
  const db=new Client({connectionString})
  t.after(async()=>{
    await db.end()
    pg('pg_ctl','-D',dir+'/db','-m','immediate','stop')
    rmSync(dir,{recursive:true,force:true})
  })
  await db.connect()
  assert.match((await db.query('SHOW server_version_num')).rows[0].server_version_num,/^17/)
  for (const suffix of ['23010000','23051700','23052300','23052301','24052305','24052400','24064800',
    '25021500','26180900','29220000','30150000']) {
    const name='Migration202612'+suffix
    const migration=new (require(account+'migrations/'+name)[name])(null,null)
    await migration.up()
    for (const query of migration.getQueries()) await db.query(String(query))
  }
  for (const query of [...require(account+'schema-v7').accountSchemaV7,...require(account+'schema-v8').accountSchemaV8,
    require(src+'modules/customization/schema-payments-v3').paymentSchemaV3[0],
    ...require(src+'modules/tracking/schema-v1').trackingSchema]) await db.query(query)
  await db.query(`CREATE TABLE customer(id text PRIMARY KEY,email text,has_account bool,deleted_at timestamptz,metadata jsonb,
      first_name text,last_name text,phone text,updated_at timestamptz);
    CREATE TABLE "order"(id text,customer_id text,deleted_at timestamptz,is_draft_order bool,status text,metadata jsonb);
    CREATE TABLE provider_identity(auth_identity_id text,deleted_at timestamptz,provider text,entity_id text);
    CREATE TABLE auth_identity(id text,deleted_at timestamptz,app_metadata jsonb);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    ALTER TABLE d4u_order ADD COLUMN line_items jsonb;`)
  writeFileSync(dir+'/.env','DATABASE_URL='+connectionString+'\n')
  const run=(...args)=>{
    const output=execFileSync(process.execPath,['--env-file='+dir+'/.env',
      require.resolve(account+'repair-reassigned-flow-accounts'),...args],{encoding:'utf8',env:{PATH:process.env.PATH}})
    assert.doesNotMatch(output,/@|cus_account|236842/)
    return JSON.parse(output)
  }
  return {db,run}
}

const seed=`TRUNCATE customer,d4u_customer_identity,d4u_customer_profile,d4u_flow_customer_staging,d4u_flow_customer_email CASCADE;
  INSERT INTO customer(id,email,has_account,metadata) VALUES ('cus_account','member@example.test',true,
    '{"source":"flow_import","flow_cus_id":"CUS002089","keep":{"a":1}}');
  INSERT INTO d4u_customer_profile(customer_no,source,status,audit_status,crm_id,primary_medusa_customer_id,display_name)
    VALUES ('CUS002089','legacy_flow_migration','active','no_email',NULL,NULL,NULL),
      ('CUS014476','legacy_flow_migration','active','ok','236842','cus_account','member');
  INSERT INTO d4u_order(id,order_no,title,origin,customer_no,status,fulfillment_mode,current_stage)
    VALUES ('item','CD26DEC1635','Ring','legacy_flow','CUS014476','active','bespoke','cad');
  INSERT INTO d4u_order_progress_queue(order_id,customer_no,notify_bucket) VALUES ('item','CUS014476','cad');
  INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status,source,is_primary)
    VALUES ('CID_'||repeat('1',32),'CUS002089','member@example.test','cus_account','revoked','flow',false),
      ('CID_'||repeat('2',32),'CUS014476','member@example.test','cus_account','active','flow_reconciled',true);
  INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS002089');
  INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status)
    VALUES ('FCE_'||repeat('1',32),'CUS002089','member@example.test','cus_account','revoked');`
const merged=seed+`UPDATE d4u_customer_profile SET status='merged',merged_into_customer_no='CUS014476'
  WHERE customer_no='CUS002089';`

test('PG17 CD26DEC1635 reassigned Flow account and recipient guards',async t=>{
  const {db,run}=await setup(t)
  const state=async()=> (await db.query('SELECT '+['customer','d4u_customer_profile','d4u_customer_identity',
    'd4u_flow_customer_email','d4u_flow_customer_staging'].map(table=>
    "(SELECT md5(string_agg(row_to_json(r)::text,',' ORDER BY row_to_json(r)::text)) FROM "+table+" r) AS "+table).join(','))).rows[0]
  async function mode(expected) {
    const queue=await listProgressQueue(db,{q:'CD26DEC1635'})
    const notices=await listProgressNotices(db,'item')
    assert.equal(queue.groups[0]?.orders[0].live_chat_recipient_mode,expected)
    assert.equal(notices.recipient_resolution.mode,expected)
    if (expected==='single_account') assert.equal(notices.recipient_resolution.recommended_medusa_customer_id,'cus_account')
  }
  const customer={customer_no:'CUS014476',crm_id:'236842',emails:['member@example.test']}
  const replay=async(input={customers:[customer]})=>{
    await db.query('BEGIN')
    try {
      await applyFlowBatch(db,flowBatch.parse(input))
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  }
  const empty={eligible:0,changed:0,repairs:[]}
  const check=async()=>{
    await mode('single_account')
    const {rows}=await db.query(`SELECT c.metadata,s.crm_id,e.email_status,e.crm_id email_crm,e.linked_customer_id
      FROM customer c JOIN d4u_flow_customer_email e ON e.linked_customer_id=c.id
      JOIN d4u_flow_customer_staging s USING(flow_cus_id) WHERE s.flow_cus_id='CUS014476'`)
    assert.deepEqual(rows,[{metadata:{source:'flow_import',flow_cus_id:'CUS014476',keep:{a:1}},
      crm_id:'236842',email_status:'active',email_crm:'236842',linked_customer_id:'cus_account'}])
    const after=await state()
    assert.deepEqual(run('--dry-run'),empty)
    assert.deepEqual(run('--apply'),empty)
    assert.deepEqual(await state(),after)
  }

  await t.test('read-only by default, targeted apply preserves metadata and tombstones',async()=>{
    await db.query(seed)
    await mode('no_account')
    const before=await state()
    const repairs=[{customer_no:'CUS014476',reasons:['metadata','staging','mirror']}]
    assert.deepEqual(run(),{eligible:1,changed:0,repairs})
    assert.deepEqual(run('--apply','--customer-no','CUS002089'),empty)
    assert.deepEqual(await state(),before)
    assert.deepEqual(run('--customer-no','CUS014476','--apply'),{eligible:1,changed:1,repairs})
    assert.equal((await state()).d4u_customer_identity,before.d4u_customer_identity)
    assert.equal((await db.query("SELECT email_status FROM d4u_flow_customer_email WHERE flow_cus_id='CUS002089'")).rows[0].email_status,'revoked')
    await check()
  })
  for (const path of ['CLI','delta','snapshot']) await t.test(path+' restores the root after CUS002089 merged into CUS014476',async()=>{
    await db.query(merged)
    await mode('no_account')
    const before=await state()
    const child=async()=> (await db.query("SELECT * FROM d4u_flow_customer_email WHERE flow_cus_id='CUS002089'")).rows
    const revoked=await child()
    const repairs=[{customer_no:'CUS014476',reasons:['metadata','staging','mirror']}]
    assert.deepEqual(run('--dry-run','--customer-no','CUS014476'),{eligible:1,changed:0,repairs})
    assert.deepEqual(await state(),before)
    if (path==='CLI') assert.deepEqual(run('--apply','--customer-no','CUS014476'),{eligible:1,changed:1,repairs})
    else if (path==='delta') await replay()
    else await replay({expected_watermark:null,conflict_snapshot:{snapshot_at:new Date().toISOString(),conflict_emails:[],
      owners:[{email:customer.emails[0],customer_nos:[customer.customer_no]}]}})
    assert.deepEqual(await child(),revoked)
    assert.equal((await state()).d4u_customer_identity,before.d4u_customer_identity)
    await check()
  })
  await t.test('ordinary customer replay repairs an existing grant atomically',async()=>{
    await db.query(seed)
    await mode('no_account')
    const before=await state()
    await assert.rejects(replay({customers:[customer],shipping_media:[{order_no:'MISSING',source_url:'https://example.test/a.jpg'}]}),
      {code:'FLOW_MEDIA_ORDER_MISSING'})
    assert.deepEqual(await state(),before)
    await replay()
    await check()
    const after=await state()
    await replay()
    assert.deepEqual(await state(),after)
  })
  await t.test('complete owner snapshot also covers previously reconciled accounts',async()=>{
    await db.query(seed)
    await replay({expected_watermark:null,conflict_snapshot:{snapshot_at:new Date().toISOString(),conflict_emails:[],
      owners:[{email:customer.emails[0],customer_nos:[customer.customer_no]}]}})
    await check()
  })
  await t.test('retired shell with only a merge target still gets the target CRM',async()=>{
    await db.query(seed+`UPDATE customer SET metadata=metadata||
        '{"rule_version":"flow-sync-v1","batch_id":"fixture","imported_at":"2026-12-01"}';
      DELETE FROM d4u_customer_identity WHERE customer_no='CUS014476';
      UPDATE d4u_customer_profile SET primary_medusa_customer_id=NULL WHERE customer_no='CUS014476';
      UPDATE d4u_customer_profile SET primary_medusa_customer_id='cus_account' WHERE customer_no='CUS002089';
      UPDATE d4u_customer_identity SET status='active',is_primary=true;
      UPDATE d4u_flow_customer_email SET email_status='active',is_primary=true`)
    await replay({customers:[{customer_no:'CUS002089',emails:[],merged_into_customer_no:'CUS014476'}]})
    await mode('single_account')
    const {rows}=await db.query(`SELECT s.crm_id,e.crm_id email_crm,e.linked_customer_id
      FROM d4u_flow_customer_email e JOIN d4u_flow_customer_staging s USING(flow_cus_id)
      WHERE e.email_status='active' AND s.flow_cus_id='CUS014476'`)
    assert.deepEqual(rows,[{crm_id:'236842',email_crm:'236842',linked_customer_id:'cus_account'}])
    assert.deepEqual(run('--dry-run'),empty)
  })
  await t.test('full scan can fill missing mirror fields without rewriting customer',async()=>{
    await db.query(seed+`UPDATE customer SET metadata=metadata||'{"flow_cus_id":"CUS014476"}';
      INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS014476');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized)
        VALUES ('FCE_'||repeat('2',32),'CUS014476','member@example.test')`)
    const before=await state()
    assert.deepEqual(run('--apply'),{eligible:1,changed:1,repairs:[{customer_no:'CUS014476',reasons:['staging','mirror']}]})
    assert.equal((await state()).customer,before.customer)
    await check()
  })
  await t.test('fresh multi-address account mirrors follow automatic revocations only',async()=>{
    await db.query(seed)
    const fresh={customer_no:'CUS123',emails:['one@example.test','two@example.test'],crm_id:'888'}
    await replay({customers:[fresh]})
    const mirrors=async()=> (await db.query(`SELECT s.crm_id,e.email_status,e.is_primary,c.email=e.email_normalized linked
      FROM d4u_flow_customer_staging s JOIN d4u_flow_customer_email e USING(flow_cus_id)
      JOIN customer c ON c.id=e.linked_customer_id WHERE s.flow_cus_id='CUS123' ORDER BY e.email_normalized`)).rows
    const active={crm_id:'888',email_status:'active',is_primary:true,linked:true}
    assert.deepEqual(await mirrors(),[active,{...active,is_primary:false}])
    await replay({customers:[{...fresh,emails:[fresh.emails[0]]}]})
    assert.deepEqual(await mirrors(),[active,{...active,email_status:'revoked',is_primary:false}])
  })
  await t.test('full scan pages do not skip eligible accounts, even after earlier pages commit',async()=>{
    await db.query(seed+`INSERT INTO customer(id,email,has_account,metadata)
        SELECT 'member'||n,'member'||n||'@example.test',true,jsonb_build_object('source','flow_import','flow_cus_id','CUS'||n)
        FROM generate_series(1,251) n;
      INSERT INTO d4u_customer_profile(customer_no,source,crm_id)
        SELECT 'CUS'||n,'legacy_flow_migration',n::text FROM generate_series(1,251) n;
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,source)
        SELECT 'CID_'||upper(md5(id)),metadata->>'flow_cus_id',email,id,'flow' FROM customer WHERE id LIKE 'member%'`)
    assert.equal(run('--dry-run').eligible,252)
    assert.equal(run('--apply').changed,252)
    await check()
  })

  const mergedDenied={
    rootRevoked:`INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS014476');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status)
        VALUES ('FCE_'||repeat('2',32),'CUS014476','member@example.test','revoked')`,
    childConflict:"UPDATE d4u_flow_customer_email SET email_status='conflict_multi_cus'",
    childHold:"UPDATE d4u_flow_customer_email SET email_status='hold_overflow'",
    childIdentityConflict:"UPDATE d4u_customer_identity SET status='conflict' WHERE customer_no='CUS002089'",
    childIdentityHold:"UPDATE d4u_customer_identity SET status='hold' WHERE customer_no='CUS002089'",
    childManual:"UPDATE d4u_flow_customer_email SET source='admin_manual'",
    childWrongLink:"UPDATE d4u_flow_customer_email SET linked_customer_id='other'",
    childOtherFamily:`INSERT INTO d4u_customer_profile(customer_no,source) VALUES ('CUS999','legacy_flow_migration');
      UPDATE d4u_customer_profile SET merged_into_customer_no='CUS999' WHERE customer_no='CUS002089'`,
    childBadEmail:"UPDATE d4u_customer_profile SET audit_status='bad_email' WHERE customer_no='CUS002089'",
    childActive:`DELETE FROM d4u_customer_identity WHERE customer_no='CUS014476';
      UPDATE d4u_customer_identity SET status='active';
      UPDATE d4u_customer_profile SET primary_medusa_customer_id=NULL WHERE customer_no='CUS014476'`,
  }
  for (const [name,sql] of Object.entries(mergedDenied)) await t.test(name+' blocks merged-family repair',async()=>{
    await db.query(merged+sql)
    const before=await state()
    assert.deepEqual(run('--dry-run','--customer-no','CUS014476'),empty)
    assert.deepEqual(run('--apply'),empty)
    await replay()
    assert.deepEqual(await state(),before)
    await mode('no_account')
  })
  await t.test('a live child mirror must not be duplicated at the root',async()=>{
    await db.query(merged+"UPDATE d4u_flow_customer_email SET email_status='active'")
    const before=await state()
    assert.deepEqual(run('--dry-run'),empty)
    assert.deepEqual(run('--apply'),empty)
    await replay()
    assert.deepEqual(await state(),before)
  })
  const denied={
    conflict:"UPDATE d4u_customer_profile SET audit_status='conflict_multi_cus' WHERE customer_no='CUS014476'",
    oldActive:`DELETE FROM d4u_customer_identity WHERE customer_no='CUS014476';
      UPDATE d4u_customer_identity SET status='active';
      UPDATE d4u_customer_profile SET primary_medusa_customer_id=NULL WHERE customer_no='CUS014476'`,
    guest:"INSERT INTO customer(id,email,has_account) VALUES ('guest',' MEMBER@example.test ',false)",
    conflictingCrm:"INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id) VALUES ('CUS014476','777')",
    rivalCrm:"UPDATE d4u_flow_customer_staging SET crm_id='236842'",
    otherFamilyCrm:`INSERT INTO d4u_customer_profile(customer_no,source,status,merged_into_customer_no,crm_id)
      VALUES ('CUS444','legacy_flow_migration','merged','CUS002089','236842')`,
    conflictingEmail:`INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS014476');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status)
        VALUES ('FCE_'||repeat('2',32),'CUS014476','member@example.test','conflict_multi_cus')`,
    oldMirror:"UPDATE d4u_flow_customer_email SET email_status='active'",
    stagingConflict:"INSERT INTO d4u_flow_customer_staging(flow_cus_id,audit_status) VALUES ('CUS014476','conflict_multi_cus')",
    differentCustomer:"UPDATE customer SET email='wrong@example.test'",
    wrongLink:`INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS014476');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id)
        VALUES ('FCE_'||repeat('2',32),'CUS014476','member@example.test','foreign')`,
    manualRevocation:`INSERT INTO d4u_flow_customer_staging(flow_cus_id) VALUES ('CUS014476');
      INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,source,email_status)
        VALUES ('FCE_'||repeat('2',32),'CUS014476','member@example.test','admin_manual','revoked')`,
    hold:"UPDATE d4u_customer_identity SET status='hold' WHERE customer_no='CUS002089'",
    idConflict:`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,medusa_customer_id,status)
      VALUES ('CID_'||repeat('3',32),'CUS002089','other@example.test','cus_account','conflict')`,
    unknownPrior:"DELETE FROM d4u_customer_identity WHERE customer_no='CUS002089'",
  }
  for (const [name,sql] of Object.entries(denied)) await t.test(name+' remains blocked',async()=>{
    await db.query(seed+sql)
    const before=await state()
    assert.deepEqual(run('--apply'),empty)
    await replay()
    assert.deepEqual(await state(),before)
    assert.equal((await listProgressNotices(db,'item')).recipient_resolution.mode,'no_account')
    const queue=await listProgressQueue(db,{})
    assert.equal(queue.groups[0]?.orders[0].live_chat_recipient_mode,name==='conflict'?undefined:'no_account')
  })
  for (const table of ['d4u_customer_auth_mail_outbox','d4u_custom_outbox_event','d4u_tracking_outbox_event','d4u_live_chat_outbound_delivery'])
    assert.equal((await db.query('SELECT 1 FROM '+table)).rows.length,0)
})
