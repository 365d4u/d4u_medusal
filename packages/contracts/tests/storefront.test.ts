import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StorefrontInputError,parseActiveCartQuery,parseCatalogProductCard,parseCatalogProductsResponse,parseStorefrontCheckoutCompleteResponse,parseCatalogProductsQuery,parseAttributionV1,parseStorefrontCheckoutAttemptInput,parseWishlistResult,storefrontCartRevisionPayload } from '../src'

test('active cart accepts only a single optional sales channel and never an owner or projection',()=>{
  assert.deepEqual(parseActiveCartQuery({}),{})
  assert.deepEqual(parseActiveCartQuery({sales_channel_id:'sc_a'}),{sales_channel_id:'sc_a'})
  for (const value of [{customer_id:'other'},{fields:'*'},{sales_channel_id:['sc_a']},{sales_channel_id:' '}])
    assert.throws(()=>parseActiveCartQuery(value))
})

test('catalog query is bounded, strict and preserves the six sorts and three feeds',()=>{
  assert.deepEqual(parseCatalogProductsQuery({}),{limit:24,offset:0})
  for (const sort of ['menu_order','rating','price','price-desc','date','popularity'])
    for (const feed of ['fresh','flash','live']) assert.equal(parseCatalogProductsQuery({sort,feed,limit:'100',offset:'100000'}).feed,feed)
  for (const value of [{q:'x'.repeat(121)},{limit:0},{limit:101},{offset:100001},{offset:-1},{q:['sku']},{sort:'wrong'},{fields:'*'},{limit:null}])
    assert.throws(()=>parseCatalogProductsQuery(value))
})
test('checkout request accepts only the controlled profile and cart quote',()=>{
  const input = {cart_id:'cart_a',cart_revision:'rev',provider_id:'provider'}
  assert.equal(parseStorefrontCheckoutAttemptInput(input).return_profile,'next_storefront')
  for (const key of ['amount','origin','return_url','signValue','return_profile','payment_collection_id'])
    assert.throws(()=>parseStorefrontCheckoutAttemptInput({...input,[key]:'untrusted'}))
})
test('attribution strips controls, validates both touchpoints, paths and timestamps',()=>{
  assert.deepEqual(parseAttributionV1({first_touch:{utm_id:'a\u0000b',landing_path:'/shop'},last_touch:{gclid:'click'}}),
    {first_touch:{utm_id:'ab',landing_path:'/shop'},last_touch:{gclid:'click'}})
  for (const input of [{other:{}},{last_touch:{cookie:'pii'}},{first_touch:{landing_path:'/shop?q=1'}},
    {first_touch:{landing_path:'//other.com'}},{last_touch:{utm_content:'x'.repeat(257)}},{first_touch:{captured_at:'yesterday'}}])
    assert.throws(()=>parseAttributionV1(input))
  for (const family of ['pay','payit','account','checkout','share-collection','invoices'])
    for (const path of ['/'+family,'/Shop/%2e%2e/'+family.toUpperCase()+'/private','/'+family+'%2fprivate'])
      for (const touch of ['first_touch','last_touch']) assert.throws(()=>parseAttributionV1({[touch]:{landing_path:path}}))
  for (const path of ['/payday','/shop/../rings','/summer%20sale'])
    assert.ok(parseAttributionV1({first_touch:{landing_path:path}}).first_touch)
})
test('checkout quote revision material is stable across native collection order and decimal representations',()=>{
  const cart = {id:'a',region_id:'r',sales_channel_id:'ch',currency_code:'usd',total:100,shipping_methods:[],
    items:[{id:'b',variant_id:'v',quantity:2,unit_price:10},{id:'a',variant_id:'w',quantity:1,unit_price:80}]}
  const before = storefrontCartRevisionPayload(cart)
  assert.equal(before,storefrontCartRevisionPayload({...cart,total:'100.000000000000000000',items:[...cart.items].reverse()}))
  assert.notEqual(before,storefrontCartRevisionPayload({...cart,promotions:[{code:'discount'}]}))
  assert.equal(before,storefrontCartRevisionPayload({...cart,promotions:[{code:null},{code:'  '},{code:''}]}))
  assert.notEqual(storefrontCartRevisionPayload({...cart,promotions:[{code:'A'},{code:'a'}]}),
    storefrontCartRevisionPayload({...cart,promotions:[{code:'A'}]}))
})

test('batch product IDs strictly validate, bound raw cardinality and return up to fifty by default',()=>{
  const ids = Array.from({length:50},(_,i)=>'prod_'+i)
  assert.deepEqual(parseCatalogProductsQuery({ids:ids.join(',')}),{ids,limit:50,offset:0})
  for (const ids of ['','prod_x,','prod_x,prod_ x','wrong',Array(51).fill('prod_1').join(','),['prod_x']])
    assert.throws(()=>parseCatalogProductsQuery({ids}))
  assert.throws(()=>parseCatalogProductsQuery({ids:'prod_x',region_id:'r'}))
})

const legacyCard={id:'p',sales_channel_id:'sc_a',region_id:'reg_a',handle:'h',title:'Title',subtitle:null,thumbnail:null,hover_image:null,currency_code:'usd',
  from_price:'10.00',compare_at_price:null,has_price_range:false,is_ready_to_ship:true,requires_quote:false,
  in_stock:true,sale:null,rating_avg:null,review_count:0,category_handles:[],created_at:'2026-01-01T00:00:00Z'}
const card={...legacyCard,favorites_count:0,custom_pricing:null,video_url:null,video_width:null,video_height:null}

