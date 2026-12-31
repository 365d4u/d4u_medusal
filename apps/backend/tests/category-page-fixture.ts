import assert from 'node:assert/strict'
import { mock } from 'node:test'
import type { ExecArgs } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { CategoryPageConfigV1, defaultCategoryPage, CATEGORY_PREVIEW_HEADERS } from '../src/shared/contracts/category-page'
import { Migration20261223054800 } from '../src/modules/category-page/migrations/Migration20261223054800'
import CategoryPageService, { categoryPageService } from '../src/modules/category-page/service'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { iamConfig } from '../src/modules/staff-iam/config'
import { authenticateStaffIam } from '../src/modules/staff-iam/http'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { sha256 } from '../src/modules/payment-shared/security'
import { catalogAccess, requireCliStaffAuth } from '../src/lib/catalog-cli/auth'
import { categoryRoute, storeCategoryPage } from '../src/lib/catalog-cli/category'
import { categoryCache } from '../src/lib/landing-preview-redis'
import { exchangeCategory, issueCategory, readCategory } from '../src/lib/landing-preview'

function response() {
  return { code:200, data:undefined as any, headers:{} as Record<string,string>,
    setHeader(k: string,v: string) { this.headers[k] = v },
    status(n: number) { this.code=n; return this },
    json(data: unknown) { this.data=data; return this } }
}

