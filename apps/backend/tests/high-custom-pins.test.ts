import assert from 'node:assert/strict'
import HighCustomPinsService from '../src/modules/high-custom-pins/service'
import { Migration20261226077300 } from '../src/modules/high-custom-pins/migrations/Migration20261226077300'
import { test, type TestContext } from 'node:test'
import { GET as pinsRoute } from '../src/api/store/catalog/high-custom-pins/route'
import { GET as catalogRoute } from '../src/api/store/catalog/products/route'
import { createHighCustomPinsReader, storePinSubcategories } from '../src/lib/high-custom-pins'
import { detail as hubDetail, diff as hubDiff } from '../src/lib/marketing-hub/reads'
import { highCustomPinScopes, type PinScope } from '../src/shared/contracts/high-custom-pins'
import { parseCatalogProductsQuery, type CatalogProductsResponse } from '../src/shared/contracts'
import { catalogFixture } from './storefront-catalog-fixture'

const story = {kind:'daily_story',pin_id:'CD26ABC754',position:1,daily_record_id:'ct26xyz787',
  cover_video_url:'https://img.3654u.top/clips/a.mp4',cover_video_width:720,cover_video_height:1280}
const emptyScope = {} as any

function native(rows:unknown[],env:NodeJS.ProcessEnv = {}) {
  const reader = createHighCustomPinsReader({...env,HIGH_CUSTOM_PINS_SOURCE:'native'})
  return (scope:any,channels:string[],category:string|null)=>reader({
    catalogPricing:scope.catalogPricing,
    resolve:(key:string)=>key === 'highCustomPins' ? {store:async()=>rows,storeAllScopes:async()=>new Map([['all',rows]])} : scope.resolve(key),
  } as any,channels,category)
}

async function route(get:typeof catalogRoute, query:object, scope=emptyScope, channels=['A']) {
  const headers = {}
  const res:any = {code:200,headers,status(n){this.code=n;return this},json(data){this.data=data},
    setHeader(k,v){headers[k]=v},vary(v){headers['Vary']=v}}
  await get({scope,query,publishable_key_context:{sales_channel_ids:channels}} as any,res)
  return res
}

test('literal opt-in only, disabled route, key grants and slug validation',async t=>{
  let requests = 0
  const scope:any = {resolve(){ requests++; throw Error('unexpected DB access') }}
  const disabled = {enabled:false,degraded:false,category:'ring',items:[],pinned_product_ids:[],pinned_product_handles:[]}
  for (const flag of [undefined,'1','TRUE',' true','true','off','Native',' native','false']) {
    const read = createHighCustomPinsReader({HIGH_CUSTOM_PINS_SOURCE:flag})
    assert.deepEqual(await read(scope,['A'],'ring'),disabled)
  }
  assert.equal((await route(pinsRoute,{},emptyScope,[])).code,403)
  for (const category of ['','../ring','other','Ring','cd26abc123','ai-tag','a'.repeat(81),['ring']]) {
    assert.equal((await route(pinsRoute,{category})).code,400)
  }
  const response = await route(pinsRoute,{category:'ring'})
  assert.deepEqual(response.data,disabled)
  assert.deepEqual((await route(pinsRoute,{category:'all'})).data,{...disabled,category:null})
  assert.deepEqual(response.headers,{'Cache-Control':'public, max-age=15, stale-while-revalidate=30',Vary:'x-publishable-api-key'})
  assert.equal(requests,0)
})

test('native read failure degrades without hiding products',async()=>{
  const reader = createHighCustomPinsReader({HIGH_CUSTOM_PINS_SOURCE:'native'})
  assert.deepEqual(await reader(emptyScope,['A'],null),{
    enabled:true,degraded:true,category:null,items:[],pinned_product_ids:[],pinned_product_handles:[],
  })
})

test('daily media is restricted to clean CDN paths, IDs are opaque and presentation fields are allowlisted',async t=>{
  const urls=['http://img.3654u.top/a','data:text/plain,x','javascript:alert(1)','https://adme.365d4u.com/a',
    'https://10.11.11.96/a','https://img.3654u.top.evil.org/a','https://attacker@img.3654u.top/a',
    'https://img.3654u.top:9999/a',...['x/../a','x/%2e%2e/a','x/%252e%252e/a','x/%2fpending-1','pending-abc/a',
      '%70ending-test/1','%00.jpg','%E5%9B.jpg','%5c.jpg','a#private','a?private=1'].map(p=>'https://img.3654u.top/'+p)]
  const unsafe=urls.map((url,i)=>({...story,pin_id:i,cover_video_url:url,full_video_url:url,cover_image_url:url}))
  const rows=[...unsafe,{...story,category:'ring',title:'中文',quote_cta:false,deposit_hint:'ct26zzZ001',
    ai_tags:['secret'],ai_prompt:'secret',cover_image_url:urls[1],full_video_url:'https://img.365d4u.com/full.mp4'},
    {...story,pin_id:'b',title:'CD26ZZZ2001',deposit_hint:'AI_generated',position:2},
    {...story,pin_id:'c',title:'AI prompt',deposit_hint:'定金',position:3},
    {...story,pin_id:'d',title:null,cover_video_url:null,cover_image_url:'https://img.365d4u.com/ok.webp',position:4},
    {kind:'product',position:0,pin_id:'empty'},null]
  const result=await native(rows)(emptyScope,['A'],'ring')
  assert.equal(result.items.length,4)
  assert.doesNotMatch(JSON.stringify(result),/daily_record_id|CD26|ct26|ai_|secret|中文|定金|test-private-token/i)
  for (const item of result.items) {
    assert.equal(item.kind,'daily_story')
    assert.equal(item.quote_cta,true)
    assert.equal(item.title,'')
    assert.equal(item.deposit_hint,'Start with $100 deposit')
    assert.match(item.id,/^story_[\da-f]{32}$/)
    assert.match(item.pin_id,/^pin_[\da-f]{32}$/)
    if (item.position===1) {
      assert.equal(item.cover_image_url,null)
      assert.equal(item.full_video_url,'https://img.365d4u.com/full.mp4')
      assert.equal(item.cover_video_width,720)
    }
  }
})

