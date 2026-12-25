import importHistory from '../src/scripts/import-history'
import { asValue } from '@medusajs/framework/awilix'
import { createCustomerProfile } from '../src/modules/customer-account/customer-master'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import express from 'express'
import loadMedusa from '@medusajs/medusa/loaders/index'
import { customerCandidates, inspectFlowEmail } from '../src/modules/customer-account/flow-customer-candidates'
import { importFlowCustomers } from '../src/modules/customer-account/flow-customer-import'
import { importFlowStaging } from '../src/modules/customer-account/flow-order-staging-import'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { customerPageSql, exportFlowCustomers } from '../src/scripts/export-flow-customers-from-biz'
import { importCustomersFile } from '../src/scripts/import-flow-customers'
import { medusaAccount } from '../src/adapters/medusa-account'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { accountService } from '../src/modules/customer-account/account'
import { accountDatabase } from '../src/modules/customer-account/database'
import { database } from '../src/modules/payment-shared/security'
import { issueSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { createDefaultGenericJewelryAnchor } from '../src/shared/contracts'
import type { Connection } from '../src/modules/customization/store'

const mailbox = (i:number) => 'fixture'+String(i).padStart(3,'0')+'@example.test'
const profile = (i:number,email = mailbox(i),has_products = true) => ({
  customer_no:'CUS'+i,email,has_products,display_name:'Sample User',
})
// Simulate an export following the staging sync. PostgreSQL has sub-millisecond precision.
const now = () => new Date(Date.now()+1000).toISOString()
const table = 'public.d4u_flow_order_staging'
const apply = {apply:true,batchId:'test-477'}

test('single-address rule rejects residues, typos, shared owners and malformed contacts', () => {
  const a = mailbox(1)
  for (const raw of [a,' '+a.toUpperCase()+'。',a+'; '+a, a+'，'+a+'；、',a+' / '+a])
    assert.equal(inspectFlowEmail(raw).email,a)
  for (const raw of ['','no-address','bad/'+a,'/'+a,a+'; partial',a+'; '+mailbox(2),'ab@bad@bad.test',
    'broken@gnail.com','broken@gmial.com','broken@gmail.con','broken@hotmal.com','broken@yahooo.com'])
    assert.equal(inspectFlowEmail(raw).email,null)
  for (const domain of ['ymail.com','mail.com'])
    assert.equal(inspectFlowEmail('example@'+domain).email,'example@'+domain)
  const candidates = customerCandidates([profile(1),profile(2,a.toUpperCase()+',',false),
    profile(3),profile(4,mailbox(3)+' / broken'),profile(5,mailbox(5)+'.'),
    {...profile(6),display_name:'Example Person'}, {...profile(7),display_name:'@handle'},
    {...profile(8),display_name:'Call 1234567890'}, {...profile(9),customer_no:'UNKNOWN'}],now())
  assert.deepEqual(candidates.map(c => [c.flow_cus_id,c.rule_source,c.display_name_safe]),
    [['CUS5','B3_CLEAN',null],['CUS6','B2','Example Person'],['CUS7','B2',null],['CUS8','B2',null]])
  assert.throws(()=>customerCandidates([profile(1),profile(1,mailbox(2))],now()))
})

test('Biz SELECT scans all owners, checks page consistency, and publishes only a private clean projection',async t => {
  const dir = await mkdtemp(join(tmpdir(),'flow-customers-'))
  const path = join(dir,'private')
  const db = new PGlite()
  t.after(async()=>{ await db.close(); await rm(dir,{recursive:true,force:true}) })
  await db.exec(`CREATE TABLE active_customers(customer_no text,email text,display_name text);
    CREATE TABLE new_products(customer_no text,product_no text,product_name text);
    INSERT INTO active_customers SELECT 'CUS'||i, 'fixture'||i||'@example.test','@handle' FROM generate_series(1,501) i;
    UPDATE active_customers SET email='fixture1@example.test;' WHERE customer_no='CUS99';
    UPDATE active_customers SET email='another@example.test;' WHERE customer_no='CUS2';
    INSERT INTO new_products VALUES ('CUS1','ONE','Title'),('CUS2','TWO','Title'),('CUS3','TEST_WEB_1','[Test] fixture'),
      ('CUS4','#????','Title'),('CUS5',' # FIVE ',NULL)`)
  const read = async (sql:string) => {
    assert.match(sql,/^SELECT /)
    assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|COPY)\b/i)
    return (await db.query<any>(sql)).rows
  }
  const first = await read(customerPageSql(0)), last = await read(customerPageSql(500))
  assert.equal(first.length,500)
  assert.equal(last.length,1)
  assert.deepEqual(await exportFlowCustomers(path,read),{profiles:501,exported:2,B2:1,B3_CLEAN:1})
  assert.equal((await stat(path)).mode & 0o777,0o600)
  const text = await readFile(path,'utf8')
  assert.doesNotMatch(text,/@handle|fixture1@|watermark|has_products|customer_no/)
  assert.equal(text.trim().split('\n').length,2)
  await assert.rejects(exportFlowCustomers(path,read),{code:'EEXIST'})
  await assert.rejects(exportFlowCustomers(path+'2',async()=>first.slice(1)),/Incomplete/)
  await assert.rejects(exportFlowCustomers(path+'3',async sql=>sql.includes('OFFSET 500')
    ? [{...last[0],watermark:'changed'}] : first),/changed/)
  const stop = new AbortController()
  await assert.rejects(exportFlowCustomers(path+'4',async()=>{ stop.abort(); return first },stop.signal),{name:'AbortError'})
  assert.deepEqual(await readdir(dir),['private'])
})

