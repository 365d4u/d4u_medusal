import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCatalogProductsResponse,parseStorefrontCheckoutCompleteResponse,parseCatalogProductsQuery,parseAttributionV1,parseStorefrontCheckoutAttemptInput,storefrontCartRevisionPayload } from '../src'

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
})
test('checkout quote revision material is stable across native collection order and decimal representations',()=>{
  const cart = {id:'a',region_id:'r',sales_channel_id:'ch',currency_code:'usd',total:100,shipping_methods:[],
    items:[{id:'b',variant_id:'v',quantity:2,unit_price:10},{id:'a',variant_id:'w',quantity:1,unit_price:80}]}
  const before = storefrontCartRevisionPayload(cart)
  assert.equal(before,storefrontCartRevisionPayload({...cart,total:'100.000000000000000000',items:[...cart.items].reverse()}))
  assert.notEqual(before,storefrontCartRevisionPayload({...cart,promotions:[{code:'discount'}]}))
})

test('BFF response decoders enforce public cards, private checkout state and safe provider actions',()=>{
  const card={id:'p',handle:'h',title:'Title',subtitle:null,thumbnail:null,hover_image:null,currency_code:'usd',
    from_price:'10.00',compare_at_price:null,has_price_range:false,is_ready_to_ship:true,requires_quote:false,
    in_stock:true,sale:null,rating_avg:null,review_count:0,category_handles:[],created_at:'2026-01-01T00:00:00Z'}
  const page={products:[card],count:1,offset:0,limit:24}
  assert.deepEqual(parseCatalogProductsResponse(page),page)
  assert.throws(()=>parseCatalogProductsResponse({...page,products:[{...card,metadata:{}}]}))
  const attempt={attempt_ref:'chk_ref',state:'awaiting_provider',provider_id:'pp_paypal_paypal',cart_id:'cart',cart_revision:'revision',
    amount:'10.00',currency_code:'usd',expires_at:'2026-12-11T00:00:00Z',action:{kind:'paypal_redirect',approval_url:'https://www.paypal.com/checkoutnow'}}
  assert.deepEqual(parseStorefrontCheckoutCompleteResponse(attempt),attempt)
  assert.throws(()=>parseStorefrontCheckoutCompleteResponse({...attempt,state:'completed'}))
  assert.throws(()=>parseStorefrontCheckoutCompleteResponse({...attempt,action:{...attempt.action,approval_url:'https://other.test'}}))
})
