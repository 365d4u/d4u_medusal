import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { CATALOG_CLI_CHANNEL, metaProductContentId } from '../src/shared/contracts'
import type { FeedProduct, FeedVariant } from '../src/lib/catalog-feed'
import { project } from '../src/lib/catalog-feeds/project'
import { Catalog } from '../src/lib/catalog-feeds/generate'
import { FeedCache } from '../src/lib/catalog-feeds/cache'
import { capturedPurchases } from '../src/lib/tracking/native'
import { GET } from '../src/api/store/feeds/[platform]/route'
import { GET as anonymous } from '../src/api/feeds/[platform]/route'
import { GET as status } from '../src/api/admin/tracking/feeds/status/route'
import { GET as audit } from '../src/api/admin/tracking/feeds/audit/route'
import { GET as sample } from '../src/api/admin/tracking/feeds/sample/route'
import { POST as refresh } from '../src/api/admin/tracking/feeds/refresh/route'
import { catalogFixture } from './storefront-catalog-fixture'

const image = 'https://img.365d4u.com/'
const product:FeedProduct = {
  id:'prod_alpha',handle:'chain',title:'<strong>Gold &amp; "Rose"</strong>',description:"<p>14K O'Brien &amp; Co.\u0000</p><script>unsafe</script>",
  status:'published',channel_ids:['A'],categories:[{handle:'chains',name:'Chains'}],category_handles:['chains'],
  thumbnail:image+'video.mp4',images:Array.from({length:14},(_,i)=>image+i+'.webp'),
}
const variant:FeedVariant = {
  id:'variant_one',sku:'SKU-01',title:'Gold',manage_inventory:true,options:[],
  calculated_price:{currency_code:'usd',original_amount:'450',calculated_amount:'299.99'},
}
const quote = {...product,product_spec:{pricing_mode:'custom_quote',currency_code:'usd',estimated_total_min_cents:120099,deposit_cents:100}}
function fixture(custom=false,now=1) {
  const catalog = new Catalog(custom)
  catalog.add(project(product,[variant,{...variant,id:'variant_two',title:'Rose',inventory_quantity:2}],1))
  catalog.add(project({...quote,id:'prod_beta'},[],1))
  return catalog.finish(now)
}

test('valid deterministic RSS with exact variant/group and purchase IDs, escaping, labels and no item shipping',()=>{
  const {xml,stats,sample} = fixture()
  assert.equal(XMLValidator.validate(xml),true)
  assert.equal(fixture(false,2).stats.etag,stats.etag)
  assert.equal(stats.etag,'"'+createHash('sha256').update(xml).digest('hex').slice(0,16)+'"')
  assert.match(xml,/xmlns:g="http:\/\/base.google.com\/ns\/1.0"/)
  assert.match(xml,/Gold &amp; &quot;Rose&quot;/)
  assert.match(xml,/O&apos;Brien &amp; Co\./)
  assert.doesNotMatch(xml,/unsafe|SKU-01|\x00|\.mp4|metadata|deposit|<g:shipping\b/i)
  const items = new XMLParser().parse(xml).rss.channel.item
  const ids = items.map(i=>i['g:id'])
  assert.deepEqual(ids,['variant_one','variant_two'])
  const [receipt] = capturedPurchases({id:'order_1',currency_code:'usd',
    items:ids.map(id=>({id:'line',variant_id:id,variant_sku:'SKU-01',quantity:1,unit_price:299.99})),
    payment_collections:[{payments:[{id:'pay_1',currency_code:'usd',captured_at:new Date(),captures:[{amount:599.98}],refunds:[]}]}]},'standard')
  assert.deepEqual(ids,receipt.content_ids)
  assert.equal(metaProductContentId(variant.id,variant.sku),ids[0])
  assert.deepEqual(items.map(i=>i['g:availability']),['out_of_stock','in_stock'])
  assert.equal(items[0]['g:item_group_id'],product.id)
  assert.equal(items[0]['g:additional_image_link'].length,10)
  assert.equal(items[0]['g:image_link'],image+'0.webp')
  assert.equal(items[0]['g:shipping'],undefined)
  assert.equal(items[0]['g:price'],'450.00 USD')
  assert.equal(items[0]['g:sale_price'],'299.99 USD')
  assert.deepEqual([0,1,2,3,4].map(i=>items[0]['g:custom_label_'+i]),['ready_to_ship','chains','under_300','on_sale','standard'])
  assert.equal(sample[0].google_product_category,'Apparel & Accessories > Jewelry > Necklaces')
  assert.equal(stats.item_count,2)
  assert.equal(stats.product_count,1)
  assert.deepEqual(stats.exclusion_breakdown,{custom_quote_excluded:1})
})

