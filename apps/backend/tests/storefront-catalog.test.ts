import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogPage, storefrontCatalog } from '../src/lib/storefront-catalog'
import { clearStorefrontContextCache } from '../src/lib/storefront-context-cache'
import { database } from '../src/modules/payment-shared/security'
import { parseCatalogProductsQuery, parseCatalogProductsResponse, type CatalogProductCard } from '../src/shared/contracts'
import { PGlite } from '@electric-sql/pglite'
import { GET } from '../src/api/store/catalog/products/route'
import { GET as feedRoute } from '../src/api/store/catalog-feed/route'
import { saleVersion } from '../src/lib/storefront-pricing'
import { GET as contextRoute } from '../src/api/store/catalog/context/route'
import { GET as detailRoute } from '../src/api/store/catalog/products/[handle]/route'
import { GET as nativeProducts } from '../src/api/store/products/route'
import { GET as nativeProduct } from '../src/api/store/products/[id]/route'
import { GET as collections } from '../src/api/store/collections/route'
import { GET as collection } from '../src/api/store/collections/[id]/route'
import { GET as categories } from '../src/api/store/product-categories/route'
import { GET as category } from '../src/api/store/product-categories/[id]/route'
import { GET as legacyRoute } from '../src/api/store/legacy/route'
import { upsertProductSpec } from '../src/modules/customization/product-specs'
import { storefrontPostgres } from './storefront-postgres'
import { importedHighCustomSku, migrateFavorites } from './storefront-fixture'

const variant = (id: string,price: number | null,original=price) => ({id,title:'Full',metadata:{},options:[],
  calculated_price:{calculated_amount:price,original_amount:original},manage_inventory:false})
const product = (id:string,price:number) => ({id,title:id,handle:id,metadata:{},created_at:'2026-01-01',categories:[],
  variants:[variant(id+'v',price)],images:[],options:[],tags:[]}) as any
const page = (p:any[],input:any={},reviews:any[]=[])=>catalogPage(p,reviews,'usd',parseCatalogProductsQuery(input))
const cover = 'https://img.3654u.top/test_c365/medusa/catalog.mp4'

function assertSharedFields(detail, {cover_video_url,...fields}: CatalogProductCard) {
  assert.equal('cover_video_url' in detail,false)
  for (const [field,value] of Object.entries(fields)) assert.deepEqual(detail[field],value,field)
}
test('full-price pool excludes Payment options and Deposit segments, missing prices and quote SKUs',()=>{
  assert.equal(catalogPage([product('fraction',1.234)],[],'kwd',parseCatalogProductsQuery({})).products[0].from_price,'1.234')
  const p = product('mixed',50)
  p.options=[{id:'pay',title:'Payment Type'}]
  p.variants=[{...variant('deposit',1),options:[{option_id:'pay',value:'Deposit'}]},
    {...variant('deposit-title',2),title:'Ring / Deposit'}, {...variant('consult',3),metadata:{requires_quote:true}},
    variant('a',50,60),variant('b',90,120),variant('empty',null)]
  const [card]=page([p]).products
  assert.deepEqual([card.from_price,card.compare_at_price,card.has_price_range,card.requires_quote],['50.00','60.00',true,false])
  p.variants.splice(3,2)
  const [quote]=page([p]).products
  assert.deepEqual([quote.from_price,quote.compare_at_price,quote.in_stock,quote.requires_quote],[null,null,false,true])
})
test('six stable global sorts, stock, SKU search and native/legacy filters',()=>{
  const p=product('a',20), q=product('b',10), z=product('z',10)
  p.metadata={legacy:{id:123,sort:5,total_sales:12,brand_slugs:['brand'],tag_slugs:['t']}}
  q.variants[0].sku='GLD-1'; q.tags=[{value:'native'}]; q.created_at='2026-02-01'
  const all=[p,q,z], ratings=[{product_id:123,rating:5},{product_id:'a',rating:3},{product_id:'b',rating:2},{product_id:'b',rating:1,parent_id:1}].map(r=>({...r,status:'approved'}))
  for (const [sort,ids] of Object.entries({price:'zba','price-desc':'azb',date:'bza',popularity:'azb',rating:'abz',menu_order:'azb'})) {
    const slices = [0,1,2].flatMap(offset=>page(all,{sort,limit:1,offset},ratings).products.map(c=>c.id))
    assert.equal(slices.join(''),ids)
  }
  assert.equal(page(all,{q:'gld'}).products[0].id,'b')
  for(const input of [{tag:'t'},{legacy_collection:'brand'}]) assert.equal(page(all,input).products[0].id,'a')
  assert.equal(page(all,{tag:'native'}).products[0].id,'b')
  assert.equal(page(all,{},ratings).products.find(x=>x.id==='a')?.rating_avg,4)
  q.variants[0].manage_inventory=true
  assert.equal(page([q]).products[0].in_stock,false)
})
test('fresh shares a newest-first order across the homepage and all shop batches',()=>{
  const all=Array.from({length:53},(_,i)=>product(String(i).padStart(2,'0'),10))
  all[52].metadata.is_ready_to_ship=true
  all[51].categories=[{handle:'ready-to-ship',is_active:true}]
  all[50].metadata.legacy={category_slugs:['ready-to-ship']}
  all[0].created_at='2026-02-01'
  const expected=['00',...all.slice(1,50).reverse().map(p=>p.id)]
  const home=page(all,{feed:'fresh',limit:12})
  assert.equal(home.count,50)
  assert.deepEqual(home.products.map(p=>p.id),expected.slice(0,12))
  const batches=[0,24,48,50].map(offset=>page(all,{feed:'fresh',offset,limit:24}))
  assert.deepEqual(batches.map(batch=>batch.products.length),[24,24,2,0])
  assert.deepEqual(batches.flatMap(batch=>batch.products.map(p=>p.id)),expected)
})
test('Fresh Drops ignores legacy weights and uses date then ID before pagination',()=>{
  const all=Array.from({length:52},(_,i)=>product(String(i).padStart(2,'0'),10))
  all[51].metadata={is_ready_to_ship:true,legacy:{fresh_drops_weight:1000}}
  all[50].metadata={legacy:{sort:100}}
  all[0].metadata={legacy:{fresh_drops_weight:30}}
  for(const i of [2,3]) all[i].metadata={legacy:{fresh_drops_weight:10}}
  all[1].created_at='2026-02-01'
  const expected=['01',...all.slice(2,51).reverse().map(p=>p.id),'00']
  const fresh=(offset:number,limit:number)=>page(all,{feed:'fresh',offset,limit}).products.map(p=>p.id)
  assert.deepEqual(fresh(0,12),expected.slice(0,12))
  assert.deepEqual([0,24,48].flatMap(offset=>fresh(offset,24)),expected)
  assert.equal(page(all).products[0].id,'50')
  assert.equal(page(all,{sort:'date'}).products[0].id,'01')
  all[0].metadata.legacy.fresh_drops_weight=1000
  assert.deepEqual(fresh(48,24),expected.slice(48))
})
test('flash/live require a priced, available, unexpired offer',()=>{
  const all=Array.from({length:5},(_,i)=>product(String(i).padStart(2,'0'),10))
  for(let i=0;i<all.length;i++) {
    all[i].metadata.legacy={seckill:{enabled:true,price:10,total:i===3?0:1,for_live:i===1,end_ts:i===2?1:0}}
    all[i].variants[0].calculated_price.original_amount=20
  }
  all[0].created_at='2026-02-01'
  assert.deepEqual(page(all,{feed:'flash'}).products.map(c=>c.id),['04','00'])
  assert.deepEqual(page(all,{feed:'flash',sort:'date'}).products.map(c=>c.id),['00','04'])
  assert.deepEqual(page(all,{feed:'live'}).products.map(c=>c.id),['01'])
})
test('native products ignore orphan reviews and sort finite ranks ahead of invalid values',()=>{
  const native = product('z-new',10), ranked = product('a-ranked',10)
  delete native.variants
  native.metadata = {menu_order:'broken',total_sales:'Infinity'}
  ranked.metadata = {legacy:{id:0,sort:3,total_sales:5}}
  const reviews = [undefined,null,'','undefined','null',0].map(product_id=>({product_id,rating:5,status:'approved'}))
  for (const sort of ['menu_order','popularity']) {
    const {products} = page([native,ranked],{sort},reviews)
    assert.deepEqual(products.map(p=>[p.id,p.review_count]),[['a-ranked',1],['z-new',0]])
  }
  assert.equal(page([native],{q:'new'}).products[0].requires_quote,true)
  native.metadata.legacy = {id:''}
  assert.equal(page([native],{},reviews).products[0].rating_avg,null)
})

