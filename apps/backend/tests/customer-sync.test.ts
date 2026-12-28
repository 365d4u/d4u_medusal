import { importCustomerMirror } from '../src/modules/customer-account/flow-customer-mirror-import'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { realpath } from 'node:fs/promises'
import { Pool } from 'pg'
import { accountDatabase } from '../src/modules/customer-account/database'
import { addCustomerIdentity, createCustomerProfile } from '../src/modules/customer-account/customer-master'
import { syncCustomerNamesAndAccounts as sync } from '../src/scripts/sync-customer-names-and-accounts'

test('sync CLI rejects ambiguous and unknown modes before connecting',async()=>{
  await assert.rejects(sync(['--apply','--dry-run']))
  await assert.rejects(sync(['--unsafe']))
})

if (process.env.CUSTOMER_SYNC_TEST_PG_DIR) test('PG17 silent account creation, cleanup and replay',async t=>{
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/sync_616')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg = new Pool({connectionString:url.href}),db = accountDatabase(pg)
  t.after(()=>pg.end())
  const {rows:[info]} = await pg.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS name,inet_server_port() AS port`)
  assert.equal(info.name,'sync_616')
  assert.equal(info.port,+url.port)
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.CUSTOMER_SYNC_TEST_PG_DIR!))
  const scalar = async (sql:string)=>(await pg.query(sql)).rows[0].n
  assert.equal(await scalar('SELECT count(*)::int AS n FROM customer'),0)
  await pg.query(`INSERT INTO customer(id,email,first_name,last_name,has_account,metadata) VALUES
    ('member',' Member@Example.test ','Existing','Name',true,NULL),
    ('google','google@example.test','Google User',NULL,true,'{"source":"flow_import"}'),
    ('import','legacy@example.test','脏备注','555',true,'{"source":"flow_import"}'),
    ('guest','guest@example.test','Guest',NULL,false,NULL),
    ('other','other@example.test','Owner',NULL,true,NULL),
    ('duplicate','duplicate@example.test',NULL,NULL,true,NULL),
    ('duplicate2','DUPLICATE@example.test',NULL,NULL,true,NULL);
    INSERT INTO auth_identity(id,app_metadata) VALUES ('auth','{"customer_id":"member"}');
    INSERT INTO provider_identity(id,provider,entity_id,auth_identity_id,provider_metadata)
      VALUES ('pass','customer-emailpass','member@example.test','auth','{"password":"private-hash"}'),
        ('wrong','customer-emailpass','orphan@example.test','auth','{"password":"other-hash"}');
    INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
      VALUES ('g','google','google','subject','google@example.test');
    INSERT INTO d4u_customer_profile(customer_no,display_name,source)
      SELECT 'CUS'||n,'脏备注','legacy_flow_migration' FROM generate_series(1,6) n;
    INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,is_primary,status,medusa_customer_id)
      SELECT 'CID_'||upper(md5(email||n)), 'CUS'||n,email||'@example.test',is_primary,status,owner
      FROM (VALUES (1,'secondary',false,'active',NULL),(1,'primary+tag',true,'active',NULL),
        (2,'denied',false,'conflict',NULL),(2,'hold',false,'hold',NULL),(2,'revoked',false,'revoked',NULL),
        (2,'orphan',false,'active',NULL),(2,'duplicate',false,'active',NULL),
        (2,'other',false,'active',NULL),(2,'denied-elsewhere',false,'active',NULL),
        (3,'legacy',false,'active','import'),(4,'google',true,'active',NULL),
        (5,'guest',true,'active',NULL),(6,'denied-elsewhere',false,'hold',NULL),
        (6,'wrong-owner',false,'revoked','other')) v(n,email,is_primary,status,owner)`)
  const protectedState = async ()=>(await pg.query(`SELECT
    (SELECT json_agg(c ORDER BY id) FROM customer c WHERE id IN ('member','guest','google','other')) AS members,
    (SELECT json_agg(p ORDER BY id) FROM provider_identity p) AS passwords,
    (SELECT json_agg(g) FROM d4u_customer_auth_identity g) AS oauth,
    (SELECT count(*)::int FROM d4u_customer_auth_mail_outbox) AS mail,
    (SELECT count(*)::int FROM d4u_custom_outbox_event) AS events,
    (SELECT count(*)::int FROM d4u_tracking_outbox_event) AS tracking`)).rows[0]
  const original = await protectedState()
  assert.deepEqual([original.mail,original.events,original.tracking],[0,0,0])
  process.env.WEBSITE_CUS_ISSUANCE_ENABLED='true'
  const staff = await db.run(work=>createCustomerProfile(work,{display_name:'Ignored',email:'staff@example.test'},'staff'))
  delete process.env.WEBSITE_CUS_ISSUANCE_ENABLED
  const bind = (email:string)=>db.run(work=>addCustomerIdentity(work,{...staff,actor_id:'staff',email}))
  for (const key of ['denied','hold','revoked','orphan','duplicate','other'])
    await assert.rejects(bind(key+'@example.test'),{code:'CUSTOMER_IDENTITY_CONFLICT'})
  const bound = await bind('member@example.test')
  assert.equal(bound.identity.medusa_customer_id,'member')
  assert.equal(await scalar("SELECT first_name AS n FROM customer WHERE email='staff@example.test'"),'staff')
  const snapshot = async ()=>(await pg.query(`SELECT
    (SELECT json_agg(c ORDER BY id) FROM customer c) AS accounts,
    (SELECT json_agg(i ORDER BY id) FROM d4u_customer_identity i) AS identities,
    (SELECT json_agg(p ORDER BY customer_no) FROM d4u_customer_profile p) AS profiles`)).rows[0]
  const before = await snapshot()
  const dry = await sync(['--dry-run'])
  assert.deepEqual(await snapshot(),before)
  assert.deepEqual([dry.planned_accounts,dry.planned_links,dry.planned_customer_names,dry.accounts_inserted],[2,3,1,0])
  const result = await sync(['--apply'])
  assert.deepEqual([result.accounts_inserted,result.identities_updated,result.customer_names_updated,result.skipped_guest],[2,3,1,1])
  assert.doesNotMatch(JSON.stringify([dry,result]),/@|CUS\d|CID_|private-hash|脏备注/)
  const {rows} = await pg.query(`SELECT p.display_name,c.first_name,c.last_name FROM d4u_customer_profile p
    LEFT JOIN customer c ON p.primary_medusa_customer_id=c.id WHERE p.source='legacy_flow_migration' ORDER BY customer_no`)
  assert.deepEqual(rows.map(r=>[r.display_name,r.first_name,r.last_name]),[
    ['primary+tag','primary+tag',null],[null,null,null],['legacy','legacy',null],
    ['google','Google User',null],['guest',null,null],[null,null,null]])
  assert.equal(await scalar(`SELECT count(*)::int AS n FROM customer WHERE email IN
    ('denied@example.test','hold@example.test','revoked@example.test','orphan@example.test','denied-elsewhere@example.test')`),0)
  assert.equal(await scalar(`SELECT count(*)::int AS n FROM d4u_customer_identity
    WHERE customer_no='CUS2' AND medusa_customer_id IS NOT NULL`),0)
  await pg.query("UPDATE customer SET first_name='Chosen',last_name='Later',updated_at=now() WHERE id='import'")
  const after = await snapshot()
  const replay = await sync(['--apply'])
  for (const [field,count] of Object.entries(replay))
    if (/^planned_|_inserted$|_updated$/.test(field)) assert.equal(count,0,field)
  assert.deepEqual(await snapshot(),after)
  assert.deepEqual(await protectedState(),original)

  await t.test('later directory imports fill exact live grants and cannot resurrect a denied address',async()=>{
    await pg.query(`INSERT INTO d4u_customer_profile(customer_no,source) VALUES ('CUS7','legacy_flow_migration');
      INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,is_primary,source)
        VALUES ('CID_'||upper(md5('late')),'CUS7','late@example.test',true,'legacy_flow_migration')`)
    const input = [{flow_cus_id:'CUS7',raw_email:'late@example.test; revoked@example.test',crm_id:null,
      display_name:'Late',phone:null,contact_channel:null,merged_into_cus_id:null,source_updated_at:null,
      snapshot_at:new Date().toISOString()}]
    const client = await pg.connect()
    try {
      const imported = await importCustomerMirror(client,input,{apply:true})
      assert.equal(imported.accounts_created,1)
      assert.equal(imported.blocked_conflict,1)
      assert.equal(await scalar("SELECT display_name AS n FROM d4u_customer_profile WHERE customer_no='CUS7'"),'late')
      assert.equal(await scalar(`SELECT first_name AS n FROM customer c JOIN d4u_customer_identity i ON i.medusa_customer_id=c.id
        JOIN d4u_customer_profile p USING(customer_no) WHERE p.customer_no='CUS7' AND p.primary_medusa_customer_id=c.id`),'late')
      assert.equal(await scalar("SELECT count(*)::int AS n FROM customer WHERE email='revoked@example.test'"),0)
      assert.deepEqual(await protectedState(),original)
    } finally { client.release() }
  })
})