test('unsafe products, non-images, mixed deposit variants, expired promotions and invalid USD fail closed',()=>{
  const reason = (p:Partial<FeedProduct>,v:Partial<FeedVariant>={})=>project({...product,...p},[{...variant,...v}],10000).exclusion?.reason
  for (const patch of [{status:'draft'},{deleted_at:'yesterday'},{channel_ids:[]}]) assert.equal(reason(patch),'not_published')
  for (const patch of [{handle:'d4u-custom-jewelry-generic'},{metadata:{internal_only:true}},{metadata:{legacy:{is_generic_fallback:true}}}])
    assert.equal(reason(patch),'placeholder_custom_product')
  assert.equal(reason({},{sku:'CUSTOM-JEWELRY-GENERIC'}),'placeholder_custom_product')
  for (const patch of [{handle:''},{handle:'../bad'},{handle:'x?token=bad'}]) assert.equal(reason(patch),'missing_handle')
  for (const patch of [{metadata:{is_semi:true}},{metadata:{legacy:{is_semi_custom:1}}},{category_handles:['semi-custom']},{category_handles:['fullsemi']}])
    assert.equal(reason(patch),'legacy_semi_custom')
  for (const patch of [{title:'First Deposit'},{sku:'deposit-1'},{metadata:{legacy:{is_semi:true}}},{metadata:{is_deposit:true}},
    {options:[{value:'Deposit'}]}]) assert.equal(reason({},patch),'legacy_semi_custom')
  assert.equal(reason({category_handles:['full-custom']}),'custom_missing_estimate')
  const mixed = project(product,[variant,{...variant,id:'variant_dirty',title:'Deposit'}],1)
  assert.deepEqual(mixed.items.map(i=>i.id),[variant.id])
  for (const url of ['http://img.365d4u.com/a.jpg','data:image/png','file:///x.jpg',...['.m3u8','.MOV','.webm','.mp4','.jpg?token=x','.svg'].map(ext=>image+'a'+ext)])
    assert.equal(reason({thumbnail:null,images:[url]}),'missing_valid_image')
  for (const calculated_price of [undefined,{calculated_amount:0},{calculated_amount:-1},{calculated_amount:1.001},{currency_code:'eur',calculated_amount:5}])
    assert.equal(reason({},{calculated_price}),'missing_usd_price')
  assert.equal(reason({metadata:{legacy:{seckill:{price:299.99,enabled:true,end_ts:1}}}}),'missing_usd_price')
})

test('quotes are product-scoped and never use a deposit, standard stock and price boundaries are exact',()=>{
  const custom = fixture(true).sample[0]
  assert.equal(custom.id,metaProductContentId('prod_beta'))
  assert.equal(custom.item_group_id,custom.id)
  assert.equal(custom.price,'1200.99 USD')
  assert.equal(custom.custom_label_0,'custom_jewelry')
  assert.equal(custom.custom_label_2,'over_1000')
  assert.equal(custom.custom_label_4,'custom')
  assert.equal(custom.sale_price,undefined)
  for (const estimated_total_min_cents of [0,null,-1,undefined]) {
    const p = {...quote,product_spec:{...quote.product_spec,estimated_total_min_cents}}
    assert.equal(project(p,[variant],1).exclusion?.reason,'custom_missing_estimate')
  }
  for (const stock of [{manage_inventory:false},{allow_backorder:true},{inventory_quantity:1}]) {
    const [item] = project({...product,title:'💍'.repeat(160),description:'💎'.repeat(5001)},[
      {...variant,...stock,calculated_price:{calculated_amount:300}}],1).items
    assert.equal(item.availability,'in_stock')
    assert.equal(item.custom_label_2,'300_to_1000')
    assert.equal('shipping' in item,false)
    assert.equal([...item.title].length,150)
    assert.equal([...item.description].length,5000)
  }
  for (const [slug,leaf] of [['rings','Rings'],['pendants','Necklaces'],['earrings','Earrings'],['watches','Watches'],['bracelets','Bracelets']])
    assert.equal(project({...product,categories:[{name:slug,handle:slug}]},[variant],1).items[0].google_product_category,'Apparel & Accessories > Jewelry > '+leaf)
})