async function catalogFixture(t, size: number, real = false) {
  clearStorefrontContextCache()
  const isolated = real ? await storefrontPostgres(t) : null
  const pg = isolated ? {query:isolated.pool.query.bind(isolated.pool),exec:(sql:string)=>isolated.pool.query(sql)} : new PGlite()
  if (pg instanceof PGlite) t.after(()=>pg.close())
  const url='postgres://catalog-route-fixture'
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  t.after(()=>{if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previous})
  const reads = {variants:[] as string[],stock:[] as string[],images:[] as string[],prices:[] as string[],reviews:[] as string[],holds:[] as string[]}
  const query = t.mock.method(database(url),'query',(sql,args)=>{
    if (sql.includes('FROM product_variant v LEFT JOIN product_variant_price_set')) reads.variants.push(...args[0])
    if (sql.includes('WITH per_item')) reads.stock.push(...args[0])
    if (sql.includes('DISTINCT ON (i.product_id)')) reads.images.push(...args[0])
    if (sql.includes("key='product-reviews'")) reads.reviews.push(...args[0])
    if (sql.includes('AS variant_reserved')) reads.holds.push(...args[0])
    return pg.query(sql,args)
  })
  await migrateFavorites(pg)
  await pg.exec(productSpecSchema.join(';'))
  await pg.exec(`CREATE TABLE region(id text,currency_code text,created_at timestamptz,deleted_at timestamptz,name text DEFAULT 'USD');
    CREATE TABLE region_country(iso_2 text,display_name text,region_id text,deleted_at timestamptz);
    INSERT INTO region VALUES('r','usd',now(),null);
    CREATE TABLE product(id text PRIMARY KEY,status text,collection_id text,deleted_at timestamptz,
      title text,handle text,subtitle text,description text,created_at timestamptz,metadata jsonb,thumbnail text);
    CREATE TABLE sales_channel(id text PRIMARY KEY,deleted_at timestamptz,is_disabled boolean DEFAULT false,created_at timestamptz DEFAULT now());
    INSERT INTO sales_channel VALUES('A',null),('B',null);
    CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE product_category(id text,parent_category_id text,is_active boolean,is_internal boolean,deleted_at timestamptz,handle text,name text,rank int,metadata jsonb);
    CREATE TABLE product_category_product(product_id text,product_category_id text);
    CREATE TABLE product_tags(product_id text,product_tag_id text);
    CREATE TABLE product_tag(id text,value text,deleted_at timestamptz);
    CREATE TABLE product_variant(id text PRIMARY KEY,product_id text,sku text,title text,metadata jsonb,allow_backorder boolean,manage_inventory boolean,deleted_at timestamptz,variant_rank int);
    CREATE TABLE product_variant_price_set(variant_id text,price_set_id text,deleted_at timestamptz);
    CREATE TABLE price_set(id text PRIMARY KEY,deleted_at timestamptz);
    CREATE TABLE price(price_set_id text,currency_code text,amount numeric,deleted_at timestamptz);
    CREATE TABLE price_list(id text);
    CREATE TABLE price_preference(id text);
    CREATE TABLE price_rule(id text);
    CREATE TABLE price_list_rule(id text);
    CREATE TABLE product_variant_option(variant_id text,option_value_id text);
    CREATE TABLE product_option_value(id text,option_id text,value text,deleted_at timestamptz);
    CREATE TABLE product_product_option(product_id text,product_option_id text,deleted_at timestamptz,created_at timestamptz DEFAULT now());
    CREATE TABLE product_option(id text,title text,deleted_at timestamptz);
    CREATE TABLE image(id text,product_id text,url text,rank int,deleted_at timestamptz);
    CREATE TABLE product_variant_inventory_item(id text,variant_id text,inventory_item_id text,required_quantity numeric,deleted_at timestamptz);
    CREATE TABLE inventory_item(id text,deleted_at timestamptz);
    CREATE TABLE inventory_level(inventory_item_id text,location_id text,stocked_quantity numeric,reserved_quantity numeric,deleted_at timestamptz);
    CREATE TABLE sales_channel_stock_location(sales_channel_id text,stock_location_id text,deleted_at timestamptz);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE d4u_storefront_checkout_attempt(id text,state text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE d4u_catalog_sale_hold(attempt_id text,product_id text,variant_id text,cart_id text,sale_version text,quantity int,status text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz);
    INSERT INTO product SELECT 'p'||i,'published','c',NULL,'Product '||i,'p'||i,NULL,NULL,'2026-01-01','{}','thumb' FROM generate_series(1,${size})i;
    INSERT INTO product_sales_channel SELECT id,'A',NULL FROM product;
    INSERT INTO product_variant SELECT 'v'||id,id,'SKU-'||id,'Full','{}',false,true,null FROM product;
    INSERT INTO product_variant_price_set SELECT id,'set-'||id,null FROM product_variant;
    INSERT INTO price_set SELECT price_set_id,null FROM product_variant_price_set`)
  const amounts = new Map<string,[number,number]>()
  const scope:any={resolve(name){
    assert.equal(name,'pricing')
    return {calculatePrices:async ({id},context)=>{
      assert.deepEqual(context,{context:{region_id:'r',currency_code:'usd'}})
      reads.prices.push(...id)
      return id.map(id=>{
        const [calculated_amount,original_amount]=amounts.get(id) ?? [25,25]
        return {id,calculated_amount,original_amount}
      })
    }}
  }}
  async function get(input:any={},channels=['A']) {
    for (const ids of Object.values(reads)) ids.length=0
    return (await storefrontCatalog(scope,channels,parseCatalogProductsQuery(input)))!
  }
  async function detail(handle='p1',channels=['A'],params={},key='pk_test') {
    const before = query.mock.callCount()
    const res:any = {code:200,status(code){this.code=code;return this},json(data){this.data=data}}
    await detailRoute({scope,params:{handle},query:params,publishable_key_context:{key,sales_channel_ids:channels}} as any,res)
    return {code:res.code,data:res.data,sql:query.mock.callCount()-before}
  }
  return {pg,reads,scope,get,detail,amounts,queries:query.mock}
}

async function feedRequest(scope:any, channels=['A'], query={}) {
  const res:any = {code:200,status(code){this.code=code;return this},json(body){this.body=body},
    setHeader(name,value){assert.deepEqual([name,value],['Cache-Control','private, no-store'])}}
  await feedRoute({scope,query,publishable_key_context:{sales_channel_ids:channels}} as any,res)
  return {code:res.code,body:res.body}
}

test('catalog feed enforces active key grants, public fields, real inventory, custom ancestry and USD pricing',async t=>{
  const {pg,scope,amounts,reads,queries} = await catalogFixture(t,17)
  assert.equal((await feedRequest(scope,[])).code,403)
  assert.equal((await feedRequest(scope,['A'],{sales_channel_id:'B'})).code,400)
  assert.equal((await feedRequest(scope,['missing'])).code,404)
  await pg.exec(`UPDATE product SET thumbnail='https://img.3654u.top/test/1.jpg',
      metadata='{"legacy":{"is_ready_to_ship":true},"internal_note":"admin@example.test"}';
    UPDATE product SET status='draft' WHERE id='p2';
    UPDATE product SET deleted_at=now() WHERE id='p3';
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p4';
    UPDATE product_variant SET sku='CUSTOM-JEWELRY-GENERIC' WHERE id='vp5';
    UPDATE product_variant SET metadata='{"legacy":{"is_semi":true}}' WHERE id='vp6';
    UPDATE product_variant SET title='First Deposit $50' WHERE id='vp7';
    UPDATE product SET thumbnail='https://img.3654u.top/preview.m3u8' WHERE id='p8';
    UPDATE product SET metadata='{"is_ready_to_ship":true,"legacy":{"is_semi":true}}' WHERE id='p9';
    UPDATE product_variant SET deleted_at=now() WHERE id='vp10';
    INSERT INTO product_category VALUES('root',null,true,true,null,'high-custom','Hidden',0),
      ('child','root',true,false,null,'design','Design',0),('stock',null,true,false,null,'ready-to-ship','Stock',1),
      ('chain','stock',true,false,null,'chains','Chains',0);
    INSERT INTO product_category_product VALUES('p11','child'),('p1','chain');
    UPDATE product SET metadata='{}',description='<b>Chain</b><script>secret</script>' WHERE id='p1';
    UPDATE product_variant SET allow_backorder=true WHERE id='vp13';
    UPDATE price_set SET deleted_at=now() WHERE id='set-vp15';
    UPDATE product_variant SET metadata='{"requires_quote":true}' WHERE id='vp16';
    INSERT INTO product_option VALUES ('color','Color',null);
    INSERT INTO product_option_value VALUES ('gold','color','Gold',null);
    INSERT INTO product_variant_option VALUES ('vp1','gold');
    INSERT INTO image VALUES ('i1','p1','https://img.3654u.top/view.webp',1,null),
      ('i2','p1','https://img.3654u.top/mov.mp4',0,null),('i3','p1','https://img.3654u.top/gone.png',2,now());
    INSERT INTO sales_channel_stock_location VALUES ('A','l1',null);
    INSERT INTO inventory_item VALUES ('item1',null);
    INSERT INTO product_variant_inventory_item VALUES ('link','vp1','item1',2,null);
    INSERT INTO inventory_level VALUES ('item1','l1',4,2,null)`)
  await upsertProductSpec(pg,{product_id:'p12',pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'private-editor'})
  amounts.set('set-vp1',[159,199])
  amounts.set('set-vp14',[0,0])
  const before = queries.callCount()
  const {body,code} = await feedRequest(scope)
  assert.equal(code,200)
  assert.equal(queries.callCount()-before,5)
  assert.equal(body.currency,'USD')
  assert.equal(body.item_count,3)
  assert.equal(body.product_count,3)
  assert.deepEqual(body.items.map(i=>[i.id,i.item_group_id,i.availability]),[
    ['vp1','p1','in stock'],['vp13','p13','in stock'],['vp17','p17','out of stock']])
  const item = body.items[0]
  assert.deepEqual([item.price,item.sale_price,item.description,item.product_type,item.color,item.additional_image_links],
    ['199.00 USD','159.00 USD','Chain','Ready to Ship > Chains','Gold',['https://img.3654u.top/view.webp']])
  assert.doesNotMatch(JSON.stringify(body),/secret|admin@|private-editor|Hidden|metadata|price_set|deposit/i)
  assert.ok(!reads.prices.includes('set-vp12') && !reads.prices.includes('set-vp11'))
  assert.deepEqual((await feedRequest(scope,['B'])).body.items.map(i=>i.id),['vp4'])
  await pg.exec("UPDATE sales_channel SET is_disabled=true WHERE id='B'; UPDATE inventory_level SET reserved_quantity=3")
  assert.equal((await feedRequest(scope,['B'])).code,404)
  assert.equal((await feedRequest(scope)).body.items[0].availability,'out of stock')
  await pg.exec("UPDATE region SET currency_code='eur'")
  assert.equal((await feedRequest(scope)).code,404)
})

test('feed and PDP use the same active offer, including quota holds and same-variant compare price',async t=>{
  const {pg,scope,amounts,detail} = await catalogFixture(t,1)
  const sale = {enabled:true,price:25,total:1}
  await pg.query("UPDATE product SET metadata=$1,thumbnail='https://img.3654u.top/chain.jpg'",[
    {is_ready_to_ship:true,legacy:{seckill:sale,gallery_images:[{type:'image',url:'https://img.3654u.top/rear.png'}]}},
  ])
  await pg.exec('UPDATE product_variant SET manage_inventory=false')
  amounts.set('set-vp1',[25,75])
  const [offer] = (await feedRequest(scope)).body.items
  const [sku] = (await detail()).data.product.variants
  assert.deepEqual([offer.id,offer.price,offer.sale_price,offer.additional_image_links],
    [sku.id,sku.compare_at_price+' USD',sku.price+' USD',['https://img.3654u.top/rear.png']])
  await pg.query(`INSERT INTO d4u_catalog_sale_hold VALUES ('a','p1','vp1','cart',$1,1,'held',now()+interval '1 hour',null)`,
    [saleVersion({},sale)])
  assert.deepEqual((await feedRequest(scope)).body.items,[])
  assert.deepEqual((await detail()).data.product.variants,[])
})

