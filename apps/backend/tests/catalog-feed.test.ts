import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogFeed, feedItems, type FeedProduct } from '../src/lib/catalog-feed'
import { metaProductContentId } from '../src/shared/contracts'
import { capturedPurchases } from '../src/lib/tracking/native'
import { pricedVariants } from '../src/lib/storefront-pricing'

const now = Date.parse('2026-12-22T00:00:00Z')
const img = 'https://img.3654u.top/catalog/'
const product: FeedProduct = {
  id:'prod_01',status:'published',title:'<b>Cuban &amp; Rope</b>',handle:'cuban-rope',
  description:'<p>A &amp; B &nbsp; &#34;gold&#34;&#x1f4a0;</p><!-- private --><script>bad()</script>'+
    '<style>hide</style>\u0000\u000b\ud800\uffff  Chain',metadata:{legacy:{is_ready_to_ship:true}},
  channel_ids:['sc_1'],category_handles:['chains'],categories:[{name:'Chains',handle:'chains'}],
  thumbnail:img+'main.jpg',images:[img+'main.jpg',img+'view.WEBP'],
}
const variant = {
  id:'variant_01',title:'Gold / 18"',sku:'WP-1',manage_inventory:false,
  calculated_price:{calculated_amount:159,original_amount:199,currency_code:'usd'},
  options:[{option:{title:'Metal Color'},value:'<b>Yellow Gold</b>'},{option:{title:'Chain Length'},value:'18"'},
    {option:{title:'Material'},value:'14K Gold'}],
}
const read = (p:Partial<FeedProduct>={},v:Partial<Parameters<typeof feedItems>[1][number]>={}) =>
  feedItems({...product,...p},[{...variant,...v}],now)

test('exact public projection, active vs regular USD, XML-safe plain text, IDs shared with the receipt',()=>{
  const [item] = read()
  assert.deepEqual(item,{
    id:'variant_01',item_group_id:'prod_01',title:'Cuban & Rope',description:'A & B "gold"💠 Chain',
    link:'https://www.365d4u.com/product/cuban-rope',image_link:img+'main.jpg',additional_image_links:[img+'view.WEBP'],
    brand:'365D4U',condition:'new',availability:'in stock',price:'199.00 USD',sale_price:'159.00 USD',
    google_product_category:'Apparel & Accessories > Jewelry > Necklaces',product_type:'Ready to Ship > Chains',
    size:'18"',material:'14K Gold',color:'Yellow Gold',sku:'WP-1',
  })
  assert.equal(metaProductContentId(item.id,item.sku),item.id)
  const [purchase] = capturedPurchases({id:'order_1',currency_code:'usd',
    items:[{id:'line',variant_id:item.id,variant_sku:item.sku,quantity:1,unit_price:159}],
    payment_collections:[{payments:[{id:'payment',currency_code:'usd',captured_at:new Date(),
      captures:[{amount:159}],refunds:[]}]}]},'standard')
  assert.deepEqual(purchase.content_ids,[item.id])
  for (const original_amount of [undefined,null,0,5,159]) {
    const [regular] = read({},{calculated_price:{calculated_amount:'159.0000',original_amount}})
    assert.equal(regular.price,'159.00 USD')
    assert.equal('sale_price' in regular,false)
  }
  for (const calculated_amount of [undefined,null,'',0,-1,NaN,Infinity,'1.999','garbage',true,[1],'0xFF'])
    assert.deepEqual(read({},{calculated_price:{calculated_amount}}),[])
  assert.deepEqual(read({},{calculated_price:{...variant.calculated_price,currency_code:'eur'}}),[])
})

