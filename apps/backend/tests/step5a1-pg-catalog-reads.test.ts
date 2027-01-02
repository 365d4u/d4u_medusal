import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { activeSharedPoolCount, sharedPool } from '../src/db/pool'
import { catalogProductsPg } from '../src/lib/catalog/pg-catalog-reads'
import { calculatePricesPg } from '../src/lib/catalog/pg-pricing'
import { getExpressRequest } from '../src/server/core/express-bridge'
import { createRouteMatcher, FASTIFY_COPROCESS_ROUTES, STEP5A1_FASTIFY_ROUTES } from '../src/server/core/routes-manifest'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { defaultCategoryPage } from '../src/shared/contracts/category-page'
import { catalogFixture } from './storefront-catalog-fixture'
import { apiMethods, concrete, files, fixture, listen, pricingSchema, src } from './catalog-http-fixture'

// Use the installed pricing service AND its own repository SQL as the oracle.
// Only replace the transport: run Knex's bound PostgreSQL statements in PGlite
// against the same fixture. No native dependencies enter production PG readers.
function nativePricing(t: TestContext, pg: PGlite) {
  const { service } = require('@medusajs/pricing').default
  const { PricingRepository } = require(join(dirname(require.resolve('@medusajs/pricing')), 'repositories/pricing'))
  const knex = require('knex')({ client: 'pg' })
  t.after(() => knex.destroy())
  knex.client.runner = builder => ({
    async run() {
      const { sql, bindings } = builder.toSQL().toNative()
      return (await pg.query(sql, bindings)).rows
    },
  })
  const manager = { getKnex: () => knex }
  const repository = new PricingRepository({})
  repository.getActiveManager = () => manager
  const pricing = Object.assign(Object.create(service.prototype), {
    pricingRepository_: repository,
    listPriceRules: async () => (await pg.query('SELECT * FROM price_rule WHERE deleted_at IS NULL')).rows,
    listPricePreferences_: async ({ $or }) => (await pg.query(
      'SELECT * FROM price_preference WHERE deleted_at IS NULL')).rows.filter((p: any) =>
        $or.some(f => f.attribute === p.attribute && f.value === p.value)),
  })
  return (id: string[], context: unknown) => pricing.calculatePrices({ id }, { context }, { manager })
}