test('feed uses bounded batches, deterministic item order and never serves a partial catalog on pricing failure',async t=>{
  const {pg,scope,queries} = await catalogFixture(t,405)
  await pg.exec(`UPDATE product SET metadata='{"is_ready_to_ship":true}',thumbnail='https://img.3654u.top/main.jpg';
    UPDATE product_variant SET manage_inventory=false`)
  const before = queries.callCount()
  const {body} = await feedRequest(scope)
  assert.equal(queries.callCount()-before,8) // region + grants + 3 pairs of header/variant reads
  assert.equal(body.item_count,405)
  assert.deepEqual(body.items.map(i=>i.id),Array.from({length:405},(_,i)=>'vp'+(i+1)).sort())
  let calls = 0
  const pricing = scope.resolve('pricing')
  scope.resolve = name=>name==='logger' ? {error:()=>{}} : {calculatePrices:async (...args)=>{
    if (++calls===2) throw new Error('private diagnostic')
    return pricing.calculatePrices(...args)
  }}
  assert.deepEqual(await feedRequest(scope),{code:503,body:{code:'CATALOG_FEED_UNAVAILABLE'}})
  assert.equal(calls,2)
})

test('favorites use one live batch for search, feeds and popularity with the same counts on detail',async t=>{
  const {pg,get,detail,queries} = await catalogFixture(t,5)
  await pg.exec(`UPDATE product SET metadata='{"legacy":{"total_sales":0,"favorites_count":900}}' WHERE id='p1';
    UPDATE product SET metadata='{"legacy":{"total_sales":"0","favorites_count":"7.8"}}' WHERE id='p2';
    UPDATE product SET metadata='{"legacy":{"total_sales":15}}' WHERE id='p3';
    UPDATE product SET metadata='{"legacy":{"favorites_count":-4}}' WHERE id='p4';
    UPDATE product SET metadata='{"legacy":{"favorites_count":89}}' WHERE id='p5';
    INSERT INTO d4u_product_favorite_stat(product_id,historical_offset,wishlist_count,guest_count)
      VALUES ('p1',2,5,3),('p3',0,50,0),('p5',0,0,0)`)
  const expected = {p1:10,p2:7,p3:50,p4:0,p5:0}
  const batch = async (input,ids:string[])=>{
    const before = queries.callCount()
    const page = await get(input)
    const calls = queries.calls.slice(before).filter(c=>c.arguments[0].includes('d4u_product_favorite_stat'))
    assert.equal(calls.length,1)
    assert.match(calls[0].arguments[0],/product_id = ANY\(\$1::text\[\]\)/)
    assert.deepEqual([...calls[0].arguments[1][0]].sort(),ids.sort())
    assert.deepEqual(parseCatalogProductsResponse(page),page)
    for (const card of page.products) assert.equal(card.favorites_count,expected[card.id])
    return page.products.map(p=>p.id)
  }
  for (const input of [{q:'Product'},{feed:'fresh'},{sort:'price'},{sort:'rating'}])
    await batch(input,Object.keys(expected))
  await batch({limit:2},['p5','p4'])
  assert.deepEqual(await batch({sort:'popularity',limit:3},Object.keys(expected)),['p3','p1','p2'])
  for (const [id,count] of Object.entries(expected))
    assert.equal((await detail(id)).data.product.favorites_count,count)
  await pg.exec("UPDATE d4u_product_favorite_stat SET guest_count=18 WHERE product_id='p1'")
  expected.p1=25
  assert.deepEqual(await batch({sort:'popularity',limit:1},Object.keys(expected)),['p1'])
  assert.equal((await detail('p1')).data.product.favorites_count,25)
})

test('draft or reserved products are absent from search, detail, native listings and expanded groups',async t=>{
  const {pg,get,detail}=await catalogFixture(t,3)
  await pg.exec(`UPDATE product SET status='draft' WHERE id='p1';
    UPDATE product SET handle='d4u-custom-jewelry-generic' WHERE id='p2';
    UPDATE product SET metadata='{"internal_only":true}' WHERE id='p3'`)
  assert.deepEqual((await get()).products,[])
  assert.deepEqual((await get({q:'Product'})).products,[])
  for (const handle of ['p1','d4u-custom-jewelry-generic','p3']) assert.equal((await detail(handle)).code,404)
  const products=[{id:'p1'},{id:'p2'},{id:'p3'}]
  const req=(data:any[])=>({scope:{resolve:()=>({graph:async()=>({data,metadata:{count:data.length}})})},
    filterableFields:{},params:{id:'p1'},queryConfig:{fields:['id','products.id']}} as any)
  const res:any={status(){return this},json(body){this.body=body}}
  await nativeProducts(req(products),res)
  assert.deepEqual(res.body.products,[])
  await assert.rejects(nativeProduct(req(products),res),{type:'not_found'})
  await categories(req([{id:'g',products}]),res)
  assert.deepEqual(res.body.product_categories[0].products,[])
})

test('Store groups batch expanded products and redact quoted rows without changing the native payload',async t=>{
  const {pg,queries} = await catalogFixture(t,3)
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p1'",[{catalog_cover_video:cover}])
  await pg.exec("INSERT INTO d4u_product_favorite_stat(product_id,historical_offset,wishlist_count) VALUES ('p1',21,227)")
  await upsertProductSpec(pg,{product_id:'p1',pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'staff'})
  const native = (id:string)=>({
    id,metadata:{color:'gold',legacy:{price:100,variants:[{price:100}],nested:{amount:100}}},
    variants:[{id:'v'+id,metadata:{catalog_pricing:{regular_price:100},size:7},
      prices:[{amount:100}],calculated_price:{calculated_amount:100},price_set:{prices:[{amount:100}]}}],
  })
  const products = [native('p1'),native('p2')]
  const group = {id:'g',products}
  for (const [key,route,list] of [
    ['collections',collections,true],['collection',collection,false],
    ['product_categories',categories,true],['product_category',category,false],
  ] as const) await t.test(key,async()=>{
    const isCategory = key.startsWith('product_categor')
    const fields = ['id','products.metadata','products.variants.prices','products.variants.metadata']
    if (isCategory) fields.push('products','products.variants','category_children.products.title')
    const data = [isCategory ? {...group,category_children:[{id:'child',products:[native('p1')]}]} : group]
    if (list) data.push({...group,id:'second'})
    const scope = {resolve:()=>({graph:async input=>{
      assert.ok(input.context)
      assert.equal(input.fields.filter(f=>f==='products.id').length,1)
      if (isCategory) assert.ok(input.fields.includes('category_children.products.id'))
      return {data,metadata:{count:data.length,skip:0,take:10}}
    }})}
    const res:any = {status:()=>res,json:payload=>{res.body=payload}}
    const before = queries.callCount()
    await route({scope,params:{id:'g'},filterableFields:{},queryConfig:{fields}} as any,res)
    const batches = queries.calls.slice(before).filter(c=>c.arguments[0].includes('FROM d4u_custom_product_spec'))
    assert.equal(batches.length,1)
    assert.deepEqual(batches[0].arguments[1],[['p1','p2']])
    if (list) assert.deepEqual([res.body.count,res.body.offset,res.body.limit],[2,0,10])
    const rows = list ? res.body[key] : [res.body[key]]
    for (const row of rows) {
      const [quote,standard] = row.products
      assert.equal(quote.cover_video_url,cover)
      assert.equal('cover_video_url' in quote.variants[0],false)
      assert.equal(quote.favorites_count,248)
      assert.equal(quote.variants[0].favorites_count,undefined)
      assert.equal(quote.requires_quote,true)
      assert.equal(quote.custom_pricing.deposit_cents,5000)
      assert.equal(quote.custom_pricing.updated_by,undefined)
      assert.deepEqual(quote.metadata,{color:'gold'})
      assert.deepEqual(quote.variants[0].metadata,{size:7})
      assert.doesNotMatch(JSON.stringify(quote),/100|prices|price_set|calculated_price|catalog_pricing|legacy/)
      assert.deepEqual(standard,{...native('p2'),requires_quote:false,custom_pricing:null,favorites_count:0,cover_video_url:null,
        cover_video_width:null,cover_video_height:null,video_url:null,video_width:null,video_height:null,
        detail_video_width:null,detail_video_height:null,image_width:null,image_height:null})
      if (row.category_children) assert.deepEqual(row.category_children[0].products,[quote])
    }
    assert.deepEqual(products,[native('p1'),native('p2')])
  })
  const before = queries.callCount()
  const scope = {resolve:()=>({graph:async ({fields})=>{
    assert.deepEqual(fields,['id'])
    return {data:[{id:'g'}]}
  }})}
  await collection({scope,params:{id:'g'},queryConfig:{fields:['id']}} as any,
    {status(){return this},json(body){assert.deepEqual(body,{collection:{id:'g'}})}} as any)
  assert.equal(queries.callCount(),before)
})

test('native Store lists project covers with sparse fields and detail removes the raw metadata key',async t=>{
  const {pg} = await catalogFixture(t,1)
  const legacy = {video:'https://img.365d4u.com/detail.mp4'}
  const metadata = {catalog_cover_video:cover,legacy}
  await pg.query('UPDATE product SET metadata=$1',[metadata])
  const scope = {resolve:()=>({graph:async ({fields})=>({
    data:[{id:'p1',...(fields.includes('metadata') && {metadata})}],metadata:{count:1,skip:0,take:1},
  })})}
  for (const fields of [['id'],['metadata']]) {
    const req:any = {scope,params:{id:'p1'},queryConfig:{fields}}
    const res:any = {json:body=>{res.body=body}}
    await nativeProducts(req,res)
    const [item] = res.body.products
    assert.equal(item.cover_video_url,cover)
    assert.deepEqual(item.metadata,fields.includes('metadata') ? {legacy} : undefined)
    await nativeProduct(req,res)
    assert.equal('cover_video_url' in res.body.product,false)
    assert.equal(JSON.stringify(res.body).includes(cover),false)
    assert.deepEqual(res.body.product.metadata,item.metadata)
  }
  assert.equal(metadata.catalog_cover_video,cover)
})