async function seed(db:Connection) {
  const profiles = Array.from({length:60},(_,i) => profile(i,i===1 ? mailbox(i)+'。' : i===2 ? mailbox(i)+';'+mailbox(i) : mailbox(i)))
  profiles[0].display_name = 'Example Person'
  await db.query('INSERT INTO customer(id,email,has_account) VALUES ($1,$2,true),($3,$4,false)',
    ['existing',mailbox(2).toUpperCase(),'guest',mailbox(3)])
  const products = profiles.map(p => ({product_no:'PR'+p.customer_no,customer_no:p.customer_no,email:p.email}))
  await importFlowStaging(db,[...products,{...products[1],product_no:'SECOND'}],true)
  await db.query(`UPDATE ${table} SET link_source=CASE flow_cus_id
    WHEN 'CUS4' THEN 'admin_manual' WHEN 'CUS5' THEN 'hold' ELSE 'auto_order_no' END,
    linked_customer_id=CASE WHEN flow_cus_id<>'CUS5' THEN 'reserved' END
    WHERE flow_cus_id IN ('CUS4','CUS5','CUS6')`)
  await db.query(`UPDATE ${table} SET flow_email_normalized='different@example.test' WHERE flow_cus_id='CUS7'`)
  await db.query(`UPDATE ${table} SET last_synced_at=now()+interval '1 day' WHERE flow_cus_id='CUS8'`)
  return customerCandidates(profiles,now()).reverse()
}

async function checkLinked(db:Connection) {
  const {rows} = await db.query(`SELECT s.flow_cus_id,s.audit_bucket,s.link_source,s.issue_flags,s.linked_customer_id,
    c.email,c.id,c.first_name,c.last_name,c.phone,c.has_account,c.metadata
    FROM ${table} s LEFT JOIN customer c ON s.linked_customer_id=c.id AND s.flow_email_normalized=lower(c.email)`)
  for (const s of rows) {
    const index = Number(s.flow_cus_id.slice(3))
    if (index>=3 && index<=8) {
      assert.equal(s.link_source,({4:'admin_manual',5:'hold',6:'auto_order_no'} as Record<number,string>)[index] ?? 'unlinked')
      assert.equal(s.linked_customer_id,index===4 || index===6 ? 'reserved' : null)
      continue
    }
    assert.equal(s.link_source,'auto_email')
    assert.equal(s.audit_bucket,'A1_LINKED')
    // Existing customer data is never rewritten, including mailbox casing.
    assert.equal(s.email,index===2 ? mailbox(index).toUpperCase() : mailbox(index))
    assert.equal(s.has_account,true)
    assert.equal(s.issue_flags.includes('b3_normalized'),index===1 || index===2)
    assert.ok(!s.issue_flags.includes('bad_email'))
    if (index===2) { assert.equal(s.id,'existing'); continue }
    assert.match(s.id,/^cus_[A-Z0-9]{26}$/)
    assert.equal(s.first_name,mailbox(index).split('@')[0])
    assert.equal(s.last_name,null)
    assert.equal(s.phone,null)
    assert.deepEqual(Object.keys(s.metadata).sort(),['batch_id','flow_cus_id','imported_at','rule_version','source'])
    assert.equal(s.metadata.batch_id,apply.batchId)
    assert.equal(s.metadata.source,'flow_import')
    assert.equal(s.metadata.flow_cus_id,s.flow_cus_id)
  }
  assert.equal(rows.length,61)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM customer')).rows[0].n,55)
  assert.equal((await db.query("SELECT has_account FROM customer WHERE id='guest'")).rows[0].has_account,false)
}

