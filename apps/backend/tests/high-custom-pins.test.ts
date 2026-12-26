import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { test, type TestContext } from 'node:test'
import { GET as pinsRoute } from '../src/api/store/catalog/high-custom-pins/route'
import { GET as catalogRoute } from '../src/api/store/catalog/products/route'
import { createHighCustomPinsReader } from '../src/lib/high-custom-pins'
import { parseCatalogProductsQuery, type CatalogProductsResponse } from '../src/shared/contracts'
import { catalogFixture } from './storefront-catalog-fixture'

const story = {kind:'daily_story',pin_id:'CD26ABC754',position:1,daily_record_id:'ct26xyz787',
  cover_video_url:'https://img.3654u.top/clips/a.mp4',cover_video_width:720,cover_video_height:1280}
const emptyScope = {} as any

async function adme(t:TestContext, handler:RequestListener) {
  const server = createServer(handler)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections(); server.close()})
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return {
    HIGH_CUSTOM_PINS_ENABLED:'true', HIGH_CUSTOM_PIN_TOKEN:'test-private-token',
    HIGH_CUSTOM_PINS_ENDPOINT:'http://127.0.0.1:'+address.port+'/api/internal/high-custom-pins',
  }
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
  const env = await adme(t,(_,res)=>{requests++;res.end('[]')})
  const disabled = {enabled:false,degraded:false,category:'ring',items:[],pinned_product_ids:[],pinned_product_handles:[]}
  for (const flag of [undefined,'1','TRUE',' true','false']) {
    const read = createHighCustomPinsReader({...env,HIGH_CUSTOM_PINS_ENABLED:flag})
    assert.deepEqual(await read(emptyScope,['A'],'ring'),disabled)
  }
  assert.equal((await route(pinsRoute,{},emptyScope,[])).code,403)
  for (const category of ['','../ring','Ring','cd26abc123','ai-tag','a'.repeat(81),['ring']]) {
    assert.equal((await route(pinsRoute,{category})).code,400)
  }
  const response = await route(pinsRoute,{category:'ring'})
  assert.deepEqual(response.data,disabled)
  assert.deepEqual((await route(pinsRoute,{category:'all'})).data,{...disabled,category:null})
  assert.deepEqual(response.headers,{'Cache-Control':'public, max-age=15, stale-while-revalidate=30',Vary:'x-publishable-api-key'})
  assert.equal(requests,0)
})

test('single flight per category, bearer, 20s TTL and ETag revalidation',async t=>{
  let clock = 0
  const requests:any[] = []
  const env = await adme(t,(req,res)=>{
    requests.push([req.url,req.headersDistinct.authorization,req.headers['x-adme-pin-token'],req.headers['if-none-match']])
    if (req.headers['if-none-match']) { res.writeHead(304); res.end(); return }
    res.setHeader('ETag','W/"v1"')
    res.setHeader('Cache-Control','private, max-age=15')
    res.end(JSON.stringify({version:1,generated_at:new Date().toISOString(),category:'ring',skipped_non_cdn_count:2,
      items:[{...story,daily_record_id:514,title:'',cover_image_url:null,full_video_url:null}]}))
  })
  const read = createHighCustomPinsReader(env,()=>clock)
  const get = (category:string | null='ring')=>read(emptyScope,['A'],category)
  const results = await Promise.all(Array.from({length:20},()=>get()))
  assert.equal(results[0].items.length,1)
  for (const r of results) assert.deepEqual(r,results[0])
  clock = 19999
  await get()
  assert.equal(requests.length,1)
  await get(null)
  clock = 20000
  assert.deepEqual(await get(),results[0])
  await get()
  assert.deepEqual(requests,[
    ['/api/internal/high-custom-pins?category=ring&limit=60',['Bearer test-private-token'],undefined,undefined],
    ['/api/internal/high-custom-pins?limit=60',['Bearer test-private-token'],undefined,undefined],
    ['/api/internal/high-custom-pins?category=ring&limit=60',['Bearer test-private-token'],undefined,'W/"v1"'],
  ])
})

test('upstream errors never return adme error bodies or exclude any catalog product',async t=>{
  let status = 500
  const env = await adme(t,(_,res)=>{
    res.writeHead(status)
    res.end(JSON.stringify({items:[story],error:'private'}))
  })
  for (status of [400,401,403,404,405,500,503]) {
    const read = createHighCustomPinsReader(env)
    assert.deepEqual(await read(emptyScope,['A'],null),{
      enabled:true,degraded:true,category:null,items:[],pinned_product_ids:[],pinned_product_handles:[],
    })
  }
})

