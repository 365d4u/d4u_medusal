import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { CategoryPageConfigV1, CategoryEntityPatchSchema, categoryPageJsonSchema, defaultCategoryPage,
  CdnImageUrlSchema, CdnVideoUrlSchema } from '../src/shared/contracts/category-page'
import { revalidateCategory } from '../src/lib/catalog-cli/category'
import { guardCategory } from '../src/lib/landing-preview'

test('category config is bounded and strict, including nested actions, grid defaults and entity fields',()=>{
  const config = defaultCategoryPage()
  assert.equal(categoryPageJsonSchema().additionalProperties,false)
  assert(!CategoryEntityPatchSchema.safeParse({handle:'new'}).success)
  const main = config.sections[0]
  const hero = { id:'hero',type:'hero_banner',slides:[{id:'aa',alt:'Rings',
    desktop_image_url:'https://img.3654u.top/c365/site-assets/rings.jpg',action:{type:'none',href:'https://evil.test'}}] }
  for (const overrides of [
    {html:'bad'}, {seo:{meta_title:'<b>Gold</b>'}}, {header:{display_title:'onload = evil'}},
    {seo:{meta_description:'jAvAscRipt: alert(1)'}}, {sections:[main,hero]}, {sections:[]},
    {sections:[main,{...main,id:'other'}]}, {sections:[{...main,layout_mode:'grid'}]},
    {sections:[{id:'constructor',type:'featured_carousel',source:{kind:'sort_top'}},main]},
    {sections:[{id:'__proto__',type:'featured_carousel',source:{kind:'sort_top'}},main]},
    {sections:[{id:'prototype',type:'featured_carousel',source:{kind:'sort_top'}},main]},
    {card_style:{visibility:{css:'color:red'}}}, {filters:{dimensions:[{key:'price_range'}]}},
    {sections:[{...main,page_size:49}]}, {sections:[{...main,columns:{mobile:3}}]},
  ]) assert(!CategoryPageConfigV1.safeParse({...config,...overrides}).success,JSON.stringify(overrides))
  assert(CategoryPageConfigV1.safeParse({...config,sections:[{...main,layout_mode:'grid'}],card_style:{preset:'compact_catalog'}}).success)
  for (const url of ['http://img.3654u.top/a.webp','https://img.3654u.top.evil.test/a.jpg',
    'https://img.3654u.top/pending-media/a.jpg','https://img.3654u.top/pending-any/a.jpg',
    'https://img.3654u.top/medusa-private/a.jpg','https://img.3654u.top/%70ending-video/a.jpg',
    'https://user@img.3654u.top/a.jpg','https://img.3654u.top/a.jpg?x=1','https://img.3654u.top/a.svg'])
    assert(!CdnImageUrlSchema.safeParse(url).success,url)
  assert(CdnVideoUrlSchema.safeParse('https://img.365d4u.com/public/a.mp4').success)
})

test('internal preview rejects a landing credential and cache invalidation retries only once',async t=>{
  const original = process.env
  process.env = {...original,CATEGORY_PREVIEW_INTERNAL_SECRET:'category',STOREFRONT_REVALIDATE_URL:' https://local.test/revalidate ',
    STOREFRONT_REVALIDATE_INTERNAL_SECRET:'  fixture  '}
  t.after(()=>{process.env=original})
  let code = 0
  const res = { setHeader(){},status(n:number){code=n;return this},json(){} }
  guardCategory({method:'POST',originalUrl:'/store/internal/category-preview/exchange',get:()=> 'landing'} as any,
    res as any,()=>assert.fail('wrong credential'))
  assert.equal(code,403)
  const request = t.mock.method(globalThis,'fetch',async ()=>new Response(null,{status:503}))
  const result = await revalidateCategory({id:'cat',handle:'rings',is_active:true,name:'Rings',description:null,parent_category_id:null})
  assert.equal(result.status,'degraded')
  assert.equal(request.mock.callCount(),2)
  const options = request.mock.calls[0].arguments[1]!
  assert.equal(new Headers(options.headers).get('X-D4U-Revalidate-Internal-Secret'),'fixture')
  assert.deepEqual(JSON.parse(String(options.body)),{tags:['category-page:cat','category-index'],paths:['/product-category/rings']})
})

// CATEGORY_PAGE_TEST_DATABASE_URL must point to a disposable, migrated local item548_test_<digits> database.
test('PG17 migration replay, IAM split, draft CAS, handoff, native atomic publish, storefront, rollback and reset',
  {skip:!process.env.CATEGORY_PAGE_TEST_DATABASE_URL},async ()=>{
    const url = new URL(process.env.CATEGORY_PAGE_TEST_DATABASE_URL!)
    assert.equal(url.hostname,'127.0.0.1')
    assert.match(url.pathname,/^\/item548_test_\d+$/)
    const {stdout} = await promisify(execFile)('./node_modules/.bin/medusa',['exec','./tests/category-page-fixture.ts'],{
      env:{...process.env,DATABASE_URL:url.href,REDIS_URL:'',BUSINESS_ENVIRONMENT:'test',NODE_ENV:'test'},timeout:90000,
    })
    assert.match(stdout,/CATEGORY_PAGE_PG_OK/)
  })
