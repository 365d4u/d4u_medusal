import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { resolveCustomerProfileOrderNos } from '../src/modules/customer-account/customer-root'
import { sign } from 'jsonwebtoken'
import { masterRouter } from './master-iam-fixture'
import { database } from '../src/modules/payment-shared/security'
import { accountDatabase } from '../src/modules/customer-account/database'
import { accountService, type AccountDependencies } from '../src/modules/customer-account/account'
import { Migration20261223052300 } from '../src/modules/customer-account/migrations/Migration20261223052300'
import { allocateNextCustomerNo, syncCustomerNoSequence, resolveRootCustomer, ensureWebsiteCustomerProfile,
  addCustomerIdentity, mergeCustomerProfiles, revokeCustomerIdentity } from '../src/modules/customer-account/customer-master'
import { mirrorDetail,mirrorRows } from '../src/modules/customer-account/flow-products-read'
import { backfillCustomerMaster } from '../src/scripts/backfill-customer-master'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { listCustomerProfiles } from '../src/lib/customer-profiles'
import { redactWooUrl } from '../src/lib/woocommerce-logging'

const base = '/admin/customer-profiles'
test('additive migration, retained data, exact customer grant and redacted search terms',async()=>{
  const migration = new Migration20261223052300(null!,null!)
  await migration.up()
  for (const query of migration.getQueries()) assert.match(String(query),/^CREATE (?:UNIQUE )?(?:INDEX|TABLE|SEQUENCE) IF NOT EXISTS /)
  const down = new Migration20261223052300(null!,null!)
  await down.down()
  assert.equal(down.getQueries().length,0)
  const grant = {enabled:true,super_admin:false,pages:['customers'],create_invoices:false,manage_payment_limit:false}
  assert.ok(allowsStaffRequest(grant,'GET',base+'?q=test'))
  assert.ok(!allowsStaffRequest(grant,'POST',base+'/CUS1/other'))
  assert.ok(!allowsStaffRequest({...grant,pages:['orders']},'POST',base+'/merge'))
  assert.equal(redactWooUrl(base+'?q=name@example.test'),base)
})

test('listCustomerProfiles aggregates d4u_order counts in one GROUP BY query for order-authorized staff and hides counts otherwise',async()=>{
  const runList = async (pages:string[],hasOrdersTable=true)=>{
    const queries:string[] = []
    const db = {
      query: async (sql:string)=>{
        queries.push(sql)
        if (sql.includes("to_regclass('public.d4u_order')")) return {rows:[{ready:hasOrdersTable}]}
        return {
          rows:[{
            count:2,
            profiles:[
              {customer_no:'CUS2',status:'active',order_count:pages.some(p=>p==='orders'||p==='custom-orders') ? 3 : null,preview_medusa_customer_id:'cus_2'},
              {customer_no:'CUS3',status:'active',order_count:pages.some(p=>p==='orders'||p==='custom-orders') ? 0 : null,preview_medusa_customer_id:null},
            ],
          }],
        }
      },
    }
    const res = await listCustomerProfiles(db as any,{limit:'20',offset:'0'},{
      enabled:true,super_admin:false,pages,create_invoices:false,manage_payment_limit:false
    })
    return {res,queries}
  }

  // With order grant: single GROUP BY query across merged family (zero N+1)
  const authorized = await runList(['customers','orders'],true)
  assert.equal(authorized.res.count,2)
  assert.equal(authorized.res.profiles[0].order_count,3)
  assert.equal(authorized.res.profiles[0].preview_medusa_customer_id,'cus_2')
  const listSql = authorized.queries.find(q=>q.includes('WITH RECURSIVE matches'))
  assert.ok(listSql)
  assert.equal(authorized.queries.filter(q=>q.includes('JOIN public.d4u_order')).length,1)
  assert.match(listSql,/GROUP BY f\.target_no/)
  assert.match(listSql,/merged_into_customer_no=f\.member_no/)

  // Without order grant: never queries d4u_order and emits NULL::int AS order_count
  const customersOnly = await runList(['customers'],true)
  assert.equal(customersOnly.queries.some(q=>q.includes('public.d4u_order')),false)
  assert.equal(customersOnly.queries.length,1)
  assert.match(customersOnly.queries[0],/NULL::int AS order_count/)
})

