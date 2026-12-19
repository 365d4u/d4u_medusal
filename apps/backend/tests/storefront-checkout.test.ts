import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { saleCart,checkoutFixture } from './storefront-fixture'
import { readAttempt,createAttempt,completeAttempt } from '../src/modules/storefront-checkout/attempts'
import { cartRevision, checkoutNative } from '../src/modules/storefront-checkout/cart'
import { checkStandardItem } from '../src/modules/storefront-checkout/holds'
import { database,bindStorefrontProfile,paymentReturnUrl,storefrontReturnUrls,saveStorefrontAction,seal } from '../src/modules/payment-shared/security'
import { GET } from '../src/api/store/checkout/attempts/[ref]/route'
import { POST as complete } from '../src/api/store/checkout/attempts/[ref]/complete/route'
import { POST as create } from '../src/api/store/checkout/attempts/route'
import { recordCheckoutReceipt } from '../src/modules/storefront-checkout/receipts'
import expire from '../src/jobs/storefront-checkout-expiry'

test('provider callbacks use an authenticated profile, fixed origin and legacy path fallbacks',()=>{
  const ref='chk_'+randomBytes(32).toString('base64url')
  assert.equal(storefrontReturnUrls(ref,'http://localhost:3001').success,'http://localhost:3001/checkout/callback?target=storefront&ref='+ref)
  assert.equal(storefrontReturnUrls(ref,'https://shop.test').cancel,'https://shop.test/checkout?cancelled=1')
  for (const origin of ['http://shop.test','https://a@shop.test','https://shop.test/fake','https://shop.test?q=1'])
    assert.throws(()=>storefrontReturnUrls(ref,origin))
  const old='https://old.test'
  for(const path of ['/payit/1/mo_abc1234','/checkout/order-pay/123/?pay_for_order=true&key='+'a'.repeat(64)])
    assert.equal(paymentReturnUrl(old,path,'/checkout/'),old+path)
  assert.equal(paymentReturnUrl(old,'https://foreign.test','/payment/return/'),old+'/payment/return/')
})

