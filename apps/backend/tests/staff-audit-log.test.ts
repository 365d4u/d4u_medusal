import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'
import { Migration20261223054600 as Migration } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { AuditQueue, auditQueue } from '../src/modules/staff-iam/audit-queue'
import { staffAudit } from '../src/lib/staff-audit'
import { sharedPool } from '../src/db/pool'
import { guardNativeProductStatus } from '../src/lib/admin-product-status'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import type { StaffAuditLog } from '../src/shared/contracts'

const sensitive = 'secret@example.test'
test('native single-product status edits guard stored internal markers and audit successful changes only',async t=>{
  const rows:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>rows.push(row))
  const id = 'prod_native'
  const product = {id,status:'draft',metadata:{internal_only:false}}
  t.mock.method(sharedPool(),'query',async()=>({rows:[product]}))
  for (const status of [200,403,500]) {
    product.metadata.internal_only = status===403
    const req:any = {
      originalUrl:'/admin/products/'+id+'?fields=id',method:'POST',get:()=>undefined,
      auth_context:{actor_type:'user',actor_id:'user_root'},body:{status:'published',metadata:{internal_only:false}},
    }
    const res:any = Object.assign(new EventEmitter(),{
      statusCode:200,status(code:number){this.statusCode=code;return this},json(){},
    })
    staffAudit(req,res,()=>{})
    await guardNativeProductStatus(req,res,()=>{assert.notEqual(status,403);res.statusCode=status})
    res.emit('finish')
    const row=rows.at(-1)!
    assert.equal(row.status_code,status)
    assert.equal(row.actor_id,'user_root')
    if(status===200) assert.deepEqual(row.safe_summary_json,{
      body_keys:['status','metadata'],query_keys:[],product_id:id,before_status:'draft',after_status:'published',
    })
    else assert.equal(row.safe_summary_json.after_status,undefined)
  }
})
function request(path:string, method:string, status:number, version?:string, cmd = 'catalog list', abort = false) {
  const headers: Record<string,string|undefined> = {
    'x-d4u-cli-version':version, 'x-d4u-cli-command':cmd, authorization:sensitive, cookie:sensitive,
    'user-agent':sensitive,
  }
  const req:any = {
    originalUrl:path+'?q='+sensitive, method, get:(key:string)=>headers[key],
    query:{q:sensitive,token:sensitive}, body:{title:sensitive,email:sensitive,password:sensitive,
      phone:'13800000000',address:'private street',token:sensitive,secret:sensitive,[sensitive]:42},
  }
  const res:any = Object.assign(new EventEmitter(),{
    statusCode:status, setHeader(){}, status(code:number){this.statusCode=code;return this},
    json(body:any){assert.equal(body.code,'CLI_UPGRADE_REQUIRED')},
  })
  let reached = false
  staffAudit(req,res,()=>staffAudit(req,res,()=>{ reached = true }))
  if (!abort) res.emit('finish')
  res.emit('close')
  if (status === 426) assert.equal(reached,false)
  else assert.equal(reached,true)
  assert.equal(res.statusCode,status)
}

test('all writes, CLI reads, version denials, export/preview, aborts and redaction',async t=>{
  const rows:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>rows.push(row))
  for (const path of ['/admin/catalog-cli/whoami','/auth/staff/iam/cli/start','/auth/staff/iam/cli/poll'])
    for (const version of [undefined,'0.6.0','v0.10.0'])
      request(path,path.endsWith('whoami')?'GET':'POST',426,version,'catalog list secret')
  assert.equal(rows.length,9)
  assert(rows.every(r=>r.status_code===426 && r.outcome==='denied' && !r.cli_command))
  request('/auth/staff/iam/cli/logout','POST',200)
  request('/admin/catalog-cli/products/list','GET',200,'0.13.0')
  request('/admin/catalog-cli/products/upsert','POST',200,'0.13.0','catalog push')
  assert.equal(rows.at(-1)?.cli_command,'catalog push')
  assert.equal(rows.at(-2)?.cli_version,'0.13.0')
  request('/admin/products/prod_abc','PATCH',403)
  const denied = rows.at(-1)!
  assert.equal(denied.resource_id,'prod_abc')
  assert.equal(denied.outcome,'denied')
  assert.deepEqual(denied.safe_summary_json,{body_keys:['title'],query_keys:['q'],error_code:'HTTP_403'})
  request('/store/staff/invoices','DELETE',401)
  request('/auth/staff/iam/logout','POST',500)
  request('/admin/orders/'+sensitive,'PUT',200,undefined,undefined,true)
  assert.equal(rows.at(-1)?.status_code,499)
  request('/admin/storefront-preview','GET',200)
  request('/admin/orders/export','GET',200)
  request('/admin/staff-access/roles','GET',200)
  request('/admin/orders','GET',200)
  request('/store/carts','POST',200)
  assert.equal(rows.length,19)
  assert.doesNotMatch(JSON.stringify(rows),/secret|password|email|phone|13800000000|address|private street|token|cookie|authorization/i)
  assert.equal(redactWooUrl('/admin/staff/audit-logs?q='+sensitive),'/admin/staff/audit-logs')

  const errors = t.mock.method(console,'error',()=>{})
  let attempts = 0
  const failed = new AuditQueue(async()=>{ attempts++;throw Error(sensitive) },1)
  failed.add(denied)
  failed.add(denied)
  assert.equal(attempts,0)
  await failed.flush()
  assert.equal(attempts,3)
  assert.doesNotMatch(JSON.stringify(errors.mock.calls.map(x=>x.arguments)),/secret@example/)
})