test('profile counts and the unified order filter agree for nested merges and deleted orders', async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  const migration = new Migration20261223052300(null!,null!)
  await migration.up()
  for (const sql of migration.getQueries()) await db.exec(String(sql))
  await db.exec(`INSERT INTO d4u_customer_profile(customer_no,status,merged_into_customer_no) VALUES
    ('CUS1','active',NULL),('CUS2','merged','CUS1'),('CUS3','merged','CUS2'),('CUS4','active',NULL);
    CREATE TABLE d4u_order(id int, customer_no text, deleted_at timestamptz);
    INSERT INTO d4u_order VALUES (1,'CUS1',NULL),(2,'CUS2',NULL),(3,'CUS3',NULL),(4,'CUS3',now())`)
  const grant = {enabled:true,super_admin:false,pages:['customers','custom-orders'],create_invoices:false,manage_payment_limit:false}
  const {profiles} = await listCustomerProfiles(db,{},grant)
  assert.deepEqual(profiles.map(p=>p.order_count),[3,1,1,0])
  assert.deepEqual(await resolveCustomerProfileOrderNos(db,'cus1'),['CUS1','CUS2','CUS3'])
  assert.deepEqual(await resolveCustomerProfileOrderNos(db,'CUS2'),['CUS2'])
  const hidden = await listCustomerProfiles(db,{},{...grant,pages:['customers']})
  assert.ok(hidden.profiles.every(p=>p.order_count===null))
})