// Only run against a disposable, fully migrated copy. Use the real product module and IAM session store.
export default async function exercise({container:scope}: ExecArgs) {
  const url = new URL(process.env.CATEGORY_PAGE_TEST_DATABASE_URL!)
  assert.equal(process.env.DATABASE_URL,url.href)
  assert.equal(url.hostname,'127.0.0.1')
  assert.match(url.pathname,/^\/item548_test_\d+$/)
  Object.assign(process.env,{
    STAFF_IAM_ENABLED:'true',STAFF_IAM_UPSTREAM_APP_ID:'app',IAM_ISSUER:'https://iam.test/auth',
    IAM_CLIENT_ID:'ops',IAM_CLIENT_SECRET:'fixture',IAM_SCOPES:'openid profile',
    IAM_RESOURCE:'https://backend.test/resource',IAM_INTERNAL_RESOURCE:'https://iam.test/internal',
    IAM_REDIRECT_URI:'https://backend.test/auth/staff/iam/callback',STOREFRONT_URL:'https://localhost',
  })
  delete process.env.STOREFRONT_REVALIDATE_URL
  const service = categoryPageService(scope)
  const db = service.db
  const config = iamConfig()
  const sid = randomToken()
  const token = cliBearer(config,sid)
  await db.query(`INSERT INTO "user"(id,email) VALUES ('alice','alice@staff.test');
    INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id,directory_fresh,last_trusted_at)
      VALUES ('feishu','app',true,now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','app','alice','Alice',true);
    INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app','alice',false,'{category-edit}');
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('alice','https://iam.test/auth','alice','alice','feishu','app','alice','Alice');
    INSERT INTO sales_channel(id,name) VALUES ('channel','365D4U Storefront');
    INSERT INTO region(id,name,currency_code) VALUES ('reg','Test','usd');
    INSERT INTO product(id,title,handle,status) VALUES ('prod_1','Featured','featured','published');
    INSERT INTO product_sales_channel(id,product_id,sales_channel_id) VALUES ('link','prod_1','channel')`)
  await db.query(`INSERT INTO d4u_staff_iam_session
    (id,session_token_hash,issuer,subject,iam_session_id,client_id,user_id,access_token_enc,scopes_json,expires_at)
    VALUES ('alice',$1,$2,'alice','alice','ops','alice',$3,'[]',now()+interval '1 hour')`,
    [sha256(sid),config.issuer,seal(config.key,'session:alice','alice')])
  const grant = (permission: string) => db.query("UPDATE d4u_staff_direct_grant SET permissions=$1 WHERE open_id='alice'",[[permission]])
  const { id } = await scope.resolve(Modules.PRODUCT).createProductCategories({handle:'rings',name:'Rings',is_active:true})
  const ctx = { scope, publishable_key_context:{sales_channel_ids:['channel']} }
  async function call(action: Parameters<typeof categoryRoute>[0],body: any = {},version='0.13.0') {
    const get = ['schema','page','history','diff'].includes(action)
    const suffix = action === 'schema' ? action : ['prepare','complete'].includes(action) ? 'media/'+action :
      'rings/'+(action === 'revoke' ? 'draft/'+body.draft_id+'/revoke' : action)
    const req: any = { ...ctx,method:get?'GET':'POST',originalUrl:'/admin/catalog-cli/categories/'+suffix,
      params:{handle:'rings',draftId:body.draft_id},query:get?body:{},body:get?undefined:body,
      get:(name: string)=>name==='Authorization'?'Bearer '+token:version }
    const res = response()
    let allowed = false
    await requireCliStaffAuth(req,res as any,()=>catalogAccess(req,res as any,()=>{allowed=true}))
    if (allowed) await categoryRoute(action)(req,res as any)
    return res
  }
  async function store(key='rings') {
    const res = response()
    await storeCategoryPage({...ctx,params:{id:key}} as any,res as any)
    assert.equal(res.code,200)
    return res.data
  }
  assert.deepEqual(await store(),{live_version:null,config:null})
  assert.equal((await call('draft',{},'0.8.0')).code,426)
  const page = defaultCategoryPage()
  const rail = {id:'featured',type:'featured_carousel',source:{kind:'manual_handles',handles:['featured']}}
  const draft = CategoryPageConfigV1.parse({...page,sections:[rail,...page.sections]})
  const first = await call('draft',{config:draft})
  assert.equal(first.code,200,JSON.stringify(first.data))
  const {draft_id,revision} = first.data
  assert.equal(revision,1)
  assert(Math.abs(Date.parse(first.data.expires_at)-Date.now()-7*86400000)<5000)
  assert.equal((await call('draft',{config:page})).code,409)
  const entity_patch = {name:'Wedding Rings',description:'Bespoke',is_active:true}
  const edits = await Promise.all([1,2].map(()=>call('draft',{draft_id,revision,entity_patch})))
  assert.deepEqual(edits.map(r=>r.code).sort(),[200,409])
  assert.equal(edits.find(r=>r.code===409)!.data.code,'REVISION_CONFLICT')
  assert.equal((await service.page(id)).category.name,'Rings')
  assert.equal((await call('diff',{draft_id})).data.entity.after.name,entity_patch.name)
  const publish = {draft_id,revision:2,expected_live_version:null,confirm_publish:true}
  for (const action of ['publish','rollback','reset','revalidate'] as const) assert.equal((await call(action,publish)).code,403)
  await grant('content-read')
  for (const action of ['publish','rollback','reset','revalidate','draft','validate','revoke','prepare','complete'] as const)
    assert.equal((await call(action,publish)).code,403,action)
  assert.equal((await call('page',{source:'draft',draft_id})).code,403)
  assert.equal((await call('schema')).code,200)
  await grant('category-preview')
  const codes = new Map<string,string>()
  const sessions = new Map<string,string>()
  mock.method(categoryCache,'issue',async (code:string,value:object,ttl:number)=>{
    assert(ttl>0 && ttl<=60000)
    codes.set(code,JSON.stringify(value))
  })
  mock.method(categoryCache,'consume',async (code:string)=>{const raw=codes.get(code); codes.delete(code); return raw})
  mock.method(categoryCache,'save',async (key:string,value:any)=>{sessions.set(key,JSON.stringify(value));return true})
  mock.method(categoryCache,'read',async (key:string)=>sessions.get(key))
  mock.method(categoryCache,'revoke',async ()=>sessions.clear())
  const browser:any = { ...ctx,method:'POST',cookies:{d4u_staff_iam_sid:sid},headers:{},body:{draft_id},query:{},
    originalUrl:'/admin/category-preview/handoff',get:(name:string)=>name==='origin'?config.appOrigin:undefined }
  const issued = response()
  await authenticateStaffIam(browser,issued as any,()=>{})
  await issueCategory(browser,issued as any)
  assert.equal(issued.code,200,JSON.stringify(issued.data))
  const exchange = async () => {
    const res = response()
    await exchangeCategory({...ctx,query:{},body:{code:issued.data.code}} as any,res as any)
    return res
  }
  const session = await exchange()
  assert.equal(session.code,200)
  assert.equal((await exchange()).code,401)
  const preview = async () => {
    const res = response()
    await readCategory({...ctx,params:{id:draft_id},get:(name:string)=>name===CATEGORY_PREVIEW_HEADERS.session?
      session.data.preview_token:undefined} as any,res as any)
    return res
  }
  const read = await preview()
  assert.equal(read.data.category.name,entity_patch.name)
  assert(Date.parse(read.headers[CATEGORY_PREVIEW_HEADERS.expires])-Date.now()>295000)
  await grant('content-read')
  assert.equal((await preview()).code,403)
  await grant('category-publish')
  assert.equal((await call('draft',{config:page})).code,403)
  assert.equal((await call('publish',{...publish,confirm_publish:false})).code,400)
  assert.equal((await call('publish',{...publish,revision:1})).code,409)
  assert.equal((await call('publish',{...publish,expected_live_version:1})).code,409)
  assert.equal((await call('publish',{...publish,dry_run:true})).data.dry_run,true)
  assert.equal((await service.page(id)).category.name,'Rings')
  // Fail after the native service has flushed, before committing the pointer.
  await db.query("ALTER TABLE d4u_category_page_release ADD CONSTRAINT reject_test CHECK (version <> 1)")
  await assert.rejects(call('publish',publish),/reject_test/)
  await db.query('ALTER TABLE d4u_category_page_release DROP CONSTRAINT reject_test')
  assert.equal((await service.page(id)).category.name,'Rings')
  assert.equal((await store()).live_version,null)
  const concurrent = await Promise.all([call('publish',publish),call('publish',publish)])
  assert.deepEqual(concurrent.map(r=>r.code).sort(),[200,409])
  const result = concurrent.find(r=>r.code===200)!
  assert.equal(result.data.version,1,JSON.stringify(result.data))
  assert.equal(result.data.revalidation.status,'degraded')
  assert.equal((await preview()).code,410)
  const live = await store(id)
  assert.equal(live.category.name,entity_patch.name)
  assert.equal(live.category.description,entity_patch.description)
  assert.equal(live.category.handle,'rings')
  assert.equal(live.featured_carousels.featured[0].handle,'featured')
  assert.match(live.config_sha256,/^[0-9a-f]{64}$/)
  const target = await service.version(id,1)
  assert.equal(target.entity_snapshot.name,entity_patch.name)
  assert.equal((await call('rollback',{version:1,confirm_publish:true})).data.version,2)
  assert.deepEqual(await service.version(id,1),target)
  assert.equal((await call('reset',{confirm_publish:true})).data.live_version,null)
  assert.deepEqual(await store(),{live_version:null,config:null})
  assert.equal((await call('rollback',{version:1,confirm_publish:true})).data.version,3)
  for (const direction of ['up','up','down'] as const) {
    const migration = new Migration20261223054800(null!,null!)
    await migration[direction]()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  assert.deepEqual((await service.history(id,10)).map(row=>row.version),[3,2,1])
  assert.equal((await store()).live_version,3)
  await grant('category-edit')
  const next = await call('draft',{entity_patch:{name:'Next title'}})
  const pending = await service.getDraftById(next.data.draft_id)
  assert.deepEqual(pending.draft_json,draft)
  await db.query("UPDATE d4u_category_page_draft SET expires_at=now()-interval '1 minute' WHERE id=$1",[pending.draft_id])
  assert.equal((await call('diff',{draft_id:pending.draft_id})).code,410)
  const replacement = await call('draft',{config:page})
  assert.notEqual(replacement.data.draft_id,pending.draft_id)
  assert.equal((await call('revoke',{draft_id:replacement.data.draft_id})).code,200)
  assert.equal((await call('diff',{draft_id:replacement.data.draft_id})).code,410)
  assert.equal((await store()).live_version,3)
  console.log('CATEGORY_PAGE_PG_OK')
}