test('concurrent cache misses, redis TTL, fallback, failed scans and refresh share work without mixing quote policies',async ()=>{
  const records = new Map<string,Buffer>()
  let scans=0
  const build = async ()=>{
    scans++
    await new Promise(resolve=>setImmediate(resolve))
    return {standard:fixture(),extended:fixture(true)}
  }
  const redis:any = {
    getBuffer:(key:string)=>records.get(key),
    multi:()=>({set(key,value,ex,seconds){assert.equal(ex,'EX');assert.equal(seconds,900);records.set(key,value)},exec:async ()=>[[null,'OK']]}),
    del(...keys:string[]){for (const k of keys) records.delete(k)},
  }
  const cache = new FeedCache(build,()=>redis)
  const batch = await Promise.all(Array.from({length:25},(_,i)=>cache.get(null!,i%2?'google':'meta',true)))
  assert.equal(scans,1)
  assert.equal(records.size,5)
  assert.deepEqual(batch.slice(0,2).map(i=>i.snapshot.stats.item_count),[3,2])
  const hit = await cache.get(null!,'pinterest',true)
  assert.equal(hit.cached,true)
  assert.equal(hit.ttl,900)
  assert.equal(hit.snapshot.stats.item_count,3)
  await Promise.all([cache.refresh(null!),cache.refresh(null!),cache.get(null!,'google')])
  assert.equal(scans,2)
  let failed = true
  const fallback = new FeedCache(async ()=>{if (failed) throw Error('unavailable');return build()},()=>{throw Error('offline')})
  await assert.rejects(fallback.get(null!,'meta'))
  failed=false
  assert.equal((await fallback.get(null!,'meta')).ttl,60)
  assert.equal((await fallback.get(null!,'meta')).cached,true)
  assert.equal(scans,3)
})