test('favorites are non-negative integers, defaulting only missing catalog counts to zero',()=>{
  const saved={ids:['prod_1'],saved:true}
  assert.equal(parseCatalogProductCard(legacyCard).favorites_count,0)
  assert.deepEqual(parseWishlistResult(saved),saved)
  for (const favorites_count of [0,248,Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseCatalogProductCard({...card,favorites_count}).favorites_count,favorites_count)
    assert.deepEqual(parseWishlistResult({...saved,favorites_count}),{...saved,favorites_count})
  }
  for (const favorites_count of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'2',true,null,[]]) {
    assert.throws(()=>parseCatalogProductCard({...card,favorites_count}),StorefrontInputError)
    assert.throws(()=>parseWishlistResult({...saved,favorites_count}),StorefrontInputError)
  }
})

test('quote cards default missing or null pricing to a public quote and normalize single estimates',()=>{
  const quote={...legacyCard,requires_quote:true,from_price:null}
  const expected={pricing_mode:'custom_quote',currency_code:'usd',deposit_cents:null,estimated_total_min_cents:null,
    estimated_total_max_cents:null,estimated_price_note:null,self_serve_deposit_enabled:false}
  assert.deepEqual(parseCatalogProductCard(quote).custom_pricing,expected)
  assert.deepEqual(parseCatalogProductCard({...quote,custom_pricing:null}).custom_pricing,expected)
  const custom_pricing={pricing_mode:'custom_quote',estimated_total_max_cents:120000,updated_by:'private'}
  assert.deepEqual(parseCatalogProductCard({...quote,custom_pricing}).custom_pricing,
    {...expected,estimated_total_min_cents:120000,estimated_total_max_cents:120000})
})

test('inconsistent or invalid card pricing always raises a storefront input error',()=>{
  const quote={pricing_mode:'custom_quote'}
  for (const input of [
    {...card,custom_pricing:quote},
    ...[{},[],false,{pricing_mode:'standard'},{...quote,deposit_cents:0},{...quote,currency_code:'us'},
      {...quote,estimated_total_min_cents:9,estimated_total_max_cents:8}]
      .map(custom_pricing=>({...card,requires_quote:true,from_price:null,custom_pricing})),
  ]) assert.throws(()=>parseCatalogProductCard(input),
    (error:unknown)=>error instanceof StorefrontInputError && error.message==='Invalid custom_pricing')
})

test('catalog covers are optional, trusted MP4s independent of the original video and dimensions',()=>{
  const cover_video_url='https://img.365d4u.com/catalog/cover.MP4'
  const both={...card,cover_video_url,video_url:'https://img.3654u.top/detail.webm',video_width:720,video_height:1280}
  const page={products:[both,{...card,cover_video_url:null},card],count:3,offset:0,limit:10}
  assert.deepEqual(parseCatalogProductsResponse(page),page)
  assert.deepEqual(parseCatalogProductCard({...card,cover_video_url,video_width:64,video_height:64}),{...card,cover_video_url})
  for(const value of ['',false,[],{},'http://img.3654u.top/x.mp4','https://other.test/x.mp4','https://u@img.3654u.top/x.mp4',
    'https://img.365d4u.com/a.mov',cover_video_url+'?token=1',cover_video_url+'#player','https://img.365d4u.com/%2e%2e/x.mp4']) {
    assert.throws(()=>parseCatalogProductCard({...card,cover_video_url:value}),/cover_video_url/)
  }
})

test('catalog cards accept legacy responses and expose only complete video dimensions',()=>{
  assert.deepEqual(parseCatalogProductCard(legacyCard),card)
  assert.deepEqual(parseCatalogProductCard({...card,video_width:1080,video_height:1920}),card)
  const withVideo={...card,video_url:'https://img.3654u.top/clip.mp4'}
  assert.deepEqual(parseCatalogProductCard({...withVideo,video_width:'1',video_height:8192}),
    {...withVideo,video_width:1,video_height:8192})
  for (const invalid of [undefined,null,0,-1,'0',8193,1.1,'12px','1e3',true]) {
    assert.deepEqual(parseCatalogProductCard({...withVideo,video_width:invalid,video_height:1920}),withVideo)
    assert.deepEqual(parseCatalogProductCard({...withVideo,video_width:1080,video_height:invalid}),withVideo)
  }
  for (const url of ['http://img.3654u.top/v.mp4','https://u:p@img.3654u.top/v.mp4','//img.3654u.top/v.mp4',
    'https:img.3654u.top/v.mp4','https:///v.mp4','https://[bad','https://img.3654u.top/bad path','broken',42])
    assert.throws(()=>parseCatalogProductCard({...card,video_url:url}),/video_url/)
})

test('BFF response decoders enforce public cards, private checkout state and safe provider actions',()=>{
  const page={products:[card],count:1,offset:0,limit:24}
  assert.deepEqual(parseCatalogProductsResponse(page),page)
  assert.throws(()=>parseCatalogProductsResponse({...page,products:[{...card,metadata:{}}]}))
  const attempt={safe_to_retry:false,attempt_ref:'chk_ref',state:'awaiting_provider',provider_id:'pp_paypal_paypal',cart_id:'cart',cart_revision:'revision',
    amount:'10.00',currency_code:'usd',expires_at:'2026-12-11T00:00:00Z',action:{kind:'paypal_redirect',approval_url:'https://www.paypal.com/checkoutnow'}}
  assert.deepEqual(parseStorefrontCheckoutCompleteResponse(attempt),attempt)
  assert.throws(()=>parseStorefrontCheckoutCompleteResponse({...attempt,state:'completed'}))
  assert.throws(()=>parseStorefrontCheckoutCompleteResponse({...attempt,action:{...attempt.action,approval_url:'https://other.test'}}))
})