test('legacy price sorting keeps quote and invalid prices stable at the end in both directions',async t=>{
  const {pg} = await catalogFixture(t,9)
  await upsertProductSpec(pg,{product_id:'p2',pricing_mode:'custom_quote',updated_by:'staff'})
  const items = ['12.50',50,'invalid',0,null,7,'  ','Infinity',false].map((price,i)=>({
    id:'p'+(i+1),variants:[],metadata:{total_sales:i===0 ? 7 : 0,legacy:{id:i+1,price}},
  }))
  const scope = {resolve:()=>({listProducts:async()=>items,listContentRecords:async()=>[]})}
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p2'",[{catalog_cover_video:cover}])
  for (const [orderby,priced] of [['price',[4,6,1]],['price-desc',[1,6,4]]] as const) {
    const res:any = {json:payload=>{res.body=payload}}
    await legacyRoute({scope,query:{action:'products',orderby}} as any,res)
    assert.deepEqual(res.body.products.map(p=>p.id),[...priced,2,3,5,7,8,9])
    assert.equal(res.body.products[3].requires_quote,true)
    assert.equal(res.body.products[3].cover_video_url,cover)
    assert.equal(res.body.products[3].price,undefined)
  }
  const result:any = {json:body=>{result.body=body}}
  await legacyRoute({scope,query:{action:'wishlist',ids:'p2'}} as any,result)
  assert.equal(result.body.products[0].cover_video_url,cover)
  await legacyRoute({scope,query:{action:'product',id:'2'}} as any,result)
  assert.equal('cover_video_url' in result.body,false)
  assert.equal(JSON.stringify(result.body).includes(cover),false)
  // Cached imported products must still reflect clicks in the compatibility feeds.
  for (const id of ['p2','p3']) {
    await pg.query('INSERT INTO d4u_product_favorite_stat(product_id,wishlist_count) VALUES ($1,$2)',[id,id==='p2'?8:11])
    const res:any = {json:payload=>{res.body=payload}}
    await legacyRoute({scope,query:{action:'products',orderby:'popularity'}} as any,res)
    assert.equal(res.body.products[0].medusa_id,id)
    assert.equal(res.body.products[0].favorites_count,id==='p2'?8:11)
    assert.equal(res.body.products[id==='p2'?1:2].medusa_id,'p1')
  }
})

test('detail derives the exact listing hover URL in its one product read and keeps price sets live',async t=>{
  const {pg,reads,get,detail,amounts} = await catalogFixture(t,4)
  await pg.exec(`UPDATE product_variant SET manage_inventory=false;
    UPDATE product SET thumbnail=null WHERE id='p2';
    INSERT INTO image VALUES ('z','p1','z-last',2,null),('a','p1','first',2,null),('b','p1','thumb',1,null),
      ('c','p1','removed',0,now()),('d','p1','',0,null),('e','p1',null,0,null),('f','p1','thumb',0,null),
      ('g','p1','first',3,null),('h','p2','no-cover',null,null),('i','p3','thumb',1,null);
    INSERT INTO product_variant VALUES ('extra','p1','FULL','Full','{}',false,false,null),
      ('dep','p1','ITEM-FIRST-DEPOSIT','Custom','{}',false,false,null);
    INSERT INTO price_set VALUES('override',null),('deposit',null);
    INSERT INTO product_variant_price_set VALUES('extra','override',null),('dep','deposit',null);
    INSERT INTO price VALUES('override','usd',1,null),('set-vp1','usd',2,null)`)
  amounts.set('set-vp1',[20,35])
  amounts.set('override',[65,65])
  amounts.set('deposit',[1,1])
  const {products} = await get()
  reads.images.length = reads.prices.length = 0
  for (const [index,expected] of ['first','no-cover',null,null].entries()) {
    const handle = 'p'+(index+1)
    const {data:{product},sql} = await detail(handle)
    // Cold context adds two SQL reads to product, custom pricing, reviews and variants.
    assert.equal(sql,index===0 ? 6 : 4)
    assert.equal(product.hover_image,expected)
    assertSharedFields(product,products.find(p=>p.handle===handle)!)
    if (index===0) assert.deepEqual(product.variants.map(v=>[v.id,v.price,v.compare_at_price]),
      [['vp1','20.00','35.00'],['extra','65.00',null]])
  }
  assert.deepEqual(reads.images,[])
  assert.equal(reads.prices.includes('deposit'),false)
  assert.deepEqual(reads.holds,[])
  amounts.set('set-vp1',[85,85])
  assert.equal((await detail()).data.product.from_price,'65.00')
})

test('detail walks active ancestors including internal nodes and rechecks visibility for aliases and handles',async t=>{
  const {pg,reads,detail} = await catalogFixture(t,1)
  await pg.exec(`UPDATE product SET metadata='{"legacy":{"original_url":"/product/old/"}}';
    INSERT INTO product_category VALUES ('hc',null,true,false,null,'high-custom'),
      ('private','hc',true,true,null,'hidden'),('leaf','private',true,false,null,'leaf'),
      ('cycle','cycle',true,false,null,'cycle');
    INSERT INTO product_category_product VALUES ('p1','leaf'),('p1','cycle')`)
  const quote = await detail()
  assert.equal(quote.sql,6)
  assert.deepEqual(quote.data.product.category_handles,['cycle','leaf'])
  assert.equal(quote.data.product.requires_quote,true)
  assert.deepEqual(quote.data.product.variants,[])
  assert.deepEqual([reads.prices,reads.holds,reads.stock],[[],[],[]])
  await pg.exec("UPDATE product_category SET is_active=false WHERE id='private'")
  assert.equal((await detail()).data.product.requires_quote,false)
  assert.deepEqual(await detail('old'),{code:200,data:{redirect_to:'/product/p1'},sql:2})
  assert.deepEqual(await detail('unknown'),{code:404,data:{code:'PRODUCT_NOT_FOUND'},sql:2})
  assert.equal((await detail('p1',[])).code,403)
  assert.equal((await detail('p1',['B'])).code,404)
  assert.equal((await detail('old',['B'])).code,404)
  await pg.exec("UPDATE sales_channel SET is_disabled=true WHERE id='A'")
  for (const handle of ['p1','old']) {
    assert.deepEqual(await detail(handle),{code:404,data:{code:'CATALOG_CONTEXT_NOT_FOUND'},sql:2})
  }
  await pg.exec("UPDATE sales_channel SET is_disabled=false; UPDATE product SET status='draft'")
  for (const handle of ['p1','old']) assert.equal((await detail(handle)).code,404)
})

test('limited detail starts stock and sale holds during pricing and never pools two cart channels',async t=>{
  const {pg,scope,detail,reads} = await catalogFixture(t,1)
  const sale = {enabled:true,price:25,total:3}
  await pg.query('UPDATE product SET metadata=$1',[{legacy:{seckill:sale}}])
  await pg.exec(`INSERT INTO sales_channel VALUES ('sc_first',null,false,'2020-01-01'),('sc_second',null,false,'2020-01-02');
    INSERT INTO product_sales_channel VALUES ('p1','sc_first',null),('p1','sc_second',null);
    INSERT INTO sales_channel_stock_location VALUES ('sc_first','L1',null),('sc_second','L2',null);
    INSERT INTO product_variant_inventory_item VALUES ('link','vp1','item',2,null);
    INSERT INTO inventory_item VALUES ('item',null);
    INSERT INTO inventory_level VALUES ('item','L1',1,0,null),('item','L2',1,0,null)`)
  const pricing = scope.resolve('pricing')
  scope.resolve = ()=>({calculatePrices:async (...args)=>{
    assert.deepEqual([reads.stock,reads.holds],[[],[]])
    await Promise.resolve()
    assert.deepEqual([reads.stock,reads.holds],[['vp1'],['p1']])
    return pricing.calculatePrices(...args)
  }})
  const channels = ['sc_second','sc_first']
  const first = await detail('p1',channels)
  assert.equal(first.sql,8)
  assert.equal(first.data.product.in_stock,false)
  assert.equal(first.data.product.sales_channel_id,'sc_first')
  scope.resolve = ()=>pricing
  await pg.exec("UPDATE inventory_level SET stocked_quantity=2 WHERE location_id='L2'")
  const auto = await detail('p1',channels)
  assert.equal(auto.sql,6)
  assert.equal(auto.data.product.sales_channel_id,'sc_second')
  assert.equal(auto.data.product.sale.remaining,3)
  await pg.query(`INSERT INTO d4u_catalog_sale_hold VALUES ('a','p1','vp1','cart',$1,2,'held',now()+interval '1 hour',null)`,[saleVersion({},sale)])
  for (const [preferred,available] of [['sc_first',false],['sc_second',true]] as const) {
    const {data:{product},sql} = await detail('p1',[...channels].reverse(),{cart_sales_channel_id:preferred})
    assert.equal(sql,6)
    assert.equal(product.sales_channel_id,preferred)
    assert.equal(product.in_stock,available)
    assert.equal(product.variants[0].in_stock,available)
    assert.equal(product.variants[0].sale.remaining,1)
  }
  await pg.exec('UPDATE d4u_catalog_sale_hold SET quantity=3')
  assert.deepEqual((await detail('p1',channels)).data.product.variants,[])
})

test('published PK channel union, visible subtree and collection scope over 2,000 products',async t=>{
  const {pg,scope,reads,get}=await catalogFixture(t,2010)
  await pg.exec(`INSERT INTO product_category VALUES('root',null,true,false,null,'root'),('child','root',true,false,null,'child'),('private','root',true,true,null,'private');
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p1';
    UPDATE product SET status='draft' WHERE id='p2';
    INSERT INTO product_category_product VALUES ('p3','child'),('p4','private')`)
  const result=await get({offset:2000})
  assert.equal(result.count,2008)
  assert.equal(result.products.length,8)
  assert.deepEqual(reads.variants,result.products.map(p=>p.id))
  const res:any={status(code){this.code=code;return this},json(data){this.data=data}}
  const req:any={scope,publishable_key_context:{sales_channel_ids:['A']},query:{collection_id:'c',category_id:'root'}}
  await GET(req,res); assert.deepEqual(res.data.products.map(p=>p.id),['p3'])
  await GET({...req,publishable_key_context:{sales_channel_ids:['B']},query:{}},res)
  assert.deepEqual(res.data.products.map(p=>p.id),['p1'])
  assert.equal((await get({},['A','B'])).count,2009)
  await GET({...req,query:{sort:'unknown'}},res); assert.equal(res.code,400)
})