test('TTL is clamped and missing authentication fails closed without a request',async t=>{
  let calls = 0
  const env = await adme(t,(_,res)=>{calls++;res.end('[]')})
  const unconfigured = createHighCustomPinsReader({...env,HIGH_CUSTOM_PIN_TOKEN:''})
  assert.equal((await unconfigured(emptyScope,['A'],null)).degraded,true)
  assert.equal(calls,0)
  for (const [configured,ttl] of [[0,5000],[90000,60000]]) {
    let clock = 0
    const initial = calls
    const read = createHighCustomPinsReader({...env,HIGH_CUSTOM_PINS_CACHE_TTL_MS:String(configured)},()=>clock)
    await read(emptyScope,['A'],null)
    clock = ttl - 1
    await read(emptyScope,['A'],null)
    assert.equal(calls,initial+1)
    clock++
    await read(emptyScope,['A'],null)
    assert.equal(calls,initial+2)
  }
})

test('three failures open a 30s circuit across categories, then one successful probe resets it',async t=>{
  let calls=0, clock=0
  const env=await adme(t,(_,res)=>{
    res.statusCode = ++calls===4 ? 200 : 503
    res.end('[]')
  })
  const read=createHighCustomPinsReader(env,()=>clock)
  const get=(c:string|null=null)=>read(emptyScope,['A'],c)
  for(let i=0;i<3;i++) assert.equal((await get()).degraded,true)
  clock=29999
  assert.equal((await get('ring')).degraded,true)
  assert.equal(calls,3)
  clock++
  const [a,b]=await Promise.all([get(),get('chain')])
  assert.equal(a.degraded,false)
  assert.equal(b.degraded,true)
  assert.equal(calls,4)
  await get('chain')
  await get('ring')
  assert.equal(calls,6)
})

test('300ms ceiling applies after headers, even with a larger configured timeout',async t=>{
  const env=await adme(t,(_,res)=>{
    res.write('[')
    const timer=setTimeout(()=>res.end(']'),1000)
    res.once('close',()=>clearTimeout(timer))
  })
  const read=createHighCustomPinsReader({...env,HIGH_CUSTOM_PINS_TIMEOUT_MS:'6000'})
  const start=performance.now()
  const response=await read(emptyScope,['A'],null)
  const elapsed=performance.now()-start
  assert.equal(response.degraded,true)
  assert.deepEqual(response.items,[])
  // Allow scheduler jitter on the local test host.
  assert.ok(elapsed>=260 && elapsed<500,String(elapsed))
})

test('refuses redirects, oversized chunked bodies, invalid envelopes and unbacked 304',async t=>{
  let calls=0
  const env=await adme(t,(_,res)=>{
    switch(++calls) {
      case 1: res.writeHead(302,{location:'/leak'});break
      case 2: res.write('['+' '.repeat(512*1024));res.write(']');break
      case 3: res.write('{}');break
      case 4: res.writeHead(304);break
    }
    res.end()
  })
  for(let i=1;i<=4;i++) {
    const read=createHighCustomPinsReader(env)
    assert.equal((await read(emptyScope,['A'],null)).degraded,true)
    assert.equal(calls,i)
  }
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
    {...story,pin_id:'e',categories:['chain'],position:5},
    {kind:'product',position:0,pin_id:'empty'},null]
  const env=await adme(t,(_,res)=>res.end(JSON.stringify(rows)))
  const result=await createHighCustomPinsReader(env)(emptyScope,['A'],'ring')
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
  const env=await adme(t,(_,res)=>res.end(JSON.stringify([row])))
  const {items}=await createHighCustomPinsReader(env)(emptyScope,['A'],null)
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
  const env=await adme(t,(_,res)=>res.end(JSON.stringify({items:rows})))
  const read=createHighCustomPinsReader(env)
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
  const rows=Array.from({length:65},(_,i)=>({...story,pin_id:i,position:65-i,title:String(i),cover_video_url:'https://cdn.example.org/a'}))
  rows.push({...rows[0],position:1,title:'tie'})
  const env=await adme(t,(_,res)=>res.end(JSON.stringify([...rows,rows[64],story])))
  const result=await createHighCustomPinsReader({...env,HIGH_CUSTOM_PINS_ALLOWED_MEDIA_HOSTS:'cdn.example.org'})(emptyScope,['A'],null)
  assert.equal(result.items.length,60)
  assert.deepEqual(result.items.slice(0,3).map(i=>i.kind==='daily_story' && i.title),['64','tie','63'])
  assert.equal(result.items[59].position,59)
})

test('published channel-scoped high-custom cards refresh on cache hits and exclusions precede page count and slicing',async t=>{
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
  const refs=[{product_id:'prod_45',product_handle:'handle-1'},{product_id:'prod_missing',product_handle:'handle-10'},
    {product_handle:'handle-45'},...[51,52,53,54,55].map(id=>({product_id:'prod_'+id}))]
  let requests=0
  const env=await adme(t,(_,res)=>{
    requests++
    res.end(JSON.stringify(refs.map((ref,i)=>({...ref,kind:'product',pin_id:i,position:i,title:'禁止',product_url:'secret'}))))
  })
  const read=createHighCustomPinsReader(env)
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
  assert.equal(requests,1)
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
