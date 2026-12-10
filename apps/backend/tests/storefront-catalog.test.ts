import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogPage, storefrontCatalog } from '../src/lib/storefront-catalog'
import { database } from '../src/modules/payment-shared/security'
import { parseCatalogProductsQuery } from '../src/shared/contracts'
import { PGlite } from '@electric-sql/pglite'
import { GET } from '../src/api/store/catalog/products/route'

const variant = (id: string,price: number | null,original=price) => ({id,title:'Full',metadata:{},options:[],
  calculated_price:{calculated_amount:price,original_amount:original},manage_inventory:false})
const product = (id:string,price:number) => ({id,title:id,handle:id,metadata:{},created_at:'2026-01-01',categories:[],
  variants:[variant(id+'v',price)],images:[],options:[],tags:[]}) as any
const page = (p:any[],input:any={},reviews:any[]=[])=>catalogPage(p,reviews,'usd',parseCatalogProductsQuery(input))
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
  const all=[p,q,z], ratings=[{product_id:123,rating:5},{product_id:'a',rating:3},{product_id:'b',rating:2},{product_id:'b',rating:1,parent_id:1}]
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
test('fresh caps at twelve and flash/live require a priced, available, unexpired offer',()=>{
  const all=Array.from({length:16},(_,i)=>product(String(i).padStart(2,'0'),10))
  all[15].metadata.is_ready_to_ship=true
  all[14].categories=[{handle:'ready-to-ship',is_active:true}]
  assert.equal(page(all,{feed:'fresh'}).count,12)
  assert.equal(page(all,{feed:'fresh'}).products[0].id,'13')
  for(let i=0;i<4;i++) {
    all[i].metadata.legacy={seckill:{enabled:true,price:10,total:i===3?0:1,for_live:i===1,end_ts:i===2?1:0}}
    all[i].variants[0].calculated_price.original_amount=20
  }
  assert.deepEqual(page(all,{feed:'flash'}).products.map(c=>c.id),['00'])
  assert.deepEqual(page(all,{feed:'live'}).products.map(c=>c.id),['01'])
})
test('native products ignore orphan reviews and sort finite ranks ahead of invalid values',()=>{
  const native = product('z-new',10), ranked = product('a-ranked',10)
  delete native.variants
  native.metadata = {menu_order:'broken',total_sales:'Infinity'}
  ranked.metadata = {legacy:{id:0,sort:3,total_sales:5}}
  const reviews = [undefined,null,'','undefined','null',0].map(product_id=>({product_id,rating:5}))
  for (const sort of ['menu_order','popularity']) {
    const {products} = page([native,ranked],{sort},reviews)
    assert.deepEqual(products.map(p=>[p.id,p.review_count]),[['a-ranked',1],['z-new',0]])
  }
  assert.equal(page([native],{q:'new'}).products[0].requires_quote,true)
  native.metadata.legacy = {id:''}
  assert.equal(page([native],{},reviews).products[0].rating_avg,null)
})
test('catalog route SQL scopes over 2,000 native products to PK channels, visible subtree and collection before pagination',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  const url='postgres://catalog-route-fixture'
  process.env.DATABASE_URL=url
  t.mock.method(database(url),'query',pg.query.bind(pg))
  await pg.exec(`CREATE TABLE region(id text,currency_code text,created_at timestamptz,deleted_at timestamptz);
    INSERT INTO region VALUES('r','usd',now(),null);
    CREATE TABLE product(id text,status text,collection_id text,deleted_at timestamptz);
    CREATE TABLE product_sales_channel(product_id text,sales_channel_id text,deleted_at timestamptz);
    CREATE TABLE product_category(id text,parent_category_id text,is_active boolean,is_internal boolean,deleted_at timestamptz);
    CREATE TABLE product_category_product(product_id text,product_category_id text);
    CREATE TABLE d4u_content_record(id text,key text,payload jsonb,deleted_at timestamptz);
    CREATE TABLE d4u_storefront_checkout_attempt(id text,state text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE d4u_catalog_sale_hold(attempt_id text,product_id text,variant_id text,cart_id text,sale_version text,quantity int,status text,expires_at timestamptz,deleted_at timestamptz);
    CREATE TABLE order_cart(cart_id text,order_id text,deleted_at timestamptz);
    INSERT INTO product_category VALUES('root',null,true,false,null),('child','root',true,false,null),('private','root',true,true,null);
    INSERT INTO product SELECT 'p'||i,'published','c',NULL FROM generate_series(1,2010)i;
    INSERT INTO product_sales_channel SELECT id,'A',NULL FROM product;
    UPDATE product_sales_channel SET sales_channel_id='B' WHERE product_id='p1';
    UPDATE product SET status='draft' WHERE id='p2';
    INSERT INTO product_category_product VALUES ('p3','child'),('p4','private')`)
  let calls=0
  const scope:any={resolve:()=>({graph:async ({filters})=>{calls++; return {data:filters.id.map(id=>({...product(id,25),sales_channels:[{id:id==='p1'?'B':'A'}]}))}}})}
  const result=await storefrontCatalog(scope,['A'],parseCatalogProductsQuery({offset:2000}))
  assert.equal(result?.count,2008); assert.equal(result.products.length,8); assert.equal(calls,9)
  const res:any={status(code){this.code=code;return this},json(data){this.data=data}}
  const req:any={scope,publishable_key_context:{sales_channel_ids:['A']},query:{collection_id:'c',category_id:'root'}}
  await GET(req,res); assert.deepEqual(res.data.products.map(p=>p.id),['p3'])
  await GET({...req,publishable_key_context:{sales_channel_ids:['B']},query:{}},res)
  assert.deepEqual(res.data.products.map(p=>p.id),['p1'])
  await GET({...req,query:{sort:'unknown'}},res); assert.equal(res.code,400)
})