test('listing and detail keep a legacy high-custom Default SKU quote-only until explicitly ready to ship',async t=>{
  const {pg,scope,amounts} = await catalogFixture(t,0)
  const {productId,variantId,sku,title,price,productMetadata} = importedHighCustomSku
  await pg.query("INSERT INTO product(id,handle,title,status,created_at) VALUES($1,$1,'Imported ring','published',now())",[productId])
  await pg.query("INSERT INTO product_sales_channel VALUES($1,'A',null)",[productId])
  await pg.query("INSERT INTO product_variant VALUES($1,$2,$3,$4,'{}',false,false,null)",[variantId,productId,sku,title])
  await pg.query("INSERT INTO product_variant_price_set VALUES($1,'set-imported',null)",[variantId])
  await pg.exec("INSERT INTO price_set VALUES('set-imported',null)")
  amounts.set('set-imported',[price,price])
  const legacyReady = {...productMetadata.legacy,is_ready_to_ship:true}
  const req:any = {scope,params:{handle:productId},query:{},publishable_key_context:{sales_channel_ids:['A']}}
  for (const [metadata,ready] of [
    [productMetadata,false], [{...productMetadata,is_ready_to_ship:true},true],
    [{legacy:legacyReady},true], [{is_ready_to_ship:null,legacy:legacyReady},true],
    [{is_ready_to_ship:false,legacy:legacyReady},false],
  ] as const) {
    await pg.query('UPDATE product SET metadata=$1 WHERE id=$2',[metadata,productId])
    const res:any = {json(body){this.body=body}}
    await GET(req,res)
    const [card] = res.body.products
    await detailRoute(req,res)
    const detail = res.body.product
    for (const p of [card,detail]) {
      assert.equal(p.id,productId)
      assert.equal(p.requires_quote,!ready)
      assert.equal(p.from_price,ready ? price.toFixed(2) : null)
    }
    assert.deepEqual(detail.variants.map(v=>v.id),ready ? [variantId] : [])
  }
})

test('standard and custom galleries never receive the catalog cover, alone or with a distinct detail video',async t=>{
  const {pg,get,detail} = await catalogFixture(t,4)
  const video = 'https://img.365d4u.com/detail.mp4'
  const image = 'https://img.365d4u.com/photo.jpg'
  await pg.query('UPDATE product SET thumbnail=$1',[image])
  for (const id of ['p2','p4']) await upsertProductSpec(pg,{product_id:id,pricing_mode:'custom_quote',updated_by:'staff'})
  await pg.query("UPDATE product SET metadata=$1 WHERE id IN ('p1','p2')",[{catalog_cover_video:cover}])
  await pg.query("UPDATE product SET metadata=$1 WHERE id IN ('p3','p4')",[
    {catalog_cover_video:cover,catalog_cover_video_width:1920,catalog_cover_video_height:1080,
     legacy:{video,video_width:720,video_height:1280,gallery_images:[{url:image,width:450,height:900}]}},
  ])
  for (const input of [{},{feed:'fresh'},{q:'Product'},{collection_id:'c'},{sort:'price'}]) {
    const result = parseCatalogProductsResponse(await get(input))
    assert.equal(result.count,4)
    for (const card of result.products) {
      assert.equal(card.cover_video_url,cover)
      const populated = ['p3','p4'].includes(card.id)
      assert.deepEqual([card.cover_video_width,card.cover_video_height,card.image_width,card.image_height,
        card.detail_video_width,card.detail_video_height], populated ? [1920,1080,450,900,720,1280] : Array(6).fill(null))
    }
  }
  for (const card of (await get()).products) {
    const hasVideo = ['p3','p4'].includes(card.id)
    const {code,data} = await detail(card.handle)
    assert.equal(code,200)
    assert.equal(data.product.requires_quote,['p2','p4'].includes(card.id))
    assertSharedFields(data.product,card)
    assert.deepEqual([card.video_url,card.video_width,card.video_height],hasVideo ? [video,720,1280] : [null,null,null])
    assert.equal(data.product.video_url,hasVideo ? video : null)
    assert.deepEqual(data.product.media,[{type:'image',url:image,...(hasVideo && {width:450,height:900})},...(hasVideo ? [{type:'video',url:video}] : [])])
    assert.equal(JSON.stringify(data).includes(cover),false)
  }
})

test('invalid or missing covers leave legacy card media and dimensions intact',()=>{
  const video = 'https://img.365d4u.com/detail.webm'
  for (const value of [undefined,null,'',false,[cover],cover+'?query','https://evil.test/x.mp4',video,cover]) {
    const metadata = {catalog_cover_video:value,legacy:{video,video_width:800,video_height:600}}
    const [card] = page([{...product('ring',25),metadata}]).products
    assert.equal(card.cover_video_url,value === cover ? cover : null)
    assert.deepEqual([card.video_url,card.video_width,card.video_height],[video,800,600])
  }
})

test('list and detail return the same trusted video and its complete dimensions',async t=>{
  const primary = 'https://img.3654u.top/ring.mp4'
  const gallery = 'https://img.365d4u.com/turntable.WEBM'
  const size = {video_width:'1080',video_height:1920}
  const cases = [
    {metadata:{legacy:{video:primary,...size},video:gallery,video_width:4,video_height:3}, expected:[primary,1080,1920]},
    {metadata:{video:primary,video_width:8192,video_height:'1'}, expected:[primary,8192,1]},
    {metadata:{legacy:{...size,gallery_images:[{type:'image',url:primary},{type:'video',url:'http://img.365d4u.com/bad.mp4'},
      {type:'video',url:gallery+'#preview'}]}}, expected:[gallery,1080,1920]},
    {metadata:{legacy:{video:'http://img.3654u.top/bad.mp4',...size,gallery_images:[{type:'video',url:gallery}]}},
      expected:[gallery,null,null]},
    {metadata:{legacy:{gallery_images:[{type:'video',url:gallery,width:720,height:'1280'}]}}, expected:[gallery,720,1280]},
    {metadata:{legacy:{video:primary,video_width:1080}}, expected:[primary,null,null]},
    {metadata:{legacy:{video:primary,video_height:1920},video_width:1080}, expected:[primary,null,null]},
    {metadata:{video:primary}, expected:[primary,null,null]},
    {metadata:{video:primary,video_width:0,video_height:1920}, expected:[primary,null,null]},
    {metadata:{video:primary,video_width:'1080.5',video_height:1920}, expected:[primary,null,null]},
    {metadata:{video:primary,video_width:1080,video_height:8193}, expected:[primary,null,null]},
    {metadata:{legacy:{...size,gallery_images:{type:'video',url:gallery}}}, expected:[null,null,null]},
    {metadata:{legacy:{...size,gallery_images:[{type:'image',url:primary},gallery]}}, expected:[null,null,null]},
    ...['http://img.3654u.top/ring.mp4','https://elsewhere.test/ring.mp4','https://img.3654u.top:8443/ring.mp4',
      'https://u:p@img.365d4u.com/ring.mp4',primary+'?key=value','https://img.3654u.top/ring.jpg','malformed']
      .map(video=>({metadata:{legacy:{video,...size}},expected:[null,null,null]})),
  ]
  const {pg,scope,queries} = await catalogFixture(t,cases.length)
  for (const [index,{metadata}] of cases.entries()) {
    await pg.query('UPDATE product SET metadata=$1 WHERE id=$2',[metadata,'p'+(index+1)])
  }
  const req:any = {scope,publishable_key_context:{sales_channel_ids:['A']},query:{}}
  const res:any = {json(body){this.body=body}}
  await GET(req,res)
  // Region, product headers, custom pricing, hover images, reviews, variants and stock.
  const favorites = queries.calls.filter(c=>c.arguments[0].includes('FROM d4u_product_favorite_stat'))
  assert.equal(favorites.length,1)
  assert.ok(queries.callCount()-favorites.length <= 7,'listing media must fit in the existing catalog reads')
  const cards = res.body.products
  assert.equal(cards.length,cases.length)
  for (const [index,{expected}] of cases.entries()) {
    const handle = 'p'+(index+1)
    const before = queries.callCount()
    await detailRoute({...req,params:{handle}},res)
    assert.ok(queries.callCount()-before <= 8,'detail media must fit in the existing catalog reads')
    const detail = res.body.product
    for (const item of [cards.find(card=>card.handle===handle),detail]) {
      assert.deepEqual([item.video_url,item.video_width,item.video_height],expected,handle)
    }
    if (detail.video_url) assert.ok(detail.media.some(m=>m.type==='video' && m.url===detail.video_url),handle)
  }
})

