import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash,createHmac,randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import express from 'express'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { catalogFixture } from './storefront-catalog-fixture'
import { Migration20261214150000 as Iam } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261220180000 as Directory } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { Migration20261223054600 as Audit } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { Migration20261226077300 as Pins } from '../src/modules/high-custom-pins/migrations/Migration20261226077300'
import HighCustomPinsService from '../src/modules/high-custom-pins/service'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken,seal } from '../src/modules/staff-iam/sessions'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { hubPath,nonceStore } from '../src/lib/marketing-hub/auth'
import { GET } from '../src/api/admin/marketing-hub/high-custom-pins/route'
import type { StaffAuditLog } from '../src/shared/contracts'

const root = '/admin/marketing-hub'
const caps = root+'/capabilities'
const pins = root+'/high-custom-pins'
const ring = pins+'/ring'
const keys = {v1:'first-secret',v2:'second-secret'}
const ai = {'actor-mode':'ai_assisted','ai-task-id':'task:ai'}
const locks = (expected_revision=0,expected_live_version:number|null=null)=>({expected_revision,expected_live_version})
const story = (pin_id:string)=>({kind:'daily_story',pin_id,title:'Gold',cover_image_url:'https://img.3654u.top/a.jpg'})
function sign(method:string,path:string,raw:string,overrides:Record<string,string>={}) {
  const h = {version:'1',kid:'v1',issuer:'adme-marketing-hub',audience:'medusa-marketing-hub',
    timestamp:String(Math.floor(Date.now()/1000)),nonce:randomUUID(),'upstream-app-id':'app',
    'actor-open-id':'ou_local','actor-mode':'human','session-id':'private.session','request-id':'trace-1',...overrides}
  const text = [h.version,h.kid,h.issuer,h.audience,h.timestamp,h.nonce,method,path,
    createHash('sha256').update(raw).digest('hex'),h['upstream-app-id'],h['actor-open-id'],h['actor-mode'],
    overrides['ai-task-id'] ?? '',h['session-id'],h['request-id']].join('\n')
  const signature = createHmac('sha256',keys[h.kid] ?? 'other').update(text).digest('hex')
  return Object.fromEntries(Object.entries({...h,signature}).map(([k,v])=>['x-d4u-mh-'+k,v]))
}

