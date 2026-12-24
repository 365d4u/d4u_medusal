import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Pool } from 'pg'
import { accountService, type AccountDependencies } from '../src/modules/customer-account/account'
import { accountDatabase } from '../src/modules/customer-account/database'
import { mailboxWhitespace } from '../src/modules/customer-account/flow-customer-candidates'
import { mirrorEmails, planMirror, validateMirror } from '../src/modules/customer-account/flow-customer-mirror'
import { importCustomerMirror } from '../src/modules/customer-account/flow-customer-mirror-import'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { mirrorListSql, mirrorRows } from '../src/modules/customer-account/flow-products-read'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { exportCustomerMirror } from '../src/scripts/export-flow-customers-mirror'
import { importMirrorFile } from '../src/scripts/import-flow-customers-mirror'

const address = (n:number) => 'mirror'+n+'@example.test'
const date = (day:number) => new Date(Date.UTC(2026,0,day)).toISOString()
function profile(n:number,count:number,crm=true) {
  return {flow_cus_id:'CUS'+n,crm_id:crm ? String(n) : null,display_name:null,phone:null,
    contact_channel:null,merged_into_cus_id:null,source_updated_at:null,snapshot_at:date(1),
    raw_email:Array.from({length:count},(_,i)=>address(n*10+i)).join(';')}
}

test('whole tokens, deduplication, no domain guessing and global C1 before partitioning',() => {
  const raw = '　'+address(1).toUpperCase()+'.,'+address(2)+'／'+address(1)+';bad@@x.test\n'+address(3)+'。;x@gmial.com'
  assert.deepEqual(mirrorEmails(raw),[1,2,3].map(address))
  const input = Array.from({length:501},(_,n)=>profile(n,1,false))
  input[500].raw_email = input[0].raw_email
  input[1].raw_email = 'invalid'
  input[2].raw_email = ''
  const plan = planMirror(validateMirror(input),[],false)
  assert.equal(plan.emails.filter(e => e.email_status==='conflict_multi_cus').length,2)
  assert.equal(plan.customers[1].audit_status,'bad_email')
  assert.equal(plan.customers[2].audit_status,'no_email')
  assert.throws(()=>validateMirror([profile(1,1),{...profile(2,1),crm_id:'1'}]))
})