test('context, detail, alias and ID batch use the same active classification, stock, channel and price',async t=>{
  const {pg,scope} = await catalogFixture(t,0)
  await pg.exec(`INSERT INTO region SELECT 'reg_'||i,'eur','2020-01-01',null FROM generate_series(1,25)i;
    INSERT INTO region VALUES('reg_later','usd',now()+interval '1 day',null);
    INSERT INTO region_country VALUES('us','United States','r',null);
    INSERT INTO sales_channel VALUES('sc_second',null,false,now()+interval '1 second');
    INSERT INTO product VALUES('prod_leaf','published',null,null,'Leaf','leaf',null,'<b>Ring</b>',now(),
      '{"legacy":{"original_url":"/product/old-leaf/","specifications":"<script>private()</script>14k <b>gold</b>","gallery_images":["https://img.365d4u.com/photo.jpg","https://img.365d4u.com/clip.mp4"],"video":"https://img.365d4u.com/clip.mp4"}}',
      'https://img.365d4u.com/photo.jpg');
    INSERT INTO d4u_product_favorite_stat(product_id,historical_offset,wishlist_count) VALUES('prod_leaf',21,227);
    INSERT INTO product_sales_channel VALUES('prod_leaf','sc_second',null);
    INSERT INTO product_category VALUES('hc',null,true,false,null,'high-custom','Custom',1),('chain','hc',true,false,null,'chain','Chain',1),('tennis','chain',true,false,null,'tennis','Tennis',1);
    INSERT INTO product_category_product VALUES('prod_leaf','tennis');
    INSERT INTO product_variant VALUES('v_leaf','prod_leaf','RING','Default','{"source_stock_status":"outofstock"}',true,true,null),
      ('v_dep','prod_leaf','DEP','Custom','{"catalog_pricing":{"options":{"type":"first-deposit"}}}',true,false,null);
    INSERT INTO price_set VALUES ('set_leaf',null),('set_dep',null);
    INSERT INTO product_variant_price_set VALUES('v_leaf','set_leaf',null),('v_dep','set_dep',null);
    INSERT INTO product_option VALUES ('opt','Metal',null);
    INSERT INTO product_product_option VALUES ('prod_leaf','opt',null);
    INSERT INTO product_option_value VALUES ('gold','opt','Gold',null);
    INSERT INTO product_variant_option VALUES ('v_leaf','gold');
    INSERT INTO product_tag VALUES ('tag','Rings',null);
    INSERT INTO product_tags VALUES ('prod_leaf','tag')`)
  await pg.query("UPDATE product SET metadata=metadata || $1::jsonb WHERE id='prod_leaf'",[{catalog_cover_video:cover}])
  async function call(route,handle='leaf',query={},channels=['A','sc_second']) {
    const res:any = {code:200,status(code){this.code=code;return this},json(value){this.value=value}}
    await route({scope,params:{handle},query,publishable_key_context:{sales_channel_ids:channels}},res)
    return res
  }
  const ctx=(await call(contextRoute)).value
  assert.deepEqual(ctx,{region:{id:'r',name:'USD',currency_code:'usd',countries:[{iso_2:'us',display_name:'United States'}]},
    sales_channel_ids:['A','sc_second'],default_sales_channel_id:'A'})
  assert.equal((await call(detailRoute,'old-leaf',{},['A'])).code,404)
  assert.deepEqual((await call(detailRoute,'old-leaf')).value,{redirect_to:'/product/leaf'})
  for (const route of [GET,detailRoute,contextRoute]) assert.equal((await call(route,'leaf',{},[])).code,403)
  for (const ready of [false,true]) {
    if (ready) await pg.exec(`UPDATE product SET metadata=metadata || '{"is_ready_to_ship":true}'::jsonb`)
    const {product,region}=(await call(detailRoute)).value
    const card=(await call(GET,'',{ids:'prod_leaf'})).value.products[0]
    assert.deepEqual(region,ctx.region)
    assert.equal(card.cover_video_url,cover)
    assert.equal((await call(GET,'',{category_id:'tennis'})).value.products[0].cover_video_url,cover)
    assertSharedFields(product,card)
    assert.equal(card.favorites_count,248)
    assert.equal(card.sales_channel_id,'sc_second')
    assert.equal(card.region_id,'r')
    assert.equal(card.requires_quote,!ready)
    assert.equal(card.from_price,ready?'25.00':null)
    assert.equal(card.in_stock,ready)
    assert.deepEqual(product.variants.map(v=>v.id),ready?['v_leaf']:[])
    assert.deepEqual(product.options,[{id:'opt',title:'Metal',values:['Gold']}])
    assert.deepEqual(product.tags,[{id:'tag',value:'Rings'}])
    assert.equal(product.categories[0].handle,'tennis')
    assert.equal(product.specifications,'14k gold')
    assert.deepEqual(product.media.map(m=>m.type),['image','video'])
  }
  await pg.exec(`INSERT INTO sales_channel VALUES('sc_first',null,false,'2020-01-01');
    INSERT INTO product_sales_channel VALUES ('prod_leaf','sc_first',null)`)
  for (const [preferred,expected] of [['sc_first','sc_first'],['sc_second','sc_second'],['sc_foreign','sc_first']]) {
    const {product}=(await call(detailRoute,'leaf',{cart_sales_channel_id:preferred},['sc_second','sc_first'])).value
    assert.equal(product.sales_channel_id,expected)
  }
  await pg.exec(`UPDATE product SET metadata=metadata || '{"legacy":{"seckill":{"enabled":true,"price":25,"total":3}}}'::jsonb`)
  const version=saleVersion({}, {enabled:true,price:25,total:3})
  await pg.query(`INSERT INTO d4u_catalog_sale_hold VALUES('a','prod_leaf','v_leaf','cart',$1,2,'held',now()+interval '1 hour',null)`,[version])
  const sale=(await call(detailRoute)).value.product
  assert.equal(sale.sale.remaining,1)
  assert.deepEqual(sale.variants[0].sale,sale.sale)
  await pg.exec("UPDATE region SET deleted_at=now() WHERE currency_code='usd'")
  assert.equal((await call(contextRoute)).code,404)
  assert.equal((await call(GET,'',{ids:'prod_leaf'})).code,404)
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 price sort re-reads bounds when a concurrent import moves two products across the cutoff',async t=>{
  const {pg,scope,get,amounts}=await catalogFixture(t,40,true)
  await pg.exec(`INSERT INTO price SELECT 'set-vp'||i,'usd',i,null FROM generate_series(1,40)i`)
  for (let i=1;i<=40;i++) amounts.set('set-vp'+i,[i,i])
  const pricing = scope.resolve('pricing')
  let imported=false
  scope.resolve=()=>({calculatePrices:async (...args)=>{
    if (!imported) {
      imported=true
      await pg.exec(`UPDATE price SET amount=CASE WHEN price_set_id='set-vp40' THEN 0 ELSE 80 END
        WHERE price_set_id IN ('set-vp40','set-vp1')`)
      amounts.set('set-vp1',[80,80]); amounts.set('set-vp40',[0,0])
    }
    return pricing.calculatePrices(...args)
  }})
  for (const [sort,expected] of [['price',['p40','0.00']],['price-desc',['p1','80.00']]] as const) {
    await pg.exec("UPDATE price SET amount=substring(price_set_id FROM 7)::int")
    for (let i=1;i<=40;i++) amounts.set('set-vp'+i,[i,i])
    imported=false
    assert.deepEqual((await get({sort,limit:1})).products.map(p=>[p.id,p.from_price]),[expected])
  }
})

test('catalog route sorts tag and legacy collection shelves by date then ID independently of menu order',async t=>{
  const {pg,scope}=await catalogFixture(t,5)
  await pg.exec(`UPDATE product SET metadata='{"legacy":{"tag_slugs":["lady"],"brand_slugs":["3d-twine"]}}' WHERE id<>'p5';
    UPDATE product SET created_at='2026-02-01' WHERE id IN ('p1','p2');
    UPDATE product SET created_at='2026-03-01' WHERE id='p5';
    UPDATE product SET metadata=metadata || '{"menu_order":10}' WHERE id='p1';
    UPDATE product SET metadata=metadata || '{"menu_order":5}' WHERE id='p2';
    UPDATE product SET metadata=metadata || '{"menu_order":50}' WHERE id='p3'`)
  async function ids(query: Record<string,string | undefined>) {
    const res:any={json(body){this.body=body}}
    await GET({scope,query,publishable_key_context:{sales_channel_ids:['A']}} as any,res)
    const result=parseCatalogProductsResponse(res.body)
    assert.equal(result.count,4)
    return result.products.map(p=>p.id)
  }
  for (const filter of [{tag:'lady'},{legacy_collection:'3d-twine'}]) {
    assert.deepEqual(await ids(filter),['p3','p1','p2','p4'])
    assert.deepEqual(await ids({...filter,sort:'date'}),['p2','p1','p4','p3'])
    assert.deepEqual(await ids({...filter,sort:'date',offset:'1',limit:'2'}),['p1','p4'])
  }
})

test('header filters, SKU search, fresh pagination and global header sorts hydrate only the exact requested page',async t=>{
  const {pg,reads,get}=await catalogFixture(t,45)
  await pg.exec(`UPDATE product SET metadata='{"legacy":{"id":123,"brand_ids":[7],"tag_slugs":["gift"],"sort":20,"total_sales":50}}' WHERE id='p3';
    UPDATE product SET created_at='2026-02-01' WHERE id IN ('p4','p5','p6','p7');
    UPDATE product SET metadata='{"legacy":{"fresh_drops_weight":99}}' WHERE id='p1';
    UPDATE product SET metadata='{"is_ready_to_ship":true}' WHERE id='p7';
    UPDATE product SET metadata='{"legacy":{"category_slugs":["ready-to-ship"]}}' WHERE id='p6';
    INSERT INTO product_category VALUES('ready',null,true,false,null,'ready-to-ship');
    INSERT INTO product_category_product VALUES('p5','ready');
    INSERT INTO product_tag VALUES('tag-id','gift',null);
    INSERT INTO product_tags VALUES('p10','tag-id');
    UPDATE product_variant SET sku='Gold_%42' WHERE product_id='p10';
    UPDATE product SET description='Has a literal _% too' WHERE id='p11';
    INSERT INTO d4u_content_record VALUES('r','product-reviews','{"reviews":[
      {"product_id":123,"rating":"5","status":"approved"},{"product_id":"p3","rating":3,"status":"approved"},{"product_id":"p3","rating":1,"status":"pending"},
      {"product_id":"p3","rating":1,"status":"approved","parent_id":"reply"},{"product_id":"p12","rating":5,"status":"approved"}]}',null)`)
  const ids = Array.from({length:45},(_,i)=>'p'+(i+1)).sort((a,b)=>b.localeCompare(a))
  const menu = ['p3',...ids.filter(id=>id!=='p3')]
  const byDate = ['p7','p6','p5','p4',...ids.filter(id=>!['p7','p6','p5','p4'].includes(id))]
  const freshIds = byDate.filter(id=>!['p7','p6','p5'].includes(id))
  const cases: [object, string[], number][] = [
    [{},menu.slice(0,24),45],
    [{offset:2,limit:4},menu.slice(2,6),45],
    [{sort:'date',limit:3},byDate.slice(0,3),45],
    [{feed:'fresh',limit:4,sort:'price'},freshIds.slice(0,4),42],
    [{feed:'fresh',limit:12},freshIds.slice(0,12),42],
    [{feed:'fresh'},freshIds.slice(0,24),42],
    [{feed:'fresh',offset:24},freshIds.slice(24),42],
    [{feed:'fresh',offset:42},[],42],
    [{tag:'gift'},['p3','p10'],2],
    [{legacy_collection:'7'},['p3'],1],
    [{q:'gOlD_%'},['p10'],1],
    [{q:'_%'},['p11','p10'],2],
    [{sort:'rating',limit:2},['p12','p3'],45],
    [{sort:'popularity',limit:2},menu.slice(0,2),45],
  ]
  for (const [input,expected,count] of cases) {
    const response=await get(input)
    assert.equal(response.count,count,JSON.stringify(input))
    assert.deepEqual(response.products.map(p=>p.id),expected)
    assert.deepEqual(reads.variants,expected)
    assert.deepEqual(reads.images,expected)
    assert.deepEqual(reads.stock.sort(),expected.map(id=>'v'+id).sort())
    assert.deepEqual(reads.prices.sort(),expected.map(id=>'set-v'+id).sort())
    assert.deepEqual(reads.holds,[])
    if ('sort' in input && input.sort==='rating') {
      assert.equal(response.products[1].rating_avg,4)
      assert.equal(response.products[1].review_count,2)
      assert.equal(reads.reviews.length,46)
    } else {
      assert.deepEqual(reads.reviews.sort(),[...expected,...(expected.includes('p3')?['123']:[])].sort())
    }
  }
})