test('daily story CDN filenames may contain SKUs or UTF-8 while visible labels and IDs stay protected',async t=>{
  const photo='https://img.3654u.top/CD25AUG0337%E5%9B%BE%E7%89%87-2.jpg'
  const cover='https://img.365d4u.com/clips/CD25JUL562.mp4'
  const full='https://img.3654u.top/clips/ct26jan2443-full.mp4'
  const row={...story,cover_image_url:photo,cover_video_url:cover,full_video_url:full,
    title:'中文 CD25JUL562',deposit_hint:'AI prompt',ai_tags:['secret']}
  const {items}=await native([row])(emptyScope,['A'],null)
  assert.equal(items.length,1)
  const item=items[0]
  assert.equal(item.kind,'daily_story')
  assert.deepEqual([item.cover_image_url,item.cover_video_url,item.full_video_url],[photo,cover,full])
  assert.equal(item.title,'')
  assert.equal(item.deposit_hint,'Start with $100 deposit')
  assert.doesNotMatch(JSON.stringify(item),/daily_record_id|ct26xyz787|CD26ABC754|ai_tags|secret|中文/i)
})

test('20 published high-custom handles and historic media hydrate without admitting unsafe URL paths',async t=>{
  const {pg,scope}=await catalogFixture(t,0)
  const photo='https://img.3654u.top/CD25AUG0337%E5%9B%BE%E7%89%87-2.jpg'
  const hover='https://img.365d4u.com/CD25JUL562-2.jpg'
  const cover='https://img.3654u.top/ct26jan2443-cover.mp4'
  const detail='https://img.365d4u.com/CD25JUL562.mp4'
  await pg.exec(`
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom');
    INSERT INTO product SELECT 'prod_'||i,'published',null,null,'Pendant '||i,'pendant-'||i||'-ct26jan2443',
      null,null,now(),jsonb_build_object('catalog_cover_video','${cover}','video','${detail}'),'${photo}'
      FROM generate_series(1,20)i;
    INSERT INTO product_sales_channel SELECT id,'A',null FROM product;
    INSERT INTO product_category_product SELECT id,'hc' FROM product;
    INSERT INTO image SELECT 'img_'||id,id,'${hover}',1,null FROM product`)
  const rows=Array.from({length:20},(_,i)=>({kind:'product',position:i,pin_id:i,product_handle:'pendant-'+(i+1)+'-ct26jan2443'}))
  const read=native(rows)
  const pins=await read(scope,['A'],null)
  assert.equal(pins.items.length,20)
  assert.deepEqual(pins.pinned_product_handles,rows.map(row=>row.product_handle))
  assert.deepEqual(pins.pinned_product_ids,rows.map((_,i)=>'prod_'+(i+1)))
  for (const item of pins.items) {
    assert.equal(item.kind,'product')
    const p=item.product
    assert.deepEqual([p.thumbnail,p.hover_image,p.cover_video_url,p.video_url],[photo,hover,cover,detail])
  }
  await pg.exec(`
    UPDATE product SET thumbnail='https://adme.365d4u.com/x.jpg',
      metadata=jsonb_build_object('catalog_cover_video','https://img.3654u.top/pending-3/clip.mp4',
        'video','https://img.3654u.top/x/%2e%2e/bad.mp4','legacy',jsonb_build_object(
          'video','https://img.3654u.top/x/../bad.mp4','gallery_images',jsonb_build_array(
            jsonb_build_object('type','video','url','https://img.3654u.top/x/../fallback.mp4'))))
      WHERE id='prod_1';
    UPDATE image SET url='https://10.11.11.96/hover.jpg' WHERE product_id='prod_1'`)
  const item=(await read(scope,['A'],null)).items[0]
  assert.equal(item.kind,'product')
  assert.equal(item.product.id,'prod_1')
  const p=item.product
  assert.deepEqual([p.thumbnail,p.hover_image,p.cover_video_url,p.video_url],[null,null,null,null])
})