test('PG batch matches native calculatePrices amounts, ordering, raw values, preference flags and metadata', async t => {
  const { pg, queries } = await catalogFixture(t, 0)
  const native = nativePricing(t, pg as PGlite)
  await pg.exec(pricingSchema + `
    INSERT INTO price_list(id,type,rules_count) VALUES ('sale','sale',0),('over','override',0),
      ('special','sale',2),('vip','override',1),('future','sale',0),('past','sale',0),('draft','sale',0),('gone','sale',0);
    UPDATE price_list SET starts_at=now()+interval '1 day' WHERE id='future';
    UPDATE price_list SET ends_at=now()-interval '1 day' WHERE id='past';
    UPDATE price_list SET status='draft' WHERE id='draft';
    UPDATE price_list SET deleted_at=now() WHERE id='gone';
    INSERT INTO price_list_rule(price_list_id,attribute,value) VALUES
      ('special','region_id','["r"]'),('special','customer.groups.id','["g","other"]'),('vip','region_id','["r"]');
    INSERT INTO price_preference(attribute,value,is_tax_inclusive) VALUES ('region_id','r',true),('currency_code','usd',false);
    INSERT INTO price(id,price_set_id,currency_code,amount,price_list_id,rules_count,min_quantity,max_quantity) VALUES
      ('base','normal','usd',25.35,NULL,0,NULL,NULL),('eu','normal','eur',19.95,NULL,0,NULL,NULL),
      ('expired','normal','usd',1,'past',0,NULL,NULL),('early','normal','usd',1,'future',0,NULL,NULL),
      ('draft','normal','usd',1,'draft',0,NULL,NULL),('gone','normal','usd',1,'gone',0,NULL,NULL),
      ('zero','free','usd',0,NULL,0,NULL,NULL),('only','only','usd',5,'sale',0,NULL,NULL),
      ('a','stack','usd',50,NULL,0,NULL,NULL),('b','stack','usd',60,'over',0,NULL,NULL),
      ('c','stack','usd',40,'sale',0,NULL,NULL),('d','stack','usd',70,'vip',0,NULL,NULL),
      ('e','stack','usd',55,'special',0,NULL,NULL),('f','stack','usd',20,'special',1,2,4),
      ('higher','high','usd',40,'sale',0,NULL,NULL),('lower','high','usd',30,NULL,0,NULL,NULL),
      ('r','region','usd',30,NULL,1,NULL,NULL),('plain','region','usd',10,NULL,0,NULL,NULL),
      ('multi','region','usd',38,NULL,2,NULL,NULL),('deleted','region','usd',1,NULL,0,NULL,NULL),
      ('disc','bulk','usd',8,NULL,0,3,5),('small','bulk','usd',9,NULL,0,NULL,2),
      ('big','bulk','usd',7,NULL,0,6,NULL),('sale0','high','usd',0,'special',0,NULL,NULL);
    UPDATE price SET deleted_at=now() WHERE id='deleted';
    UPDATE price SET raw_amount=jsonb_build_object('value',amount::text,'precision',20);
    INSERT INTO price_rule(price_id,attribute,value,operator) VALUES
      ('r','region_id','r','eq'),('multi','region_id','r','eq'),('multi','weight','10','gte'),('f','weight','11','lt');
  `)
  const ids = ['normal','missing','free','stack','region','only','high','normal','bulk']
  const both = { region_id:'r', customer:{groups:[{id:'g'},{id:'other'}]}, weight:10 }
  for (const context of [
    {currency_code:'usd'}, {currency_code:'eur'}, {currency_code:'USD',region_id:'r'},
    {currency_code:'usd',region_id:'wrong'}, ...[1,2,3,4,5,6].map(quantity => ({...both,currency_code:'usd',quantity})),
  ]) {
    const expected = await native(ids, context)
    const before = queries.callCount()
    const actual = await calculatePricesPg(sharedPool(), ids, context)
    assert.equal(queries.callCount(), before+1)
    assert.deepEqual(actual, expected, JSON.stringify(context))
  }
  assert.deepEqual(await calculatePricesPg(sharedPool(), [], {currency_code:'usd'}), [])
})