test('stock from product channels, kits, same-SKU comparison, ranked images and fresh price mutations',async t=>{
  const {pg,reads,get,amounts}=await catalogFixture(t,4)
  await pg.exec(`INSERT INTO product_sales_channel VALUES('p2','B',null),('p3','B',null);
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p4';
    INSERT INTO sales_channel_stock_location VALUES('A','A1',null),('A','A2',null),('B','B1',null);
    INSERT INTO inventory_item SELECT 'item'||id,null FROM product;
    INSERT INTO product_variant_inventory_item SELECT 'link'||id,'v'||id,'item'||id,2,NULL FROM product;
    UPDATE product_variant SET metadata='{"source_stock_status":"outofstock"}' WHERE id IN ('vp1','vp4');
    INSERT INTO inventory_item VALUES('kit-part',null);
    INSERT INTO product_variant_inventory_item VALUES('kit-link','vp3','kit-part',1,null);
    INSERT INTO inventory_level VALUES('itemp1','B1',10,0,null),('itemp2','A1',2,1,null),('itemp2','A2',1,0,null),
      ('itemp3','A1',2,0,null),('kit-part','B1',10,0,null),('itemp4','B1',2,0,null);
    INSERT INTO product_option VALUES('pay','Payment Type',null);
    INSERT INTO product_option_value VALUES('dep','pay','Deposit',null);
    INSERT INTO product_product_option VALUES('p2','pay',null);
    INSERT INTO product_variant VALUES('deposit','p2',null,'Custom','{}',false,false,null),('second','p2',null,'Full','{}',false,false,null);
    INSERT INTO product_variant_option VALUES('deposit','dep');
    INSERT INTO product_variant_price_set VALUES('deposit','dep-set',null),('second','other-set',null);
    INSERT INTO price_set VALUES('dep-set',null),('other-set',null);
    INSERT INTO image VALUES('z','p2','last',5,null),('a','p2','hover',2,null),('b','p2','thumb',1,null),('c','p2','removed',0,now())`)
  amounts.set('dep-set',[1,500]); amounts.set('set-vp2',[20,30]); amounts.set('other-set',[35,200])
  const all=await get({},['A','B'])
  assert.equal(all.count,4)
  assert.deepEqual(all.products.filter(c=>c.in_stock).map(c=>c.id),['p4','p2'])
  const card=all.products.find(c=>c.id==='p2')!
  assert.deepEqual([card.from_price,card.compare_at_price,card.has_price_range,card.hover_image],['20.00','30.00',true,'hover'])
  assert.ok(!reads.prices.includes('dep-set'))
  await pg.exec("UPDATE inventory_level SET reserved_quantity=stocked_quantity WHERE inventory_item_id='itemp2'")
  amounts.set('other-set',[16,19])
  const price=await get({sort:'price',limit:1},['A','B'])
  assert.deepEqual(price.products.map(c=>[c.id,c.from_price,c.compare_at_price,c.has_price_range]),[['p2','16.00','19.00',false]])
  assert.equal(reads.variants.length,4); assert.deepEqual(reads.images,['p2'])
  assert.deepEqual((await get({sort:'price-desc',limit:1},['A','B'])).products.map(c=>c.id),['p4'])
  await pg.exec("UPDATE price_set SET deleted_at=now() WHERE id='set-vp4'")
  const removed=(await get({sort:'price-desc'},['B'])).products.at(-1)!
  assert.deepEqual([removed.id,removed.from_price,removed.requires_quote],['p4',null,true])
})

test('flash and live hydrate metadata-eligible products and recheck price, stock and sale holds',async t=>{
  const {pg,get,reads}=await catalogFixture(t,12)
  const sale={enabled:true,price:25,total:2}
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p1'",[{legacy:{seckill:sale,sale_price_list_id:'list'}}])
  await pg.exec(`UPDATE product_variant SET manage_inventory=false;
    UPDATE product_variant SET metadata='{"sale":{"enabled":true,"price":25,"for_live":true,"total":3}}' WHERE product_id='p2';
    UPDATE product SET metadata='{"legacy":{"seckill":{"enabled":true,"price":25,"end_ts":1}}}' WHERE id='p3';
    UPDATE product_variant SET metadata='{"sale":{"enabled":true,"price":1}}' WHERE product_id='p4'`)
  await pg.query("UPDATE product SET metadata=metadata || $1::jsonb WHERE id IN ('p1','p2')",[{catalog_cover_video:cover}])
  const first=await get({feed:'flash'})
  assert.equal(first.products[0].cover_video_url,cover)
  assert.deepEqual(first.products.map(p=>[p.id,p.sale?.remaining]),[['p1',2]])
  assert.deepEqual(reads.variants.sort(),['p1','p4'])
  assert.deepEqual(reads.images,['p1'])
  assert.deepEqual(reads.holds,['p1'])
  assert.deepEqual((await get({feed:'live'})).products.map(p=>[p.id,p.sale?.remaining,p.cover_video_url]),[['p2',3,cover]])
  assert.deepEqual(reads.variants,['p2'])
  await pg.query(`INSERT INTO d4u_catalog_sale_hold VALUES('a','p1','vp1','cart',$1,1,'held',now()+interval '1 hour',null)`,
    [saleVersion({sale_price_list_id:'list'},sale)])
  assert.equal((await get({feed:'flash'})).products[0].sale?.remaining,1)
  await pg.exec("UPDATE d4u_catalog_sale_hold SET quantity=2")
  assert.equal((await get({feed:'flash'})).count,0)
})

test('bespoke Default SKUs are quote-only, and semi-custom cards use genuine full-payment SKUs even at the same amount',async t=>{
  const {pg,get,reads,amounts}=await catalogFixture(t,5)
  await pg.exec(`INSERT INTO product_category VALUES('hc',null,true,false,null,'high-custom');
    INSERT INTO product_category_product VALUES('p1','hc'),('p2','hc'),('p3','hc');
    UPDATE product SET metadata='{"legacy":{"type":"simple","is_ready_to_ship":false}}' WHERE id IN ('p1','p2');
    UPDATE product SET metadata='{"is_ready_to_ship":true,"legacy":{"is_ready_to_ship":false}}' WHERE id='p3';
    UPDATE product SET metadata='{"legacy":{"is_semi":true}}' WHERE id IN ('p4','p5');
    UPDATE product_variant SET title='Default',manage_inventory=false;
    UPDATE product_variant SET title='no chain / 14k-gold-color / full-payment / brassmoissanites' WHERE product_id='p4';
    UPDATE product_variant SET title='10 / full-payment / brassmoissanitescz / 14k-gold-color' WHERE product_id='p5';
    INSERT INTO product_variant VALUES
      ('cross-deposit','p4',null,'no chain / 14k-gold-color / deposit / brassmoissanites','{}',false,false,null),
      ('ring-deposit','p5',null,'10 / first-deposit / brassmoissanitescz / 14k-gold-color','{}',false,false,null),
      ('option-deposit','p5',null,'Custom','{}',false,false,null);
    INSERT INTO product_option VALUES('pay','Payment Type',null);
    INSERT INTO product_option_value VALUES('dep','pay','deposit',null),('first','pay','First Deposit',null);
    INSERT INTO product_variant_option VALUES('cross-deposit','dep'),('option-deposit','first');
    INSERT INTO product_variant_price_set VALUES('cross-deposit','dep1',null),('ring-deposit','dep2',null),('option-deposit','dep3',null);
    INSERT INTO price_set VALUES('dep1',null),('dep2',null),('dep3',null)`)
  amounts.set('set-vp1',[50,60]); amounts.set('set-vp2',[100,200]); amounts.set('set-vp3',[50,60])
  amounts.set('set-vp4',[100,100]); amounts.set('dep1',[100,900])
  amounts.set('set-vp5',[390,390]); amounts.set('dep2',[100,500]); amounts.set('dep3',[50,500])
  const {products}=await get({sort:'price'})
  assert.deepEqual(products.map(p=>[p.id,p.from_price,p.compare_at_price,p.requires_quote,p.has_price_range]),[
    ['p3','50.00','60.00',false,false],['p4','100.00',null,false,false],['p5','390.00',null,false,false],
    ['p2',null,null,true,false],['p1',null,null,true,false]])
  assert.deepEqual(reads.variants.sort(),['p3','p4','p5'])
  assert.deepEqual(reads.prices.sort(),['set-vp3','set-vp4','set-vp5'])
  await pg.query("INSERT INTO d4u_custom_product_spec(id,product_id,pricing_mode) VALUES ('override','p2','standard')")
  const cards = (await get({sort:'price'})).products
  assert.equal(cards.find(p=>p.id==='p1')?.custom_pricing?.pricing_mode,'custom_quote')
  assert.equal(cards.find(p=>p.id==='p1')?.custom_pricing?.deposit_cents,null)
  assert.equal(cards.find(p=>p.id==='p2')?.from_price,'100.00')
  assert.equal(cards.find(p=>p.id==='p2')?.requires_quote,false)
})

test('global price bounds preserve exact pages, nulls, ID ties and calculated price list results',async t=>{
  const {pg,get,reads,amounts}=await catalogFixture(t,80)
  await pg.exec(`INSERT INTO price SELECT 'set-vp'||i,'usd',i,null FROM generate_series(1,80)i;
    INSERT INTO price VALUES('set-vp1','usd',75,null),('set-vp80','usd',4,null),('set-vp6','usd',5,null);
    DELETE FROM price WHERE price_set_id IN ('set-vp76','set-vp78');
    DELETE FROM product_variant_price_set WHERE price_set_id IN ('set-vp76','set-vp78')`)
  for (let i=1;i<=80;i++) amounts.set('set-vp'+i,[i,i])
  amounts.set('set-vp1',[75,75]); amounts.set('set-vp80',[4,4]); amounts.set('set-vp6',[5,6])
  const source=Array.from({length:80},(_,i)=>{
    const id='p'+(i+1),p=product(id,0)
    const price=amounts.get('set-v'+id)!
    p.variants=[variant('v'+id,['p76','p78'].includes(id)?null:price[0],price[1])]
    return p
  })
  for (const sort of ['price','price-desc']) {
    for (const offset of [0,3,15,73,77,80]) {
      const input={sort,offset,limit:4}
      const result=await get(input)
      assert.equal(result.count,80)
      assert.deepEqual(result.products.map(p=>[p.id,p.from_price]),page(source,input).products.map(p=>[p.id,p.from_price]))
      if (offset < 3) assert.ok(reads.variants.length < 80)
      if (offset === 80) assert.deepEqual(reads.variants,[])
    }
  }
})