test('mirror binding is atomic, opt-in, replayable, and fails closed on conflicts anywhere in the input or site',async t => {
  const pg = new PGlite()
  t.after(()=>pg.close())
  await pg.exec(`CREATE TABLE customer(id text PRIMARY KEY,email text,has_account boolean,first_name text,last_name text,
      phone text,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE auth_identity(id text,app_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE provider_identity(provider text,entity_id text,auth_identity_id text,deleted_at timestamptz);
    CREATE TABLE d4u_customer_auth_identity(email_normalized text,customer_id text,deleted_at timestamptz)`)
  const m = new Migration20261223010000(null!,null!)
  await m.up()
  for (const q of m.getQueries()) await pg.query(String(q))
  const directory = new Migration20261223051700(null!,null!)
  await directory.up()
  for (const sql of directory.getQueries()) await pg.query(String(sql))
  const rows = await seed(pg)
  const dry = await importFlowCustomers(pg,rows)
  assert.deepEqual([dry.planned_insert,dry.planned_link,dry.planned_b3_link,dry.skipped_guest,dry.reused],[53,55,3,1,1])
  assert.equal(dry.inserted+dry.linked,0)
  await assert.rejects(importFlowCustomers(pg,[...rows,rows[0]],{...apply,limit:1}),/conflicting/)
  await assert.rejects(importFlowCustomers(pg,[{...rows[0],email_normalized:'bad'}],apply))
  await assert.rejects(importFlowCustomers(pg,rows,{...apply,limit:0}))
  await pg.query("INSERT INTO customer VALUES ('dupe',$1,false)",['\u00a0'+mailbox(2)+' '])
  const bad = await importFlowCustomers(pg,rows,apply)
  assert.deepEqual([bad.c2_groups_before,bad.c2_groups,bad.blocked_conflict,bad.stopped],[1,1,1,true])
  await pg.query("DELETE FROM customer WHERE id='dupe'")
  const fail:Connection = {query:(sql,params)=>{
    if (sql.includes('UPDATE public.d4u_flow_order_staging')) throw new Error('Staging write failed')
    return pg.query(sql,params)
  }}
  await assert.rejects(importFlowCustomers(fail,rows,apply),/Staging write failed/)
  assert.equal((await pg.query<{n:number}>('SELECT count(*)::int AS n FROM customer')).rows[0].n,2)
  await pg.query("INSERT INTO provider_identity VALUES ('customer-emailpass',$1,'other',null)",[mailbox(1)])
  const orphan = await importFlowCustomers(pg,rows)
  assert.deepEqual([orphan.blocked_conflict,orphan.planned_insert],[1,52])
  await pg.query('DELETE FROM provider_identity')
  const first = await importFlowCustomers(pg,rows,{...apply,limit:50})
  assert.deepEqual([first.selected,first.inserted,first.linked,first.b3_linked,first.reused,first.skipped_guest],[50,43,45,3,1,1])
  const replay = await importFlowCustomers(pg,rows,{...apply,limit:50})
  assert.equal(replay.inserted+replay.linked,0)
  const resume = await importFlowCustomers(pg,rows,apply)
  assert.deepEqual([resume.inserted,resume.linked,resume.c2_groups],[10,10,0])
  await checkLinked(pg)
  assert.doesNotMatch(JSON.stringify([dry,first,replay,resume,bad]),/@|fixture|CUS\d|Example Person|reserved/)
})