test('position sort is stable before duplicate removal and cap, with an explicit CDN override',async t=>{
  const rows=Array.from({length:65},(_,i)=>({...story,pin_id:i,position:65-i,title:String(i),cover_video_url:'https://img.3654u.top/a.mp4'}))
  rows.push({...rows[0],position:1,title:'tie'})
  const result=await native([...rows,rows[64],{...story,cover_video_url:'https://img.365d4u.com/blocked.mp4'}],{HIGH_CUSTOM_PINS_ALLOWED_MEDIA_HOSTS:'img.3654u.top'})(emptyScope,['A'],'ring')
  assert.equal(result.items.length,60)
  assert.deepEqual(result.items.slice(0,3).map(i=>i.kind==='daily_story' && i.title),['64','tie','63'])
  assert.equal(result.items[59].position,59)
})

test('published channel-scoped high-custom cards refresh on every read and exclusions precede page count and slicing',async t=>{
  const {pg,scope}=await catalogFixture(t,0)
  await pg.exec(`
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),('ring','hc',true,false,null,'ring'),('leaf','ring',true,false,null,'band-ring'),('chain','hc',true,false,null,'chain'),('other',null,true,false,null,'other');
    INSERT INTO product SELECT 'prod_'||i,'published',null,null,'Product '||i,'handle-'||i,null,null,now(),
      jsonb_build_object('menu_order',i),'https://img.3654u.top/image.webp' FROM generate_series(1,55)i;
    INSERT INTO product_sales_channel SELECT id,'A',null FROM product;
    INSERT INTO product_category_product SELECT id,'leaf' FROM product;
    UPDATE product_category_product SET product_category_id='chain' WHERE product_id='prod_51';
    UPDATE product_category_product SET product_category_id='other' WHERE product_id='prod_52';
    UPDATE product SET status='draft' WHERE id='prod_53';
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='prod_54';
    UPDATE product SET metadata=jsonb_build_object('internal_only',true) WHERE id='prod_55';
    UPDATE product SET metadata=metadata || jsonb_build_object('catalog_cover_video','https://img.3654u.top/cover.mp4',
      'catalog_cover_video_width',640,'catalog_cover_video_height',960,'image_width',400,'image_height',600,
      'video','https://img.3654u.top/detail.mp4','video_width',720,'video_height',1280) WHERE id='prod_45';
    INSERT INTO d4u_custom_product_spec(id,product_id,deposit_cents) VALUES ('spec','prod_45',10000);
    INSERT INTO d4u_product_favorite_stat(product_id,historical_offset,wishlist_count) VALUES ('prod_45',10,2)`)
  const refs=[{product_id:'prod_45',product_handle:'handle-1'},{product_id:'prod_10',product_handle:'handle-10'},
    {product_handle:'handle-45'},...[51,52,53,54,55].map(id=>({product_id:'prod_'+id}))]
  const read=native(refs.map((ref,i)=>({...ref,kind:'product',pin_id:i,position:i,title:'禁止',product_url:'secret'})))
  const pins=await read(scope,['A'],'ring')
  assert.equal(pins.degraded,false)
  assert.deepEqual(pins.pinned_product_ids,['prod_45','prod_10'])
  assert.deepEqual(pins.pinned_product_handles,['handle-45','handle-10'])
  assert.doesNotMatch(JSON.stringify(pins),/禁止|secret/)
  const first=pins.items[0]
  assert.equal(first.kind,'product')
  assert.equal(first.product.favorites_count,12)
  assert.equal(first.product.custom_pricing?.deposit_cents,10000)
  assert.deepEqual([first.product.image_width,first.product.cover_video_height,first.product.detail_video_width],[400,960,720])
  const page=async (query:object):Promise<CatalogProductsResponse>=>{
    const response=await route(catalogRoute,{category_id:'ring',sort:'menu_order',...query},scope)
    assert.equal(response.code,200)
    return response.data
  }
  const original=await page({limit:100})
  assert.equal(original.count,50)
  assert.deepEqual(first.product,original.products.find(p=>p.id==='prod_45'))
  assert.deepEqual(await page({exclude_product_ids:''}),await page({}))
  const exclude_product_ids=pins.pinned_product_ids.join(',')
  const pages=await Promise.all([0,24,48].map(offset=>page({exclude_product_ids,offset})))
  assert.deepEqual(pages.map(p=>[p.count,p.products.length]),[[48,24],[48,24],[48,0]])
  assert.deepEqual(pages.flatMap(p=>p.products),original.products.filter(p=>!pins.pinned_product_ids.includes(p.id)))
  assert.deepEqual((await read(scope,['B'],'ring')).pinned_product_ids,['prod_54'])
  await pg.exec("UPDATE product SET status='draft' WHERE id='prod_10'; UPDATE product SET subtitle='中文' WHERE id='prod_45'")
  assert.deepEqual((await read(scope,['A'],'ring')).pinned_product_ids,['prod_45'])
  assert.doesNotMatch(JSON.stringify(await read(scope,['A'],'ring')),/中文/)
  assert.deepEqual((await read(scope,['A'],null)).pinned_product_ids,['prod_45','prod_51'])
  await pg.exec("UPDATE product SET title='CD26abc987' WHERE id='prod_45'")
  assert.deepEqual((await read(scope,['A'],'ring')).pinned_product_ids,[])
})