test('only explicit ready-to-ship products can enter, never quote, mixed, hidden or placeholder products',()=>{
  for (const patch of [
    {status:'draft'},{status:'rejected'},{deleted_at:'today'},{channel_ids:[]},{id:'a'.repeat(51)},
    {handle:'d4u-custom-jewelry-generic'},{handle:'../secret'},{handle:'x?token=123'},{title:'First deposit'},
    {handle:'a'.repeat(161)},{handle:'secret_xyz'},{metadata:{is_ready_to_ship:true,legacy:{is_semi_custom:'1'}}},
    {product_spec:{pricing_mode:'custom_quote'}},{metadata:{}},{metadata:{is_ready_to_ship:false,legacy:{is_ready_to_ship:true}}},
    {metadata:{is_ready_to_ship:true,requires_quote:true},product_spec:{pricing_mode:'standard'}},
    {metadata:{is_ready_to_ship:true,legacy:{is_semi:true}}},{metadata:{is_ready_to_ship:true,semi_deposit:true}},
    {categories:[],category_handles:[],metadata:{is_ready_to_ship:true,legacy:{category_slugs:['high-custom']}}},
    {metadata:{is_ready_to_ship:true,product_classification:'physical_custom_jewelry'}},
    {category_handles:['ready-to-ship','high-custom']},{category_handles:['semi-custom']},
  ]) assert.deepEqual(read(patch),[],JSON.stringify(patch))
  assert.equal(read({metadata:{},category_handles:['chains','ready-to-ship']}).length,1)
  assert.equal(read({categories:[],category_handles:[],metadata:{legacy:{category_slugs:['ready-to-ship']}}}).length,1)
  assert.equal(read({metadata:{is_ready_to_ship:true,legacy:{category_slugs:['high-custom']}}}).length,1)
  assert.equal(read({categories:[],category_handles:[],product_spec:{pricing_mode:'standard'},
    metadata:{is_ready_to_ship:true,legacy:{category_slugs:['high-custom']}}}).length,1)
})

test('deposit fragments, dirty variants and non-standard SKUs cannot masquerade as retail offers',()=>{
  for (const patch of [
    {sku:'CUSTOM-JEWELRY-GENERIC'},{sku:'first_deposit-100'},{deleted_at:'today'},{id:'secret_abc'},
    {title:'Gold / First Deposit $50'},{title:'Deposit 1 of 3'},{title:'semi-custom'},{title:'Custom Quote'},
    {options:[{option:{title:'Type'},value:'Partial Deposit $100'}]},{metadata:{requires_quote:true}},
    {metadata:{is_semi:true}},{metadata:{legacy:{semi_deposit:'yes'}}},
    {metadata:{catalog_pricing:{title:'50% deposit'}}},{metadata:{catalog_pricing:{options:{Pay:'first deposit'}}}},
    {metadata:{product_classification:'physical_custom_jewelry'}},
  ]) assert.deepEqual(read({},patch),[],JSON.stringify(patch))
  assert.equal(read({},{sku:null,calculated_price:{calculated_amount:50}})[0].id,'variant_01')
})

test('public HTTPS images only, primary fallback, distinct ranked images and ten extras',()=>{
  const invalid = ['clip.mp4','clip.MOV','clip.webm','clip.m3u8','clip.m4v','data.svg','x.jpg?token=leak',
    'x.exe','x.gif.mp4','pending-media/a.jpg','medusa-private/a.png','customer%40example.com.jpg',
    'pending-video/a.jpg','secret_abc.jpg','%74oken_123.jpg','%2540.jpg'].map(x=>img+x).concat(['http://img.3654u.top/a.jpg','https://other.test/x.jpg',
      'https://user:private@img.3654u.top/a.jpeg','javascript:alert(1)'])
  assert.deepEqual(read({thumbnail:invalid[0],images:invalid,gallery:[{type:'video',url:img+'poster.jpg'}]}),[])
  const images = Array.from({length:15},(_,i)=>img+i+'.png')
  const [item] = read({thumbnail:null,images:[...invalid,images[0],...images]})
  assert.equal(item.image_link,images[0])
  assert.deepEqual(item.additional_image_links,images.slice(1,11))
  assert.equal(read({thumbnail:null,images:[],gallery:[{type:'image',url:img+'alt.jpeg'}]})[0].image_link,img+'alt.jpeg')
})

test('timestamped CDN images survive while phone-like references stay out of handles, SKUs and text',()=>{
  const images = [
    'https://img.3654u.top/c365/2025/12/20260413-101129-scaled.jpg',
    'https://img.3654u.top/c365/2025/10/20251022-101954-1.jpg',
    'https://img.3654u.top/c365/2025/11/1763000000000-ring.jpg',
    'https://img.3654u.top/c365/2026/03/20260315143022.jpg',
  ]
  const [item] = read({thumbnail:null,images,description:'212-555-0101'},{sku:'212-555-0101'})
  assert.equal(item.image_link,images[0])
  assert.deepEqual(item.additional_image_links,images.slice(1))
  assert.equal(item.sku,undefined)
  assert.equal(item.description,'Cuban & Rope — Ready-to-ship jewelry by 365D4U.')
  assert.deepEqual(read({handle:'ring-212-555-0101'}),[])
})