// Run only against a freshly migrated, isolated PG17 database.
if (process.env.FLOW_MIRROR_TEST_PG_DIR) test('PG17 directory, CLI, verified account reads and four-stage media',async t => {
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(+url.port>10000 && !url.search && !url.password && url.pathname==='/mirror_517')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pool = new Pool({connectionString:url.href})
  const db = await pool.connect()
  t.after(async()=>{db.release();await pool.end()})
  const {rows:[info]} = await db.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS name,inet_server_port() AS port`)
  assert.equal(await realpath(info.dir),await realpath(process.env.FLOW_MIRROR_TEST_PG_DIR!))
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(info.port,+url.port)
  assert.equal(info.name,'mirror_517')
  assert.equal((await db.query('SELECT id FROM customer LIMIT 1')).rows.length,0)
  const dir = await mkdtemp('/tmp/mirror-test-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file = dir+'/profiles.ndjson'
  await t.test('private read-only paginated export with atomic publish and no identifiers in output',async () => {
    await db.query(`CREATE TABLE active_customers AS SELECT 'CUS'||n AS customer_no,n::text AS crm_id,
      NULL::text AS display_name,NULL::text AS phone,NULL::text AS current_contact_channel,
      'export'||n||'@example.test' AS email,NULL::text AS merged_into_customer_no,localtimestamp AS updated_at
      FROM generate_series(1,501) n`)
    const read = async (sql:string) => (await db.query(sql)).rows
    const summary = await exportCustomerMirror(file,read)
    assert.equal(summary.customers,501)
    assert.equal((await stat(file)).mode & 0o777,0o600)
    assert.equal(summary.sha256,createHash('sha256').update(await readFile(file)).digest('hex'))
    assert.doesNotMatch(JSON.stringify(summary),/@|CUS/)
    await assert.rejects(exportCustomerMirror(file,read))
    await assert.rejects(exportCustomerMirror(dir+'/bad',async sql => {
      const rows = await read(sql)
      if (rows.length===1) rows[0].watermark = 'changed'
      return rows
    }))
    await assert.rejects(stat(dir+'/bad'))
  })
  const profiles = [profile(1,2),profile(2,5,false),profile(3,1),profile(4,1),profile(5,6),profile(6,2)]
  profiles[3].raw_email = profiles[2].raw_email
  const save = (rows:typeof profiles) => writeFile(file,rows.map(p => JSON.stringify(p)).join('\n')+'\n',{mode:0o600})
  await save(profiles)
  const run = (...args:string[])=>importMirrorFile(['--input',file,...args])
  const ensure = '--ensure-medusa-accounts'
  await db.query(`INSERT INTO customer(id,email,has_account) VALUES
    ('member',$1,true),('shared',$2,true),('overflow',$3,true),('guest',$4,false),
    ('duplicate',$5,true),('duplicate-guest',upper($5),false)`,[10,30,50,60,61].map(address))
  await importFlowStaging(db,[1,2,3,4,5].flatMap(n=>[1,2].map(i=>({
    customer_no:'CUS'+n,product_no:'P'+n+i,email:address(n*10),
  }))),true)
  const noise = async()=> (await db.query(`SELECT
    (SELECT count(*) FROM auth_identity) AS auth,(SELECT count(*) FROM provider_identity) AS providers,
    (SELECT count(*) FROM d4u_customer_auth_mail_outbox) AS mail,
    (SELECT count(*) FROM d4u_custom_outbox_event) AS events,
    (SELECT count(*) FROM d4u_tracking_outbox_event) AS tracking`)).rows[0]
  const before = await noise()
  await t.test('automatic provisioning, guest and C2 protection, silent inserts, coverage and idempotent replay',async()=>{
    const dry = await run(ensure)
    assert.equal(dry.mode,'dry-run')
    assert.equal(dry.planned_accounts,6)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM d4u_flow_customer_staging')).rows[0].n,0)
    const first = await run('--apply')
    assert.deepEqual(first.email_status,{active:9,conflict_multi_cus:2,hold_overflow:6,revoked:0})
    assert.equal(first.orders_backfilled,8)
    assert.deepEqual([first.accounts_created,first.accounts_linked,first.skipped_guest,first.blocked_conflict],[6,7,1,1])
    assert.deepEqual(first.after,{total:10,visible:4,percent:40})
    assert.doesNotMatch(JSON.stringify(first),/CUS|@|example|mirror[0-9]/)
    const replay = await run('--apply',ensure)
    assert.deepEqual([replay.inserted,replay.updated,replay.accounts_created,replay.accounts_linked,replay.orders_backfilled],[0,0,0,0,0])
    assert.deepEqual(await noise(),before)
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM customer WHERE metadata->>'source'='flow_import'
      AND first_name=split_part(email,'@',1) AND last_name IS NULL`)).rows[0].n,6)
    assert.equal((await db.query("SELECT has_account FROM customer WHERE id='guest'")).rows[0].has_account,false)
    const down = new Migration20261223051700(null!,null!)
    await down.down()
    assert.deepEqual(down.getQueries(),[])
    const up = new Migration20261223051700(null!,null!)
    await up.up()
    for (const sql of up.getQueries()) await db.query(String(sql))
    assert.equal((await db.query('SELECT count(*)::int AS n FROM d4u_flow_customer_email')).rows[0].n,17)
  })
  const previous = {...process.env}
  t.after(()=>{process.env=previous})
  process.env.FLOW_PRODUCTS_MODE='mirror'
  process.env.FLOW_PRODUCTS_REFRESH_ENABLED='false'
  await db.query(`INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,expires_at)
    SELECT id,id,id,id,now()+interval '1 day' FROM customer WHERE has_account;
    INSERT INTO d4u_flow_order_stage_media(id,staging_id,flow_product_no,source_report_id,gallery_kind,
      media_type,media_url,snapshot_at)
    SELECT id||kind,id,flow_product_no,id||kind,kind,CASE WHEN kind='casting' THEN 'video' ELSE 'image' END,
      'https://img.3654u.top/'||kind||CASE WHEN kind='casting' THEN '.mp4' ELSE '.jpg' END,now()
    FROM d4u_flow_order_staging CROSS JOIN unnest(ARRAY['sketch','cad','wax','casting']) AS kind`)
  const members = (await db.query('SELECT id,email,has_account FROM customer WHERE has_account')).rows
  const id = (n:number) => members.find(m=>m.email===address(n))!.id as string
  const account = accountService({db:accountDatabase(pool),native:{
    get:async (key:string)=>members.find(m=>m.id===key),
    find:async (email:string)=>members.find(m=>m.email===email),passwordProviders:async()=>[],
  }} as unknown as AccountDependencies)
  const list = async(n:number)=>(await account.studioOrders(id(n),id(n))).orders
  const detail = async(n:number,key:string)=>(await account.studioOrder(id(n),id(n),key)).order
  await t.test('two CRM mailboxes and five fallback mailboxes get identical pieces and galleries',async()=>{
    for (const group of [[10,11],[20,21,22,23,24]]) {
      const expected = await list(group[0])
      assert.equal(expected.length,2)
      for (const n of group) {
        assert.deepEqual(await list(n),expected)
        for (const piece of expected) {
          const order = await detail(n,piece.detail_key!)
          assert.deepEqual(order.galleries.map(g=>g.kind),['sketch','cad','wax','casting'])
          assert.equal(order.galleries[3].media[0].type,'video')
          assert.doesNotMatch(JSON.stringify(order),/@|crm_id|raw_email|flow_cus_id|phone|display_name/)
        }
      }
    }
    const key = (await list(10))[0].detail_key!
    for (const n of [20,30,50]) await assert.rejects(detail(n,key),{status:404})
    for (const n of [30,50]) assert.deepEqual(await list(n),[])
    await assert.rejects(detail(30,'P31'),{status:404})
    await assert.rejects(detail(50,'P51'),{status:404})
    await assert.rejects(account.studioOrders(id(10),'missing'),{status:401})
  })
  await t.test('revoke overrides old auto_email, manual rows survive, CRM changes and clears propagate',async()=>{
    await db.query(`INSERT INTO d4u_flow_customer_email(id,flow_cus_id,email_normalized,source)
      VALUES ('FCE_'||repeat('A',32),'CUS1','manual@example.test','admin_manual')`)
    const changed = profiles.map(row=>({...row,snapshot_at:date(2)}))
    changed[0].raw_email=address(11)
    changed[0].crm_id='999'
    changed[2].crm_id=null
    await save(changed)
    const result = await run('--apply','--revoke-missing')
    assert.equal(result.email_status.revoked,1)
    assert.equal(result.orders_backfilled,4)
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM d4u_flow_customer_email
      WHERE source='admin_manual' AND email_status='active'`)).rows[0].n,1)
    assert.deepEqual(await list(10),[])
    await assert.rejects(detail(10,'P11'),{status:404})
    assert.equal((await list(11)).length,2)
    await save(profiles)
    assert.equal((await run('--apply','--revoke-missing')).stale,true)
    assert.deepEqual(await list(10),[])
    await importFlowStaging(db,[{customer_no:'CUS1',product_no:'LATER'}],true)
    assert.equal((await list(11)).length,3)
    assert.equal((await db.query("SELECT count(*)::int AS n FROM d4u_flow_order_staging WHERE flow_cus_id='CUS3' AND crm_id IS NOT NULL")).rows[0].n,0)
  })
  await t.test('reused CRM key, invalid orders and competing imports fail closed',async()=>{
    const moved = profiles.map(row=>({...row,snapshot_at:date(3)}))
    moved[1].crm_id='999'
    await save(moved)
    await db.query("SELECT pg_advisory_lock(hashtextextended('d4u-flow:customer-mirror',0))")
    try { await assert.rejects(run('--apply'),/already running/) }
    finally { await db.query("SELECT pg_advisory_unlock(hashtextextended('d4u-flow:customer-mirror',0))") }
    await run('--apply','--revoke-missing')
    assert.equal((await list(11)).length,3)
    assert.equal((await list(20)).length,2)
    await assert.rejects(detail(20,'P11'),{status:404})
    await db.query(`UPDATE d4u_flow_order_staging SET audit_bucket='BAD_ORDER_NO' WHERE order_no='P11';
      UPDATE d4u_flow_order_staging SET flow_product_no='TEST_WEB_X',title='[Test] fixture' WHERE order_no='P12'`)
    assert.equal((await list(11)).length,1)
    await assert.rejects(detail(11,'P11'),{status:404})
    await db.query(`UPDATE d4u_flow_order_staging SET audit_bucket='A1_LINKED' WHERE order_no='P11';
      UPDATE d4u_flow_order_staging SET flow_product_no='P12',title='Custom jewelry' WHERE order_no='P12'`)
  })
  await t.test('14k directory and 40k products use indexed CRM and fallback paths, p95 below 20 ms',async()=>{
    await db.query(`INSERT INTO d4u_flow_order_staging(id,source_key,flow_product_no,flow_cus_id,order_no,status,audit_bucket)
      SELECT 'FS_'||upper(md5(n::text)),'bulk'||n,'B'||n,'CUS'||(n%13994+7),'B'||n,'','C3_MULTI_EMAIL'
      FROM generate_series(1,39989) n`)
    const all = profiles.concat(Array.from({length:13994},(_,i)=>profile(i+7,1,i%2===0)))
      .map(row=>({...row,snapshot_at:date(4)}))
    const result = await importCustomerMirror(db,all,{apply:true,revokeMissing:true})
    assert.equal(result.before.total,40000)
    assert.equal(result.customers,14000)
    await db.query('ANALYZE d4u_flow_customer_staging; ANALYZE d4u_flow_customer_email; ANALYZE d4u_flow_order_staging')
    const indexes = new Set<string>()
    for (const n of [11,21]) {
      const args = [id(n),address(n),mailboxWhitespace]
      const plan = (await db.query('EXPLAIN (ANALYZE,FORMAT JSON) '+mirrorListSql,args)).rows[0]['QUERY PLAN'][0].Plan
      function inspect(node:Record<string,any>) {
        if (node['Index Name'] && node['Actual Loops']) indexes.add(node['Index Name'])
        if (node['Relation Name']?.startsWith('d4u_flow_')) assert.notEqual(node['Node Type'],'Seq Scan')
        for (const child of node.Plans ?? []) inspect(child)
      }
      inspect(plan)
      assert.ok((await mirrorRows(db,id(n),address(n))).length>=2)
    }
    for (const name of ['idx_d4u_flow_customer_email_active_lookup','idx_d4u_flow_staging_crm_id','idx_d4u_flow_staging_cus_id'])
      assert.ok(indexes.has(name),name)
    const times:number[] = []
    for (let i=0;i<100;i++) {
      const start = performance.now()
      await list(i%2 ? 11 : 21)
      times.push(performance.now()-start)
    }
    const p95 = times.sort((a,b)=>a-b)[94]
    t.diagnostic('Indexed CRM + fallback, verified account list p95='+p95.toFixed(2)+'ms')
    assert.ok(p95<20)
  })
})