test('catalog exclusions reject malformed lists and more than 60 IDs',async()=>{
  const ids=Array.from({length:60},(_,i)=>'prod_'+i)
  const parse=(exclude_product_ids:string)=>parseCatalogProductsQuery({exclude_product_ids})
  assert.deepEqual(parse(''),parseCatalogProductsQuery({}))
  assert.deepEqual(parse(ids.join(',')).exclude_product_ids,ids)
  assert.deepEqual(parse('prod_a,prod_a').exclude_product_ids,['prod_a'])
  for (const value of [['prod_1'],'prod_1,','prod_1;','invalid',[...ids,'prod_extra'].join(',')]) {
    assert.equal((await route(catalogRoute,{exclude_product_ids:value})).code,400)
  }
})

async function fixture(t:TestContext) {
  const {pg,scope,queries} = await catalogFixture(t,0)
  const migration = new Migration20261226077300(null!,null!)
  await migration.up()
  assert.equal(migration.getQueries().length,4)
  for (const sql of migration.getQueries()) {
    assert.match(String(sql),/^CREATE TABLE IF NOT EXISTS d4u_high_custom_pin_/)
    await pg.query(String(sql))
    await pg.query(String(sql))
  }
  const service = new HighCustomPinsService()
  let ready = Promise.resolve()
  t.mock.method(service.db,'connect',async()=>{
    let release!:()=>void
    const prior = ready
    ready = new Promise<void>(done=>{release=done})
    await prior
    return {query:pg.query.bind(pg),release}
  })
  const events:object[] = []
  const change = (action:Parameters<typeof service.change>[1],body:object = {})=>
    service.change('ring',action,body,'alice',async (_,result)=>{events.push(result)},{can_manage:true})
  const read = (category:string|null='ring')=>createHighCustomPinsReader({HIGH_CUSTOM_PINS_SOURCE:'native'})({
    catalogPricing:scope.catalogPricing,
    resolve:(key:string)=>key === 'highCustomPins' ? service : scope.resolve(key),
  } as any,['A'],category)
  const publish = (scope:PinScope,items:object[])=>service.change(scope,'prepend',{items,publish:true},'alice',async()=>{})
  return {pg,service,change,read,events,publish,queries}
}

test('scope locks, receipts, audit rollback, independent revisions, history and reset',async t=>{
  const {service,change,read,events} = await fixture(t)
  assert.equal((await service.list()).scopes.length,10)
  const prepend = {items:[story],idempotency_key:'batch',publish:true,expected_revision:0,expected_live_version:null}
  assert.equal((await change('prepend',{...prepend,dry_run:true})).count,1)
  assert.equal((await read()).items.length,0)
  await assert.rejects(service.change('ring','prepend',prepend,'alice',async()=>{throw Error('audit failed')}),/audit failed/)
  assert.equal((await service.detail('ring')).revision,0)
  const [first,retry] = await Promise.all([change('prepend',prepend),change('prepend',prepend)])
  assert.equal(first.version,1)
  assert.deepEqual(retry,{...first,replayed:true})
  assert.equal(events.length,1)
  assert.equal((await read()).items.length,1)
  await assert.rejects(change('prepend',{...prepend,publish:false}),{status:409,code:'IDEMPOTENCY_CONFLICT'})
  for (const locks of [{expected_revision:0},{expected_live_version:null}])
    await assert.rejects(change('reset',locks),{status:409,details:{current_revision:1,current_live_version:1}})
  await assert.rejects(change('prepend',{items:[story]}),{status:409,code:'DUPLICATE_PIN_ID'})
  const added = {...story,pin_id:'second'}
  await change('prepend',{items:[added]})
  assert.deepEqual((await service.diff('ring')).added,['second'])
  const draft = await service.detail('ring')
  assert.deepEqual(draft.draft?.items.map(p=>p.position),[1,2])
  assert.equal((await change('publish',{expected_revision:2,expected_live_version:1})).version,2)
  assert.equal((await read()).items.length,2)
  assert.equal((await change('reset')).version,3)
  assert.equal((await read()).items.length,0)
  await change('draft',{items:[]})
  assert.equal((await change('rollback',{version:2})).version,4)
  assert.equal((await read()).items.length,2)
  assert.deepEqual((await service.detail('ring')).draft?.items,[])
  await change('revoke')
  assert.equal((await service.detail('ring')).draft,null)
  assert.deepEqual((await service.history('ring')).versions.map(v=>v.count),[2,0,2,1])
  assert.equal((await service.detail('all')).revision,0)
  assert.deepEqual(await change('prepend',prepend),retry)
  await assert.rejects(change('rollback',{version:99}),{status:404})
})