test('category audit records allowlisted commands without arguments and applies the global release floor',t=>{
  const rows:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>rows.push(row))
  const base = '/admin/catalog-cli/categories/'
  request(base+'rings/publish','POST',426,'0.8.0','category page publish')
  assert.equal(rows.at(-1)?.outcome,'denied')
  request(base+'rings/page','GET',200,'0.13.0','category get')
  assert.equal(rows.at(-1)?.cli_command,'category get')
  request('/admin/catalog-cli/taxonomy','GET',200,'0.13.0','category list')
  assert.equal(rows.at(-1)?.cli_command,'category list')
  for (const [name,method,path] of [
    ['schema','GET','schema'],['media upload','POST','media/prepare'],['media upload','POST','media/complete'],
    ['update','POST','rings/draft'],['page init','GET','rings/page'],['page get','GET','rings/page'],
    ['page revoke','POST','rings/draft/cpd_abc/revoke'],
    ...['history','diff'].map(action=>['page '+action,'GET','rings/'+action]),
    ...['validate','draft','publish','rollback','reset','revalidate'].map(action=>['page '+action,'POST','rings/'+action]),
  ]) {
    const cmd = 'category '+name
    request(base+path,method,200,'0.13.0',cmd)
    assert.equal(rows.at(-1)?.cli_command,cmd)
    assert.equal(rows.at(-1)?.resource_type,'categories')
    assert.doesNotMatch(rows.at(-1)!.route_template,/rings/)
  }
  request(base+'rings/draft','POST',403,'0.13.0','category page draft '+sensitive)
  assert.equal(rows.at(-1)?.cli_command,null)
  request('/store/internal/category-preview/exchange','POST',200)
  assert.equal(rows.at(-1)?.resource_type,'category-preview')
  assert.doesNotMatch(JSON.stringify(rows),/secret@example/)
})

test('idempotent up, append, retry deduplication and non-destructive down',async t=>{
  // Only opt into a disposable local PG cluster. Ordinary CI uses in-memory PostgreSQL.
  const url = process.env.STAFF_AUDIT_TEST_DATABASE_URL
  if (url) assert.match(url,/^postgres:\/\/(localhost|127\.0\.0\.1):\d+\/postgres$/)
  const db = url ? new Pool({connectionString:url}) : new PGlite()
  t.after(async()=>{ if (db instanceof Pool) await db.end(); else await db.close() })
  const query = (sql:string,args?:unknown[])=>db instanceof Pool ? db.query(sql,args) : db.query(sql,args)
  for (let i=0;i<2;i++) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await query(String(sql))
  }
  const rows:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>rows.push(row))
  request('/admin/products/prod_abc','POST',403)
  if (url) {
    const old = process.env.DATABASE_URL
    process.env.DATABASE_URL = url
    t.after(()=>{ if (old) process.env.DATABASE_URL=old; else delete process.env.DATABASE_URL })
  } else {
    const prototype = Pool.prototype
    t.mock.method(prototype,'query',query)
  }
  const queue = new AuditQueue()
  queue.add(rows[0])
  await queue.flush()
  queue.add(rows[0])
  await queue.flush()
  const rollback = new Migration(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
  const saved = await query('SELECT * FROM public.d4u_staff_audit_log WHERE id=$1',[rows[0].id])
  assert.equal(saved.rows.length,1)
  assert.doesNotMatch(JSON.stringify(saved.rows),/secret@example|13800000000|private street/)
})

test('CLI tracking rule commands and route templates are audited without raw payloads',t=>{
  const rows:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>rows.push(row))
  for (const [cmd,method,path] of [
    ['schema','GET','schema'],['audit','GET','audit'],['rules list','GET','rules'],['rules set','PUT','rules'],
    ...['validate','preview','publish','rollback'].map(name=>['rules '+name,'POST','rules/'+name]),
  ]) {
    request('/admin/catalog-cli/tracking/'+path,method,200,'0.14.0','tracking '+cmd)
    assert.equal(rows.at(-1)?.cli_command,'tracking '+cmd)
    assert.equal(rows.at(-1)?.route_template,'/admin/catalog-cli/tracking/'+path)
  }
  assert(!JSON.stringify(rows).includes(sensitive))
})

test('site audit accepts only exact site commands and redacts preview and approval IDs', t => {
  const rows: StaffAuditLog[] = []
  t.mock.method(auditQueue, 'add', (row: StaffAuditLog) => rows.push(row))
  const base = '/admin/catalog-cli/site/'
  for (const [cmd, method, route] of [
    ['site.pull', 'GET', 'snapshot'],
    ['site.status', 'GET', 'status'],
    ['site.preview', 'POST', 'previews/upload-url'],
    ['site.preview', 'POST', 'previews'],
    ['site.preview', 'GET', 'previews/:id'],
    ['site.publish', 'POST', 'publish'],
    ['site.approve', 'GET', 'approvals/:id'],
    ['site.approve', 'POST', 'approvals/:id/decision'],
    ['site.releases', 'GET', 'releases'],
    ['site.rollback', 'POST', 'rollback'],
  ]) {
    request(base + route.replace(':id', sensitive), method, 200, '0.17.0', cmd)
    const row = rows.at(-1)!
    assert.equal(row.cli_command, cmd)
    assert.equal(row.route_template, base + route)
    assert.equal(row.resource_type, 'site')
    assert.equal(row.source_channel, 'cli')
  }
  for (const cmd of ['site.publish ' + sensitive, 'siteXpublish', 'site publish', 'site.delete', 'catalog list']) {
    request(base + 'publish', 'POST', 403, '0.17.0', cmd)
    assert.equal(rows.at(-1)?.cli_command, null)
  }
  request('/admin/catalog-cli/products/list', 'GET', 200, '0.17.0', 'site.pull')
  assert.equal(rows.at(-1)?.cli_command, null)
  assert(!JSON.stringify(rows).includes(sensitive))
})