test('Step 5A-1 static boundaries, exact ownership, all retained API templates and preflights', () => {
  for (const file of [...files(join(src,'server')), ...files(join(src,'lib/catalog'))]) {
    const code = readFileSync(file,'utf8')
    const isWooPlugin = file.includes('/server/woo-compat/')
    assert.doesNotMatch(
      code,
      isWooPlugin ? /['"]@medusajs\/|new\s+(?:pg\.)?Pool\s*\(/ : /['"]@medusajs\/|new\s+(?:pg\.)?Pool\s*\(|compat\/woo-mobile|plugins\/woo-compat/,
      file,
    )
    if (file.includes('/server/store/')) assert.doesNotMatch(code,/from ['"][^'"]*\/admin\//,file)
    if (file.includes('/server/admin/')) assert.doesNotMatch(code,/from ['"]\.\.\/store\//,file)
  }
  assert.equal(STEP5A1_FASTIFY_ROUTES.length,34)
  const api = apiMethods()
  assert.equal(api.size,505)
  const matcher = createRouteMatcher()
  const routes = FASTIFY_COPROCESS_ROUTES.flatMap(e => e.methods.map(m => m+' '+e.pattern))
  assert.equal(routes.length,426)
  assert.equal(new Set(routes).size,426)
  for (const route of routes) assert.ok(api.delete(route),route)
  assert.equal(api.size,79)
  for (const entry of STEP5A1_FASTIFY_ROUTES) {
    const method = entry.methods[0]
    const path = concrete(entry.pattern)
    assert.equal(matcher.match(method,path+'/?q=1'),entry)
    assert.equal(matcher.match('OPTIONS',path,{'access-control-request-method':method}),entry.corsScope ? entry : undefined)
  }
  for (const route of api) {
    const [method,path] = route.split(' ')
    assert.equal(matcher.match(method,concrete(path)),undefined,route)
    assert.equal(matcher.match('OPTIONS',concrete(path),{'access-control-request-method':method}),undefined,route)
    // Also compare parameter/static intersections a single probe cannot detect.
    const a = path.split('/')
    for (const added of STEP5A1_FASTIFY_ROUTES) {
      const b = added.pattern.split('/')
      if (!added.methods.some(m => m===method) || a.length!==b.length) continue
      if (a.some((seg,i) => !seg.startsWith(':') && !b[i].startsWith(':') && seg!==b[i])) continue
      // The existing literal product-specs segment already precedes order IDs
      // on Express. No other retained resource can intersect a new route.
      assert.equal(route,'GET /admin/custom-orders/:id')
      assert.equal(added.pattern,'/admin/custom-orders/product-specs')
      assert.equal(matcher.match('GET','/admin/custom-orders/CO_1'),undefined)
    }
  }
})

test('real server preserves bytes on 184 Express methods and falls back on every migrated method when disabled', async t => {
  t.mock.method(auditQueue, 'add', () => {})
  const { flags,request } = await listen(t)
  const all = apiMethods()
  const migrated = new Set(FASTIFY_COPROCESS_ROUTES.flatMap(e => e.methods.map(m => m+' '+e.pattern)))
  for (const route of [...all].filter(r=>!migrated.has(r)).concat([...migrated])) {
    if (migrated.has(route)) flags.FASTIFY_COPROCESS_ENABLED='false'
    const [method,template] = route.split(' ')
    const path = concrete(template)+'?probe=%2B'
    const body = method==='GET' ? undefined : { raw:'  保留+/= ' }
    const response = await request(path,{},body,method)
    assert.equal(await response.text(),[method,path,JSON.stringify(body)].join('|'),route)
  }
  flags.FASTIFY_COPROCESS_ENABLED='true'
  for (const entry of STEP5A1_FASTIFY_ROUTES) {
    const response = await request(concrete(entry.pattern),{},undefined,entry.methods[0])
    assert.equal(response.headers.get('x-fallback'),null,entry.pattern)
    assert.notEqual(response.status,500,entry.pattern)
    await response.text()
  }
  assert.equal((await request('/store/products')).headers.get('x-fallback'),'true')
})

test('the bridge keeps query values and subsequent writes on a plain object', () => {
  const nested = { values: ['one', 'two'] }
  const query = Object.assign(Object.create({ inherited: true }), { nested, repeated: ['a', 'b'] })
  const request = { raw: {}, headers: {}, query } as Parameters<typeof getExpressRequest>[0]
  const read = () => getExpressRequest(request).query
  assert.equal(Object.getPrototypeOf(read()), Object.prototype)
  assert.deepEqual(read(), { nested, repeated: ['a', 'b'] })
  assert.equal(read().nested, nested)
  read().extra = 'written'
  assert.equal(read().extra, 'written')
  const explicit = { platform: 'meta' }
  request.query = explicit
  assert.equal(read(), explicit)
  for (const empty of [null, undefined]) {
    request.query = empty
    assert.deepEqual(read(), {})
    read().limit = '1'
    assert.equal(read().limit, '1')
  }
})

test('real Store, public feeds, CLI and staff HTTP contracts on shared PG', async t => {
  const {request,pg,queries,admin,version,cli,audit} = await fixture(t)
  const key = {'x-publishable-api-key':'pk',origin:'https://shop.test'}
  const empty = {'x-publishable-api-key':'empty'}
  const json = async (path:string,headers:Record<string,string>,body?:unknown,status=200) => {
    const response = await request(path,headers,body)
    const text = await response.text()
    assert.equal(response.status,status,path+' '+text.slice(0,250))
    return JSON.parse(text)
  }
  await t.test('catalog key, channel, detail, cache, CORS, legacy projection and quote isolation', async () => {
    for (const {pattern} of STEP5A1_FASTIFY_ROUTES.filter(e=>e.pattern.startsWith('/store/'))) {
      assert.equal((await request(concrete(pattern))).status,400,pattern)
    }
    for (const path of ['/store/catalog/products','/store/catalog/products/p1','/store/homepage-banners',
      '/store/catalog/high-custom-pins','/store/catalog-feed']) {
      assert.deepEqual(await json(path,empty,undefined,403),{code:'SALES_CHANNEL_REQUIRED'})
    }
    const list = await json('/store/catalog/products?sort=price',key)
    assert.equal(list.products.length,2)
    assert.ok(JSON.stringify(list.products).includes('25.35'))
    assert.equal((await json('/store/catalog/products/p1',key)).product.id,'p1')
    await json('/store/catalog/products/p1?cart_sales_channel_id=bad',key,undefined,400)
    const banners = await request('/store/homepage-banners',key)
    assert.equal(banners.status,200)
    assert.equal(banners.headers.get('cache-control'),'no-store')
    await json('/store/catalog/high-custom-pins?category=bad',key,undefined,400)
    const pins = await request('/store/catalog/high-custom-pins?category=all',key)
    assert.equal(pins.status,200)
    assert.match(pins.headers.get('vary')!,/x-publishable-api-key/i)
    assert.equal(pins.headers.get('access-control-allow-origin'),key.origin)
    assert.equal(pins.headers.get('cache-control'),'public, max-age=15, stale-while-revalidate=30')
    assert.deepEqual(await json('/store/category-pages/rings',key),{live_version:null,config:null})
    assert.equal((await json('/store/catalog-feed',key)).items.length,1)
    assert.equal((await json('/store/legacy?action=products',key)).products[0].medusa_id,'p1')
    assert.deepEqual((await json('/store/legacy?action=flash_sale_products',key)).products,[])
    const tree = await json('/store/legacy?action=product_reviews&product_id=p1',key)
    assert.equal(tree.total,2)
    assert.equal(tree.reviews[0].children[0].id,2)
    assert.equal('email' in tree.reviews[0],false)
    await json('/store/catalog/products?sort=date&sort=price',key,undefined,400)
  })
  await t.test('repeated concurrent price changes exhaust the retry and return 503',async sub => {
    const query = pg.query.bind(pg)
    let changes = 0
    sub.mock.method(pg,'query',async (sql:string,args:unknown[]) => {
      if (sql.includes('FROM price p') && sql.includes('active_lists')) {
        await query("UPDATE price SET amount=amount WHERE id='p'")
        changes++
      }
      return query(sql,args)
    })
    assert.deepEqual(await json('/store/catalog/products?sort=price',key,undefined,503),{code:'CATALOG_PRICES_CHANGED'})
    assert.equal(changes,2)
  })
  await t.test('CLI native graph projection keeps assigned options, live stock links and nested arrays',async () => {
    const [item] = await catalogProductsPg(sharedPool(),{handle:['p1']},true)
    assert.deepEqual(item.options,[{id:'opt_1',title:'Color',is_exclusive:true,values:[{value:'Red'}]}])
    assert.deepEqual(item.variants[0].options,[{value:'Red',option_id:'opt_1'}])
    assert.deepEqual(item.variants[0].inventory_items,[{variant_id:'vp1',inventory_item_id:'item',required_quantity:2}])
    assert.deepEqual(item.variants[0].price_set,{id:'set-vp1'})
    assert.deepEqual(item.categories,[{id:'cat',handle:'rings',name:'Rings'}])
  })
  await t.test('root XML is public, Store requires a key, both honor ETag and noindex',async () => {
    for (const [path,headers] of [['/feeds/google.xml',{}],['/store/feeds/google',key]] as const) {
      const xml = await request(path,headers)
      assert.equal(xml.status,200)
      assert.equal(xml.headers.get('x-robots-tag'),'noindex')
      assert.equal(xml.headers.get('cache-control'),'public, max-age=300, stale-while-revalidate=900')
      assert.match(await xml.text(),/25\.35/)
      const cached = await request(path,{...headers,'if-none-match':'W/'+xml.headers.get('etag')})
      assert.equal(cached.status,304)
      assert.equal(await cached.text(),'')
    }
    await json('/feeds/unknown.xml',{},undefined,404)
    for (const action of ['audit','status','sample']) {
      const path = '/admin/tracking/feeds/'+action
      assert.equal((await request(path)).status,401)
      await json(path,admin)
    }
  })
  await t.test('16 independent CLI routes require current versions and bearer, with no business writes',async () => {
    const start = queries.callCount()
    for (const {pattern,methods} of STEP5A1_FASTIFY_ROUTES.filter(e=>e.pattern.startsWith('/admin/catalog-cli/'))) {
      let path = pattern.replace(':handle',pattern.includes('/categories/')?'rings':'p1')
      if (path.endsWith('/diff')) path+='?draft_id=cpd_1'
      if (path.endsWith('/products/status')) path+='?lookup=p1'
      const body = methods[0]==='GET' ? undefined : path.includes('/landing/') ?
        {key:'rings',blocks:[{type:'waterfall'}]} : {config:defaultCategoryPage()}
      const old = await request(path,admin,body)
      assert.equal(old.status,426,path)
      assert.equal(old.headers.get('cache-control'),'private, no-store')
      assert.equal((await request(path,{...admin,...version},body)).status,401,path)
      const data = await json(path,cli,body)
      if (path.endsWith('/validate')) assert.equal(data.valid,true)
      if (path.includes('/products/status')) assert.equal(data.product.price_usd,25.35)
      if (path.endsWith('/taxonomy')) assert.equal(data.default_location.id,'loc')
    }
    assert.equal(audit.filter(row=>row.actor_type==='cli_staff' && row.status_code===200).length,16)
    for (const call of queries.calls.slice(start)) {
      const sql = String(call.arguments[0])
      if (/\b(insert into|update |delete from)\b/i.test(sql)) assert.match(sql,/d4u_staff_.*audit/i)
    }
  })
  for (const [prefix,headers] of [['',{}],['/store',key]] as const) {
    const path = prefix+'/feeds/meta.xml?include_custom=1'
    await t.test(path,async () => {
      const xml = await request(path,headers)
      assert.equal(xml.status,200)
      assert.match(await xml.text(),/25\.35/)
      assert.deepEqual(await json(path+'&include_custom=0',headers,undefined,400),{code:'INVALID_FEED_INPUT'})
    })
  }
  for (const [prefix,headers] of [['/admin',admin],['/admin/catalog-cli',cli]] as const) {
    for (const action of ['audit','sample']) {
      const path = prefix+'/tracking/feeds/'+action+'?platform=meta&include_custom=1&limit=1'
      await t.test(path,async () => {
        const data = await json(path,headers)
        assert.equal(data.platform,'meta')
        assert.equal(data.include_custom,true)
        if (action==='audit') assert.equal(data.limit,1)
        else assert.ok(data.items.length<=1)
      })
    }
  }
  await t.test('product grants, merge preview, custom-order read grants, cents and CRM rejection',async () => {
    const specs = '/admin/custom-orders/product-specs'
    const paths = ['/admin/products/option-suggestions?title=Color','/admin/products/option-governance',
      '/admin/products/option-governance/products?title=Color&value=Red','/admin/products/option-governance/merge/preview',
      specs+'?product_ids=p1,p2',specs+'/p2']
    const merge = {title:'Color',from_values:['Red'],to_value:'Ruby',sync_variant_titles:true,add_to_library:false}
    for (const path of paths) {
      const body = path.endsWith('/preview') ? merge : undefined
      assert.equal((await request(path,{},body)).status,401)
      assert.equal((await json(path,{...admin,'x-d4u-integration-key':'blocked'},body,403)).code,'CRM_SCOPE_FORBIDDEN')
      const data = await json(path,admin,body)
      if (body) assert.equal(data.affected_product_count,1)
      if (path===paths[0]) assert.equal(data.suggestions.length,1)
      if (path===paths[4]) assert.equal(data.specs.p2.deposit_cents,700)
      if (path===paths[5]) assert.equal(data.resolved_pricing.deposit_cents,700)
    }
    assert.deepEqual(await json(specs,admin,undefined,400),{code:'INVALID_INPUT',message:'Provide 1 to 100 comma-separated product_ids'})
    assert.deepEqual(await json(specs+'/absent',admin,undefined,404),{code:'NOT_FOUND',message:'Resource not found'})
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{orders}'")
    for (const path of paths) assert.equal((await request(path,admin,path.endsWith('/preview') ? merge : undefined)).status,403)
    assert.equal((await request('/admin/catalog-cli/taxonomy',cli)).status,403)
    assert.equal((await request('/admin/tracking/feeds/audit',admin)).status,403)
    await pg.query("UPDATE d4u_staff_direct_grant SET permissions='{custom-orders}'")
    await json(specs+'/p2',admin)
    assert.equal((await request(paths[0],admin)).status,403)
  })
  assert.equal(activeSharedPoolCount(),1)
})