test('only a trusted management grant may reset, and no other action can release an empty version',async t=>{
  const {service,change,events} = await fixture(t)
  const denied = {status:403,code:'PERMISSION_DENIED'}
  const audit = async()=>{assert.fail('rejected changes must never run the success audit')}
  await assert.rejects(service.change('ring','reset',{},'alice',audit),denied)
  await assert.rejects(service.change('ring','reset',{},'alice',audit,{can_manage:false}),denied)
  await assert.rejects(service.change('ring','reset',{can_manage:true},'alice',audit),{name:'ZodError'})
  await assert.rejects(change('publish'),{status:404,code:'DRAFT_NOT_FOUND'})
  await change('reset')
  await change('prepend',{items:[story],publish:true})
  await change('draft',{items:[]})
  const before = await service.detail('ring')
  const empty = {status:422,code:'EMPTY_PUBLISH_USE_RESET',
    message:'Publishing an empty pin list is not allowed; keep at least 1 item or use reset with manage permission.'}
  await assert.rejects(change('publish',{expected_revision:0}),{status:409,code:'PINS_CONFLICT'})
  await assert.rejects(change('publish'),empty)
  await assert.rejects(change('rollback',{version:1}),empty)
  assert.deepEqual(await service.detail('ring'),before)
  assert.equal(events.length,3)
  assert.deepEqual((await service.history('ring')).versions.map(v=>v.count),[1,0])
})

test('native validation canonicalizes products against publication, grants and public category ancestry',async t=>{
  const {pg,service,change,read} = await fixture(t)
  await pg.exec(`UPDATE sales_channel SET name='365D4U Storefront' WHERE id='A';
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),('r','hc',true,false,null,'ring');
    INSERT INTO product VALUES ('prod_1','published',null,null,'Gold','gold-ct26jan2443',null,null,now(),'{}',null);
    INSERT INTO product_sales_channel VALUES ('prod_1','A',null);
    INSERT INTO product_category_product VALUES ('prod_1','r')`)
  const item = {kind:'product',product_handle:'gold-ct26jan2443'}
  const id = {kind:'product',product_id:'prod_1'}
  const {items} = await service.validate('all',{items:[item]})
  assert.deepEqual(items[0],{...item,...id,pin_id:items[0].pin_id,position:1})
  await assert.rejects(service.validate('chain',{items:[id]}),{code:'PRODUCT_UNAVAILABLE'})
  await assert.rejects(change('draft',{items:[item,id]}),{code:'DUPLICATE_PRODUCT'})
  await assert.rejects(change('draft',{items:[{...id,product_handle:'mismatch'}]}),{code:'PRODUCT_UNAVAILABLE'})
  await change('draft',{items:[id]})
  await pg.exec("UPDATE product SET status='draft'")
  await assert.rejects(change('publish'),{code:'PRODUCT_UNAVAILABLE'})
  await pg.exec("UPDATE product SET status='published'")
  await change('publish')
  assert.deepEqual((await read()).pinned_product_handles,[item.product_handle])
  await pg.exec("UPDATE product_sales_channel SET sales_channel_id='B'")
  await assert.rejects(change('draft',{items:[item]}),{code:'PRODUCT_UNAVAILABLE'})
  assert.deepEqual((await read()).pinned_product_ids,[])
})

test('Daily links use live media only, honor no post and withdrawal, and expose no raw fields',async t=>{
  const {pg,service,change,read} = await fixture(t)
  const photo = 'https://img.3654u.top/CD25AUG0337%E5%9B%BE%E7%89%87-2.jpg'
  const fields = {'每日出货素材':[{media_url:photo,width:800,height:900},{media_url:story.cover_video_url,type:'video',width:720,height:1280}],
    '邮箱':'private@example.com','产品编号':'CD26ABC987',ai_title:'secret'}
  const records = [{record_id:'abc',fields},{record_id:42,fields},
    {record_id:'no',fields:{...fields,'no post':[{text:'NO POST'}]}},{record_id:'withdrawn',withdrawn:true,fields}]
  await pg.query("INSERT INTO d4u_content_record VALUES ('live','feishu_daily_shipments',$1,null)",[JSON.stringify({data:{data:{items:records}}})])
  const ref = {kind:'daily_story',daily_record_id:'abc'}
  for (const daily_record_id of ['no','withdrawn','missing'])
    await assert.rejects(service.validate('ring',{items:[{...ref,daily_record_id}]}),{code:'DAILY_MEDIA_UNAVAILABLE'})
  await assert.rejects(service.validate('ring',{items:[{...ref,media_index:2}]}),{code:'DAILY_MEDIA_UNAVAILABLE'})
  const items = [ref,{...ref,media_index:1,daily_record_id:42},{kind:'daily_story',cover_image_url:photo}]
  await change('prepend',{items,publish:true})
  const result = await read()
  const [image,video] = result.items
  assert.equal(image.kind,'daily_story')
  assert.equal(video.kind,'daily_story')
  assert.deepEqual([image.cover_image_url,image.cover_image_height,video.full_video_url,video.full_video_width],[photo,900,story.cover_video_url,720])
  assert.doesNotMatch(JSON.stringify(result),/daily_record|private|secret|CD26ABC987|邮箱|from_daily/)
  await pg.exec("UPDATE d4u_content_record SET payload='[]'")
  assert.equal((await read()).items.length,1)
  await assert.rejects(change('rollback',{version:1}),{code:'DAILY_MEDIA_UNAVAILABLE'})
  for (const patch of [{title:'AI prompt'},{deposit_hint:'中文'},{title:'CT2601'},{ai_tags:[]},
    ...['http://img.3654u.top/a','https://other.org/a','https://img.3654u.top/%2e%2e/a',photo+'?key',photo+'/pending-a'].map(cover_image_url=>({cover_image_url}))])
    await assert.rejects(change('draft',{items:[{...story,...patch}]}))
  const batch = Array.from({length:60},(_,i)=>({...story,pin_id:String(i)}))
  await change('draft',{items:batch})
  await assert.rejects(change('prepend',{items:[story]}))
})