test('database projection, public conditional GET, IAM audit and restricted refresh with tag invalidation',async t=>{
  const previous = process.env
  process.env = {...previous,ANALYTICS_STOREFRONT_ORIGIN:'https://shop.example.test',REDIS_URL:'',
    STOREFRONT_REVALIDATE_URL:'https://shop.example.test/internal',STOREFRONT_REVALIDATE_INTERNAL_SECRET:'test'}
  t.after(()=>{process.env=previous})
  const {pg,scope:pricing,amounts,reads} = await catalogFixture(t,12)
  await pg.exec(`CREATE TABLE d4u_high_custom_pin_placement(live_items_json jsonb);
    INSERT INTO d4u_high_custom_pin_placement VALUES('[{"kind":"product","product_id":"p2"}]');
    UPDATE product SET thumbnail='https://img.365d4u.com/ring.jpg',metadata='{"private":"admin@example.test"}';
    INSERT INTO product_category VALUES('root',null,true,false,null,'jewelry','Jewelry',0),
      ('child','root',true,false,null,'rings','Rings',1);
    INSERT INTO product_category_product VALUES('p1','child');
    INSERT INTO image VALUES('i','p1','https://img.3654u.top/side.png',0,null);
    UPDATE product_variant SET allow_backorder=true WHERE id='vp1';
    INSERT INTO d4u_custom_product_spec (id,product_id,deposit_cents,estimated_total_min_cents,updated_by)
      VALUES ('s1','p2',700,57500,'private-staff'),('s2','p3',700,NULL,'private-staff');
    UPDATE product SET status='draft' WHERE id='p4';
    UPDATE product SET deleted_at=now() WHERE id='p5';
    UPDATE product SET handle='d4u-custom-jewelry-generic' WHERE id='p6';
    UPDATE product SET thumbnail='https://img.365d4u.com/clip.mov' WHERE id='p7';
    UPDATE product SET handle='' WHERE id='p8';
    UPDATE product_variant SET title='First Deposit' WHERE id='vp9';
    UPDATE product SET metadata='{"legacy":{"is_semi":true}}' WHERE id='p10';
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p11'`)
  amounts.set('set-vp1',[300,500])
  amounts.set('set-vp12',[0,400])
  const logs:any[] = []
  await pg.query("UPDATE sales_channel SET name=$1 WHERE id='A'",[CATALOG_CLI_CHANNEL])
  const scope = {catalogPricing:pricing.catalogPricing,resolve(name:string) {
    if (name==='tracking') return {db:{query:async (sql,args)=>{
      assert.match(sql,/INSERT INTO public.d4u_staff_audit_log/)
      logs.push(JSON.parse(args[0]))
    }}}
    return pricing.resolve(name)
  }}
  const invalidate = t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    assert.deepEqual(JSON.parse(opts.body),{tags:['catalog-feeds'],paths:[]})
    return new Response(null,{status:204})
  })
  async function call(route:any,name:string,query:object={},pages=['tracking'],tag='') {
    const publicRoute = route===GET
    const req:any = {scope,params:{platform:name},query,method:route===refresh?'POST':'GET',
      originalUrl:publicRoute ? '/store/feeds/'+name : '/admin/tracking/feeds/'+name,
      get:k=>k==='if-none-match'?tag:undefined,
      ...(!publicRoute && {auth_context:{actor_type:'user',actor_id:'user_a'},staff_grant:{enabled:true,pages}})}
    const res:any = {code:200,headers:{},status(n){this.code=n;return this},setHeader(k,v){this.headers[k]=v},
      json(body){this.body=body},send(body){this.body=body},end(){}}
    await route(req,res)
    return res
  }
  assert.equal(anonymous,GET)
  assert.equal((await call(audit,'audit',{},['products'])).code,403)
  assert.equal((await call(refresh,'refresh')).code,403)
  assert.equal((await call(sample,'sample',{limit:'101'})).code,400)
  assert.equal((await call(GET,'other')).code,404)
  assert.equal((await call(GET,'meta',{include_custom:'true'})).code,400)
  const google = await call(GET,'google.xml',{include_custom:'1'})
  assert.equal(google.code,200)
  assert.equal(google.headers['X-Robots-Tag'],'noindex')
  assert.equal(google.headers['Cache-Control'],'public, max-age=300, stale-while-revalidate=900')
  assert.equal(google.headers['Content-Type'],'application/xml; charset=utf-8')
  assert.match(google.body,/<g:id>vp1<\/g:id>/)
  assert.match(google.body,/https:\/\/shop.example.test\/product\/p1/)
  assert.match(google.body,/Jewelry &gt; Rings/)
  assert.doesNotMatch(google.body,/private|admin@|metadata|575\.00|7\.00 USD|p11|<g:shipping\b/i)
  const conditional = await call(GET,'google',{},[],'"old", W/'+google.headers.ETag)
  assert.equal(conditional.code,304)
  assert.equal(conditional.body,undefined)
  for (const platform of ['meta','pinterest']) {
    const standardXml = (await call(GET,platform)).body
    assert.equal(standardXml,google.body)
    assert.doesNotMatch(standardXml,/<g:shipping\b/i)
    const xml = (await call(GET,platform+'.xml',{include_custom:'1'})).body
    assert.match(xml,/<g:id>p2<\/g:id>/)
    assert.match(xml,/575\.00 USD/)
    assert.doesNotMatch(xml,/private|admin@|metadata|>7\.00 USD|<g:id>p3|<g:shipping\b/i)
  }
  assert.ok(!reads.prices.includes('set-vp2'))
  const summary = (await call(status,'status')).body.platforms
  assert.equal(summary.length,3)
  assert.equal(summary[0].feed_url,'https://shop.example.test/feeds/google.xml')
  assert.equal(summary[0].item_count,1)
  const report = (await call(audit,'audit',{platform:'meta',include_custom:'1',limit:'2'})).body
  assert.equal(report.excluded.length,2)
  assert.equal(report.excluded_count,9)
  assert.deepEqual(report.exclusion_breakdown,{not_published:2,missing_valid_image:1,missing_handle:1,
    legacy_semi_custom:2,missing_usd_price:1,custom_missing_estimate:1,placeholder_custom_product:1})
  assert.deepEqual(report.health,{image_rate:1,multi_image_rate:0.5,sale_count:1,category_coverage:0.5})
  const preview = (await call(sample,'sample',{platform:'pinterest',include_custom:'1',limit:'1'})).body
  assert.equal(preview.items.length,1)
  assert.equal(preview.items[0].custom_label_4,'featured')
  assert.equal(preview.items[0].id,'p2')
  assert.equal(logs.length,0)
  amounts.set('set-vp1',[299,500])
  const response = await call(refresh,'refresh',{},['tracking-manage'])
  assert.equal(response.body.revalidation.status,'succeeded')
  assert.equal(invalidate.mock.callCount(),1)
  assert.equal(logs.length,1)
  assert.equal(logs[0].actor_id,'user_a')
  assert.equal(logs[0].action,'POST /admin/tracking/feeds/refresh')
  assert.notEqual((await call(GET,'google')).headers.ETag,google.headers.ETag)
})