// Run only on a freshly migrated local PG17 copy.
if (process.env.CUSTOMER_MASTER_TEST_PG_DIR) test('PG17 customer master',async t=>{
  // Exercise the explicit rollback mode, including legacy sequence allocation.
  process.env.WEBSITE_CUS_ISSUANCE_ENABLED='true'
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/master_599')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pg = database(url.href),db=accountDatabase(pg)
  t.after(()=>pg.end())
  const {rows:[info]} = await pg.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS name,inet_server_port() AS port`)
  assert.equal(info.name,'master_599')
  assert.equal(info.port,+url.port)
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.CUSTOMER_MASTER_TEST_PG_DIR!))
  const scalar = async (sql:string)=>(await pg.query(sql)).rows[0].n
  assert.equal(await scalar('SELECT count(*)::int AS n FROM customer'),0)
  const state = async ()=>(await pg.query(`SELECT last_value,is_called,
    (SELECT count(*)::int FROM d4u_customer_profile) AS profiles,
    (SELECT count(*)::int FROM d4u_customer_identity) AS identities,
    (SELECT count(*)::int FROM d4u_customer_auth_mail_outbox) AS mail,
    (SELECT count(*)::int FROM d4u_custom_outbox_event) AS events,
    (SELECT count(*)::int FROM d4u_tracking_outbox_event) AS tracking FROM d4u_customer_no_seq`)).rows[0]
  await t.test('initial four digits, concurrency, conflicting number retry and no rewind',async()=>{
    assert.equal(await allocateNextCustomerNo(pg),'CUS0001')
    await pg.query("INSERT INTO d4u_customer_profile(customer_no) VALUES ('CUS0002')")
    assert.equal(await allocateNextCustomerNo(pg),'CUS0003')
    const empty = await listCustomerProfiles(pg,{},{
      enabled:true,super_admin:true,pages:[],create_invoices:false,manage_payment_limit:false,
    })
    assert.equal(empty.profiles[0].order_count,0)
    await pg.query("DELETE FROM d4u_customer_profile WHERE customer_no='CUS0002'")
    const numbers = await Promise.all(Array.from({length:48},async (_,n)=>{
      if (n%4===0) await syncCustomerNoSequence(pg)
      return allocateNextCustomerNo(pg)
    }))
    assert.equal(new Set(numbers).size,48)
    assert.equal(await syncCustomerNoSequence(pg),'51')
  })

  const email = (id:string)=>id+'@example.test'
  await pg.query(`INSERT INTO customer(id,email,has_account)
    SELECT key,key||'@example.test',key<>'guest' FROM unnest(ARRAY['a','b','solo','blocked','revoked','guest']) AS key;
    INSERT INTO d4u_flow_customer_staging(flow_cus_id,crm_id,display_name,phone,merged_into_cus_id)
      SELECT 'CUS'||n,CASE WHEN n IN (1,3,4) THEN 'crm-'||n END,
        CASE WHEN n=1 THEN 'Private Person' END,CASE WHEN n=1 THEN '5551234567' END,
        CASE WHEN n=14169 THEN 'CUS1' END FROM generate_series(1,14169) n;
    INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,linked_customer_id,email_status,is_primary)
      SELECT 'FCE_'||upper(md5(n::text)),'CUS'||n,
        (CASE n WHEN 1 THEN 'a' WHEN 2 THEN 'b' WHEN 3 THEN 'blocked' WHEN 4 THEN 'blocked'
          WHEN 5 THEN 'revoked' WHEN 13 THEN 'manual-duplicate' WHEN 14 THEN 'manual-duplicate' ELSE 'mailbox'||n END)||'@example.test',
        CASE n WHEN 1 THEN 'a' WHEN 2 THEN 'b' END,
        CASE WHEN n IN (3,4) THEN 'conflict_multi_cus' WHEN n=5 THEN 'revoked' WHEN n=6 THEN 'hold_overflow'
          ELSE 'active' END,n NOT IN (3,4,5,6) FROM generate_series(1,13618) n;
    INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,audit_bucket,detail_json)
      SELECT 'FS_'||upper(md5(n::text)),'key'||n,'CD'||n,'CUS'||n,'CD'||n,'New','A1_LINKED',
      '{"shipment":{"carrier":"DHL","address":"secret"},"payments":[{"card":"private"}]}'::jsonb
      FROM unnest(ARRAY[1,2,3,14169]) n`)
  await t.test('read-only plan, legacy chain, 14,169 numbers, negative evidence, no mail or PII, zero replay',async()=>{
    const before = await state()
    await pg.query('ANALYZE d4u_flow_customer_staging; ANALYZE d4u_flow_customer_email')
    const dry = await backfillCustomerMaster(['--dry-run'])
    assert.equal(dry.mode,'dry-run')
    assert.equal(dry.standalone_candidates,1)
    assert.deepEqual(await state(),before)
    await assert.rejects(backfillCustomerMaster(['--apply','--dry-run']))
    const cli = await promisify(execFile)(process.execPath,['-r','ts-node/register','src/scripts/backfill-customer-master.ts','--apply'])
    const result = JSON.parse(cli.stdout)
    assert.doesNotMatch(cli.stdout+cli.stderr+JSON.stringify(dry),/@|Private|555123|CUS\d|crm-|CID_/i)
    assert.equal(result.profiles_inserted,14170)
    assert.equal(result.identities_inserted,13619)
    assert.equal(result.standalone_inserted,1)
    assert.equal(result.accounts_inserted,13610)
    assert.equal(result.identities_updated,13612)
    assert.equal(await scalar("SELECT display_name AS n FROM d4u_customer_profile WHERE customer_no='CUS1'"),'a')
    assert.equal(await scalar(`SELECT count(*)::int AS n FROM d4u_customer_identity i
      JOIN customer c ON c.id=i.medusa_customer_id JOIN d4u_customer_profile p USING(customer_no)
      WHERE c.has_account AND c.first_name=split_part(i.email_normalized,'@',1) AND c.last_name IS NULL
        AND p.primary_medusa_customer_id=c.id AND p.display_name=c.first_name`),13610)
    assert.equal(await scalar("SELECT count(*)::int AS n FROM d4u_customer_identity WHERE status<>'active' AND medusa_customer_id IS NOT NULL"),0)
    assert.equal(result.merged_links_updated,1)
    assert.equal(await scalar("SELECT customer_no AS n FROM d4u_customer_identity WHERE medusa_customer_id='solo'"),'CUS14170')
    assert.equal(await scalar(`SELECT count(*)::int AS n FROM d4u_flow_customer_staging s
      LEFT JOIN d4u_customer_profile p ON p.customer_no=s.flow_cus_id WHERE p.customer_no IS NULL`),0)
    assert.deepEqual((await pg.query(`SELECT status,count(*)::int AS n FROM d4u_customer_identity
      WHERE status<>'active' GROUP BY status ORDER BY status`)).rows,
      [{status:'conflict',n:4},{status:'hold',n:1},{status:'revoked',n:1}])
    const after = await state()
    assert.deepEqual([after.last_value,after.mail,after.events,after.tracking],['14170',0,0,0])
    const replay = await backfillCustomerMaster(['--apply'])
    assert.deepEqual([replay.profiles_inserted,replay.identities_inserted,replay.merged_links_updated,
      replay.primary_links_updated,replay.standalone_inserted],[0,0,0,0,0])
    assert.deepEqual(await state(),after)
    assert.equal((await resolveRootCustomer(pg,{customer_no:'CUS14169'}))?.root_customer_no,'CUS1')
  })

  await t.test('C1 and revoked identities cannot be reactivated by login, manual add or SQL',async()=>{
    await assert.rejects(pg.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized)
      VALUES ('CID_'||repeat('A',32),'CUS2','a@example.test')`),{code:'23505',constraint:'idx_d4u_customer_identity_active_email'})
    for (const id of ['blocked','revoked']) {
      const no = await db.run(work=>work.transaction(tx=>ensureWebsiteCustomerProfile(tx,{email:email(id),medusa_customer_id:id,verified:true})))
      assert.equal(no,null)
      await assert.rejects(db.run(work=>addCustomerIdentity(work,{customer_no:'CUS2',version:1,email:email(id),actor_id:'staff'})),
        {status:409,code:'CUSTOMER_IDENTITY_CONFLICT'})
      assert.deepEqual(await mirrorRows(pg,id,email(id)),[])
    }
    assert.equal(await resolveRootCustomer(pg,{email:email('manual-duplicate')}),null)
    assert.equal(await resolveRootCustomer(pg,{email:email('a'),medusa_customer_id:'b'}),null)
    await pg.query(`INSERT INTO customer(id,email,has_account) VALUES ('new','new@example.test',true)`)
    const created = await Promise.all([1,2,3].map(()=>db.run(work=>work.transaction(tx=>
      ensureWebsiteCustomerProfile(tx,{email:email('new'),medusa_customer_id:'new',verified:true})))))
    assert.deepEqual(created,Array(3).fill('CUS14171'))
    assert.equal((await state()).last_value,'14171')
  })

  const request = {from_customer_no:'CUS1',to_customer_no:'CUS2',request_id:'merge-1',reason:'Confirmed',
    actor_id:'staff-1',from_version:1,to_version:1}
  const merge = (values:Partial<typeof request>={})=>db.run(work=>mergeCustomerProfiles(work,{...request,...values}))
  await t.test('self, CRM and stale versions reject, failed audit rolls everything back',async()=>{
    await assert.rejects(merge({to_customer_no:'CUS1'}),{status:409,code:'CUSTOMER_SELF_MERGE'})
    await assert.rejects(merge({to_customer_no:'CUS3'}),{status:409,code:'CRM_ID_CONFLICT'})
    await assert.rejects(merge({from_version:2}),{status:409,code:'CUSTOMER_VERSION_CONFLICT'})
    await pg.query(`INSERT INTO d4u_order(id,order_no,origin,title)
      VALUES ('merge-source','CD1','legacy_flow','Source'),('merge-target','CD2','legacy_flow','Target');
      INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at)
      SELECT id,id,id,id,now()+interval '1 day' FROM customer WHERE id IN ('a','b','solo');
      ALTER TABLE d4u_customer_merge_log ADD CONSTRAINT fail_audit CHECK (false)`)
    try { await assert.rejects(merge(),{code:'23514'}) }
    finally { await pg.query('ALTER TABLE d4u_customer_merge_log DROP CONSTRAINT fail_audit') }
    assert.equal(await scalar("SELECT count(*)::int AS n FROM d4u_order WHERE customer_no IS NOT NULL"),0)
    assert.equal(await scalar('SELECT count(*)::int AS n FROM d4u_customer_refresh_session WHERE revoked_at IS NOT NULL'),0)
    assert.equal((await resolveRootCustomer(pg,{email:email('a')}))?.root_customer_no,'CUS1')
  })

  const customers = ['a','b','solo','alias','unavailable','blocked','mailbox6'].map(id=>({id,email:email(id),has_account:true,first_name:id}))
  const dependencies = {db,secret:'local',native:{
    get:async (id:string)=>customers.find(c=>c.id===id),
    find:async (value:string)=>customers.find(c=>c.email===value),
    passwordProviders:async()=>[],hasPassword:async(id:string)=>id==='a',
    verifyPassword:async (id:string,_email:string,password:string)=>assert.equal(password,'private-'+id),
    jwt:async (_id:string,claims:{d4u_family_id:string})=>claims.d4u_family_id,
  }} as unknown as AccountDependencies
  const service = accountService(dependencies)
  await t.test('concurrent replay, reauthentication, complete family orders, account-local credentials, filtered details',async()=>{
    await pg.query(`INSERT INTO d4u_flow_order_stage_media(id,staging_id,flow_product_no,source_report_id,
      gallery_kind,media_type,media_url,snapshot_at)
      SELECT 'stage',id,flow_product_no,'001','cad','image','https://img.3654u.top/family.jpg',now()
      FROM d4u_flow_order_staging WHERE order_no='CD2'`)
    const [result,replay] = await Promise.all([merge(),merge()])
    assert.deepEqual(replay,result)
    assert.deepEqual((await pg.query("SELECT customer_no,version FROM d4u_order WHERE id LIKE 'merge-%' ORDER BY id")).rows,
      [{customer_no:null,version:1},{customer_no:'CUS2',version:2}])
    await pg.query("DELETE FROM d4u_order WHERE id IN ('merge-source','merge-target')")
    assert.equal(result.moved_identities_count,1)
    assert.equal(await scalar('SELECT count(*)::int AS n FROM d4u_customer_merge_log'),1)
    assert.equal(await scalar(`SELECT count(*)::int AS n FROM d4u_customer_refresh_session WHERE revoked_at IS NOT NULL`),2)
    await assert.rejects(merge({reason:'changed'}),{code:'MERGE_REQUEST_CONFLICT'})
    await assert.rejects(merge({request_id:'again'}),{code:'CUSTOMER_NOT_ACTIVE'})
    await assert.rejects(merge({request_id:'reverse',from_customer_no:'CUS2',to_customer_no:'CUS1',from_version:2}),
      {code:'CUSTOMER_NOT_ACTIVE'})
    assert.equal(await scalar("SELECT crm_id AS n FROM d4u_customer_profile WHERE customer_no='CUS2'"),'crm-1')
    assert.equal(await scalar("SELECT crm_id AS n FROM d4u_customer_profile WHERE customer_no='CUS1'"),null)
    assert.equal(await scalar("SELECT primary_medusa_customer_id AS n FROM d4u_customer_profile WHERE customer_no='CUS2'"),'b')
    for (const id of ['a','b']) {
      await assert.rejects(service.studioOrders(id,id),{status:401})
      const auth = await service.login({email:email(id),password:'private-'+id})
      assert.equal(auth.customer.customer_no,'CUS2')
      assert.equal(auth.customer.id,id)
      assert.equal(auth.customer.has_password,id==='a')
      const root = await resolveRootCustomer(pg,{email:email(id),medusa_customer_id:id})
      assert.deepEqual(root?.all_customer_nos,['CUS1','CUS14169','CUS2'])
      assert.deepEqual(root?.active_medusa_customer_ids,['a','b'])
      const page = await service.studioOrders(id,auth.access_token)
      assert.deepEqual(page.orders.map(o=>o.order_no).sort(),['CD1','CD14169','CD2'])
      for (const piece of page.orders) {
        const detail = await service.studioOrder(id,auth.access_token,piece.detail_key!)
        if (piece.order_no==='CD2') assert.match(JSON.stringify(detail.order.galleries),/family[.]jpg/)
        assert.doesNotMatch(JSON.stringify(detail),/@|secret|private|address|password|card|phone|customer_id|crm_id/i)
      }
      assert.equal(await mirrorDetail(pg,id,email(id),'CD3'),null)
    }
    assert.deepEqual(await mirrorRows(pg,'solo',email('solo')),[])
    const replayAfterMerge = await backfillCustomerMaster(['--apply'])
    assert.equal(replayAfterMerge.identities_inserted,0)
    assert.equal(replayAfterMerge.profiles_inserted,0)
    assert.equal((await state()).last_value,'14171')
  })

  await t.test('revocation cuts off both detail and old session, retains the other mailbox',async()=>{
    const id = await scalar("SELECT id AS n FROM d4u_customer_identity WHERE medusa_customer_id='a'")
    const revoked = await db.run(work=>revokeCustomerIdentity(work,{customer_no:'CUS2',version:2,id}))
    assert.equal(revoked.version,3)
    assert.equal(await scalar("SELECT count(*)::int AS n FROM d4u_customer_refresh_session WHERE customer_id='a' AND revoked_at IS NULL"),0)
    assert.equal((await service.login({email:email('a'),password:'private-a'})).customer.customer_no,null)
    assert.equal(await mirrorDetail(pg,'a',email('a'),'CD1'),null)
    assert.equal((await mirrorRows(pg,'b',email('b'))).length,3)
  })

  await t.test('blocked and held logins never fall through to direct Flow, profile lock failures preserve login',async()=>{
    await pg.query(`INSERT INTO customer(id,email,has_account)
      VALUES ('unavailable','unavailable@example.test',true),('mailbox6','mailbox6@example.test',true)`)
    for (const id of ['blocked','mailbox6']) {
      const auth = await service.login({email:email(id),password:'private-'+id})
      assert.equal(auth.customer.customer_no,null)
      assert.deepEqual((await service.studioOrders(id,auth.access_token)).orders,[])
      await assert.rejects(service.studioOrder(id,auth.access_token,'CD1'),{status:404})
    }
    const locker = await pg.connect()
    try {
      await locker.query('BEGIN')
      await locker.query('LOCK TABLE d4u_customer_profile IN ACCESS EXCLUSIVE MODE')
      const auth = await service.login({email:email('unavailable'),password:'private-unavailable'})
      assert.ok(auth.access_token)
      assert.equal(auth.customer.customer_no,null)
    } finally {
      await locker.query('ROLLBACK')
      locker.release()
    }
    const retry = await service.login({email:email('unavailable'),password:'private-unavailable'})
    assert.ok(retry.customer.customer_no)
    assert.equal((await service.profile('unavailable')).customer_no,retry.customer.customer_no)
  })

  await t.test('Medusa HTTP router validates real IAM sessions, staff grants, mutation inputs and error statuses',async t=>{
    const {api,preview,origin} = await masterRouter(t,base,dependencies)
    await api('',401,undefined,false)
    await api('',403)
    await api('/merge',403,{})
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,orders,custom-orders}'")
    await api('',400,{customer_no:'CUS100'})
    await api('',400,{})
    await api('',409,{email:email('blocked'),display_name:'Should roll back'})
    assert.equal((await api('?q=Should%20roll%20back',200)).count,0)
    const created = await api('',201,{email:'create@example.test',display_name:'Test',phone:'123'})
    const path = '/'+created.customer_no
    const initial = (await api(path,200)).profile
    assert.equal(initial.display_name,'create')
    assert.match(initial.preview_medusa_customer_id,/^cus_/)
    assert.equal(initial.primary_medusa_customer_id,initial.preview_medusa_customer_id)
    assert.match(created.customer_no,/^CUS[0-9]+$/)
    const edit = {display_name:'Edited',phone:null,contact_channel:'chat',version:created.version}
    const updated = await api(path,200,edit,true,'PATCH')
    assert.equal(updated.version,created.version+1)
    await api(path,409,edit,true,'PATCH')
    const edited = (await api(path,200)).profile
    assert.equal(edited.display_name,'Edited')
    assert.equal(edited.phone,null)
    assert.equal(edited.primary_email,'create@example.test')
    assert.equal(edited.order_count,0)
    assert.equal((await api('?q=create%40example.test',200)).profiles[0].order_count,0)
    for (const q of ['CUS1','crm-1','a@example.test','5551234567']) {
      const data = await api('?q='+encodeURIComponent(q)+'&limit=1',200)
      assert.equal(data.profiles.length,1)
    }
    assert.equal((await api('?status=merged&offset=500',200)).count,2)
    const {profile} = await api('/CUS2',200)
    assert.equal(profile.identities.length,2)
    assert.equal(profile.merge_logs.length,1)
    assert.equal(profile.order_stats.flow_count,0)
    // The fixture contains only Flow staging rows, no unified orders.
    assert.equal(profile.order_count,0)
    assert.equal((await api('/CUS1',200)).profile.order_count,0)
    assert.equal((await api('?q=b%40example.test',200)).profiles[0].order_count,0)
    assert.equal(profile.order_stats.native_count,0)
    assert.deepEqual(profile.merged_from_customer_nos,['CUS1','CUS14169'])
    await api('/CUS2/identities',400,{version:3,email:'bad'})
    await t.test('detail matches the unified family scope even for conflict profiles, with peers under the customer grant',async()=>{
      await pg.query(`INSERT INTO d4u_order(id,order_no,origin,fulfillment_mode,customer_no,title,deleted_at)
        VALUES ('a','a','legacy_flow','bespoke','CUS1','Ring',NULL),
          ('b','b','website_checkout','standard','CUS14169','Band',NULL),
          ('c','c','legacy_flow','bespoke','CUS2','Ring',NULL),
          ('d','d','website_checkout','standard','CUS3','Band',NULL),
          ('e','e','website_checkout','standard','CUS3','Hidden',now());
        INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
          VALUES ('CID_'||repeat('7',32),'CUS9','blocked@example.test','revoked'),
            ('CID_'||repeat('8',32),'CUS10','blocked@example.test','active')`)
      try {
        for (const pages of ['customers,orders','customers,custom-orders','customers']) {
          await pg.query('UPDATE d4u_staff_direct_grant SET permissions=$1',[pages.split(',')])
          for (const [no,bespoke,standard] of [['CUS2',2,1],['CUS1',1,0],['CUS3',0,1]] as const) {
            const current=(await api('/'+no,200)).profile
            const visible=pages!=='customers'
            assert.equal(current.order_count,visible?bespoke+standard:null)
            assert.deepEqual(current.order_stats,{flow_count:visible?bespoke:null,native_count:visible?standard:null})
            if (no==='CUS3') assert.deepEqual(current.identities[0].conflict_peer_customer_nos,['CUS10','CUS4'])
          }
        }
      } finally {
        await pg.query(`DELETE FROM d4u_customer_identity WHERE id IN ('CID_'||repeat('7',32),'CID_'||repeat('8',32));
          DELETE FROM d4u_order WHERE id IN ('a','b','c','d','e');
          UPDATE d4u_staff_direct_grant SET permissions='{customers,orders,custom-orders}'`)
      }
    })
    const view = await preview('b')
    const page = await view()
    assert.equal(page.status,200)
    assert.equal((await page.json()).orders.length,3)
    const added = await api('/CUS2/identities',201,{version:3,email:' New-Email@Example.Test '})
    assert.equal((await view()).status,401)
    assert.equal(added.identity.email_normalized,'new-email@example.test')
    assert.match(added.identity.medusa_customer_id,/^cus_/)
    // Product + chat preview is independent of the standard Orders page.
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,custom-orders}'")
    const silentView = await preview(added.identity.medusa_customer_id)
    assert.deepEqual((await (await silentView()).json()).orders.map(o=>o.order_no).sort(),['CD1','CD14169','CD2'])
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{customers,orders,custom-orders}'")
    await api('/CUS2/identities',409,{version:4,email:'blocked@example.test'})
    await api('/CUS2/identities/'+added.identity.id+'/revoke',200,{version:4})
    const pair = {from_customer_no:'CUS5',to_customer_no:'CUS4',from_version:1,to_version:1}
    const before = await state()
    const plan = await api('/merge/preview',200,pair)
    assert.equal(plan.moved_identities_count,0)
    assert.deepEqual(await state(),before)
    await api('/merge/preview',409,{...pair,from_customer_no:'CUS3'})
    await api('/merge/preview',409,{...pair,from_version:2})
    const body = {request_id:'admin',from_customer_no:'CUS3',to_customer_no:'CUS4',
      from_version:1,to_version:1,reason:'Verified'}
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='false'
    assert.equal((await api('/merge',403,body)).code,'TRANSITION_MANAGED_BY_FLOW')
    assert.deepEqual(await state(),before)
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    assert.equal((await api('/merge',409,body)).code,'CRM_ID_CONFLICT')
    await api('/merge',400,{...body,actor_id:'spoof'})
    await api('/merge',200,{...body,from_customer_no:'CUS5'})
    assert.equal(await scalar("SELECT actor_id AS n FROM d4u_customer_merge_log WHERE request_id='admin'"),'staff-1')

    await t.test('secondary mailbox, CRM-only rows and media use the same HTTP and preview scope until revoked',async()=>{
      await pg.query(`INSERT INTO customer(id,email,has_account) VALUES ('alias','alias@example.test',true);
        INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,crm_id,order_no,status,audit_bucket)
        SELECT 'FS_'||upper(md5(k)),k,k,cus,'crm-1',k,'New','A1_LINKED'
        FROM (VALUES ('CRM_ONLY',NULL),('FOREIGN_CUS','CUS3'),('BOTH_KEYS','CUS1')) AS v(k,cus)`)
      const current = (await api('/CUS2',200)).profile
      assert.equal(current.order_stats.flow_count,0)
      assert.equal(current.order_count,0)
      assert.equal((await api('?q=b%40example.test',200)).profiles[0].order_count,0)
      const added = await api('/CUS2/identities',201,{version:current.version,email:email('alias')})
      async function login() {
        const auth = await service.login({email:email('alias'),password:'private-alias'})
        const version = await scalar("SELECT session_version AS n FROM d4u_customer_credential_state WHERE customer_id='alias'")
        const token = sign({actor_id:'alias',actor_type:'customer',auth_identity_id:'auth_alias',
          app_metadata:{d4u_family_id:auth.access_token,d4u_account_access:true,d4u_session_version:version}},
          process.env.JWT_SECRET!,{expiresIn:60})
        return (path:string)=>fetch(origin+'/store/account/'+path,{headers:{
          authorization:'Bearer '+token,'x-publishable-api-key':'pk_test'}})
      }
      const get = await login(), view = await preview('alias')
      assert.equal((await fetch(origin+'/store/account/products',{headers:{'x-publishable-api-key':'pk_test'}})).status,401)
      assert.equal((await get('products?email=b%40example.test')).status,400)
      assert.equal((await get('products/FOREIGN_CUS')).status,404)
      for (const res of [await get('products'),await get('orders/studio'),await view()]) {
        assert.equal(res.status,200)
        assert.deepEqual((await res.json()).orders.map(o=>o.order_no).sort(),['BOTH_KEYS','CD1','CD14169','CD2','CRM_ONLY'])
      }
      for (const res of [await get('products/CD2'),await get('products/detail?order_no=CD2'),
        await get('orders/studio/detail?order_no=CD2'),await view('/studio-orders/detail?order_no=CD2')]) {
        assert.equal(res.status,200)
        assert.match(JSON.stringify((await res.json()).order.galleries),/family[.]jpg/)
      }
      await pg.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,email_status)
        VALUES ('FCE_'||repeat('E',32),'CUS3','alias@example.test','conflict_multi_cus')`)
      assert.deepEqual((await (await get('products')).json()).orders,[])
      assert.equal((await get('products/CD2')).status,404)
      assert.equal((await view()).status,401)
      await pg.query("DELETE FROM d4u_flow_customer_email WHERE email_normalized='alias@example.test'")
      const restored = await preview('alias')
      await api('/CUS2/identities/'+added.identity.id+'/revoke',200,{version:added.version})
      assert.equal((await restored()).status,401)
      assert.equal((await get('products')).status,401)
      assert.equal((await view()).status,401)
      const again = await login()
      assert.deepEqual((await (await again('products')).json()).orders,[])
      assert.equal((await again('products/CD2')).status,404)
      assert.equal((await mirrorRows(pg,'b',email('b'))).length,5)
      await pg.query(`UPDATE d4u_flow_customer_staging SET crm_id=NULL WHERE flow_cus_id='CUS1';
        UPDATE d4u_flow_customer_staging SET crm_id='crm-1' WHERE flow_cus_id='CUS12'`)
      assert.equal(await mirrorDetail(pg,'b',email('b'),'CRM_ONLY'),null)
      assert.equal(await mirrorDetail(pg,'b',email('b'),'BOTH_KEYS'),null)
      assert.equal((await api('/CUS2',200)).profile.order_stats.flow_count,0)
    })
  })

  await t.test('opposite merges serialize, duplicate pending and held decisions cannot expand access',async()=>{
    await pg.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
      VALUES ('CID_'||repeat('B',32),'CUS7','pending@example.test','pending'),
        ('CID_'||repeat('C',32),'CUS7','held@example.test','hold'),
        ('CID_'||repeat('D',32),'CUS8','pending@example.test','hold')`)
    const pair = {from_customer_no:'CUS7',to_customer_no:'CUS8',request_id:'opposite'}
    const race = await Promise.allSettled([merge(pair),merge({...pair,from_customer_no:'CUS8',to_customer_no:'CUS7',request_id:'other'})])
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    const rejected = race.find(r=>r.status==='rejected')
    assert.ok(rejected?.status==='rejected')
    assert.equal(rejected.reason.status,409)
    assert.equal(rejected.reason.code,'CUSTOMER_VERSION_CONFLICT')
    assert.equal(await scalar("SELECT count(*)::int AS n FROM d4u_customer_identity WHERE email_normalized='pending@example.test' AND status='hold'"),1)
    const root = await resolveRootCustomer(pg,{customer_no:'CUS7'})
    assert.equal(root?.active_emails.length,2)
    assert.equal(await resolveRootCustomer(pg,{email:'held@example.test'}),null)
    assert.equal(await scalar(`SELECT count(*)::int AS n FROM d4u_customer_identity
      WHERE customer_no IN ('CUS7','CUS8') AND is_primary AND status='active'`),1)
    await pg.query(`UPDATE d4u_customer_profile SET status='merged',merged_into_customer_no=
      CASE customer_no WHEN 'CUS9' THEN 'CUS10' ELSE 'CUS9' END WHERE customer_no IN ('CUS9','CUS10')`)
    assert.equal(await resolveRootCustomer(pg,{customer_no:'CUS9'}),null)
  })

  await t.test('migration replay and down preserve the sequence, decisions and logs',async()=>{
    const before = await state()
    for (const method of ['up','down'] as const) {
      const migration = new Migration20261223052300(null!,null!)
      await migration[method]()
      for (const query of migration.getQueries()) await pg.query(String(query))
    }
    assert.deepEqual(await state(),before)
    assert.equal(await scalar('SELECT count(*)::int AS n FROM d4u_customer_merge_log'),3)
  })
})