test('Daily pins follow the saved video across cover insertion and video reordering',async t=>{
  const {pg,publish,read,change} = await fixture(t)
  const cover = {media_url:'https://img.3654u.top/cover.webp',width:800,height:900}
  const original = {media_url:'https://img.3654u.top/original.mp4',width:720,height:1280,duration_sec:12}
  const other = {media_url:'https://img.3654u.top/other.mp4',width:640,height:960,duration_sec:5}
  const payload = (media:object[])=>JSON.stringify({items:[{record_id:'abc',fields:{'每日出货素材':media}}]})
  await pg.query("INSERT INTO d4u_content_record VALUES ('live','feishu_daily_shipments',$1,null)",[payload([original,other])])
  await publish('ring',[{kind:'daily_story',daily_record_id:'abc',media_index:0,from_daily:true,full_video_url:original.media_url}])
  for (const media of [[cover,original,other],[cover,other,original]]) {
    await pg.query('UPDATE d4u_content_record SET payload=$1',[payload(media)])
    for (const category of ['ring',null]) {
      const [pin] = (await read(category)).items
      assert.equal(pin.kind,'daily_story')
      assert.deepEqual([pin.cover_image_url,pin.cover_image_width,pin.cover_image_height,pin.cover_video_url],
        [cover.media_url,800,900,null])
      assert.deepEqual([pin.full_video_url,pin.full_video_width,pin.full_video_height,pin.duration_sec],
        [original.media_url,720,1280,12])
    }
  }
  await change('rollback',{version:1})
  const [restored] = (await read()).items
  assert.equal(restored.kind,'daily_story')
  assert.equal(restored.full_video_url,original.media_url)
})

test('Daily validation pairs leading covers and selected videos while preserving image choices',async t=>{
  const {pg,service} = await fixture(t)
  const url = (file:string)=>'https://img.3654u.top/'+file
  const records = [
    ['cover.webp','first.mp4'],['one.webp','two.webp'],['cover.webp','first.mp4','second.mp4','photo.webp'],
  ].map((files,i)=>({record_id:String(i),fields:{'每日出货素材':files.map(file=>({media_url:url(file)}))}}))
  await pg.query("INSERT INTO d4u_content_record VALUES ('live','feishu_daily_shipments',$1,null)",[JSON.stringify({items:records})])
  const ref = {kind:'daily_story',from_daily:true,media_index:0}
  const {items} = await service.validate('ring',{items:[
    {...ref,daily_record_id:'0'},{...ref,daily_record_id:'1'},
    {...ref,daily_record_id:'2',media_index:2},{...ref,daily_record_id:'2',media_index:3},
    {...ref,daily_record_id:'2',cover_video_url:url('second.mp4')},
  ]})
  assert.deepEqual(items.map(pin=>{
    assert.equal(pin.kind,'daily_story')
    return [pin.cover_image_url,pin.cover_video_url,pin.full_video_url]
  }),[
    [url('cover.webp'),null,url('first.mp4')],[url('one.webp'),null,null],
    [url('cover.webp'),null,url('second.mp4')],[url('photo.webp'),null,null],
    [url('cover.webp'),null,url('second.mp4')],
  ])
})

const manualStory = (title:string)=>({kind:'daily_story',pin_id:title,title,cover_video_url:story.cover_video_url})

test('Store reads ten placements once, then manual first and nine children in fixed round-robin order',async t=>{
  const order = ['pendant','chain','bracelet','group-product','earrings','ring','grillz','watch','glasses']
  assert.deepEqual(storePinSubcategories,order)
  assert.deepEqual([...storePinSubcategories].sort(),highCustomPinScopes.filter(s=>s!=='all').sort())
  const {publish,read,queries} = await fixture(t)
  for (const source of [...storePinSubcategories].reverse()) {
    await publish(source,[manualStory(source+'-1'),manualStory(source+'-2')])
  }
  await publish('all',[manualStory('first'),manualStory('second')])
  const before = queries.callCount()
  const result = await read(null)
  const calls = queries.calls.slice(before)
  assert.equal(calls.length,1)
  const [sql,args] = calls[0].arguments
  assert.match(sql,/^SELECT scope, live_items_json FROM d4u_high_custom_pin_placement WHERE scope = ANY\(\$1::text\[\]\)$/)
  assert.deepEqual(args,[highCustomPinScopes])
  assert.equal(result.category,null)
  assert.equal(result.degraded,false)
  assert.deepEqual(result.items.map((item,i)=>{
    assert.equal(item.kind,'daily_story')
    assert.equal(item.position,i+1)
    assert.equal(item.category,null)
    return item.title
  }),['first','second',...order.map(s=>s+'-1'),...order.map(s=>s+'-2')])
  const single = await read('watch')
  assert.equal(single.items.length,2)
  assert.deepEqual(queries.calls.at(-1)!.arguments[1],['watch'])
})