test('Defect 1 & 2 regression: ready-to-ship standard classification, consistent custom_label_4, clean titles, humanized slugs and split size/color',()=>{
  // 1. Ready-to-ship single-variant standard item (even with legacy product_classification metadata)
  // enters default feeds with variant.id, custom_label_0=ready_to_ship, custom_label_4=standard.
  const rtsSingle: FeedProduct = {
    id:'prod_01M361T0FWSHVKHXCA7YJHW7QQ',
    handle:'9mm-cluster-flower-earring-stud',
    title:'9mm Silver Cluster Flower earring/stud',
    status:'published',
    channel_ids:['A'],
    metadata:{is_ready_to_ship:true,product_classification:'physical_custom_jewelry'},
    categories:[{handle:'ready-to-ship',name:'Ready To Ship'},{handle:'ready-to-ship-112',name:'Earrings'}],
    category_handles:['ready-to-ship','ready-to-ship-112'],
    thumbnail:image+'earring.jpg',
    images:[image+'earring.jpg'],
  }
  const rtsVariant: FeedVariant = {
    id:'variant_01M361T0_EARRING',
    title:'Default Title',
    manage_inventory:false,
    options:[
      {option:{title:'Material'},value:'brasscz'},
      {option:{title:'Color'},value:'white-gold-color'},
    ],
    calculated_price:{currency_code:'usd',calculated_amount:'180'},
  }
  const rtsRow = project(rtsSingle,[rtsVariant],1)
  assert.equal(rtsRow.custom,false)
  assert.equal(rtsRow.items.length,1)
  assert.equal(rtsRow.items[0].id,'variant_01M361T0_EARRING')
  assert.equal(rtsRow.items[0].item_group_id,'prod_01M361T0FWSHVKHXCA7YJHW7QQ')
  assert.equal(rtsRow.items[0].custom_label_0,'ready_to_ship')
  assert.equal(rtsRow.items[0].custom_label_4,'standard')
  assert.equal(rtsRow.items[0].material,'Brass CZ')
  assert.equal(rtsRow.items[0].color,'White Gold')

  // 2. Priced standard item under Custom > Pendant (pricing_mode=standard) also stays standard;
  // genuine custom_quote product emits custom_label_0=custom_jewelry and custom_label_4=custom (never standard).
  const pricedCustomPendant: FeedProduct = {
    id:'prod_custom_pendant_buyable',
    handle:'custom-pendant-buyable',
    title:'3D Crucifix Jesus Pendant',
    status:'published',
    channel_ids:['A'],
    product_spec:{pricing_mode:'standard',currency_code:'usd',estimated_total_min_cents:null},
    categories:[{handle:'high-custom',name:'Custom'},{handle:'pendant',name:'Pendant'}],
    category_handles:['high-custom','pendant'],
    thumbnail:image+'pendant.jpg',
    images:[image+'pendant.jpg'],
  }
  const buyableRow = project(pricedCustomPendant,[{...rtsVariant,id:'variant_pendant_buyable',calculated_price:{currency_code:'usd',calculated_amount:'350'}}],1)
  assert.equal(buyableRow.custom,false)
  assert.equal(buyableRow.items[0].id,'variant_pendant_buyable')
  assert.equal(buyableRow.items[0].custom_label_0,'ready_to_ship')
  assert.equal(buyableRow.items[0].custom_label_4,'standard')

  const trueQuote: FeedProduct = {
    ...pricedCustomPendant,
    id:'prod_01M3621V021JT0B8FGGBYT1CF3',
    product_spec:{pricing_mode:'custom_quote',currency_code:'usd',estimated_total_min_cents:35000},
  }
  const quoteRow = project(trueQuote,[],1)
  assert.equal(quoteRow.custom,true)
  assert.equal(quoteRow.quoteExclusion?.reason,'custom_quote_excluded')
  assert.equal(quoteRow.items[0].id,'prod_01M3621V021JT0B8FGGBYT1CF3')
  assert.equal(quoteRow.items[0].custom_label_0,'custom_jewelry')
  assert.equal(quoteRow.items[0].custom_label_4,'custom')

  // 3. Multi-variant noise stripping (full-payment, Any, Default), material/color slug humanization,
  // and compound size+color splitting so <g:color> never contains mm/inches.
  const crossProduct: FeedProduct = {
    id:'prod_cross_multi',
    handle:'2-inch-fully-iced-cross-pendant',
    title:'2-inch Fully Iced 360° Cross Pendant',
    status:'published',
    channel_ids:['A'],
    metadata:{is_ready_to_ship:true},
    categories:[{handle:'ready-to-ship',name:'Ready To Ship'},{handle:'pendant',name:'Pendant'}],
    category_handles:['ready-to-ship','pendant'],
    thumbnail:image+'cross.jpg',
    images:[image+'cross.jpg'],
  }
  const crossVariants: FeedVariant[] = [
    {
      id:'var_cross_1',
      title:'full-payment / brassmoissanites / 14k-gold-color',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'brassmoissanites'},
        {option:{title:'Color'},value:'14k-gold-color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'280'},
    },
    {
      id:'var_cross_2',
      title:'full-payment / s925-silver-moissanites / white-rose-two-tone',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'s925-silver-moissanites'},
        {option:{title:'Color'},value:'white-rose-two-tone'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'360'},
    },
    {
      id:'var_cross_3',
      title:'full-payment / silver-material / white-gold-two-tone',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'silver-material'},
        {option:{title:'Color'},value:'white-gold-two-tone'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'340'},
    },
    {
      id:'var_cross_4',
      title:'full-payment / brasscz / rose-gold-color',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'brasscz'},
        {option:{title:'Color'},value:'rose-gold-color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'210'},
    },
    {
      id:'var_cross_5',
      title:'full-payment / brassmoissanitescz / 14k-gold-color',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'brassmoissanitescz'},
        {option:{title:'Color'},value:'14k-gold-color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'250'},
    },
    {
      id:'var_cross_6',
      title:'full-payment / s925-silvermoissanitescz / white-gold-color',
      manage_inventory:false,
      options:[
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Material'},value:'s925-silvermoissanitescz'},
        {option:{title:'Color'},value:'white-gold-color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'370'},
    },
  ]
  const crossItems = project(crossProduct,crossVariants,1).items
  const byId = new Map(crossItems.map(i=>[i.id,i]))
  assert.equal(byId.get('var_cross_1')?.title,'2-inch Fully Iced 360° Cross Pendant – Brass Moissanite / 14K Gold')
  assert.equal(byId.get('var_cross_1')?.material,'Brass Moissanite')
  assert.equal(byId.get('var_cross_1')?.color,'14K Gold')
  assert.equal(byId.get('var_cross_2')?.title,'2-inch Fully Iced 360° Cross Pendant – S925 Silver Moissanite / White & Rose Two-Tone')
  assert.equal(byId.get('var_cross_2')?.material,'S925 Silver Moissanite')
  assert.equal(byId.get('var_cross_2')?.color,'White & Rose Two-Tone')
  assert.equal(byId.get('var_cross_3')?.material,'925 Sterling Silver')
  assert.equal(byId.get('var_cross_3')?.color,'White & Gold Two-Tone')
  assert.equal(byId.get('var_cross_4')?.material,'Brass CZ')
  assert.equal(byId.get('var_cross_4')?.color,'Rose Gold')
  assert.equal(byId.get('var_cross_5')?.material,'Brass moissanites & CZ')
  assert.equal(byId.get('var_cross_5')?.title,'2-inch Fully Iced 360° Cross Pendant – Brass moissanites & CZ / 14K Gold')
  assert.equal(byId.get('var_cross_6')?.material,'S925 Silver moissanites & CZ')
  assert.equal(byId.get('var_cross_6')?.title,'2-inch Fully Iced 360° Cross Pendant – S925 Silver moissanites & CZ / White Gold')

  // 4. Compound size + color values split cleanly into <g:size> and pure <g:color>
  const chainProduct: FeedProduct = {
    ...crossProduct,
    id:'prod_chain_compound',
    handle:'3mm-silver-tennis-chain',
    title:'3mm Silver Tennis Chain',
  }
  const chainVariants: FeedVariant[] = [
    {
      id:'var_chain_1',
      title:'silver-material / full-payment / Any / 12 mm x 20 inches - 14K Gold Color',
      manage_inventory:false,
      options:[
        {option:{title:'Material'},value:'silver-material'},
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Size'},value:'Any'},
        {option:{title:'Color'},value:'12 mm x 20 inches - 14K Gold Color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'420'},
    },
    {
      id:'var_chain_2',
      title:'silver-material / full-payment / Any / 7 inches - White Gold Color',
      manage_inventory:false,
      options:[
        {option:{title:'Material'},value:'silver-material'},
        {option:{title:'Payment Type'},value:'full-payment'},
        {option:{title:'Size'},value:'Any'},
        {option:{title:'Color'},value:'7 inches - White Gold Color'},
      ],
      calculated_price:{currency_code:'usd',calculated_amount:'310'},
    },
  ]
  const chainItems = project(chainProduct,chainVariants,1).items
  const chainMap = new Map(chainItems.map(i=>[i.id,i]))
  assert.equal(chainMap.get('var_chain_1')?.size,'12 mm x 20 inches')
  assert.equal(chainMap.get('var_chain_1')?.color,'14K Gold')
  assert.equal(chainMap.get('var_chain_1')?.material,'925 Sterling Silver')
  assert.equal(chainMap.get('var_chain_1')?.title,'3mm Silver Tennis Chain – 925 Sterling Silver / 12 mm x 20 inches / 14K Gold')
  assert.equal(chainMap.get('var_chain_2')?.size,'7 inches')
  assert.equal(chainMap.get('var_chain_2')?.color,'White Gold')
  assert.equal(chainMap.get('var_chain_2')?.title,'3mm Silver Tennis Chain – 925 Sterling Silver / 7 inches / White Gold')

  for (const item of [...crossItems,...chainItems]) {
    assert.doesNotMatch(item.title,/full-payment|\bAny\b|brassmoissanites|s925-silver-moissanites|14k-gold-color|silver-material/i)
    assert.doesNotMatch(item.color ?? '',/\b(?:mm|inches?)\b/i)
  }
})