test('standard checkout rejects Deposit, quote, missing price, expired activity and depleted quota',()=>{
  const item:any=saleCart().items[0]
  for (const change of [{title:'Ring / Deposit'},{metadata:{requires_quote:true}},{calculated_price:{calculated_amount:null}}])
    assert.throws(()=>checkStandardItem({...item,variant:{...item.variant,...change}},'usd'),{code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'})
  item.product.metadata.legacy.seckill.end_ts=1
  assert.throws(()=>checkStandardItem(item,'usd'),{code:'SALE_EXPIRED'})
  Object.assign(item.product.metadata.legacy.seckill,{end_ts:0,total:0})
  assert.throws(()=>checkStandardItem(item,'usd'),{code:'SALE_QUOTA_EXHAUSTED'})
})

test('standard checkout resolves active leaf ancestry and rejects deposits while admitting full-payment or ready-to-ship SKUs',async t=>{
  const {pg} = await checkoutFixture()
  t.after(()=>pg.close())
  process.env.DATABASE_URL='postgres://category-fixture'
  t.mock.method(database(process.env.DATABASE_URL),'query',pg.query.bind(pg))
  await pg.exec(`INSERT INTO product_category VALUES ('hc',null,true,null,'high-custom'),('chain','hc',true,null,'chain'),('tennis','chain',true,null,'tennis');
    INSERT INTO product_category_product VALUES('prod','tennis')`)
  const cart:any=saleCart(),item=cart.items[0]
  item.product.metadata={legacy:{type:'simple',is_ready_to_ship:false}}
  item.product.categories=[{handle:'tennis'}]
  item.unit_price=50
  const v={...item.variant,title:'Default',id:item.variant_id,product_id:item.product_id,
    product:{sales_channels:[{id:cart.sales_channel_id}]},options:[] as any[],metadata:{} as any,
    calculated_price:{calculated_amount:50,original_amount:50}}
  const scope:any={resolve:()=>({graph:async ({entity,fields})=>{
    if (entity==='cart') {
      assert.ok(fields.includes('items.product.metadata'))
      return {data:[cart]}
    }
    assert.equal(entity,'variant')
    assert.ok(fields.includes('options.value'))
    return {data:[v]}
  }})}
  const native=checkoutNative(scope)
  const current=await native.cart(cart.id)
  const conflict={status:409,code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'}
  await assert.rejects(native.validate(current),conflict)
  await pg.query("INSERT INTO d4u_custom_product_spec(id,product_id,pricing_mode) VALUES ('s','prod','standard')")
  await native.validate(current)
  item.product.metadata.is_ready_to_ship=true
  await pg.query("UPDATE d4u_custom_product_spec SET pricing_mode='custom_quote',self_serve_deposit_enabled=true")
  await assert.rejects(native.validate(current),conflict)
  await pg.query("UPDATE d4u_custom_product_spec SET deleted_at=now()")
  await native.validate(current)
  item.product.categories=[{handle:'semi-custom'}]
  await pg.exec("UPDATE product_category SET is_active=false WHERE id='chain'")
  item.product.metadata={legacy:{is_semi:true}}
  item.unit_price=v.calculated_price.calculated_amount=100
  v.title='no chain / 14k-gold-color / deposit / brassmoissanites'
  await assert.rejects(native.validate(current),conflict)
  v.title='10 / First Deposit / brassmoissanitescz / 14k-gold-color'
  await assert.rejects(native.validate(current),conflict)
  v.title='Custom'
  v.options=[{option_id:'unmapped-import',value:'first-deposit'}]
  await assert.rejects(native.validate(current),conflict)
  v.options=[]
  v.metadata={catalog_pricing:{options:{'Payment Type':'deposit'}}}
  await assert.rejects(native.validate(current),conflict)
  v.metadata={}
  v.title='no chain / 14k-gold-color / full-payment / brassmoissanites'
  await native.validate(current)
  v.title='10 / full-payment / brassmoissanitescz / 14k-gold-color'
  item.unit_price=v.calculated_price.calculated_amount=390
  await native.validate(current)
})

test('durable checkout idempotency, capability, read-only status, signed profile, late captures and native order recovery',async t=>{
  const {pg,work}=await checkoutFixture()
  t.after(()=>pg.close())
  const url='postgres://storefront-checkout-fixture',secret='offline-secret'
  process.env.DATABASE_URL=url
  process.env.COOKIE_SECRET=secret
  process.env.CUSTOM_STOREFRONT_URL='https://store.example.test'
  const sql=async(q:string,args?:any[])=>({...await pg.query(q,args),command:q==='COMMIT'?'COMMIT':undefined})
  for(const key of [url,url+'/?application_name=d4u_storefront_locks',new URL(url+'?application_name=d4u_storefront_locks').href]) {
    const pool=database(key)
    t.mock.method(pool,'query',sql)
    t.mock.method(pool,'connect',async()=>({query:sql,release(){}}))
  }
  const cart=saleCart()
  const provider='pp_oceanpayment_oceanpayment'
  const caller={channels:['channel'],ip:'127.0.0.1',capability:randomBytes(32).toString('base64url')}
  let order:any,starts=0,finishes=0
  const native:any={cart:async()=>cart,validate:async()=>{},policy:async()=>{},order:async()=>order,
    collection:async()=>'pc',finish:async()=>{finishes++;throw Error('native creation interrupted')},
    initiate:async(_cart,a)=>{
      starts++
      await pg.query("INSERT INTO payment_session VALUES('payses_1','pc',$1,'pending',$2,null)",[provider,JSON.stringify({binding:{session_id:'payses_1'}})])
      const binding={attempt_ref:a.attempt_ref,payment_collection_id:'pc',provider_id:provider}
      const data={...binding,return_profile:'next_storefront',profile_proof:seal(binding,secret)}
      await assert.rejects(bindStorefrontProfile(url,secret,'payses_1',{...data,profile_proof:'bad'}))
      assert.equal((await bindStorefrontProfile(url,secret,'payses_1',data))!.ref,a.attempt_ref)
      await saveStorefrontAction(url,secret,a.attempt_ref,'payses_1',{kind:'ocean_embedded',method:'Credit Card',sandbox:true,fields:{order_number:'payses_1'}})
      cart.payment_collection={id:'pc',payment_sessions:[{id:'payses_1',provider_id:provider}]}
    }}
  const input={cart_id:cart.id,provider_id:provider,cart_revision:cartRevision(cart)}
  await assert.rejects(createAttempt(work,native,{...input,cart_revision:'stale'},'key',caller,secret),{code:'CART_CHANGED',cart_revision:input.cart_revision})
  const created=await createAttempt(work,native,input,'first',caller,secret)
  const ref=created.attempt_ref
  const lost = await createAttempt(work,native,input,'first',{...caller,capability:undefined},secret)
  assert.equal(lost.attempt_ref,ref);assert.equal(lost.capability_token,undefined);assert.equal(lost.action,undefined)
  assert.equal(created.state,'awaiting_provider'); assert.equal(created.capability_token,caller.capability)
  const [row]=(await pg.query<any>('SELECT * FROM d4u_storefront_checkout_attempt')).rows
  assert.notEqual(row.capability_hash,caller.capability); assert.ok(!row.action_ciphertext.includes('order_number'))
  for(const key of ['first','second']) {
    const replay=await createAttempt(work,native,input,key,caller,secret)
    assert.equal(replay.attempt_ref,ref); assert.equal(replay.capability_token,undefined)
    await assert.rejects(createAttempt(work,native,{...input,provider_id:'other'},key,caller,secret),{code:'IDEMPOTENCY_CONFLICT'})
  }
  assert.equal(starts,1)
  for(const bad of [{...caller,capability:'wrong'},{...caller,channels:['other']}])
    await assert.rejects(readAttempt(work,native,ref,bad,secret),{code:'ATTEMPT_NOT_FOUND'})
  const req:any={params:{ref},body:{},scope:{resolve:()=>({graph:async()=>({data:[]}),error(){}})},
    publishable_key_context:{sales_channel_ids:['channel']},get:(key)=>key==='x-d4u-checkout-capability'?caller.capability:'first'}
  const res:any={headers:{},status(code){this.code=code;return this},setHeader(k,v){this.headers[k]=v},json(data){this.body=data;return this}}
  await create({...req,body:{...input,amount:0}},res);assert.equal(res.code,400)
  await GET({...req,get:()=>''},res);assert.equal(res.code,404)
  await complete({...req,get:()=>''},res);assert.equal(res.code,404)
  await pg.query("INSERT INTO d4u_content_record VALUES ('receipt','ocean-receipt:payses_1',$1,null)",[JSON.stringify({payment_status:'1',payment_authType:'0'})])
  const before=(await pg.query('SELECT * FROM d4u_storefront_checkout_attempt')).rows
  await GET(req,res);assert.equal(res.body.state,'captured_order_pending')
  assert.deepEqual((await pg.query('SELECT * FROM d4u_storefront_checkout_attempt')).rows,before)
  assert.deepEqual(res.headers,{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'})
  assert.equal(finishes,0)
  assert.equal((await completeAttempt(work,native,ref,caller,secret)).state,'captured_order_pending')
  assert.equal(finishes,1)
  assert.equal((await pg.query<any>('SELECT action_ciphertext FROM d4u_storefront_checkout_attempt')).rows[0].action_ciphertext,null)
  assert.equal((await pg.query<any>('SELECT status FROM d4u_catalog_sale_hold')).rows[0].status,'converted')
  await recordCheckoutReceipt(url,ref,'payses_1',false)
  assert.equal((await readAttempt(work,native,ref,caller,secret)).state,'captured_order_pending')
  await assert.rejects(createAttempt(work,native,{...input,provider_id:'other'},'new',caller,secret),{code:'CHECKOUT_ALREADY_IN_PROGRESS'})
  order={id:'ord',display_id:'9',total:'10.00',status:'pending',currency_code:'usd'}
  assert.deepEqual((await completeAttempt(work,native,ref,caller,secret)).order,order)
  assert.equal(finishes,1)
  req.scope.resolve=()=>({graph:async({entity})=>({data:entity==='order_cart'?[{order_id:order.id}]:[order]})})
  await complete(req,res)
  assert.deepEqual(res.body.order,order)
  await expire({} as any)
})