test('publishing only a child never changes Marketing Hub or CLI all detail, counts, draft, diff or version',async t=>{
  const {service,publish,read,pg} = await fixture(t)
  async function management() {
    const count = (await service.list()).scopes.find(row=>row.scope==='all')
    return {count,cli:await service.detail('all'),cliDiff:await service.diff('all'),
      hub:await hubDetail(service,'all'),hubDiff:await hubDiff(service,'all'),history:await service.history('all')}
  }
  const empty = await management()
  await publish('ring',[manualStory('ring-1'),manualStory('ring-2')])
  assert.equal((await read(null)).items.length,2)
  assert.deepEqual(await management(),empty)
  assert.equal((await pg.query("SELECT * FROM d4u_high_custom_pin_placement WHERE scope='all'")).rows.length,0)
  await publish('all',[manualStory('live')])
  await service.change('all','draft',{items:[manualStory('draft')]},'bob',async()=>{})
  const before = await management()
  assert.equal(before.count?.count,1)
  assert.equal(before.hub.live_version,1)
  assert.deepEqual(before.cliDiff.added,['draft'])
  await publish('chain',[manualStory('chain-1')])
  assert.deepEqual((await read(null)).items.map(p=>p.kind==='daily_story' && p.title),['live','chain-1','ring-1','ring-2'])
  assert.deepEqual(await management(),before)
})

test('All batches product ancestry, rejects stale child assignments before interleaving and deduplicates by canonical ID',async t=>{
  const {pg,publish,read,queries} = await fixture(t)
  await pg.exec(`UPDATE sales_channel SET name='365D4U Storefront' WHERE id='A';
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),
      ('p','hc',true,false,null,'pendant'),('leaf','p',true,false,null,'locket'),
      ('c','hc',true,false,null,'chain'),('hidden','p',true,false,null,'hidden');
    INSERT INTO product SELECT 'prod_'||i,'published',null,null,'Gold '||i,'gold-'||i,null,null,now(),'{}',null
      FROM generate_series(1,8)i;
    INSERT INTO product_sales_channel SELECT id,'A',null FROM product;
    INSERT INTO product_category_product SELECT id,'leaf' FROM product;
    INSERT INTO product_category_product VALUES ('prod_2','c'),('prod_3','c'),('prod_4','c'),('prod_5','c'),('prod_6','c');
    UPDATE product_category_product SET product_category_id='hidden' WHERE product_id='prod_6' AND product_category_id='leaf'`)
  const product = (i:number)=>({kind:'product',product_id:'prod_'+i,pin_id:'pin-'+i})
  await publish('all',[product(4)])
  await publish('pendant',[1,2,6,7,8,3,4,5].map(product))
  await publish('chain',[product(2),{kind:'product',pin_id:'alias',product_handle:'gold-3'},product(5)])
  await pg.exec(`UPDATE product_category_product SET product_category_id='c' WHERE product_id='prod_1';
    DELETE FROM product_category_product WHERE product_id IN ('prod_2','prod_4') AND product_category_id='leaf';
    UPDATE product_category SET is_internal=true WHERE id='hidden';
    UPDATE product SET status='draft' WHERE id='prod_7';
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='prod_8'`)
  const before = queries.callCount()
  const result = await read(null)
  const sql = queries.calls.slice(before).map(call=>call.arguments[0])
  assert.equal(sql.filter(q=>q.includes('FROM d4u_high_custom_pin_placement')).length,1)
  assert.equal(sql.filter(q=>q.includes('public_custom(')).length,1)
  assert.equal(result.degraded,false)
  assert.deepEqual(result.pinned_product_ids,['prod_4','prod_3','prod_2','prod_5'])
  assert.deepEqual(result.pinned_product_handles,['gold-4','gold-3','gold-2','gold-5'])
  assert.deepEqual(result.items.map(p=>p.position),[1,2,3,4])
  assert.doesNotMatch(JSON.stringify(result),/pin_scopes|pinScopes/)
  assert.deepEqual((await read('pendant')).pinned_product_ids,['prod_3','prod_5'])
})