test('custom pricing is one batch per page and hides retail variants and editor identity',async t=>{
  const {pg,get,detail,queries,reads}=await catalogFixture(t,4)
  await pg.exec(`INSERT INTO d4u_custom_product_spec(id,product_id,pricing_mode,deposit_cents,updated_by,metadata) VALUES
      ('1','p1','custom_quote',5000,'private-editor','{"internal":1}'),('2','p2','standard',null,'admin',null)`)
  for (const query of [{},{sort:'price'},{q:'Product'},{feed:'fresh'}]) {
    const before = queries.callCount()
    const result = await get(query)
    const batches = queries.calls.slice(before).filter(call=>String(call.arguments[0]).includes('FROM d4u_custom_product_spec\n'))
    assert.equal(batches.length,1)
    assert.deepEqual(parseCatalogProductsResponse(result),result)
    const byId = Object.fromEntries(result.products.map(p=>[p.id,p]))
    assert.deepEqual(reads.prices.sort(),['set-vp2','set-vp3','set-vp4'])
    assert.equal(byId.p1.requires_quote,true)
    assert.equal(byId.p1.from_price,null)
    assert.equal(byId.p1.compare_at_price,null)
    assert.equal(byId.p1.custom_pricing?.deposit_cents,5000)
    assert.equal(byId.p2.requires_quote,false)
    assert.equal(byId.p2.from_price,'25.00')
    assert.equal(byId.p2.custom_pricing,null)
    assert.equal(byId.p4.custom_pricing,null)
    assert.doesNotMatch(JSON.stringify(result),/private-editor|updated_by|internal/)
  }
  const quote = (await detail('p1')).data.product
  assert.equal(quote.custom_pricing.deposit_cents,5000)
  assert.deepEqual(quote.variants,[])
  assert.equal((await detail('p2')).data.product.variants[0].price,'25.00')
})

test('standard and custom detail projections exclude catalog_cover_video even when legacy.video or legacy.gallery_images shares the same URL or RFC 3986 encoded equivalent',async t=>{
  const {pg,get,detail}=await catalogFixture(t,6)
  const img='https://img.365d4u.com/c365/photo.jpg'
  const otherDetail='https://img.365d4u.com/c365/other-detail.mp4'
  const uppercaseCover='https://IMG.3654U.TOP/test_c365/medusa/catalog.mp4'
  const encodedCover='https://img.3654u.top/test_c365/medusa/%63atalog.mp4'
  const distinctCaseVideo='https://img.3654u.top/test_c365/medusa/Catalog.mp4'
  await pg.exec(`INSERT INTO product_category VALUES('hc',null,true,false,null,'high-custom','High Custom',0,'{}');
    INSERT INTO product_category_product VALUES('p2','hc'),('p4','hc'),('p6','hc');
    UPDATE product SET thumbnail='${img}' WHERE id IN ('p1','p2','p3','p4','p5','p6');
    UPDATE product_variant SET manage_inventory=false;`)
  await upsertProductSpec(pg,{product_id:'p2',pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'staff'})
  await upsertProductSpec(pg,{product_id:'p4',pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'staff'})
  await upsertProductSpec(pg,{product_id:'p6',pricing_mode:'custom_quote',deposit_cents:5000,updated_by:'staff'})

  // p1 (standard): legacy.video matches catalog_cover_video (with uppercase host)
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p1'",[{
    catalog_cover_video:cover,
    legacy:{video:uppercaseCover,video_width:1080,video_height:1920},
  }])
  // p2 (custom quote): legacy.video matches catalog_cover_video via RFC 3986 %63 encoding
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p2'",[{
    catalog_cover_video:cover,
    legacy:{video:encodedCover,video_width:1080,video_height:1920},
  }])
  // p3 (standard): no legacy.video, but legacy.gallery_images contains RFC 3986 %63 encoded cover video
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p3'",[{
    catalog_cover_video:cover,
    legacy:{gallery_images:[{type:'video',url:encodedCover,width:1080,height:1920},{type:'image',url:img}]},
  }])
  // p4 (custom quote): legacy.gallery_images contains BOTH same-URL cover video AND distinct detail video
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p4'",[{
    catalog_cover_video:cover,
    legacy:{gallery_images:[{type:'video',url:encodedCover,width:1080,height:1920},{type:'video',url:otherDetail,width:720,height:1280},{type:'image',url:img}]},
  }])
  // p5 (standard): legacy.video uses %63 encoding while cover is plain, AND legacy.gallery_images also has plain cover
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p5'",[{
    catalog_cover_video:encodedCover,
    legacy:{video:cover,gallery_images:[{type:'video',url:cover},{type:'image',url:img}]},
  }])
  // p6 (custom quote): distinct path case (Catalog.mp4 vs catalog.mp4) MUST be preserved as detail video
  await pg.query("UPDATE product SET metadata=$1 WHERE id='p6'",[{
    catalog_cover_video:cover,
    legacy:{video:distinctCaseVideo,video_width:720,video_height:1280},
  }])

  // Listing cards still project cover_video_url
  const listing = await get({})
  for (const card of listing.products) {
    assert.ok(card.cover_video_url)
  }

  for (const [handle,expectQuote,expectedVideo] of [
    ['p1',false,null],
    ['p2',true,null],
    ['p3',false,null],
    ['p4',true,otherDetail],
    ['p5',false,null],
    ['p6',true,distinctCaseVideo],
  ] as const) {
    const res = await detail(handle)
    assert.equal(res.code,200)
    const prod = res.data.product
    assert.equal(prod.requires_quote,expectQuote)
    assert.equal('cover_video_url' in prod,false)
    assert.equal(prod.video_url,expectedVideo)
    if (!expectedVideo) {
      assert.equal(prod.video_width,null)
      assert.equal(prod.video_height,null)
    }
    assert.equal(
      prod.media.some((m:{url:string})=>m.url===cover || m.url===encodedCover),
      false,
      `${handle} detail media MUST NOT include cover video or encoded equivalent`
    )
    assert.equal(JSON.stringify(prod).includes(cover),false)
    assert.equal(JSON.stringify(prod).includes(encodedCover),false)
    if (expectedVideo) {
      assert.equal(prod.media.some((m:{type:string;url:string})=>m.type==='video'&&m.url===expectedVideo),true)
    } else {
      assert.equal(prod.media.some((m:{type:string})=>m.type==='video'),false)
    }
  }
})

import { catalogList, parseSelection, storefrontConfig } from '../src/lib/catalog-cli/landing-catalog'
import { resolveBlocks, waterfallQuery } from '../src/lib/catalog-cli/landing-snapshot'

test('landing catalog keeps requested order and placeholders, scopes facets, sanitizes media and deduplicates before paging',async t=>{
  const {pg,scope} = await catalogFixture(t,10)
  const ctx = { scope,channel:'A',region:'r',regionName:'United States',currency:'usd' }
  await pg.exec(`CREATE TABLE product_collection(id text,title text,handle text,deleted_at timestamptz);
    INSERT INTO product_collection VALUES ('c','Summer','summer',null);
    UPDATE product SET thumbnail='https://img.3654u.top/test/1.jpg',
      metadata='{"image_width":400,"image_height":500,"catalog_cover_video_width":420,"catalog_cover_video_height":820,"legacy":{"video":"https://img.3654u.top/test/b.mp4","video_width":1900,"video_height":1000},"internal_note":"secret","catalog_cover_video":"https://img.3654u.top/test/a.mp4"}';
    UPDATE product SET status='draft',title='private' WHERE id='p2';
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p3';
    UPDATE product_variant SET manage_inventory=false WHERE product_id<>'p1';
    INSERT INTO product_category VALUES('cat',null,true,false,null,'rings','Rings',1);
    INSERT INTO product_tag VALUES('tag','Gold');
    INSERT INTO product_category_product SELECT id,'cat' FROM product;
    INSERT INTO product_tags SELECT id,'tag' FROM product;
    INSERT INTO image VALUES ('a','p1','https://other.test/private.jpg',0,null);
    INSERT INTO d4u_content_record VALUES ('a','homepage_settings',
      '{"data":{"top_ads":[{"text":"New","link_url":"//other.test"},{"text":"Sale","link_url":"/shop"}],"internal_note":"secret"}}',null)`)
  const config = await storefrontConfig(ctx)
  assert.deepEqual(config.navigation.announcements,[{text:'New',href:null},{text:'Sale',href:'/shop'}])
  assert.doesNotMatch(JSON.stringify(config),/secret|other.test/)
  for (const key of ['handles','ids']) {
    const page = await catalogList(ctx,parseSelection({ [key]:'p3,p2,p4,p0,p1,p4' }))
    assert.deepEqual(page.products.map(p=>p.availability_status),['channel_unavailable','unpublished','available','not_found','out_of_stock','available'])
    assert.equal(page.unavailable_items.length,4)
    assert.doesNotMatch(JSON.stringify(page),/secret|private|other.test/)
    const item = page.products[4]
    assert('href' in item)
    assert.equal(item.href,'/product/p1')
    assert.equal(item.price_cents,2500)
    assert.equal(item.image_width,400)
    assert.deepEqual([item.cover_video_width,item.cover_video_height,item.detail_video_width,item.video_width,item.video_height],[420,820,1900,1900,1000])
    assert.equal(item.cover_video_url,'https://img.3654u.top/test/a.mp4')
    assert.equal(item.collections[0].handle,'summer')
  }
  const blocks = await resolveBlocks(ctx,{ key:'ab',blocks:[
    { type:'stories',handles:['p1','p4'] }, { type:'waterfall',category_handle:'rings',tag_ids:['tag'],limit:4 },
  ] },waterfallQuery({ waterfall_page:'2',waterfall_sort:'price_asc',waterfall_category_id:'cat',waterfall_tag_id:'tag' }))
  const grid=blocks[1]
  assert(grid.type==='waterfall')
  assert.deepEqual(grid.excluded_ids,['p1','p4'])
  assert.equal(grid.total_count,6)
  assert.equal(grid.products.length,2)
  assert(grid.products.every(p=>!grid.excluded_ids.includes(p.id)))
  assert.equal(grid.filters.categories[0].name,'Rings')
  assert.equal(grid.filters.tags[0].value,'Gold')
  assert.throws(()=>parseSelection({ handles:'a,b',ids:'c' }))
  assert.throws(()=>parseSelection({ limit:'101' }))
})