test('Marketing Hub uses the real Medusa router, local IAM and PGlite',async t=>{
  const prior = {...process.env}
  t.after(()=>{process.env=prior})
  Object.assign(process.env,{STAFF_IAM_ENABLED:'true',IAM_ISSUER:'https://iam.test',IAM_CLIENT_ID:'client',
    IAM_CLIENT_SECRET:'iam-secret',IAM_SCOPES:'openid',IAM_RESOURCE:'https://backend.test',
    IAM_INTERNAL_RESOURCE:'https://iam.test/private',IAM_REDIRECT_URI:'https://backend.test/auth/staff/iam/callback',
    STAFF_IAM_UPSTREAM_APP_ID:'app',STAFF_IAM_TOKEN_ENCRYPTION_KEY:randomUUID(),
    MARKETING_HUB_S2S_KEYS_JSON:JSON.stringify(keys),MARKETING_HUB_S2S_ENABLED:'false'})
  delete process.env.STOREFRONT_REVALIDATE_URL
  delete process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET
  delete process.env.MARKETING_HUB_S2S_MAX_SKEW_SECONDS
  const {pg} = await catalogFixture(t,0)
  for (const M of [Iam,Directory,Audit,Pins]) {
    const m = new M(null!,null!)
    await m.up()
    for (const sql of m.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`CREATE TABLE "user"(id text,deleted_at timestamptz,email text);
    INSERT INTO "user" VALUES ('user_a',null,'employee@example.test');
    INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id,directory_fresh,last_trusted_at)
      VALUES ('feishu','app',true,now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','app','ou_local','张三',true);
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('b','https://iam.test','s','user_a','feishu','app','ou_local','Do Not Trust');
    INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app','ou_local',true,'{}')`)
  const service = new HighCustomPinsService()
  let ready = Promise.resolve(),failAudit=false
  t.mock.method(service.db,'connect',async()=>{
    let release!:()=>void
    const previous = ready
    ready = new Promise<void>(done=>{release=done})
    await previous
    return {release,query:(sql:string,args:unknown[])=>{
      if (failAudit && sql.includes('INSERT INTO public.d4u_staff_audit_log')) throw Error('sensitive DB error')
      return pg.query(sql,args)
    }}
  })
  const seen = new Set<string>()
  let offline = false
  t.mock.method(nonceStore,'reserve',async (key:string,ttl:number)=>{
    if (offline) throw Error('redis unavailable')
    assert.equal(ttl,130)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const failures:StaffAuditLog[] = []
  t.mock.method(auditQueue,'add',(row:StaffAuditLog)=>failures.push(row))
  const app = express(), scope = createMedusaContainer()
  const server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const base = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  const noop = ()=>{}
  const config = configManager.loadConfig({projectConfig:{projectConfig:{http:{
    jwtSecret:randomUUID(),cookieSecret:randomUUID(),adminCors:base,storeCors:base,authCors:base,
  }}},baseDir:process.cwd()})
  scope.register({highCustomPins:asValue(service),configModule:asValue(config),
    logger:asValue({debug:noop,warn:noop,error:noop,info:noop})})
  app.use((req:any,_res,next)=>{req.scope=scope;next()})
  await loadApi({app,container:scope as any,plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}]})
  const transport = globalThis.fetch
  async function request(path:string,status=200,method='GET',body?:object|string,headers?:Record<string,string>) {
    const raw = typeof body==='string' ? body : JSON.stringify(body)
    const res = await transport(base+path,{method,body:raw,headers:{'content-type':'application/json',
      cookie:'staff=fake','x-d4u-cli-version':'0.1.0',...headers ?? sign(method,path,raw ?? '')}})
    const text = await res.text()
    assert.equal(res.status,status,method+' '+path+' '+res.status+' '+text.slice(0,200))
    assert.doesNotMatch(text,/sensitive DB error|private.session|first-secret|second-secret/)
    return JSON.parse(text)
  }
  await t.test('disabled by default, exact prefix, no cookie, CLI or anonymous fallback',async()=>{
    assert(!hubPath.test(root+'-other'))
    for (const path of [root,root+'/',pins]) assert.equal((await request(path,503)).code,'MARKETING_HUB_DISABLED')
    process.env.MARKETING_HUB_S2S_ENABLED='true'
    await request(pins,401,'GET',undefined,{})
    await GET({} as any,{status(n){assert.equal(n,401);return this},json:noop} as any)
    assert.equal((await request(pins)).scopes.length,10)
  })
  await t.test('raw body and query, header binding, expiry, rotation, replay and store failure',async()=>{
    const noTrace = sign('GET',pins,'',{'request-id':''})
    delete noTrace['x-d4u-mh-request-id']
    await request(pins,200,'GET',undefined,noTrace)
    for (const skew of ['14','121','60.5']) {
      process.env.MARKETING_HUB_S2S_MAX_SKEW_SECONDS=skew
      assert.equal((await request(pins,503)).code,'MARKETING_HUB_CONFIG_INVALID')
    }
    delete process.env.MARKETING_HUB_S2S_MAX_SKEW_SECONDS
    await request(ring+'/draft',400,'PUT','{"secret":')
    await request(ring+'/draft',413,'PUT',{items:['a'.repeat(1024*1024)]})
    const path = ring+'/validate?b=%2F&a=1'
    const raw = '{ "items": [] }'
    const headers = sign('POST',path,raw,{kid:'v2'})
    for (const other of [path.replace('ring','chain'),path.replace('%2F','%2f'),path.replace('b=%2F&a=1','a=1&b=%2F')])
      await request(other,401,'POST',raw,headers)
    await request(path,401,'POST',{items:[]},headers)
    for (const key of ['actor-open-id','request-id','session-id','nonce','upstream-app-id','kid','issuer','audience'])
      await request(path,401,'POST',raw,{...headers,['x-d4u-mh-'+key]:'changed-1234567890123456'})
    assert.equal((await request(path,200,'POST',raw,headers)).valid,true)
    assert(seen.has('mh:nonce:adme-marketing-hub:v2:'+headers['x-d4u-mh-nonce']))
    assert.equal((await request(path,401,'POST',raw,headers)).code,'REPLAY_DETECTED')
    for (const seconds of [-61,62]) await request(pins,401,'GET',undefined,
      sign('GET',pins,'',{timestamp:String(Math.floor(Date.now()/1000)+seconds)}))
    offline=true
    assert.equal((await request(pins,503)).code,'REPLAY_STORE_UNAVAILABLE')
    offline=false
    await request(pins,400,'GET',undefined,sign('GET',pins,'',{'ai-task-id':'task'}))
    await request(pins,400,'GET',undefined,sign('GET',pins,'',{'actor-mode':'ai_assisted'}))
    assert.equal((await request(pins,401,'GET',undefined,sign('GET',pins,'',{'upstream-app-id':'wrong'}))).code,'UPSTREAM_APP_MISMATCH')
    delete process.env.MARKETING_HUB_S2S_KEYS_JSON
    process.env.MARKETING_HUB_S2S_SIGNING_SECRET=keys.v1
    await request(pins)
    await request(pins,401,'GET',undefined,sign('GET',pins,'',{kid:'v2'}))
    process.env.MARKETING_HUB_S2S_SIGNING_SECRET='iam-secret'
    await request(pins,503)
    process.env.MARKETING_HUB_S2S_KEYS_JSON=JSON.stringify(keys)
  })
  await t.test('strict local active status, freshness, live binding, permissions, real name and human publishing',async t=>{
    for (const [sql,status,code] of [
      ['UPDATE d4u_staff_directory_state SET directory_fresh=false',503,'STAFF_DIRECTORY_STALE'],
      ["UPDATE d4u_staff_directory_state SET last_trusted_at=now()-interval '1 day'",503,'STAFF_DIRECTORY_STALE'],
      ['UPDATE d4u_staff_directory_employee SET listed=false,departed=true',403,'STAFF_INACTIVE'],
      ['UPDATE d4u_staff_directory_employee SET listed=false',403,'STAFF_INACTIVE'],
      ['DELETE FROM d4u_staff_directory_employee',403,'STAFF_INACTIVE'],
      ['UPDATE d4u_staff_iam_binding SET user_id=null',403,'STAFF_UNBOUND'],
      ['DELETE FROM "user"',403,'STAFF_UNBOUND'],
      ['UPDATE "user" SET deleted_at=now()',403,'STAFF_UNBOUND'],
      ['DELETE FROM d4u_staff_direct_grant',403,'PERMISSION_DENIED'],
    ] as const) {
      await pg.exec('BEGIN;'+sql)
      try {
        assert.equal((await request(pins,status)).code,code)
        if (code!=='PERMISSION_DENIED') assert.equal((await request(caps,status)).code,code)
      } finally { await pg.exec('ROLLBACK') }
    }
    const managed = {can_read:true,can_edit_draft:true,can_publish:true,can_revoke_draft:true,
      can_view_history:true,can_rollback:true,can_reset:true,can_view_logs:true}
    const limited = {...managed,can_publish:false,can_revoke_draft:false,can_rollback:false,can_reset:false}
    const actor = {open_id:'ou_local',name:'张三',actor_mode:'human',is_super_admin:true}
    assert.deepEqual(await request(caps),{actor,for_you:managed})
    assert.deepEqual(await request(caps,200,'GET',undefined,sign('GET',caps,'',ai)),
      {actor:{...actor,actor_mode:'ai_assisted'},for_you:limited})
    for (const suffix of ['publish','prepend','rollback','reset']) {
      const path = ring+'/'+suffix,body={publish:true}
      assert.equal((await request(path,403,'POST',body,sign('POST',path,JSON.stringify(body),ai))).code,'AI_PUBLISH_FORBIDDEN')
    }
    const preview = {...locks(),items:[story('dry')],publish:true,dry_run:true,idempotency_key:'preview'}
    const path = ring+'/prepend'
    assert.equal((await request(path,403,'POST',preview,sign('POST',path,JSON.stringify(preview),ai))).code,'AI_PUBLISH_FORBIDDEN')
    await request(ring+'/draft',403,'DELETE',locks(),sign('DELETE',ring+'/draft',JSON.stringify(locks()),ai))
    await pg.exec('UPDATE d4u_staff_directory_employee SET name=null')
    assert.deepEqual(await request(caps),{actor:{...actor,name:null},for_you:{...limited,can_edit_draft:false}})
    await request(pins)
    assert.equal((await request(ring+'/draft',403,'PUT',{})).code,'STAFF_NAME_INVALID')
    await pg.exec("UPDATE d4u_staff_directory_employee SET name='张三'")
    for (const permissions of [[],['category-edit'],['category-publish'],['content-read'],['category-edit','category-publish','content-read']]) {
      await pg.query('UPDATE d4u_staff_direct_grant SET is_super_admin=false,permissions=$1',[permissions])
      assert.deepEqual(await request(caps),{actor:{...actor,is_super_admin:false},
        for_you:Object.fromEntries(Object.keys(managed).map(key=>[key,false]))})
      for (const [method,path] of [['GET',pins],['GET',ring],['GET',ring+'/diff'],['GET',root+'/candidates/products'],
        ['GET',root+'/candidates/daily'],['POST',ring+'/validate'],['PUT',ring+'/draft'],['POST',ring+'/publish'],
        ['POST',ring+'/prepend']]) {
        assert.deepEqual(await request(path,403,method),{code:'PERMISSION_DENIED',required_permission:'for-you-select',
          message:'Missing required permission: for-you-select'})
      }
    }
    await pg.exec("UPDATE d4u_staff_direct_grant SET permissions='{for-you-select}'")
    assert.deepEqual((await request(caps)).for_you,{...managed,can_revoke_draft:false,can_view_history:false,
      can_rollback:false,can_reset:false,can_view_logs:false})
    const query = service.db.query.bind(service.db)
    const reads = t.mock.method(service.db,'query',async (sql:string,params:unknown[])=>{
      assert.doesNotMatch(sql,/d4u_high_custom_pin_|d4u_staff_audit_log/)
      return query(sql,params)
    })
    for (const [method,path] of [['GET',ring+'/history'],['GET',ring+'/history/1'],['GET',pins+'/logs'],
      ['DELETE',ring+'/draft'],['POST',ring+'/reset'],['POST',ring+'/rollback']]) {
      assert.deepEqual(await request(path,403,method),{code:'PERMISSION_DENIED',required_permission:'for-you-manage',
        message:'Missing required permission: for-you-manage'})
    }
    reads.mock.restore()
    await request(ring+'/validate',200,'POST',{items:[]})
    await request(ring+'/diff')
    await request(ring+'/prepend',200,'POST',preview)
    await request(ring+'/prepend',200,'POST',{...preview,publish:false})
    await pg.exec("UPDATE d4u_staff_direct_grant SET permissions='{for-you-manage}'")
    assert.deepEqual(await request(caps),{actor:{...actor,is_super_admin:false},for_you:managed})
    assert.deepEqual((await request(caps,200,'GET',undefined,sign('GET',caps,'',ai))).for_you,limited)
  })
  await t.test('binding changes between the directory snapshot and the live user check fail closed',async t=>{
    const query = service.db.query.bind(service.db)
    t.mock.method(service.db,'query',async (sql:string,params:unknown[])=>{
      const result = await query(sql,params)
      if (sql.includes('AS bound')) result.rows[0].user_id='different_user'
      return result
    })
    assert.equal((await request(caps,403)).code,'STAFF_UNBOUND')
  })
  await t.test('published public subtree and channel, SQL search and pagination, safe batch projection',async()=>{
    await pg.exec(`CREATE TEMP TABLE product (LIKE public.product,updated_at timestamptz DEFAULT now());
      UPDATE sales_channel SET name='365D4U Storefront' WHERE id='A';
      INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),
        ('r','hc',true,false,null,'ring'),('leaf','r',true,false,null,'thin'),('c','hc',true,false,null,'chain'),
        ('hidden','r',true,true,null,'private'),('x',null,true,false,null,'other');
      INSERT INTO product SELECT 'prod_'||i,'published',null,null,'Gold '||i,'unique-'||i,null,'hidden info',now(),
        '{"catalog_cover_video":"https://img.3654u.top/a.mp4","video":"https://bad.test/a.mp4"}',
        'https://img.3654u.top/a.jpg?private=1' FROM generate_series(1,9)i;
      INSERT INTO product_sales_channel SELECT id,'A',null FROM product;
      INSERT INTO product_category_product SELECT id,'leaf' FROM product;
      INSERT INTO product_variant SELECT 'v'||id,id,'sku-'||id FROM product;
      UPDATE product SET status='draft' WHERE id='prod_3';
      UPDATE product SET metadata='{"internal_only":true}' WHERE id='prod_4';
      UPDATE product SET handle='d4u-custom-jewelry-generic' WHERE id='prod_5';
      UPDATE product_category_product SET product_category_id='c' WHERE product_id='prod_6';
      UPDATE product_category_product SET product_category_id='hidden' WHERE product_id='prod_7';
      UPDATE product_category_product SET product_category_id='x' WHERE product_id='prod_8';
      UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='prod_9'`)
    const path = root+'/candidates/products'
    assert.equal((await request(path)).total,3)
    const page = await request(path+'?scope=ring&limit=1&offset=1')
    assert.equal(page.total,2)
    assert.equal(page.items.length,1)
    assert.equal(page.items[0].product_id,'prod_2')
    assert.equal(page.items[0].cover_video_url,'https://img.3654u.top/a.mp4')
    assert.doesNotMatch(JSON.stringify(page),/bad.test|private|hidden info|metadata/)
    assert.equal((await request(path+'?scope=ring&offset=2')).total,2)
    for (const q of ['sku-prod_1','Gold%201','unique-1']) assert.equal((await request(path+'?q='+q)).total,1)
    await request(path+'?limit=61',400)
    for (let i=1;i<=9;i++) await request(ring+'/validate',i<=2 ? 200 : 400,'POST',{items:[{kind:'product',product_id:'prod_'+i}]})
  })
  await t.test('Daily withdrawal, no post, publication, original media index and safe labels',async()=>{
    const fields = {'产品编号':'CD123','时间':1700000000000,title:'Sunburst','每日出货素材':[
      {url:'https://bad.test/private'}, {media_url:'https://img.3654u.top/a.mp4',width:400,height:700,poster_url:'https://bad.test/poster'},
      {url:'https://img.3654u.top/a.jpg'}],notes:'identity@example.test',ai_prompt:'hidden'}
    const rows = [{record_id:'ok',fields},{fields},{record_id:'gone',withdrawn:true,fields},
      {record_id:'no',fields:{...fields,'no post':[{text:'NO POST'}]}},{record_id:'draft',status:'draft',fields},
      {record_id:'del',deleted_at:'2026-01-01',fields},{record_id:'off',fields:{...fields,'新官网同步状态':'已下架'}}]
    await pg.query("INSERT INTO d4u_content_record VALUES ('live','feishu_daily_shipments',$1,null)",[JSON.stringify({items:rows})])
    const path = root+'/candidates/daily'
    for (const q of ['ok','cd123','sun','']) {
      const data = await request(path+'?q='+q)
      assert.equal(data.total,1)
      assert.deepEqual(data.items[0].media.map(m=>[m.media_index,m.media_type]),[[1,'video'],[2,'image']])
      assert.doesNotMatch(JSON.stringify(data),/private|bad.test|identity|hidden|notes|prompt/)
    }
    assert.deepEqual((await request(path+'?offset=1')).items,[])
    await request(path+'?limit=0',400)
    for (const daily_record_id of ['gone','no','draft','del','off','missing'])
      await request(ring+'/validate',400,'POST',{items:[{...story('s'),daily_record_id,media_index:1}]})
    const ref = {kind:'daily_story',daily_record_id:'ok'}
    await request(ring+'/validate',400,'POST',{items:[ref]})
    assert.equal((await request(ring+'/validate',200,'POST',{items:[{...ref,media_index:1}]})).items[0].full_video_url,'https://img.3654u.top/a.mp4')
    for (const patch of [{title:'内部'},{title:'CT1234'},{ai_prompt:'test'},{cover_image_url:'https://bad.test/x'}])
      await request(ring+'/validate',400,'POST',{items:[{...story('s'),...patch}]})
  })
  await t.test('CAS, idempotency and audit rollback across all four pin tables',async()=>{
    const body = {...locks(),items:[story('first')],idempotency_key:'private-key',publish:true}
    for (const name of ['draft','publish','reset','rollback','prepend']) {
      const {expected_revision,expected_live_version} = locks()
      const extra = name==='draft' ? {items:[]} : name==='rollback' ? {target_version:1} :
        name==='prepend' ? {items:[story('a')],idempotency_key:'x'} : {}
      for (const single of [{expected_revision},{expected_live_version}])
        await request(ring+'/'+name,400,name==='draft'?'PUT':'POST',{...single,...extra})
    }
    await request(ring+'/draft',400,'DELETE',{expected_revision:0})
    await request(ring+'/prepend',400,'POST',{...locks(),items:[story('a')]})
    const path = ring+'/prepend'
    failAudit=true
    await request(path,500,'POST',body)
    failAudit=false
    for (const name of ['version','draft','receipt','placement'])
      assert.equal((await pg.query('SELECT * FROM d4u_high_custom_pin_'+name)).rows.length,0)
    assert.equal((await request(path,200,'POST',{...body,dry_run:true})).dry_run,true)
    const result = await request(path,200,'POST',body)
    assert.equal(result.version,1)
    assert.equal(result.revalidation,'disabled')
    assert.equal((await request(path,200,'POST',body)).replayed,true)
    assert.equal((await request(path,409,'POST',{...body,publish:false})).code,'IDEMPOTENCY_CONFLICT')
    assert.deepEqual(await request(ring+'/draft',409,'PUT',{...locks(1),items:[]}),
      {code:'PINS_CONFLICT',current_revision:1,current_live_version:1})
    assert.equal((await request(pins+'/logs')).total,1)
    const denied = failures.find(f=>f.status_code===403 && f.actor_name==='张三' && f.safe_summary_json.ai_task_id==='task:ai')
    assert.equal(denied?.safe_summary_json.actor_mode,'ai_assisted')
    assert.equal(denied?.safe_summary_json.action_kind,'publish')
    assert(failures.some(f=>f.status_code===413))
    assert(failures.some(f=>f.status_code===500))
    assert(failures.some(f=>f.status_code===401 && !f.actor_id))
    assert(failures.every(f=>f.source_channel==='marketing_hub' && f.outcome!=='success'))
    assert.doesNotMatch(JSON.stringify(failures),/private-key|sensitive DB|https:|private.session|fake|signature|secret/i)
  })
  await t.test('draft and publication, asset changes, history, delete locks, HMAC revalidation and restricted logs',async()=>{
    const product = {kind:'product',product_id:'prod_1',pin_id:'prod'}
    const ref = {kind:'daily_story',daily_record_id:'ok',media_index:1,pin_id:'daily'}
    const draft = ring+'/draft'
    const first = {...locks(1,1),items:[story('first'),product,ref,story('removed')]}
    await request(draft,200,'PUT',first)
    const second = {...locks(2,1),items:[product,{...story('first'),title:'New'},ref,story('added')],summary:'Launch'}
    await request(draft,200,'PUT',second,sign('PUT',draft,JSON.stringify(second),ai))
    const data = await request(ring)
    assert.equal(data.updated_by,'user_a')
    assert.equal(data.draft.display_items[0].title,'Gold 1')
    assert.equal(data.draft.display_items[2].cover_video_url,'https://img.3654u.top/a.mp4')
    const delta = await request(ring+'/diff')
    assert.equal(delta.draft_revision,3)
    assert.equal(delta.updated[0].pin_id,'first')
    assert.equal(delta.moved[0].from_position,1)
    const calls:RequestInit[]=[]
    let degraded = false
    process.env.STOREFRONT_REVALIDATE_URL='https://mock.invalid/'
    process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET='hmac-key'
    t.mock.method(globalThis,'fetch',async (_,init:RequestInit)=>{
      calls.push(init)
      return new Response('',{status:degraded ? 503:200})
    })
    const published = await request(ring+'/publish',200,'POST',{...locks(3,1),summary:'Launch'})
    assert.equal(published.revalidation,'succeeded')
    assert.equal(calls.length,1)
    const headers = new Headers(calls[0].headers)
    const payload = JSON.stringify({tags:['high-custom-pins'],paths:['/product-category/high-custom']})
    assert.equal(calls[0].body,payload)
    assert.equal(headers.get('x-d4u-revalidate-signature'),createHmac('sha256','hmac-key')
      .update(headers.get('x-d4u-revalidate-timestamp')+'.'+payload).digest('hex'))
    degraded=true
    assert.equal((await request(ring+'/reset',200,'POST',locks(4,2))).revalidation,'degraded')
    assert.equal(calls.length,3)
    await request(ring+'/rollback',200,'POST',{...locks(5,3),target_version:2})
    const history = await request(ring+'/history?limit=1&offset=2')
    assert.equal(history.total,4)
    assert.equal(history.versions[0].published_by_name,'张三')
    assert(!('items' in history.versions[0]))
    assert.equal((await request(ring+'/history/2')).items.length,4)
    assert.equal((await request(ring+'/history?include_items=true')).versions[0].items.length,4)
    await request(draft,200,'PUT',{...locks(5,4),items:[]})
    await request(draft+'?expected_revision=6&expected_live_version=4',200,'DELETE')
    await request(draft,200,'PUT',{...locks(7,4),items:[]})
    await request(draft,200,'DELETE',locks(8,4))
    await pg.exec(`INSERT INTO d4u_staff_audit_log(id,request_id,actor_type,actor_name,source_channel,http_method,
      route_template,action,resource_type,status_code,outcome,duration_ms)
      VALUES ('private','private','staff','private','cli','POST','private','private','products',200,'success',0)`)
    const path = pins+'/logs?'
    const logs = await request(path+'scope=ring&actor_open_id=ou_local&action=draft&q=Launch&from=2000-01-01T00:00:00Z&to=2099-01-01T00:00:00Z')
    assert.equal(logs.total,1)
    const row = logs.items[0]
    assert.equal(row.actor_name,'张三')
    assert.equal(row.actor_mode,'ai_assisted')
    assert.equal(row.ai_task_id,'task:ai')
    assert.deepEqual(['added','removed','moved','updated'].map(k=>row.changes[k].map(x=>x.pin_id)),
      [['added'],['removed'],['prod','first'],['first']])
    for (const q of ['张三','unique-1','ou_local','ok']) assert((await request(path+'q='+encodeURIComponent(q))).total>0)
    for (const filter of ['actor_open_id=other','scope=all','q=private','to=2000-01-01T00:00:00Z','from=2099-01-01T00:00:00Z'])
      assert.equal((await request(path+filter)).total,0)
    await request(path+'limit=101',400)
    await request(path+'resource_type=products',400)
    assert.doesNotMatch(JSON.stringify(await request(path)),/https:|private|signature|success|trace-1|prompt/i)
  })
  await t.test('legacy CLI pin releases retain their publisher and logs without cross-resource matches',async()=>{
    await pg.exec(`INSERT INTO d4u_high_custom_pin_version(scope,version,items_json,published_by,summary)
      VALUES ('watch',1,'[]','user_old','publish 0 pins');
      INSERT INTO d4u_staff_audit_log(id,request_id,actor_type,actor_id,actor_name,source_channel,http_method,
        route_template,action,resource_type,resource_id,status_code,outcome,duration_ms,safe_summary_json)
      SELECT id,id,'cli_staff','user_old',name,'cli','POST','/admin/catalog-cli/high-custom-pins/:scope/'||operation,
        operation,resource,'watch',200,'success',0,details::jsonb FROM (VALUES
        ('a-other','Other','publish','products','{"version":1,"action_kind":"publish"}'),
        ('b-draft','Draft','prepend','high-custom-pins','{"version":1,"previous_version":1}'),
        ('c-release','Legacy','publish','high-custom-pins','{"version":1,"previous_version":null,"summary":"publish 0 pins"}')
      ) AS records(id,name,operation,resource,details)`)
    const history = await request(pins+'/watch/history')
    assert.equal(history.versions[0].published_by_name,'Legacy')
    const logs = await request(pins+'/logs?scope=watch')
    assert.deepEqual(logs.items.map(row=>row.id).sort(),['b-draft','c-release'])
  })
  const sid = randomToken()
  await t.test('CLI 0.12.0 and Hub compete over HTTP with the same revision and share material logs',async()=>{
    const config = iamConfig()
    await pg.query(`INSERT INTO d4u_staff_iam_session
      (id,session_token_hash,issuer,subject,iam_session_id,client_id,user_id,access_token_enc,scopes_json,expires_at)
      VALUES ('cli',$1,$2,'s','iam-session',$3,'user_a',$4,'[]',now()+interval '1 hour')`,
      [createHash('sha256').update(sid).digest('hex'),config.issuer,config.clientId,seal(config.key,'session:cli','user_a')])
    const cli = '/admin/catalog-cli/high-custom-pins/chain/draft'
    const hub = pins+'/chain/draft'
    const update = (path:string,id:string,revision:number)=>{
      const body = JSON.stringify({...locks(revision),items:[story(id)]})
      const headers = path===cli ? {'x-d4u-cli-version':'0.12.0','x-d4u-cli-command':'pins set',
        authorization:'Bearer '+cliBearer(config,sid)} : sign('PUT',path,body)
      return transport(base+path,{method:'PUT',body,headers:{'content-type':'application/json',...headers}})
    }
    const [a,b] = await Promise.all([update(cli,'cli',0),update(hub,'hub',0)])
    assert.deepEqual([a.status,b.status].sort(),[200,409])
    assert.equal((await (a.ok ? b : a).json() as any).code,'PINS_CONFLICT')
    assert.equal((await request(pins+'/chain')).draft.items[0].pin_id,a.ok ? 'cli' : 'hub')
    assert.equal((await update(a.ok ? hub : cli,'second',1)).status,200)
    assert.equal((await update(a.ok ? cli : hub,'stale',1)).status,409)
    const {items} = await request(pins+'/logs?scope=chain')
    assert.deepEqual(items.map(row=>row.source_channel).sort(),['cli','marketing_hub'])
    assert(items.every(row=>row.actor_name==='张三' && row.changes.added.length===1))
    await request(hub+'?expected_revision=2&expected_live_version=null',200,'DELETE')
  })
  await t.test('an active unbound selector can curate without a Medusa identity and keeps attribution after binding',async()=>{
    await pg.exec(`INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
        VALUES ('feishu','app','ou_new','李四',true);
      INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app','ou_new',false,'{for-you-select}')`)
    const scope = pins+'/pendant'
    const asNew = (path:string,method='GET',body?:object)=>request(path,200,method,body,
      sign(method,path,JSON.stringify(body) ?? '',{'actor-open-id':'ou_new'}))
    const {actor,for_you} = await asNew(caps)
    assert.deepEqual(actor,{open_id:'ou_new',name:'李四',actor_mode:'human',is_super_admin:false})
    assert(for_you.can_publish && !for_you.can_revoke_draft)
    await asNew(root+'/candidates/products')
    await asNew(root+'/candidates/daily')
    await asNew(scope+'/draft','PUT',{...locks(),items:[story('new')]})
    const cli = await request('/admin/catalog-cli/high-custom-pins/pendant',200,'GET',undefined,
      {'x-d4u-cli-version':'0.12.0',authorization:'Bearer '+cliBearer(iamConfig(),sid)})
    for (const data of [cli,await asNew(scope),await asNew(scope+'/diff')]) {
      assert.doesNotMatch(JSON.stringify(data),/iam:|ou_new/)
      assert.equal(data.draft?.updated_by ?? data.draft_updated_by,'staff')
    }
    assert.equal((await asNew(scope+'/publish','POST',locks(1))).version,1)
    assert.equal((await asNew(scope)).updated_by,'staff')
    const prepend = {...locks(2,1),items:[story('next')],idempotency_key:'ou-new-key',publish:true}
    assert.equal((await asNew(scope+'/prepend','POST',prepend)).version,2)
    assert.equal((await asNew(scope+'/prepend','POST',prepend)).replayed,true)
    for (const [table,field] of [['placement','updated_by'],['draft','updated_by'],['version','published_by'],['receipt','created_by']]) {
      const rows = (await pg.query(`SELECT ${field} AS actor FROM d4u_high_custom_pin_${table} WHERE scope='pendant'`)).rows
      assert(rows.length && rows.every(row=>row.actor==='iam:ou_new'))
    }
    const audits = (await pg.query(`SELECT actor_id,actor_open_id,actor_name,source_channel FROM d4u_staff_audit_log
      WHERE resource_id='pendant' AND outcome='success'`)).rows
    assert.deepEqual(audits,Array(3).fill({actor_id:'iam:ou_new',actor_open_id:'ou_new',actor_name:'李四',source_channel:'marketing_hub'}))
    for (const table of ['"user"','d4u_staff_iam_session','d4u_staff_iam_binding'])
      assert.equal((await pg.query('SELECT * FROM '+table)).rows.length,1)
    await pg.exec(`INSERT INTO "user" VALUES ('user_new',null,null);
      INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('b2','https://iam.test','s2','user_new','feishu','app','ou_new','Other')`)
    await asNew(scope+'/prepend','POST',{...prepend,...locks(3,2),items:[story('bound')],idempotency_key:'bound-key'})
    assert.equal((await asNew(scope)).updated_by,'user_new')
    const {versions} = await request(scope+'/history')
    assert.deepEqual(versions.map(v=>v.published_by_name),['李四','李四','李四'])
    const logs = await request(pins+'/logs?actor_open_id=ou_new')
    assert.equal(logs.total,4)
    assert(logs.items.every(row=>row.actor_name==='李四' && row.actor_open_id==='ou_new'))
  })
  await t.test('empty drafts and historical resets cannot be published, even by managers and super admins',async t=>{
    const scope = pins+'/glasses'
    let refreshes=0
    t.mock.method(globalThis,'fetch',async()=>{refreshes++;return new Response('')})
    async function snapshot() {
      const tables = ['version','draft','receipt','placement']
      const pins = await Promise.all(tables.map(async table=>
        (await pg.query(`SELECT * FROM d4u_high_custom_pin_${table} WHERE scope='glasses' ORDER BY 1,2`)).rows))
      const audit = await pg.query("SELECT * FROM d4u_staff_audit_log WHERE resource_id='glasses' ORDER BY id")
      return {pins,audit:audit.rows}
    }
    for (const role of ['for-you-manage','super_admin','for-you-select']) {
      await pg.query("UPDATE d4u_staff_direct_grant SET is_super_admin=$1,permissions=$2 WHERE open_id='ou_local'",
        [role==='super_admin',role==='super_admin' ? [] : [role]])
      const current = await request(scope)
      const state = locks(current.revision,current.live_version)
      if (role!=='for-you-select') {
        const before = refreshes
        const reset = await request(scope+'/reset',200,'POST',state)
        assert.equal(reset.count,0)
        assert.equal(reset.revalidation,'succeeded')
        assert.equal(refreshes,before+1)
      }
      const start = await request(scope)
      const draft = await request(scope+'/draft',200,'PUT',{...locks(start.revision,start.live_version),items:[]})
      const cas = locks(draft.revision,draft.version)
      const before = await snapshot(),calls=refreshes
      for (const action of role==='for-you-select' ? ['publish'] : ['publish','rollback']) {
        const count = failures.length
        const result = await request(scope+'/'+action,422,'POST',action==='rollback' ? {...cas,target_version:1} : cas)
        assert.deepEqual(result,{code:'EMPTY_PUBLISH_USE_RESET',
          message:'Publishing an empty pin list is not allowed; keep at least 1 item or use reset with manage permission.'})
        assert.deepEqual(await snapshot(),before)
        assert.equal(refreshes,calls)
        assert.equal(failures.length,count+1)
        const failure = failures[count]
        assert.equal(failure.status_code,422)
        assert.equal(failure.actor_id,'user_a')
        assert.equal(failure.safe_summary_json.action_kind,action)
      }
    }
  })
})