// Run on a newly migrated, disposable PG17 database only. No HTTP server, jobs, external
// mail/Google calls or payment capture. Real native customer, auth and emailpass services.
if (process.env.FLOW_CUSTOMER_TEST_PG_DIR) test('PG17 CLI and real Medusa historical accounts',async t => {
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(Number(url.port)>10000 && !url.search && !url.password)
  assert.equal(url.pathname,'/flow_customer_test')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const pool = database(url.href)
  const db = await pool.connect()
  t.after(async()=>{db.release(); await pool.end()})
  const {rows:[info]} = await db.query(`SELECT current_setting('data_directory') AS dir,
    current_setting('server_version_num')::int AS version,current_database() AS name,inet_server_port() AS port`)
  assert.equal(await realpath(info.dir),await realpath(process.env.FLOW_CUSTOMER_TEST_PG_DIR!))
  assert.equal(Math.floor(info.version/10000),17)
  assert.equal(info.port,Number(url.port))
  assert.equal(info.name,'flow_customer_test')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM customer')).rows[0].n,0)
  const dir = await mkdtemp(join(tmpdir(),'flow-import-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file = join(dir,'snapshot.ndjson')
  const rows = await seed(db)
  await writeFile(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n',{mode:0o600})
  const args = ['--input',file,'--batch-id',apply.batchId]
  const run = (...extra:string[])=>importCustomersFile([...args,...extra])
  const noise = async()=> (await db.query(`SELECT
    (SELECT count(*) FROM auth_identity) AS auth,(SELECT count(*) FROM provider_identity) AS providers,
    (SELECT count(*) FROM d4u_customer_auth_identity) AS oauth,
    (SELECT count(*) FROM d4u_customer_auth_mail_outbox) AS mail,
    (SELECT count(*) FROM d4u_custom_outbox_event) AS events,
    (SELECT count(*) FROM d4u_tracking_outbox_event) AS tracking`)).rows[0]
  const before = await noise()
  assert.ok(Object.values(before).every(n=>Number(n)===0))
  await t.test('a live guest plus member blocks the entire apply before any writes',async()=>{
    await db.query("INSERT INTO customer(id,email,has_account) VALUES ('collision',$1,false)",[' '+mailbox(2)])
    const blocked = await run('--apply')
    assert.deepEqual([blocked.stopped,blocked.c2_groups_before,blocked.c2_groups,blocked.blocked_conflict],[true,1,1,1])
    assert.equal(blocked.inserted+blocked.linked,0)
    await db.query("DELETE FROM customer WHERE id='collision'")
  })
  await t.test('PG17 default dry-run, 50-person prefix, full resume and zero PII or account side effects',async()=>{
    const report = join(dir,'counts.json')
    const dry = await run('--summary-out',report)
    assert.equal(dry.mode,'dry-run')
    assert.equal(dry.planned_insert,53)
    assert.equal((await stat(report)).mode & 0o777,0o600)
    assert.deepEqual(JSON.parse(await readFile(report,'utf8')),dry)
    await assert.rejects(run('--apply','--dry-run'))
    await assert.rejects(run('--apply','--limit','0'))
    assert.equal((await db.query('SELECT count(*)::int AS n FROM customer')).rows[0].n,2)
    const cli = (...params:string[])=>promisify(execFile)(process.execPath,
      ['-r','ts-node/register','src/scripts/import-flow-customers.ts',...params])
    const result = await cli(...args,'--apply','--limit','50')
    assert.equal(JSON.parse(result.stdout).inserted,43)
    assert.doesNotMatch(result.stdout+result.stderr+JSON.stringify(dry),/@|fixture|CUS\d|Example Person|snapshot.ndjson/)
    const badPath = join(dir,'bad.ndjson')
    await writeFile(badPath,'invalid-private@example.test',{mode:0o600})
    await assert.rejects(cli('--input',badPath),(error:any)=>{
      assert.doesNotMatch(error.stdout+error.stderr,/@|invalid-private|bad.ndjson/)
      return error.code===1
    })
    assert.equal((await run('--apply','--limit','50')).inserted,0)
    const resume = await run('--apply')
    assert.deepEqual([resume.inserted,resume.linked,resume.skipped_guest,resume.c2_groups_before,resume.c2_groups],[10,10,1,0,0])
    assert.equal((await run('--apply')).inserted,0)
    await checkLinked(db)
    assert.deepEqual(await noise(),before)
  })

  await symlink(resolve('node_modules'),join(dir,'node_modules'),'dir')
  await symlink(resolve('package.json'),join(dir,'package.json'))
  await writeFile(join(dir,'medusa-config.js'),`
    const {defineConfig}=require('@medusajs/framework/utils')
    module.exports=defineConfig({projectConfig:{databaseUrl:process.env.DATABASE_URL,
      workerMode:'server',http:{jwtSecret:'local-only',cookieSecret:'test',storeCors:'',authCors:'',adminCors:''}},
      modules:[{resolve:'@medusajs/medusa/auth',options:{providers:[
        {resolve:${JSON.stringify(resolve('src/modules/customer-emailpass'))},id:'customer-emailpass'}
      ]}}]})
  `)
  const app = await loadMedusa({directory:dir,expressApp:express(),skipLoadingEntryPoints:true})
  t.after(()=>app.shutdown())
  const native = medusaAccount(app.container)
  const codes = new Map<string,string>()
  let registrations = 0
  const service = accountService({
    db:accountDatabase(pool), native, secret:'local-auth',
    mailer:()=>async (_email,purpose,code)=>{codes.set(purpose,code)},
    google:async token=>({email:token==='new-google'?'new-google@example.test':mailbox(10),
      name:'Signed Google Name',subject:token,email_authoritative:true,
      allow_nonce_less_native:true,hosted_domain:'example.test'}),
    onRegistered:async()=>{registrations++},
  })
  const original = async(i:number) => (await db.query('SELECT id FROM customer WHERE email=$1',[mailbox(i)])).rows[0].id
  await t.test('six-digit OTP creates a session for the existing passwordless customer',async()=>{
    const email = mailbox(0), id = await original(0)
    assert.equal(await native.hasPassword(id,email),false)
    await service.requestOtp({email,purpose:'login'},'local')
    const code = codes.get('login')!
    assert.match(code,/^\d{6}$/)
    assert.equal((await service.verifyOtp({email,code})).customer.id,id)
  })
  await t.test('forgot password creates the first password and signs back in as the same B3 customer',async()=>{
    const email = mailbox(1), id = await original(1)
    assert.equal(await native.hasPassword(id,email),false)
    await service.requestOtp({email,purpose:'password_reset'},'local')
    await service.drainAuthMailOutbox()
    const code = codes.get('password_reset')!
    assert.match(code,/^\d{6}$/)
    const password = 'LocalFixture123'
    assert.equal((await service.reset({email,code,new_password:password})).customer.id,id)
    assert.equal((await service.login({email,password})).customer.id,id)
  })
  await t.test('verified Google subject claims the same imported customer',async()=>{
    const id = await original(10)
    assert.equal((await service.google({id_token:'local-token'})).customer.id,id)
  })
  await t.test('Item 472 guest deposit and replay retain the original customer on draft and card',async()=>{
    const email = mailbox(11), id = await original(11)
    const rt = customizationRuntime(app.container)
    rt.oceanPolicy = undefined
    rt.acl.resolvePhysicalAnchorSku = async()=>createDefaultGenericJewelryAnchor({
      physical_product_id:'prod_local',physical_variant_id:'variant_local'})
    await db.query("INSERT INTO product(id,title,handle,status) VALUES ('flow_test','Local ring','local-ring','published')")
    await db.query(`INSERT INTO d4u_custom_product_spec(id,product_id,deposit_cents,estimated_total_max_cents,self_serve_deposit_enabled)
      VALUES ('test_spec','flow_test',3000,5000,true)`)
    const owner = {email,session:randomUUID()}
    const request = {product_id:'flow_test',idempotency_key:randomUUID()}
    const card = await issueSelfServeDeposit(rt,request,owner,undefined)
    assert.equal((await issueSelfServeDeposit(rt,request,owner,undefined)).reused,true)
    const {rows:[pair]} = await db.query(`SELECT o.customer_id AS draft,c.customer_id AS card FROM d4u_custom_order o
      CROSS JOIN d4u_custom_payment_card c WHERE o.id=$1 AND c.id=$2`,[card.draft_id,card.card_id])
    assert.deepEqual(pair,{draft:id,card:id})
  })
  assert.equal(registrations,0)
  assert.equal((await noise()).tracking,before.tracking)
  await checkLinked(db)
  assert.equal((await run()).c2_groups,0)

  await t.test('thirteen existing B3 members reclaim 53 rows without more customers or credentials',async()=>{
    const profiles = Array.from({length:13},(_,i) => profile(i+100,
      mailbox(i+100)+(i<10 ? ';' : ','+mailbox(i+100).toUpperCase())))
    const prior = await noise()
    for (let i=0;i<13;i++) await db.query(
      'INSERT INTO customer(id,email,has_account) VALUES ($1,$2,true)',['owner'+i,mailbox(i+100)])
    await importFlowStaging(db,Array.from({length:53},(_,i)=>({
      product_no:'CLEAN'+i,customer_no:profiles[i%13].customer_no,email:profiles[i%13].email,
    })),true)
    const candidates = customerCandidates(profiles,now())
    const result = await importFlowCustomers(db,candidates,apply)
    assert.deepEqual([result.inserted,result.reused,result.b3_linked,result.c2_groups],[0,13,53,0])
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table} s
      JOIN customer c ON s.linked_customer_id=c.id AND s.flow_email_normalized=c.email
      WHERE s.order_no LIKE 'CLEAN%' AND s.issue_flags ? 'b3_normalized'
        AND NOT s.issue_flags ? 'bad_email' AND s.audit_bucket='A1_LINKED'`)).rows[0].n,53)
    assert.equal((await importFlowCustomers(db,candidates,apply)).linked,0)
    assert.deepEqual(await noise(),prior)
  })

  // The following legacy onboarding assertions exercise explicit issuance rollback.
  process.env.WEBSITE_CUS_ISSUANCE_ENABLED='true'
  await t.test('real OTP, password guest promotion and named Google registrations initialize both names once',async()=>{
    const check = async (id:string,name:string)=>{
      const {rows} = await db.query(`SELECT c.first_name,c.last_name,p.display_name FROM customer c
        JOIN d4u_customer_profile p ON p.primary_medusa_customer_id=c.id WHERE c.id=$1 AND c.has_account`,[id])
      assert.deepEqual(rows,[{first_name:name,last_name:null,display_name:name}])
    }
    const email = 'otp+42@example.test'
    await service.requestOtp({email},'local')
    const session = await service.verifyOtp({email,code:codes.get('login')!,first_name:'Wrong',last_name:'Name'})
    await check(session.customer.id,'otp+42')
    await service.updateProfile(session.customer.id,{first_name:'Edited'})
    await service.passwordOtp(session.customer.id,'local')
    await service.changePassword(session.customer.id,{code:codes.get('set_password')!,new_password:'FirstPass123'})
    assert.equal((await service.login({email,password:'FirstPass123'})).customer.first_name,'Edited')
    const guest = mailbox(3)
    await db.query("UPDATE customer SET first_name='Billing',last_name='Guest' WHERE id='guest'")
    await service.requestOtp({email:guest,purpose:'password_reset'},'local')
    await service.drainAuthMailOutbox()
    const promoted = await service.reset({email:guest,code:codes.get('password_reset')!,new_password:'GuestPass123'})
    assert.equal(promoted.customer.id,'guest')
    await check('guest','fixture003')
    const google = await service.google({id_token:'new-google'})
    await check(google.customer.id,'Signed Google Name')
  })

  await t.test('admin binding reuses a real password account without changing its credential or name',async()=>{
    const email = 'private+member@example.test'
    const member = await native.ensure(email)
    await native.update(member.id,{first_name:'Chosen'})
    await native.writePassword(member.id,email,'MyOwnPass123')
    const providers = await native.passwordProviders(member.id)
    const before = await noise()
    const created = await accountDatabase(pool).run(work=>createCustomerProfile(work,{email},'staff'))
    assert.deepEqual(await noise(),before)
    assert.deepEqual(await native.passwordProviders(member.id),providers)
    const logged = await service.login({email,password:'MyOwnPass123'})
    assert.equal(logged.customer.customer_no,created.customer_no)
    assert.equal(logged.customer.first_name,'Chosen')
    assert.equal(logged.customer.id,member.id)
  })

  await t.test('WordPress archive uses the normalized prefix, ignores old names and respects denials',async t=>{
    const oldEnv = process.env
    process.env = {...oldEnv, NODE_ENV:'test', BUSINESS_ENVIRONMENT:'test', CONFIRM_LEGACY_IMPORT:'import-history'}
    t.after(()=>{process.env=oldEnv})
    const previous = process.env.WORDPRESS_HISTORY_DIR
    t.after(()=>{ if (previous===undefined) delete process.env.WORDPRESS_HISTORY_DIR
      else process.env.WORDPRESS_HISTORY_DIR=previous })
    process.env.WORDPRESS_HISTORY_DIR=dir
    app.container.register('legacyContent',asValue({listContentRecords:async()=>[],createContentRecords:async()=>{}}))
    for (const file of ['order_itemmeta','order_addresses','order_items','orders','review_media','reviews'])
      await writeFile(join(dir,file+'.json'),'[]')
    await writeFile(join(dir,'customer_meta.json'),JSON.stringify([{user_id:101,key:'first_name',value:'Ignored'}]))
    const run = async (email:string)=>{
      await writeFile(join(dir,'customers.json'),JSON.stringify([{id:101,email}]))
      return importHistory({container:app.container,args:[]})
    }
    const before = await noise()
    await run('Archive+Test@Example.Test')
    const {rows} = await db.query(`SELECT c.first_name,c.last_name,p.display_name FROM customer c
      JOIN d4u_customer_profile p ON p.primary_medusa_customer_id=c.id WHERE c.email='archive+test@example.test'`)
    assert.deepEqual(rows,[{first_name:'archive+test',last_name:null,display_name:'archive+test'}])
    await db.query(`INSERT INTO d4u_customer_identity(id,customer_no,email_normalized,status)
      SELECT 'CID_'||upper(md5('denied')),customer_no,'denied@example.test','hold'
      FROM d4u_customer_profile WHERE display_name='archive+test'`)
    await assert.rejects(run('denied@example.test'),/Historical mailbox conflict/)
    assert.equal((await db.query("SELECT id FROM customer WHERE email='denied@example.test'")).rows.length,0)
    assert.deepEqual(await noise(),before)
  })

  await t.test('a guest committed during an advisory lock wait is visible to the following statement',async()=>{
    const email = mailbox(900)
    await importFlowStaging(db,[{product_no:'RACE',customer_no:'CUS900',email}],true)
    const candidates = customerCandidates([profile(900)],now())
    const other = await pool.connect()
    try {
      await other.query('BEGIN')
      await other.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['d4u-account:email:'+email])
      const pending = importFlowCustomers(db,candidates,apply)
      let waiting = false
      for (let i=0;i<100 && !waiting;i++) {
        await wait(10)
        waiting = (await other.query("SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted) AS waiting")).rows[0].waiting
      }
      await other.query("INSERT INTO customer(id,email,has_account) VALUES ('race_guest',$1,false)",[email])
      await other.query('COMMIT')
      const result = await pending
      assert.ok(waiting)
      assert.deepEqual([result.inserted,result.linked,result.skipped_guest,result.c2_groups],[0,0,1,0])
    } finally {
      await other.query('ROLLBACK')
      other.release()
    }
  })
})