test('only surviving retail variants determine whether the title needs an option suffix',()=>{
  const rows = feedItems(product,[variant,{...variant,id:'variant_02',metadata:{is_semi:true}},
    {...variant,id:'variant_03',calculated_price:{calculated_amount:0}}],now)
  assert.deepEqual(rows.map(i=>i.title),['Cuban & Rope'])
})

test('inventory, source stock, backorders and a single selected channel mirror the storefront',()=>{
  assert.equal(read({},{manage_inventory:true,inventory_quantity:0})[0].availability,'out of stock')
  assert.equal(read({},{manage_inventory:true,inventory_quantity:2})[0].availability,'in stock')
  const metadata = {source_stock_status:'outofstock'}
  assert.equal(read({},{metadata})[0].availability,'out of stock')
  assert.equal(read({},{metadata,allow_backorder:true})[0].availability,'in stock')
  assert.equal(read({},{metadata,manage_inventory:true,inventory_quantity:2})[0].availability,'in stock')
  assert.equal(read({},{metadata,manage_inventory:true,inventory_quantity:0})[0].availability,'out of stock')
  const managed = {...variant,manage_inventory:true}
  for (const sales_channel_id of [undefined,'b']) {
    const allOut = pricedVariants({...product,channel_ids:['a','b'],sales_channel_id},[managed],[],'usd',now,new Set())
    assert.equal(allOut.channel,sales_channel_id ?? 'a')
    assert.deepEqual(allOut.available,[])
  }
  const rows = feedItems({...product,channel_ids:['a','b']},[managed,{...managed,id:'variant_02'}],now,
    new Set(['a/variant_01','b/variant_02']))
  assert.deepEqual(rows.map(i=>i.availability),['in stock','out of stock'])
})

test('expired and exhausted campaigns are excluded, catalog items sort by ID and group by parent',()=>{
  for (const sale of [{total:0},{end_ts:1},{enabled:false}]) {
    assert.deepEqual(read({metadata:{is_ready_to_ship:true,legacy:{seckill:{enabled:true,price:159,...sale}}}}),[])
  }
  const items = feedItems(product,[variant,{...variant,id:'variant_02',title:'Cuban & Rope – White',sku:null}],now)
  assert.deepEqual(items.map(i=>i.title),['Cuban & Rope – Gold / 18"','Cuban & Rope – White'])
  const result = catalogFeed([...items].reverse(),now)
  assert.throws(()=>catalogFeed([...items,...items],now),/Duplicate/)
  assert.deepEqual(result,{generated_at:'2026-12-22T00:00:00.000Z',currency:'USD',item_count:2,product_count:1,
    id_scheme:{id:'variant_id',item_group_id:'product_id',content_type:'product'},items})
})

test('jewelry taxonomy, text limits, private text fallback and UTF-8 boundaries',()=>{
  for (const [title,leaf] of [['Earrings','Earrings'],['Ring','Rings'],['Watch','Watches'],['Bangle','Bracelets'],
    ['Charm','Charms & Pendants'],['Pendant','Charms & Pendants'],['Chain','Necklaces'],['Jewelry','']]) {
    const [item] = read({title,categories:[]})
    assert.equal(item.google_product_category,'Apparel & Accessories > Jewelry'+(leaf ? ' > '+leaf : ''))
  }
  const [long] = read({title:'💎'.repeat(180),description:'💎'.repeat(6000)})
  assert.equal([...long.title].length,150)
  assert.equal([...long.description].length,5000)
  const options = ['Color','Size','Metal'].map(title=>({option:{title},value:'💎'.repeat(100)}))
  const [multi] = feedItems({...product,title:long.title},[{...variant,options,title:'Default'},{...variant,id:'variant_02'}],now)
  assert.equal([...multi.title].length,150)
  for (const description of ['<script>bad()</script>','&lt;style&gt;bad&lt;/style&gt;','buyer@example.test',
    'token=secret','123-456-7890','+1 (212) 555-0101','<script>unclosed']) {
    const [safe] = read({description},{sku:'buyer@example.test'})
    assert.equal(safe.description,'Cuban & Rope — Ready-to-ship jewelry by 365D4U.')
    assert.equal('sku' in safe,false)
  }
})