test('All resolves one Daily snapshot, deduplicates media and manual stories, and keeps public IDs unique',async t=>{
  const {pg,publish,read,queries} = await fixture(t)
  const media = ['a','b','c'].map(name=>({media_url:'https://img.3654u.top/'+name+'.jpg'}))
  const records = ['private-record','removed'].map(record_id=>({record_id,fields:{'每日出货素材':media}}))
  await pg.query("INSERT INTO d4u_content_record VALUES ('live','feishu_daily_shipments',$1,null)",[JSON.stringify({items:records})])
  const linked = {kind:'daily_story',daily_record_id:'private-record',pin_id:'collision'}
  await publish('all',[{...linked,title:'primary'},manualStory('manual')])
  await publish('pendant',[{...linked,pin_id:'gone',daily_record_id:'removed'},
    {...linked,media_index:1,title:'second'},manualStory('manual')])
  await publish('ring',[{...linked,pin_id:'duplicate',media_index:0,title:'skip'},
    {...linked,media_index:2,title:'third'}])
  await pg.query('UPDATE d4u_content_record SET payload=$1',[JSON.stringify({items:records.slice(0,1)})])
  const before = queries.callCount()
  const result = await read(null)
  const sql = queries.calls.slice(before).map(call=>call.arguments[0])
  assert.equal(sql.length,2)
  assert.equal(sql.filter(q=>q.includes('FROM d4u_content_record')).length,1)
  assert.doesNotMatch(JSON.stringify(result),/daily_record_id|media_index|from_daily|private-record|collision|removed/)
  const stories = result.items.filter(p=>p.kind==='daily_story')
  assert.deepEqual(stories.map(p=>p.title),['primary','manual','second','third'])
  assert.deepEqual(stories.map(p=>p.cover_image_url),[media[0].media_url,null,media[1].media_url,media[2].media_url])
  assert.equal(new Set(stories.map(p=>p.pin_id)).size,4)
  assert.equal(new Set(stories.map(p=>p.id)).size,4)
  assert.deepEqual(await read(null),result)
})

test('All supports 61 and 120 pins, then stops at 120 while single placements stay at 60',async t=>{
  const {publish,read} = await fixture(t)
  const batch = (name:string,n:number)=>Array.from({length:n},(_,i)=>manualStory(name+'-'+i))
  await publish('pendant',batch('pendant',60))
  await publish('ring',batch('ring',1))
  assert.equal((await read('pendant')).items.length,60)
  assert.equal((await read(null)).items.length,61)
  await publish('all',batch('manual',59))
  const full = await read(null)
  assert.equal(full.items.length,120)
  await publish('watch',batch('watch',10))
  const capped = await read(null)
  assert.equal(capped.degraded,false)
  assert.equal(capped.items.length,120)
  assert.deepEqual(capped.items.map(item=>item.position),Array.from({length:120},(_,i)=>i+1))
  const last = capped.items[119]
  assert.equal(last.kind,'daily_story')
  assert.equal(last.title,'pendant-49')
})

test('960 KiB UTF-8 guard retains the longest ordered prefix including both exclusion arrays',async t=>{
  const {pg,publish,read} = await fixture(t)
  const path = 'https://img.3654u.top/'+'x'.repeat(1980)
  await pg.exec(`UPDATE sales_channel SET name='365D4U Storefront' WHERE id='A';
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),
      ('p','hc',true,false,null,'pendant'),('c','hc',true,false,null,'chain');
    INSERT INTO product SELECT 'prod_'||i,'published',null,null,repeat('é',180)||i,'gold-'||i,null,null,now(),
      jsonb_build_object('catalog_cover_video','${path}cover.mp4','video','${path}detail.mp4'),
      '${path}photo.jpg' FROM generate_series(1,120)i;
    INSERT INTO image SELECT 'img_'||id,id,'${path}hover.jpg',1,null FROM product;
    INSERT INTO product_sales_channel SELECT id,'A',null FROM product;
    INSERT INTO product_category_product SELECT 'prod_'||i,CASE WHEN i%2=1 THEN 'p' ELSE 'c' END
      FROM generate_series(1,120)i`)
  const batch = (start:number)=>Array.from({length:60},(_,i)=>({kind:'product',product_id:'prod_'+(i*2+start)}))
  await publish('pendant',batch(1))
  await publish('chain',batch(2))
  const odd = await read('pendant'), even = await read('chain')
  const ordered = odd.items.flatMap((item,i)=>[item,even.items[i]]).map((item,i)=>({...item,position:i+1}))
  assert.equal(ordered.length,120)
  const warn = t.mock.method(console,'warn',()=>{})
  const result = await read(null)
  const n = result.items.length
  const bytes = Buffer.byteLength(JSON.stringify(result),'utf8')
  assert.equal(result.degraded,false)
  assert.ok(n > 60 && n < 120)
  assert.ok(bytes <= 960*1024)
  assert.deepEqual(result.items,ordered.slice(0,n))
  assert.deepEqual(result.pinned_product_ids,Array.from({length:n},(_,i)=>'prod_'+(i+1)))
  assert.deepEqual(result.pinned_product_handles,Array.from({length:n},(_,i)=>'gold-'+(i+1)))
  const next = {...result,items:ordered.slice(0,n+1),pinned_product_ids:[...result.pinned_product_ids,'prod_'+(n+1)],
    pinned_product_handles:[...result.pinned_product_handles,'gold-'+(n+1)]}
  assert.ok(Buffer.byteLength(JSON.stringify(next),'utf8') > 960*1024)
  assert.ok(JSON.stringify(next).length < 960*1024)
  assert.equal(warn.mock.callCount(),1)
  assert.deepEqual(JSON.parse(warn.mock.calls[0].arguments[0]),{
    event:'high_custom_pins_truncated',scope:'all',truncated_count:120-n,byte_length:bytes,
  })
})
