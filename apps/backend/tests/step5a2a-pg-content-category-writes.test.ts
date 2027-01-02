import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { CopyObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { activeSharedPoolCount } from '../src/db/pool'
import { readOptionLibrary } from '../src/lib/admin-option-governance'
import { safeCatalogWrite } from '../src/lib/admin-product-status'
import { signHs256Jwt } from '../src/lib/auth/jwt'
import { categoryCache, landingCache } from '../src/lib/landing-preview-redis'
import { Migration20261223180000 } from '../src/modules/landing/migrations/Migration20261223180000'
import { Migration20261223054600 } from '../src/modules/staff-iam/migrations/Migration20261223054600'
import { createRouteMatcher, FASTIFY_COPROCESS_ROUTES, STEP5A2A_FASTIFY_ROUTES } from '../src/server/core/routes-manifest'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, LANDING_PREVIEW_HEADERS } from '../src/shared/contracts'
import { CATEGORY_PREVIEW_HEADERS, defaultCategoryPage } from '../src/shared/contracts/category-page'
import { apiMethods, concrete, files, fixture, listen, src } from './catalog-http-fixture'

test('24 writes stay within domain boundaries and cannot shadow the 184 retained methods', async t => {
  for (const file of files(join(src,'server'))) {
    const code = readFileSync(file,'utf8')
    const isWooPlugin = file.includes('/server/woo-compat/')
    assert.doesNotMatch(
      code,
      isWooPlugin ? /['"]@medusajs\/|new\s+(?:pg\.)?Pool\s*\(/ : /['"]@medusajs\/|new\s+(?:pg\.)?Pool\s*\(|compat\/woo-mobile|plugins\/woo-compat/,
      file,
    )
    if (file.includes('/store/')) assert.doesNotMatch(code,/from ['"][^'"]*\/admin\//,file)
    if (file.includes('/admin/')) assert.doesNotMatch(code,/from ['"]\.\.\/store\//,file)
  }
  for (const file of ['modules/category-page/service.ts','lib/admin-product-status.ts',
    'api/admin/products/[id]/status/route.ts','lib/catalog-cli/category.ts','api/store/feedback/route.ts']) {
    const code = readFileSync(join(src,file),'utf8')
    assert.doesNotMatch(code,/Modules\.PRODUCT|product-transaction|baseRepository_|new\s+(?:pg\.)?Pool\s*\(/)
    if (file.startsWith('api/')) assert.doesNotMatch(code,/req\.scope/)
  }
  const matcher = createRouteMatcher()
  const remaining = apiMethods()
  const routes = FASTIFY_COPROCESS_ROUTES.flatMap(e => e.methods.map(m => m+' '+e.pattern))
  assert.equal(STEP5A2A_FASTIFY_ROUTES.length,24)
  assert.equal(routes.length,426)
  for (const route of routes) assert.ok(remaining.delete(route),route)
  assert.equal(remaining.size,79)
  const {request,flags} = await listen(t)
  for (const route of remaining) {
    const [method,path] = route.split(' ')
    assert.equal(matcher.match(method,concrete(path)),undefined,route)
    assert.equal(matcher.match('OPTIONS',concrete(path),{'access-control-request-method':method}),undefined,route)
    const parts = path.split('/')
    for (const added of STEP5A2A_FASTIFY_ROUTES) {
      if (added.methods[0] !== method) continue
      const own = added.pattern.split('/')
      assert.ok(own.length !== parts.length || own.some((part,i) =>
        !part.startsWith(':') && !parts[i].startsWith(':') && parts[i] !== part),route+' vs '+added.pattern)
    }
  }
  // Probe actual dispatch with a raw body and encoded query, then toggle without restarting.
  for (const route of [...remaining,...routes]) {
    if (route === routes[0]) flags.FASTIFY_COPROCESS_ENABLED = 'false'
    const [method,path] = route.split(' ')
    const url = concrete(path)+'?v=%2F%2B'
    const body = method === 'GET' ? undefined : { value:' +/ 测试 ' }
    const res = await request(url,{},body,method)
    assert.equal(await res.text(),[method,url,JSON.stringify(body)].join('|'),route)
  }
})

function previewStorage(t: TestContext, cache: typeof categoryCache) {
  const data = new Map<string,string>()
  t.mock.method(cache,'issue',async (code:string,ticket:object,ttl:number) => {
    assert.ok(ttl > 0 && ttl <= 60_000)
    data.set(code,JSON.stringify(ticket))
  })
  t.mock.method(cache,'consume',async (code:string) => {
    const value = data.get(code)
    data.delete(code)
    return value ?? null
  })
  t.mock.method(cache,'read',async (id:string) => data.get(id) ?? null)
  t.mock.method(cache,'save',async (id:string,ticket:object,renew:boolean) => {
    if (data.has(id) !== renew) return false
    data.set(id,JSON.stringify(ticket))
    return true
  })
  t.mock.method(cache,'revoke',async (draft:string) => {
    for (const [key,value] of data) if (JSON.parse(value).draft_id === draft) data.delete(key)
  })
  return data
}

// Use a fresh local database for native PG17 concurrency, or embedded PostgreSQL in ordinary CI.
test('Step 5A-2A HTTP contracts, transactional PostgreSQL writes and failure injection',async t => {
  const pgUrl = process.env.STEP5A2A_TEST_PG_URL
  if (pgUrl) {
    const url = new URL(pgUrl)
    assert.equal(url.hostname,'127.0.0.1')
    assert.match(url.pathname,/^\/step5a2a_test_\d+$/)
    assert.ok(Number(url.port)>1024 && url.port!=='5432' && !url.search)
  }
  const {pg,request,admin,cli,version,audit,queries} = await fixture(t,pgUrl)
  if (pgUrl) assert.match((await pg.query('SHOW server_version')).rows[0].server_version,/^17\./)
  Object.assign(process.env,{
    JWT_SECRET:'step5a2a-local-jwt-test-secret',COOKIE_SECRET:'cookie-fixture',
    CATEGORY_PREVIEW_INTERNAL_SECRET:'category-secret',LANDING_PREVIEW_INTERNAL_SECRET:'landing-secret',
    MEDUSA_MEDIA_PROVIDER:'r2', R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',
    R2_BUCKET:'test-direct',R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'fixture',
  })
  for (const Migration of [Migration20261223180000,Migration20261223054600]) {
    const m = new Migration(null!,null!)
    await m.up()
    for (const sql of m.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`
    ALTER TABLE product_category ADD updated_at timestamptz, ADD mpath text DEFAULT 'root.cat';
    ALTER TABLE product ADD updated_at timestamptz;
    INSERT INTO product(id,status,handle) VALUES ('prod_a','draft','test'),('prod_b','draft','hidden'),
      ('prod_c','draft','d4u-custom-jewelry-generic'),('prod_d','rejected','unavailable');
    INSERT INTO product_variant(id,product_id,metadata) VALUES ('v1','prod_a','{}'),
      ('v2','prod_b','{"legacy":{"internal_only":"yes"}}');
    INSERT INTO product_product_option(product_id,product_option_id) VALUES ('prod_a','opt_1'),('prod_b','opt_1');
    CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
    CREATE TABLE customer(id text, email text, first_name text, last_name text, deleted_at timestamptz);
    INSERT INTO customer VALUES ('cus_test','member@example.test','Alice','Smith');
    CREATE TABLE d4u_customer_credential_state(customer_id text, session_version int, tokens_revoked_before timestamptz);
    CREATE TABLE d4u_customer_refresh_session(customer_id text, family_id text, expires_at timestamptz,
      revoked_at timestamptz, rotated_at timestamptz, deleted_at timestamptz);
    INSERT INTO d4u_customer_refresh_session VALUES ('cus_test','family',now()+interval '1 day');
    INSERT INTO d4u_content_record(key,payload) VALUES ('settings:reviews','{"require_approval":false}');
  `)
  const key = {'x-publishable-api-key':'pk'}
  const grant = (roles:string) => pg.query('UPDATE d4u_staff_direct_grant SET permissions=$1',['{'+roles+'}'])
  const call = async (path:string,headers:Record<string,string>,body?:unknown,status=200,method?:string) => {
    const res = await request(path,headers,body,method)
    const text = await res.text()
    assert.equal(res.headers.get('x-fallback'),null,path)
    assert.equal(res.status,status,path+' '+text.slice(0,280))
    return JSON.parse(text)
  }
  const send = (path:string,body:unknown,status=200) => call('/admin/catalog-cli/'+path,cli,body,status)
  const category = previewStorage(t,categoryCache)
  const landing = previewStorage(t,landingCache)

  await t.test('CLI upgrade, bearer and independent IAM/CRM boundaries, exact size limits',async () => {
    for (const entry of STEP5A2A_FASTIFY_ROUTES) {
      const path = concrete(entry.pattern)
      assert.equal(createRouteMatcher().match('OPTIONS',path,{'access-control-request-method':entry.methods[0]}),entry)
      if (path.startsWith('/admin/catalog-cli/')) {
        assert.equal((await call(path,admin,{},426)).code,'CLI_UPGRADE_REQUIRED')
        await call(path,{...admin,...version},{},401)
      } else if (path.startsWith('/admin/')) {
        const method = entry.methods[0]
        await call(path,{}, {},401,method)
        await call(path,{...admin,'x-d4u-integration-key':'blocked'},{},403,method)
      } else {
        await call(path,{},entry.methods[0]==='GET'?undefined:{},400)
      }
    }
    for (const [path,size] of [['categories/media/prepare',256],['landing/preview',128],['media/prepare',4],
      ['tracking/feeds/refresh',100]] as const) await send(path,{payload:'x'.repeat(size*1024)},413)
    await send('categories/rings/publish',{},403)
    await call('/admin/products/prod_a/status',admin,{status:'published'},403)
  })

  await t.test('category and landing codes are single-use, secret and key bound, and renew only live sessions',async () => {
    const draft = await send('landing/preview',{key:'rings',blocks:[{type:'waterfall'}]})
    const fresh = await send('landing/'+draft.draft_id+'/refresh',{})
    assert.equal(fresh.product_revision,draft.product_revision+1)
    for (const [scope,id,headers,storage] of [
      ['category','cpd_1',CATEGORY_PREVIEW_HEADERS,category],
      ['landing',draft.draft_id,LANDING_PREVIEW_HEADERS,landing],
    ] as const) {
      const base = '/store/internal/'+scope+'-preview/'
      const secret = {...key,[headers.internal]:scope+'-secret'}
      const handoff = await call('/admin/'+scope+'-preview/handoff',admin,{draft_id:id})
      assert.ok(handoff.expires_in_seconds > 0 && handoff.expires_in_seconds <= 60)
      const body = {code:handoff.code}
      await call(base+'exchange',key,body,403)
      await call(base+'exchange',{...secret,'content-encoding':'gzip'},body,415)
      await call(base+'exchange',secret,{code:'x'.repeat(2048)},413)
      const {preview_token} = await call(base+'exchange',secret,body)
      await call(base+'exchange',secret,body,401)
      const credentials = {...secret,[headers.session]:preview_token}
      const res = await request(base+id,credentials)
      assert.equal(res.status,200)
      assert.equal(res.headers.get('cache-control'),'private, no-store')
      assert.equal((await res.json()).draft.draft_id,id)
      const ttl = Date.parse(res.headers.get(headers.expires)!)-Date.now()
      assert.ok(ttl>290_000 && ttl<=300_000)
      if (scope==='landing') {
        const cached = await request(base+id,{...credentials,'if-none-match':res.headers.get('etag')!})
        assert.equal(cached.status,304)
        assert.equal(await cached.text(),'')
        assert.ok(cached.headers.has(headers.expires))
      }
      storage.set(preview_token,JSON.stringify({...JSON.parse(storage.get(preview_token)!),expires:Date.now()-1}))
      await call(base+id,credentials,undefined,401)
    }
  })

  await t.test('draft CAS, atomic entity + release + pointer, restore and reset',async () => {
    await grant('category-edit,category-publish')
    const path = 'categories/rings/'
    const entity_patch = {name:'Wedding',description:'Collection',is_active:false}
    const page = defaultCategoryPage()
    const rail = {id:'featured',type:'featured_carousel',source:{kind:'manual_handles',handles:['p1']}}
    const config = {...page,sections:[rail,...page.sections]}
    const edit = {draft_id:'cpd_1',revision:1,entity_patch,config}
    const changed = await send(path+'draft',edit)
    assert.equal(changed.revision,2)
    assert.equal((await send(path+'draft',edit,409)).code,'REVISION_CONFLICT')
    const publish = {draft_id:'cpd_1',revision:2,confirm_publish:true,expected_live_version:null}
    assert.equal((await send(path+'publish',{...publish,revision:1},409)).code,'REVISION_CONFLICT')
    await pg.exec("UPDATE product SET status='draft' WHERE id='p1'")
    assert.equal((await send(path+'publish',{...publish,expected_live_version:2},409)).code,'LIVE_VERSION_CONFLICT')
    assert.equal((await send(path+'publish',publish,400)).code,'INVALID_CAROUSEL_SOURCE')
    await pg.exec("UPDATE product SET status='published' WHERE id='p1'")
    const state = async () => (await pg.query(`SELECT name,description,is_active,mpath,parent_category_id,updated_at,
      (SELECT published_release_id FROM d4u_category_page_draft WHERE id='cpd_1') AS published,
      (SELECT count(*)::int FROM d4u_category_page_release) AS releases,
      (SELECT count(*)::int FROM d4u_category_page_pointer) AS pointers,
      (SELECT active_release_id FROM d4u_category_page_pointer) AS active
      FROM public.product_category WHERE id='cat'`)).rows[0]
    const original = await state()
    await pg.exec("UPDATE product_category SET handle='renamed' WHERE id='cat'")
    assert.equal((await send('categories/renamed/publish',publish,409)).code,'CATEGORY_CHANGED')
    await pg.exec("UPDATE product_category SET handle='rings' WHERE id='cat'")
    assert.equal((await send(path+'publish',{...publish,dry_run:true})).dry_run,true)
    assert.deepEqual(await state(),original)
    await pg.exec("ALTER TABLE d4u_category_page_pointer ADD CONSTRAINT reject_test CHECK (active_version<>1)")
    await send(path+'publish',publish,500)
    assert.deepEqual(await state(),original)
    assert.ok(category.size > 0)
    await pg.exec('ALTER TABLE d4u_category_page_pointer DROP CONSTRAINT reject_test')
    const post = () => request('/admin/catalog-cli/'+path+'publish',cli,publish)
    const results = pgUrl ? await Promise.all([post(),post()]) : [await post(),await post()]
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
    const release = await results.find(r=>r.ok)!.json()
    assert.equal(category.size,0)
    const saved = await state()
    assert.ok(saved.updated_at)
    assert.deepEqual(saved,{...original,...entity_patch,updated_at:saved.updated_at,releases:1,pointers:1,
      published:release.release_id,active:release.release_id})
    await pg.exec("UPDATE product_category SET name='Changed' WHERE id='cat'")
    const rollback = {version:1,expected_live_version:1,restore_entity:true,confirm_publish:true}
    await send(path+'rollback',{...rollback,dry_run:true})
    assert.equal((await state()).name,'Changed')
    assert.equal((await send(path+'rollback',rollback)).live_version,2)
    assert.equal((await state()).name,'Wedding')
    const reset = {expected_live_version:2,confirm_publish:true}
    await send(path+'reset',{...reset,dry_run:true})
    assert.ok((await state()).active)
    assert.equal((await send(path+'reset',reset)).live_version,null)
    assert.equal((await state()).releases,2)
    const next = await send(path+'draft',{entity_patch:{name:'Again'}})
    assert.ok((await send(path+'draft/'+next.draft_id+'/revoke',{})).revoked)
    assert.ok((await send(path+'revalidate',{})).revalidation)
  })

  await t.test('product status has locked guards, one success audit and rollback on failed audit',async () => {
    await grant('products-publish')
    const change = (id:string,status='published',expected=200) =>
      call('/admin/products/prod_'+id+'/status',admin,{status},expected)
    for (const id of ['b','c']) assert.equal((await change(id,'published',403)).code,'INTERNAL_PRODUCT')
    await change('d','draft',409)
    await change('missing','draft',404)
    await change('a','proposed',400)
    const safe = (path:string) => safeCatalogWrite({originalUrl:'/admin/'+path,body:{}} as any,false)
    assert.equal(await safe('product-options/opt_1'),false)
    assert.equal(await safe('products/prod_a/options/opt_1/sync'),true)
    assert.equal(await safe('products/prod_a/options/opt_foreign/sync'),false)
    assert.equal(await safe('products/prod_a/variants/v1'),true)
    assert.equal(await safe('products/prod_a/variants/v2'),false)
    await pg.query("UPDATE product_variant SET sku=$1 WHERE id='v1'",[DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU])
    await change('a','published',403)
    await pg.exec("UPDATE product_variant SET sku=NULL WHERE id='v1'")
    const state = async () => (await pg.query(`SELECT status,updated_at,
      (SELECT count(*)::int FROM d4u_staff_audit_log WHERE resource_type='products') AS audits
      FROM public.product WHERE id='prod_a'`)).rows[0]
    const original = await state()
    await pg.exec("ALTER TABLE d4u_staff_audit_log ADD CONSTRAINT reject_audit CHECK(resource_id<>'prod_a')")
    await change('a','published',500)
    assert.deepEqual(await state(),original)
    await pg.exec('ALTER TABLE d4u_staff_audit_log DROP CONSTRAINT reject_audit')
    assert.equal((await change('a')).product.status,'published')
    assert.equal((await state()).status,'published')
    assert.equal((await state()).audits,1)
    await change('a','draft')
    assert.equal((await state()).status,'draft')
    assert.equal((await state()).audits,2)
    assert.equal(audit.filter(r=>r.status_code===200 && r.route_template==='/admin/products/:id/status').length,0)
    const rows = (await pg.query("SELECT * FROM d4u_staff_audit_log WHERE resource_id='prod_a'")).rows
    assert.ok(rows.every(r=>r.actor_id==='staff' && r.safe_summary_json.before_status!==r.safe_summary_json.after_status))
  })

  await t.test('spec and option library authorization, validation, audit and stale revision',async () => {
    const path = '/admin/custom-orders/product-specs/p2'
    const library = '/admin/products/option-governance/library'
    const put = (url:string,body:unknown,status=200) => call(url,admin,body,status,'PUT')
    const spec = {pricing_mode:'custom_quote',deposit_cents:0}
    await grant('custom-orders')
    await put(path,spec,403)
    await grant('custom-orders,custom_order.admin')
    assert.equal((await put(path,spec)).spec.deposit_cents,null)
    await put(library,{},403)
    await grant('products')
    assert.deepEqual(await put(path,[],400),{code:'INVALID_BODY',message:'Expected a JSON object'})
    await put(path+'missing',spec,404)
    assert.equal((await put(path,{...spec,deposit_cents:1200})).spec.updated_by,'staff')
    const current = await readOptionLibrary()
    const update = {expected_revision:current.revision,library:current.library}
    assert.notEqual((await put(library,update)).revision,current.revision)
    assert.equal((await put(library,update,409)).code,'OPTION_LIBRARY_CONFLICT')
    assert.ok(audit.some(row=>row.route_template===library && row.status_code===200))
  })

  await t.test('admin and CLI feed refresh require tracking-manage and commit one audit each',async () => {
    await grant('tracking')
    for (const [prefix,headers] of [['/admin',admin],['/admin/catalog-cli',cli]] as const) {
      await call(prefix+'/tracking/feeds/refresh',headers,{},403)
    }
    await grant('tracking-manage')
    for (const [prefix,headers] of [['/admin',admin],['/admin/catalog-cli',cli]] as const) {
      const path = prefix+'/tracking/feeds/refresh'
      assert.ok((await call(path,headers,{})).platforms.length)
      assert.equal((await pg.query('SELECT id FROM d4u_staff_audit_log WHERE route_template=$1',[path])).rows.length,1)
      assert.equal(audit.filter(row=>row.route_template===path && row.status_code===200).length,0)
    }
  })

  await t.test('media tickets bind catalog/category and slot before the immutable copy',async sub => {
    await grant('products,category-edit')
    let copies = 0
    sub.mock.method(S3Client.prototype,'send',async (cmd:any) => {
      const file = {ContentLength:64,ContentType:'image/webp',ETag:'"etag"'}
      if (cmd instanceof HeadObjectCommand) {
        if (!cmd.input.Key?.includes('pending-')) throw { $metadata:{httpStatusCode:404} }
        return file
      }
      if (cmd instanceof GetObjectCommand) {
        const bytes = Buffer.alloc(32)
        bytes.write('RIFF....WEBP')
        return {...file,ContentLength:32,ContentRange:'bytes 0-31/64',Body:{transformToByteArray:async()=>bytes}}
      }
      if (cmd instanceof CopyObjectCommand) copies++
      return {}
    })
    for (const prefix of ['','categories/']) {
      const input = {kind:'image',...(prefix && {category:'rings',slot:'banner-desktop'})}
      const signed = await send(prefix+'media/prepare',{...input,content_type:'image/webp',filename:'test.webp',content_length:64})
      assert.equal(new URL(signed.upload_url).searchParams.get('X-Amz-Expires'),'300')
      const ticket = {...input,upload_ticket:signed.upload_ticket}
      if (prefix) await send(prefix+'media/complete',{...ticket,slot:'banner-mobile'},403)
      assert.ok((await send(prefix+'media/complete',ticket)).url)
    }
    assert.equal(copies,2)
  })

  await t.test('feedback member, guest, privacy, moderation, parent, deduplicated video job and rate limit',async () => {
    const guest = {type:'review',name:'Guest',rating:5,content:'Excellent',email:'Guest@example.test'}
    const member = {...key,authorization:'Bearer '+signHs256Jwt({
      actor_id:'cus_test',actor_type:'customer',auth_identity_id:'auth_1',
      app_metadata:{d4u_account_access:true,d4u_family_id:'family',d4u_session_version:1},
    },process.env.JWT_SECRET!)}
    const post = (headers:Record<string,string>,body:object,status=200) => call('/store/feedback',headers,body,status)
    const product = {...guest,type:'product_review',product_id:'p1'}
    await post(key,product,401)
    await post({...key,authorization:'Bearer invalid'},guest,401)
    await post(member,{...product,parent_id:3},400)
    assert.equal((await post(member,{...product,parent_id:1})).status,'pending')
    await post(member,{...guest,content:'spam'},400)
    const approved = await post(member,guest)
    assert.equal(approved.status,'approved')
    const video = {type:'video',url:'https://img.3654u.top/c365/medusa/review-11111111-1111-4111-8111-111111111111-01K5HAXGE5E8RXRDA0E07DW96K.mp4'}
    await pg.exec(`CREATE SCHEMA graphile_worker;
      CREATE TYPE graphile_worker.job AS (id bigint);
      CREATE FUNCTION graphile_worker.add_job(identifier text, payload json, job_key text, job_key_mode text,
        priority int, queue_name text, max_attempts int, run_at timestamptz)
      RETURNS graphile_worker.job LANGUAGE sql AS 'SELECT row(1::bigint)::graphile_worker.job'`)
    const pending = await (async()=>{
      // Production review prefixes are eligible for optimization. No external I/O.
      process.env.BUSINESS_ENVIRONMENT='production'
      process.env.STOREFRONT_URL='https://www.365d4u.com'
      try { return await post(key,{...guest,media:[video,video]}) }
      finally { process.env.BUSINESS_ENVIRONMENT='test'; delete process.env.STOREFRONT_URL }
    })()
    assert.equal(pending.status,'pending')
    const queued = queries.calls.filter(c=>String(c.arguments[0]).startsWith('SELECT (graphile_worker.add_job'))
    assert.equal(queued.length,1)
    assert.equal(queued[0].arguments[1][0],'review_media_optimize')
    const record = async (key:string) => (await pg.query('SELECT payload FROM d4u_content_record WHERE key=$1',[key])).rows[0].payload
    const reviews = await record('reviews')
    assert.doesNotMatch(JSON.stringify(reviews),/customer_id|@example\.test/)
    assert.equal((await record('review-private:reviews:'+approved.review_id)).email,'member@example.test')
    assert.equal((await record('review-private:reviews:'+pending.review_id)).submission_mode,'guest')
    await post(key,guest)
    await post(key,guest,429)
    assert.ok((await post(key,{type:'newsletter',email:guest.email})).success)
  })
  assert.equal(activeSharedPoolCount(),1)
})
