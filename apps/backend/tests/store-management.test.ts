import { EventEmitter } from 'node:events'
import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {mergeMetadata} from '@medusajs/framework/utils'
import {SAME_PRODUCT_VIDEO_ERROR,validateNativeProductVideos} from '../src/lib/admin-product-video'
import {database} from '../src/modules/payment-shared/security'
import {PAYMENT_METHODS,checkoutPaymentSettings,paymentMethodAvailability,paymentSettings,validatePaymentSettings,assertMethodEnabled,publicReviews,resolveReviewProductContext,validateReview,reviewImport,validateCommentThreads,validateWebsiteContent,validAdminMediaUrl} from '../src/lib/store-management'
import {cardPolicy} from '../src/lib/custom-payment-policy'
import {environmentConnections} from '../src/lib/payment-connections'
import {UnifiedPspGateway} from '../src/modules/unified-payment/gateway'
import {UnifiedPaymentCore} from '../src/modules/unified-payment/core'
import type {Quote} from '../src/modules/unified-payment/types'
import {GET as getManagement,POST as saveManagement} from '../src/api/admin/store-management/[section]/route'
import {isSemiFullPaymentOnly} from '../src/lib/catalog-pricing'
import {assertCatalogSession} from '../src/lib/catalog-checkout'
import {EMAIL_DEFAULTS,validateTemplates,renderMailTemplate} from '../src/lib/email-management'
import {allowsStaffRequest,STAFF_PAGES} from '../src/lib/staff-access'
import {reportFilter} from '../src/lib/admin-order-report'

const productAttributes={specifications:'ring size',short_description:'',personal_summary:'',checkout_summary:'',cd_no:'',
 is_semi:true,is_ready_to_ship:false,semi_deposit:true,show_on_checkout:false,full_payment_only:true,sort:0,video:''}

async function productFixture(t:TestContext,url:string,id:string,metadata:Record<string,unknown>|null,beforeSave?:(pg:PGlite)=>Promise<void>){
 t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:404}))
 const pg=new PGlite()
 t.after(()=>pg.close())
 await pg.exec(`
  CREATE TABLE product(id text PRIMARY KEY,title text,thumbnail text,metadata jsonb,updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
  CREATE UNIQUE INDEX content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
  CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE SQL AS 'SELECT $1';
 `)
 await pg.query('INSERT INTO product(id,title,metadata) VALUES ($1,$2,$3)',[id,'Fixture product',JSON.stringify(metadata)])
 const retrieveProduct=t.mock.fn(async(productId=id,{relations=[]}:{relations?:string[]}={})=>{
  const product=(await pg.query<{id:string,title:string,metadata:any}>('SELECT id,title,metadata FROM product WHERE id=$1',[productId])).rows[0]
  const option=relations.includes('options.values')?{title:'Metal',values:[{value:'Gold'}]}:{title:'Metal'}
  return {
   ...product,
   ...(relations.includes('options')&&{options:[option]}),
   ...(relations.includes('tags')&&{tags:[{value:'Fixture tag'}]}),
  }
 })
 // Interleave a committed payment immediately before the first admin write, through either API.
 const beforeWrite=async()=>{
  const commit=beforeSave
  beforeSave=undefined
  if(commit)await commit(pg)
 }
 const updateProducts=async(productId:string,update:{metadata:Record<string,unknown>})=>{
  await beforeWrite()
  await pg.query('UPDATE product SET metadata=metadata || $2::jsonb WHERE id=$1',[productId,JSON.stringify(update.metadata)])
  return retrieveProduct()
 }
 t.mock.method(database(url),'connect',async()=>{
  await beforeWrite()
  return {query:pg.query.bind(pg),release(){}}
 })
 return {pg,service:{retrieveProduct,updateProducts}}
}
test('Payment settings require unique known providers, valid limits and at least one enabled method',()=>{
 assert.equal(PAYMENT_METHODS.length,5)
 const value={methods:PAYMENT_METHODS.map(m=>({...m,enabled:true})),ocean:{enabled:true,threshold:1000}}
 const validated=validatePaymentSettings(value)
 assert.equal(validated.ocean.threshold,1000)
 assert.equal(validated.ocean.enabled,false)
 // Omitting deprecated ocean block defaults safely
 const withoutOcean=validatePaymentSettings({methods:PAYMENT_METHODS.map(m=>({...m,enabled:true}))})
 assert.deepEqual(withoutOcean.ocean,{enabled:false,threshold:1000,currency:'usd'})
 assert.throws(()=>validatePaymentSettings({...value,methods:value.methods.map(m=>({...m,enabled:false}))}))
 assert.throws(()=>validatePaymentSettings({...value,methods:value.methods.slice(0,3)}))
 assert.throws(()=>validatePaymentSettings({...value,methods:[value.methods[0],value.methods[0],...value.methods.slice(2)]}))
 assert.throws(()=>validatePaymentSettings({...value,ocean:{enabled:true,threshold:-1}}))
})
test('Legacy 3-method settings auto-fill Klarna/Afterpay, gate on env+credentials, enforce admin disable, and propagate order+labels to policy and unified resolve',async t=>{
 const url='postgres://payment-alignment-fixture'
 const prevEnv={...process.env}
 t.after(()=>{
  for(const key of Object.keys(process.env))if(!(key in prevEnv))delete process.env[key]
  Object.assign(process.env,prevEnv)
 })
 process.env.DATABASE_URL=url
 process.env.BUSINESS_ENVIRONMENT='production'
 process.env.OCEAN_APPLEPAY_MODE='hosted'
 process.env.PAYPAL_ENABLED='true'
 process.env.PAYPAL_ENVIRONMENT='production'
 process.env.PAYPAL_CLIENT_ID='pp_client_secret_test_id'
 process.env.PAYPAL_CLIENT_SECRET='super_secret_paypal_value'
 process.env.PAYPAL_WEBHOOK_ID='wh_123'
 process.env.OCEAN_ENABLED='true'
 process.env.OCEAN_ENVIRONMENT='production'
 process.env.OCEAN_ACCOUNT='100001'
 process.env.OCEAN_TERMINAL='10000101'
 process.env.OCEAN_SECURE_CODE='super_secret_ocean_code'
 process.env.OCEAN_PUBLIC_KEY='pk_ocean_embed_key'
 process.env.APPLEPAY_ENABLED='true'
 process.env.OCEAN_APPLEPAY_TERMINAL='10000102'
 process.env.OCEAN_APPLEPAY_SECURE_CODE='super_secret_apple_code'
 process.env.OCEAN_KLARNA_ENABLED='true'
 process.env.OCEAN_KLARNA_ACCOUNT='100001'
 process.env.OCEAN_KLARNA_TERMINAL='10000103'
 process.env.OCEAN_KLARNA_SECURE_CODE='super_secret_klarna_code'
 process.env.OCEAN_AFTERPAY_ENABLED='false'
 delete process.env.OCEAN_AFTERPAY_ACCOUNT
 delete process.env.OCEAN_AFTERPAY_TERMINAL
 delete process.env.OCEAN_AFTERPAY_SECURE_CODE
 delete process.env.WOO_AFTERPAY_ACCOUNT
 delete process.env.WOO_AFTERPAY_TERMINAL
 delete process.env.WOO_AFTERPAY_SECURE_CODE
 process.env.UNIFIED_PAYMENT_INVOICE_ENABLED='true'

 // 1. Legacy 3-item DB record auto-fills Klarna & Afterpay with enabled: true
 let storedSettings:any={
  revision:4,
  methods:[
   {id:'pp_oceanpayment-applepay_oceanpayment',label:'Apple Pay Express',enabled:true},
   {id:'pp_oceanpayment_oceanpayment',label:'Card Checkout',enabled:true},
   {id:'pp_paypal_paypal',label:'PayPal Fast',enabled:true},
  ],
  ocean:{enabled:true,threshold:1500,currency:'usd'},
 }
 t.mock.method(database(url),'query',async(_sql:string,params?:unknown[])=>{
  if(params?.[0]==='settings:payments')return {rows:[{payload:storedSettings}]}
  return {rows:[]}
 })

 const loaded=await paymentSettings(url)
 assert.equal(loaded.revision,4)
 assert.equal(loaded.ocean.enabled,false)
 assert.deepEqual(loaded.methods.map((m:any)=>m.id),[
  'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment_oceanpayment',
  'pp_paypal_paypal',
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
 ])
 assert.equal(loaded.methods[3].enabled,true)
 assert.equal(loaded.methods[3].label,'Pay with Klarna')
 assert.equal(loaded.methods[4].enabled,true)
 assert.equal(loaded.methods[4].label,'Afterpay')

 // 2. Env disabled hides Afterpay even though settings:payments has enabled: true; Klarna is enabled
 const checkout1=await checkoutPaymentSettings(url)
 const map1=new Map<string,any>(checkout1.methods.map((m:any)=>[m.id,m]))
 assert.equal(map1.get('pp_oceanpayment-klarna_oceanpayment')?.enabled,true)
 assert.equal(map1.get('pp_oceanpayment-afterpay_oceanpayment')?.enabled,false)

 // 3. Admin GET /admin/store-management/payments returns availability without leaking secrets
 const res={setHeader(){},json:(v:any)=>v} as any
 const adminGet=await getManagement({params:{section:'payments'},query:{}} as any,res) as any
 assert.equal(adminGet.settings.methods.length,5)
 assert.equal(adminGet.availability['pp_paypal_paypal'].gateway_ready,true)
 assert.equal(adminGet.availability['pp_oceanpayment-klarna_oceanpayment'].gateway_ready,true)
 assert.equal(adminGet.availability['pp_oceanpayment-afterpay_oceanpayment'].gateway_ready,false)
 assert.equal(adminGet.availability['pp_oceanpayment-afterpay_oceanpayment'].status,'env_disabled')
 const serialized=JSON.stringify(adminGet)
 for(const secret of ['super_secret_paypal_value','super_secret_ocean_code','super_secret_apple_code','super_secret_klarna_code']){
  assert.equal(serialized.includes(secret),false)
 }

 // 4. Admin disables Klarna & reorders/renames remaining methods -> backend hard-blocks Klarna and propagates order + labels
 process.env.OCEAN_AFTERPAY_ENABLED='true'
 process.env.OCEAN_AFTERPAY_ACCOUNT='100001'
 process.env.OCEAN_AFTERPAY_TERMINAL='10000104'
 process.env.OCEAN_AFTERPAY_SECURE_CODE='super_secret_afterpay_code'
 storedSettings={
  revision:5,
  methods:[
   {id:'pp_oceanpayment-afterpay_oceanpayment',label:'Afterpay 4x',enabled:true},
   {id:'pp_oceanpayment_oceanpayment',label:'Credit / Debit Card',enabled:true},
   {id:'pp_paypal_paypal',label:'PayPal Wallet',enabled:true},
   {id:'pp_oceanpayment-klarna_oceanpayment',label:'Klarna Flex',enabled:false},
   {id:'pp_oceanpayment-applepay_oceanpayment',label:'Apple Pay Instant',enabled:true},
  ],
  ocean:{enabled:false,threshold:1000,currency:'usd'},
 }

 // Klarna disabled in admin settings -> hard rejected even when env & terminal credentials are ready
 await assert.rejects(()=>assertMethodEnabled('pp_oceanpayment-klarna_oceanpayment',url),/no longer available/)
 // Afterpay enabled in both admin settings and env -> allowed
 await assertMethodEnabled('pp_oceanpayment-afterpay_oceanpayment',url)

 // /store/payment-policy & cardPolicy reflect custom order + labels + Klarna off
 const checkout2=await checkoutPaymentSettings(url)
 assert.deepEqual(checkout2.methods.map((m:any)=>({id:m.id,label:m.label,enabled:m.enabled})),[
  {id:'pp_oceanpayment-afterpay_oceanpayment',label:'Afterpay 4x',enabled:true},
  {id:'pp_oceanpayment_oceanpayment',label:'Credit / Debit Card',enabled:true},
  {id:'pp_paypal_paypal',label:'PayPal Wallet',enabled:true},
  {id:'pp_oceanpayment-klarna_oceanpayment',label:'Klarna Flex',enabled:false},
  {id:'pp_oceanpayment-applepay_oceanpayment',label:'Apple Pay Instant',enabled:true},
 ])

 const conns=environmentConnections(process.env)
 const cp=cardPolicy(checkout2,conns)
 assert.deepEqual(cp.order,['afterpay','ocean_card','paypal_ppcp','klarna','ocean_applepay'])
 assert.deepEqual(cp.labels,{
  afterpay:'Afterpay 4x',
  ocean_card:'Credit / Debit Card',
  paypal_ppcp:'PayPal Wallet',
  klarna:'Klarna Flex',
  ocean_applepay:'Apple Pay Instant',
 })
 assert.equal(cp.methods.klarna.enabled,false)
 assert.equal(cp.methods.afterpay.enabled,true)

 // UnifiedPspGateway & UnifiedPaymentCore.resolve() preserve order and emit channel_labels
 const gateway=new UnifiedPspGateway()
 const quote:Quote={
  type:'invoice',id:'ord_inv_1',display:'100501',revision:'b'.repeat(64),cents:25000,currency:'usd',
  resources:['invoice:ord_inv_1'],plan:{},market:{shipping_country:'us',billing_country:'us'},
 }
 const resolved=await gateway.resolveChannels(quote)
 assert.deepEqual(resolved.channels,['afterpay','ocean_card','paypal','applepay_hosted'])
 assert.deepEqual(resolved.channel_labels,{
  afterpay:'Afterpay 4x',
  ocean_card:'Credit / Debit Card',
  paypal:'PayPal Wallet',
  applepay_hosted:'Apple Pay Instant',
 })

 const fakePool={query:async()=>({rows:[]})} as any
 const core=new UnifiedPaymentCore({
  pool:fakePool,secret:'unit-secret',gateway,
  adapter:()=>({resolve:async()=>quote,validate:async()=>{},fulfill:async()=>({display:'100501'})}),
  publish:async()=>{},
 })
 const coreResolved=await core.resolve({version:1,target:{kind:'invoice',token:'inv_'+'a'.repeat(43)}})
 assert.deepEqual(coreResolved.channels,['afterpay','ocean_card','paypal','applepay_hosted'])
 assert.deepEqual(coreResolved.channel_labels,{
  afterpay:'Afterpay 4x',
  ocean_card:'Credit / Debit Card',
  paypal:'PayPal Wallet',
  applepay_hosted:'Apple Pay Instant',
 })

 // Availability helper reflects missing public key cleanly
 const noPubKey=paymentMethodAvailability({...conns,ocean:{...conns.ocean,public_key:''}},process.env)
 assert.equal(noPubKey['pp_oceanpayment_oceanpayment'].gateway_ready,false)
 assert.equal(noPubKey['pp_oceanpayment_oceanpayment'].status,'public_key_missing')
})
test('Disabled payment methods are denied by server policy, independent of browser labels',async t=>{
 const url='postgres://settings-fixture'
 t.mock.method(database(url),'query',async()=>({rows:[{payload:{methods:PAYMENT_METHODS.map(m=>({...m,enabled:m.id.includes('paypal')}))}}]}))
 await assertMethodEnabled('pp_paypal_paypal',url)
 await assert.rejects(()=>assertMethodEnabled('pp_oceanpayment_oceanpayment',url),/no longer available/)
})
test('Store reviews and product discussion have separate sources; pending/trash and private email are never public',async t=>{
 const old=process.env.DATABASE_URL;process.env.DATABASE_URL='postgres://reviews-fixture'
 t.mock.method(database(process.env.DATABASE_URL),'query',async(_sql:any,args:any)=>({rows:[{payload:{reviews:[{id:args[0],status:'approved',email:'private@example.invalid'},{id:'pending',status:'pending'},{id:'trash',status:'trash'}]}}]}))
 try{assert.deepEqual(await publicReviews(),[{id:'reviews',status:'approved'}]);assert.deepEqual(await publicReviews('product-reviews'),[{id:'product-reviews',status:'approved'}]);assert.equal(validateReview({reviewer_name:'Test',content:'Product discussion',product_id:'prod_1'},true).rating,null);assert.throws(()=>validateReview({reviewer_name:'Test',content:'Store review'}))}finally{if(old===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=old}
})
test('All original disabled WooCommerce state emails stay disabled even if a client tries to enable them',()=>{
 const templates=Object.entries(EMAIL_DEFAULTS).map(([id,t]:any)=>({id,...t}))
 assert.equal(validateTemplates({templates}).filter(t=>t.enabled).length,4)
 for(const t of templates.filter(t=>!t.enabled))assert.throws(()=>validateTemplates({templates:templates.map(x=>x.id===t.id?{...x,enabled:true}:x)}),/unchanged/)
 assert.equal(renderMailTemplate({subject:'Order {{ORDER_ID}}',html:'<p>{{EMAIL}}</p>{{CONTENT}}'},{ORDER_ID:'123',EMAIL:'<script>bad</script>'},'<table></table>').html,'<p>&lt;script&gt;bad&lt;/script&gt;</p><table></table>')
})

test('store review source is optional, normalized and preserved when an Admin edit omits it', () => {
 const review={reviewer_name:'Example',content:'Store review',rating:5}
 const old=validateReview(review)
 assert.ok(!Object.hasOwn(old,'source_platform'))
 const prior=validateReview({...review,source_platform:' WhatsAPP '})
 assert.equal(prior.source_platform,'whatsapp')
 assert.equal({...prior,...validateReview({...review,status:'pending'})}.source_platform,'whatsapp')
 assert.throws(()=>validateReview({...review,source_platform:'bogus'}),/source_platform/)
})

test('Review import refuses the other review type and product reply graphs cannot cross products or form cycles',()=>{
 assert.throws(()=>reviewImport({kind:'store-reviews',reviews:[]},true),/other review type/)
 assert.throws(()=>reviewImport({reviews:[{review_kind:'product-comments'}]},false),/cannot be mixed/)
 const root={id:'root',product_id:'123',parent_id:''},reply={id:'reply',product_id:'123',parent_id:'root'}
 assert.doesNotThrow(()=>validateCommentThreads([root,reply]))
 assert.throws(()=>validateCommentThreads([root,{...reply,product_id:'456'}]),/same product/)
 assert.throws(()=>validateCommentThreads([{...root,parent_id:'reply'},reply]),/cannot reply/)
 assert.throws(()=>validateCommentThreads([reply]),/existing comment/)
 const review=validateReview({reviewer_name:'Test',content:'Store review',rating:5,product_id:'123',parent_id:'root'})
 assert.equal(review.product_id,'');assert.equal(review.parent_id,'')
})

test('Admin media saves accept only the configured R2 namespace and keep historical COS links',()=>{
 const production={BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://www.365d4u.com'}
 const testEnv={BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com'}
 const legacy='https://img.365d4u.com/2025/11/catalog.jpg?imageMogr2/thumbnail/!50p'
 const r2='https://img.3654u.top/c365/medusa/%E5%9B%BE%E7%89%87%20100%25.mp4'
 const testR2='https://img.3654u.top/test_c365/medusa/catalog.mp4'
 assert.equal(validAdminMediaUrl(legacy,{}),true)
 assert.equal(validAdminMediaUrl(r2,production),true)
 assert.equal(validAdminMediaUrl(r2,{...production,MEDUSA_MEDIA_PROVIDER:'cos'}),true)
 assert.equal(validAdminMediaUrl(r2,testEnv),false)
 assert.equal(validAdminMediaUrl(testR2,production),false)
 assert.equal(validAdminMediaUrl(testR2,testEnv),true)
 assert.equal(validAdminMediaUrl(r2,{...production,R2_PREFIX:'test_c365/medusa/'}),false)
 for(const hostile of [
  'https://img.3654u.top.evil.invalid/c365/medusa/catalog.mp4',
  'https://img.3654u.top@evil.invalid/c365/medusa/catalog.mp4',
  'https://evil.invalid@img.3654u.top/c365/medusa/catalog.mp4',
  'https://img.365d4u.com.evil.invalid/old.mp4',
  'https://img.365d4u.com\\@evil.invalid/old.mp4',
  'https://img.3654u.top:443/c365/medusa/catalog.mp4',
  'https://img.3654u.top/c365/medusa-private/catalog.mp4',
  'https://img.3654u.top/c365/2026/04/catalog.mp4',
  'https://img.3654u.top/c365/medusa/%2e%2e/catalog.mp4',
  'https://img.3654u.top/c365/medusa/%252e%252e/catalog.mp4',
  'https://img.3654u.top/c365/medusa/%2fprivate.mp4',
  'https://img.3654u.top/c365/medusa/catalog.mp4?redirect=https://evil.invalid',
  'https://img.3654u.top/c365/medusa/catalog.mp4#fragment',
 ])assert.equal(validAdminMediaUrl(hostile,production),false,hostile)
 const website={slides:[{pc_video_url:r2,poster_url:legacy,link_url:'https://www.365d4u.com/catalog'}]}
 assert.deepEqual(validateWebsiteContent(website),website)
 assert.throws(()=>validateWebsiteContent({slides:[{pc_video_url:'javascript:alert(1)'}]}),/Active scripts/)
})

test('Catalog covers round-trip independently, preserve other keys and support explicit deletion',async t=>{
 const oldEnv=process.env
 const url='postgres://catalog-cover-fixture',id='prod_cover'
 process.env={DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test'}
 t.after(()=>{process.env=oldEnv})
 const video='https://img.365d4u.com/detail.mp4'
 const cover='https://img.3654u.top/test_c365/medusa/cover.MP4'
 const {service,pg}=await productFixture(t,url,id,{source:'import',nullable:null,legacy:{id:9,video}},async db=>{
  await db.query("UPDATE product SET metadata=metadata || '{\"parallel\":true}'::jsonb")
 })
 const req={params:{section:'product-attributes'},auth_context:{actor_id:'admin_1'},scope:{resolve:()=>service}} as any
 const res={setHeader(){},json:(value:any)=>value} as any
 const load=async()=> (await getManagement({...req,query:{id}},res) as any).attributes
 const save=async(changes:Record<string,unknown>)=> (await saveManagement({...req,body:{id,
  attributes:{...productAttributes,video,...changes}}},res) as any).product.metadata
 assert.equal((await load()).catalog_cover_video,null)
 const first=await save({catalog_cover_video:cover,video:undefined,cover_video_width:600,cover_video_height:900})
 assert.equal(first.catalog_cover_video_width,600)
 assert.equal(first.catalog_cover_video_height,900)
 assert.equal(first.catalog_cover_video,cover)
 assert.equal(first.legacy.video,video)
 assert.equal(Object.hasOwn(first.legacy,'catalog_cover_video'),false)
 assert.equal((await load()).catalog_cover_video,cover)
 assert.equal((await load()).video,video)
 assert.equal((await save({})).catalog_cover_video,cover)
 const history=await pg.query<{payload:any}>('SELECT payload FROM d4u_content_record WHERE key=$1',['product-attribute-history:'+id])
 assert.equal(history.rows[0].payload.attributes.catalog_cover_video,cover)
 const invalid=['http://img.365d4u.com/x.mp4','https://img.365d4u.com/x.jpg',video+'?download',video+'#hash',
  'https://img.365d4u.com@evil.test/x.mp4','https://img.3654u.top/c365/medusa/x.mp4',cover+' ',42,false,{},[video]]
 for(const value of invalid)for(const field of ['video','catalog_cover_video']){
  await assert.rejects(()=>save({[field]:value}),{message:'Use a valid HTTPS MP4 video link from the store media library.'})
 }
 assert.deepEqual((await service.retrieveProduct()).metadata,{...first,legacy:{...first.legacy,video_width:null,video_height:null}})
 for(const clear of [null,'']){
  const updated=await save({catalog_cover_video:video,video:cover})
  assert.equal(updated.legacy.video,cover)
  assert.equal(updated.catalog_cover_video,video)
  const result=await save({catalog_cover_video:clear})
  assert.equal(Object.hasOwn(result,'catalog_cover_video'),false)
  assert.equal((await load()).catalog_cover_video,null)
  assert.deepEqual(result,{source:'import',nullable:null,parallel:true,catalog_cover_video_width:null,catalog_cover_video_height:null,legacy:{id:9,...productAttributes,video,video_width:null,video_height:null,semi_full_payment_only:true}})
 }
})

test('Concurrent dual-tab video saves preserve independent slots, reject same-slot races with 409, and block same-URL reuse',async t=>{
 const oldEnv=process.env
 const url='postgres://catalog-cover-concurrency-fixture',id='prod_race'
 process.env={DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test'}
 t.after(()=>{process.env=oldEnv})
 const coverA='https://img.3654u.top/test_c365/medusa/cover-a.mp4'
 const coverB='https://img.3654u.top/test_c365/medusa/cover-b.mp4'
 const detailB='https://img.365d4u.com/detail-b.mp4'
 const {service}=await productFixture(t,url,id,{legacy:{id:10}})
 const req={params:{section:'product-attributes'},auth_context:{actor_id:'admin_race'},scope:{resolve:()=>service}} as any
 const saveRaw=async(attrs:Record<string,unknown>)=>{
  let statusCode=200
  let payload:any
  const res={setHeader(){},status(code:number){statusCode=code;return this},json(value:any){payload=value;return value}} as any
  await saveManagement({...req,body:{id,attributes:attrs}},res)
  return {statusCode,payload}
 }
 const baseNonVideo={specifications:'ring size',short_description:'',personal_summary:'',checkout_summary:'',cd_no:'',
  is_semi:true,is_ready_to_ship:false,semi_deposit:true,show_on_checkout:false,full_payment_only:true,sort:0}

 // Tab A and Tab B both opened when cover='' and video=''.
 // Tab A saves ONLY coverA (omitting video).
 const resA=await saveRaw({...baseNonVideo,catalog_cover_video:coverA,expected_catalog_cover_video:''})
 assert.equal(resA.statusCode,200)
 assert.equal(resA.payload.product.metadata.catalog_cover_video,coverA)

 // Tab B saves ONLY detailB (omitting catalog_cover_video) -> MUST preserve coverA!
 const resB=await saveRaw({...baseNonVideo,video:detailB,expected_video:''})
 assert.equal(resB.statusCode,200)
 assert.equal(resB.payload.product.metadata.catalog_cover_video,coverA)
 assert.equal(resB.payload.product.metadata.legacy.video,detailB)

 // Tab C has stale cover baseline '' and attempts to overwrite cover -> 409 CONFLICT, DB keeps coverA!
 const resConflict=await saveRaw({...baseNonVideo,catalog_cover_video:coverB,expected_catalog_cover_video:''})
 assert.equal(resConflict.statusCode,409)
 assert.equal(resConflict.payload.code,'PRODUCT_VIDEO_CONFLICT')
 assert.equal((await service.retrieveProduct()).metadata.catalog_cover_video,coverA)

 // Tab D has stale detail baseline '' and attempts to overwrite detail -> 409 CONFLICT, DB keeps detailB!
 const resDetailConflict=await saveRaw({...baseNonVideo,video:'https://img.365d4u.com/detail-c.mp4',expected_video:''})
 assert.equal(resDetailConflict.statusCode,409)
 assert.equal(resDetailConflict.payload.code,'PRODUCT_VIDEO_CONFLICT')
 assert.equal((await service.retrieveProduct()).metadata.legacy.video,detailB)

 // Same-URL reuse rejected both in a single request and against existing cover/detail (including RFC 3986 unreserved percent-encoding)
 const encodedCoverA='https://img.3654u.top/test_c365/medusa/%63over-a.mp4'
 await assert.rejects(
  ()=>saveRaw({...baseNonVideo,video:coverA,expected_video:detailB}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 await assert.rejects(
  ()=>saveRaw({...baseNonVideo,video:encodedCoverA,expected_video:detailB}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 await assert.rejects(
  ()=>saveRaw({...baseNonVideo,catalog_cover_video:detailB,expected_catalog_cover_video:coverA}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 await assert.rejects(
  ()=>saveRaw({...baseNonVideo,catalog_cover_video:coverB,expected_catalog_cover_video:coverA,video:coverB,expected_video:detailB}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 // Case-sensitive path difference stays allowed (Cover-a.mp4 !== cover-a.mp4)
 const distinctCaseDetail='https://img.3654u.top/test_c365/medusa/Cover-a.mp4'
 const resDistinctCase=await saveRaw({...baseNonVideo,video:distinctCaseDetail,expected_video:detailB})
 assert.equal(resDistinctCase.statusCode,200)
 assert.equal(resDistinctCase.payload.product.metadata.legacy.video,distinctCaseDetail)
})

test('Native product metadata validates single and batch writes (including all 4 partial DB-merged combinations and RFC 3986 encoding)',async t=>{
 const oldEnv=process.env
 const url='postgres://native-video-fixture'
 process.env={DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test'}
 t.after(()=>{process.env=oldEnv})
 const cover='https://img.365d4u.com/cover.mp4'
 const encodedCover='https://img.365d4u.com/%63over.mp4'
 const detail='https://img.365d4u.com/detail.mp4'
 const encodedDetail='https://img.365d4u.com/%64etail.mp4'
 const existing={catalog_cover_video:cover,legacy:{video:detail,seckill:{sold:7,total:2},sale_price_list_id:'list'},marker:true}
 await productFixture(t,url,'prod_Native1',existing)
 const check=async(originalUrl:string,body:unknown,validated=false,params?:Record<string,string>)=>{
  let called=false
  const res=new EventEmitter()
  await validateNativeProductVideos({originalUrl,params,[validated?'validatedBody':'body']:body} as any,res as any,()=>{called=true;res.emit('finish')})
  assert.ok(called)
 }
 const stale={metadata:{legacy:{video:detail,seckill:{sold:0,total:9},sale_price_list_id:'old'}}}
 await check('/admin/products/prod_Native1',stale)
 assert.deepEqual(stale.metadata.legacy.seckill,existing.legacy.seckill)
 assert.equal(stale.metadata.legacy.sale_price_list_id,'list')
 const invalid={metadata:{catalog_cover_video:'https://img.365d4u.com/cover.jpg'}}
 for(const path of ['/admin/products','/admin/products/prod_Native1']){
  await assert.rejects(()=>check(path,invalid),/HTTPS MP4/)
  await assert.rejects(()=>check(path,{metadata:{legacy:{video:'http://img.365d4u.com/detail.mp4'}}}),/HTTPS MP4/)
  await assert.rejects(()=>check(path,{metadata:{catalog_cover_video:cover,legacy:{video:cover}}}),{message:SAME_PRODUCT_VIDEO_ERROR})
  await assert.rejects(()=>check(path,{metadata:{catalog_cover_video:cover,legacy:{video:encodedCover}}}),{message:SAME_PRODUCT_VIDEO_ERROR})
 }
 for(const key of ['create','update'])await assert.rejects(()=>check('/admin/products/batch',{[key]:[invalid]}),/HTTPS MP4/)

 // All 4 partial update combinations merging with existing DB metadata (cover=A, detail=B) MUST be rejected:
 // 1. Single update: catalog_cover_video=B (and encoded %64etail.mp4) when DB has legacy.video=B
 await assert.rejects(
  ()=>check('/admin/products/prod_Native1',{metadata:{catalog_cover_video:detail}},true,{id:'prod_Native1'}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 await assert.rejects(
  ()=>check('/admin/products/prod_Native1',{metadata:{catalog_cover_video:encodedDetail}},true),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 // 2. Single update: legacy.video=A (and encoded %63over.mp4) when DB has catalog_cover_video=A
 await assert.rejects(
  ()=>check('/admin/products/prod_Native1',{metadata:{legacy:{video:cover}}},true,{id:'prod_Native1'}),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 await assert.rejects(
  ()=>check('/admin/products/prod_Native1',{metadata:{legacy:{video:encodedCover}}},true),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 // 3. Batch update: catalog_cover_video=B when DB has legacy.video=B
 await assert.rejects(
  ()=>check('/admin/products/batch',{update:[{id:'prod_Native1',metadata:{catalog_cover_video:detail}}]},true),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 // 4. Batch update: legacy.video=A when DB has catalog_cover_video=A
 await assert.rejects(
  ()=>check('/admin/products/batch',{update:[{id:'prod_Native1',metadata:{legacy:{video:encodedCover}}}]},true),
  {message:SAME_PRODUCT_VIDEO_ERROR}
 )
 const media:any={thumbnail:'https://img.365d4u.com/new.jpg',metadata:{image_width:200,image_height:310,
  catalog_cover_video:cover,catalog_cover_video_width:1920,catalog_cover_video_height:1080,
  legacy:{video:detail,video_width:720,video_height:1280}}}
 await check('/admin/products/prod_Native1',media,true)
 assert.deepEqual([media.metadata.image_width,media.metadata.image_height,media.metadata.catalog_cover_video_width,
  media.metadata.legacy.video_height],[200,310,1920,1280])
 // Swapping both slots in one request (cover=B, detail=A) succeeds cleanly
 await check('/admin/products/prod_Native1',{metadata:{catalog_cover_video:detail,legacy:{video:cover}}},true,{id:'prod_Native1'})
 await check('/admin/products/batch',{update:[{id:'prod_Native1',metadata:{catalog_cover_video:detail,legacy:{video:cover}}}]},true)

 for(const clear of [null,'']){
  const update={metadata:{catalog_cover_video:clear}}
  await check('/admin/products/prod_Native1?fields=metadata',update,true)
  assert.deepEqual(mergeMetadata(existing,update.metadata),{legacy:existing.legacy,marker:true,catalog_cover_video_width:null,catalog_cover_video_height:null})
  const create={metadata:{catalog_cover_video:clear,source:'new'}}
  await check('/admin/products/batch',{create:[create],update:[{metadata:{catalog_cover_video:cover}}]})
  assert.deepEqual(create.metadata,{source:'new',catalog_cover_video_width:null,catalog_cover_video_height:null})
 }
})

test('Product video saves use scoped R2 uploads and stored review media can be retained',async t=>{
 const config={BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',
  PUBLIC_BACKEND_URL:'https://testmedusa.365d4u.com',R2_PREFIX:'test_c365/medusa/',R2_PUBLIC_URL:'https://img.3654u.top',
  DATABASE_URL:'postgres://test-admin-media-fixture'}
 const previous=Object.fromEntries(Object.keys(config).map(key=>[key,process.env[key]]))
 Object.assign(process.env,config)
 try{
  const previouslySaved='https://img.3654u.top/c365/2026/04/an-older-video.mp4'
  const {service}=await productFixture(t,config.DATABASE_URL,'prod_media_fixture',{legacy:{video:previouslySaved}})
  const attributes={specifications:'',short_description:'',personal_summary:'',checkout_summary:'',cd_no:'',
   is_semi:false,is_ready_to_ship:true,semi_deposit:false,full_payment_only:false,show_on_checkout:false,sort:0}
  const save=(video:string)=>saveManagement({params:{section:'product-attributes'},body:{id:'prod_media_fixture',
   attributes:{...attributes,video}},auth_context:{actor_id:'test-admin'},scope:{resolve:()=>service}} as any,{json:(value:any)=>value} as any)
  const r2='https://img.3654u.top/test_c365/medusa/new-video.mp4'
  await save(previouslySaved)
  await save(r2)
  await assert.rejects(()=>save('https://img.3654u.top/c365/medusa/wrong-stage.mp4'),/store media library/)
  await assert.rejects(()=>save('https://img.3654u.top.evil.invalid/test_c365/medusa/spoofed.mp4'),/store media library/)
  assert.equal((await service.retrieveProduct()).metadata.legacy.video,r2)
  const review={reviewer_name:'Fixture',content:'Review',media:[{type:'video',url:r2}]}
  assert.deepEqual(validateReview({...review,rating:5}).media,review.media)
  assert.deepEqual(validateReview({...review,product_id:'prod_media_fixture'},true).media,review.media)
  const grandfathered={type:'video',url:previouslySaved}
  const imported={...review,rating:5,media:[grandfathered]}
  assert.throws(()=>validateReview(imported),/store media library/)
  assert.deepEqual(validateReview(imported,false,[grandfathered]).media,[grandfathered])
 }finally{
  for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value
 }
})
test('Invoice-only staff cannot read or write management pages, mail logs or PDFs',()=>{
 const grant={enabled:true,super_admin:false,pages:['invoices'],create_invoices:true,manage_payment_limit:false}
 for(const path of ['/admin/email-management','/admin/store-management/reviews','/admin/store-management/product-reviews','/admin/order-management/pdf'])for(const method of ['GET','POST'])assert.equal(allowsStaffRequest(grant,method,path),false)
 assert.throws(()=>reportFilter({from:'not-a-date'}));const filter=reportFilter({q:"' OR true--",status:'paid'});assert.equal(filter.params[0],"' OR true--");assert.equal(filter.where.includes("' OR true--"),false)
})

test('One Orders permission covers both order sources without granting mutation or Invoice staff access',()=>{
 const grant={enabled:true,super_admin:false,pages:['orders'],create_invoices:false,manage_payment_limit:false}
 assert.deepEqual(STAFF_PAGES.find(p=>p.id==='orders')?.paths,
  ['/unified-orders','/order-progress','/short-links','/payment-bills','/orders','/orders/legacy'])
 assert.deepEqual(STAFF_PAGES.find(p=>p.id==='invoices'),
  {id:'invoices',label:'交易与账单查看',paths:['/payment-bills','/orders/legacy'],api:['invoices']})
 for(const suffix of ['', '/resend', '/void']){
  const endpoint='/admin/invoices/123'+suffix
  assert.equal(allowsStaffRequest(grant,'POST',endpoint),false)
  assert.equal(allowsStaffRequest({...grant,pages:['invoices']},'POST',endpoint),false)
  assert.equal(allowsStaffRequest({...grant,pages:['invoices'],create_invoices:true},'POST',endpoint),true)
 }
 assert.equal(STAFF_PAGES.filter(p=>p.id==='orders').length,1)
 assert.equal(STAFF_PAGES.some(p=>['order-management','legacy-orders','prices'].includes(p.id)),false)
 for(const endpoint of ['/admin/orders','/admin/legacy-orders','/admin/order-management','/admin/order-management/pdf']){
  assert.equal(allowsStaffRequest(grant,'GET',endpoint),true)
  assert.equal(allowsStaffRequest(grant,'POST',endpoint),false)
  assert.equal(allowsStaffRequest({...grant,pages:['invoices']},'GET',endpoint),false)
 }
})

test('Full payment only toggle preserves a concurrent quota deduction, records history and blocks deposit checkout',async t=>{
 assert.equal(isSemiFullPaymentOnly({semi_full_payment_only:true}),true)
 assert.equal(isSemiFullPaymentOnly({full_payment_only:true}),true)
 assert.equal(isSemiFullPaymentOnly({semi_full_payment_only:false,full_payment_only:true}),false)
 assert.equal(isSemiFullPaymentOnly({}),false)

 const url='postgres://full-payment-only-fixture'
 const prevDb=process.env.DATABASE_URL
 process.env.DATABASE_URL=url
 try{
  const soldOut={enabled:false,total:0,sold:5}
  const {service,pg}=await productFixture(t,url,'prod_semi_1',{
   source:'legacy',legacy:{parity_version:1,id:9001,semi_full_payment_only:true,seckill:{enabled:true,total:1,sold:4}},
  },async db=>{
   await db.query("UPDATE product SET metadata=jsonb_set(metadata,'{legacy,seckill}',$1::jsonb) WHERE id=$2",[JSON.stringify(soldOut),'prod_semi_1'])
  })
  const reqBase={params:{section:'product-attributes'},auth_context:{actor_id:'admin_1'},scope:{resolve:()=>service}} as any
  const res={setHeader(){},json:(value:any)=>value} as any

  // GET normalizes legacy semi_full_payment_only into full_payment_only for admin UI
  const loaded:any=await getManagement({...reqBase,query:{id:'prod_semi_1'}},res)
  assert.equal(loaded.attributes.full_payment_only,true)
  assert.equal(loaded.attributes.semi_full_payment_only,true)

  const baseAttributes={...loaded.attributes,...productAttributes}

  // Admin saves full_payment_only: true -> dual-writes both keys
  assert.deepEqual(loaded.attributes.seckill,{enabled:true,total:1,sold:4})
  service.retrieveProduct.mock.resetCalls()
  const saved=await saveManagement({...reqBase,body:{id:'prod_semi_1',attributes:{...baseAttributes,full_payment_only:true}}},res) as any
  assert.deepEqual(service.retrieveProduct.mock.calls[0].arguments,['prod_semi_1',{relations:['options','options.values','tags']}])
  assert.deepEqual(Object.keys(saved),['product'])
  assert.deepEqual(saved.product.options,[{title:'Metal',values:[{value:'Gold'}]}])
  assert.deepEqual(saved.product.tags,[{value:'Fixture tag'}])
  let storedMetadata=(await service.retrieveProduct()).metadata
  assert.deepEqual(saved.product.metadata,storedMetadata)
  assert.deepEqual(storedMetadata.legacy.seckill,soldOut)
  assert.equal(storedMetadata.legacy.id,9001)
  assert.equal(storedMetadata.source,'legacy')
  assert.equal(storedMetadata.legacy.specifications,'ring size')
  const history=(await pg.query<{payload:any}>('SELECT payload FROM d4u_content_record WHERE key=$1',['product-attribute-history:prod_semi_1'])).rows[0].payload
  assert.equal(history.revision,1)
  assert.equal(history.attributes.specifications,'ring size')
  assert.equal('seckill' in history.attributes,false)
  const audit=(await pg.query<{payload:any}>("SELECT payload FROM d4u_content_record WHERE key LIKE 'admin-event:%'")).rows[0].payload
  assert.equal(audit.actor,'admin_1')
  assert.deepEqual(audit.after,history)
  assert.equal(storedMetadata.legacy.full_payment_only,true)
  assert.equal(storedMetadata.legacy.semi_full_payment_only,true)

  // catalog-checkout immediately rejects deposit variant
  const depositVariant={title:'Deposit',regular_price:100,price:100,options:{Payment:'Deposit'}}
  t.mock.method(database(url),'query',async()=>({
   rows:[{quantity:1,unit_price:100,status:'published',in_cart_channel:true,variant_id:'v',title:'Deposit',variant_metadata:{catalog_pricing:depositVariant},product_metadata:storedMetadata}],
  }))
  await assert.rejects(()=>assertCatalogSession(url,'payses_deposit_1'),/ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT/)

  // Admin can clear both import flags. Standard cart checkout still excludes deposit SKUs.
  await saveManagement({...reqBase,body:{id:'prod_semi_1',attributes:{...baseAttributes,full_payment_only:false}}},res)
  storedMetadata=(await service.retrieveProduct()).metadata
  assert.equal(storedMetadata.legacy.full_payment_only,false)
  assert.equal(storedMetadata.legacy.semi_full_payment_only,false)
  await assert.rejects(()=>assertCatalogSession(url,'payses_deposit_1'),/ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT/)
 }finally{
  if(prevDb===undefined)delete process.env.DATABASE_URL
  else process.env.DATABASE_URL=prevDb
 }
})

test('Fresh Drops weight round-trips independently and survives saves from older consoles',async t=>{
 const url='postgres://product-weight-fixture',id='prod_weight'
 const prevDb=process.env.DATABASE_URL
 process.env.DATABASE_URL=url
 try{
  const {service}=await productFixture(t,url,id,{legacy:{sort:7}})
  const req={params:{section:'product-attributes'},auth_context:{actor_id:'admin_1'},scope:{resolve:()=>service}} as any
  const res={setHeader(){},json:(value:any)=>value} as any
  const save=(patch:object)=>saveManagement({...req,body:{id,attributes:{...productAttributes,sort:7,...patch}}},res)
  const load=async()=>((await getManagement({...req,query:{id}},res)) as any).attributes
  await save({fresh_drops_weight:90})
  assert.equal((await load()).sort,7)
  await save({sort:12})
  assert.equal((await load()).fresh_drops_weight,90)
  for(const value of [-1,0.5,'90',null,Number.MAX_SAFE_INTEGER+1]){
   await assert.rejects(()=>save({fresh_drops_weight:value}),/Fresh Drops weight/)
  }
  await save({fresh_drops_weight:0})
  assert.equal((await load()).fresh_drops_weight,0)
 }finally{
  if(prevDb===undefined)delete process.env.DATABASE_URL
  else process.env.DATABASE_URL=prevDb
 }
})

for(const metadata of [null,{legacy:[]},{legacy:''}]){
 test(`Product attributes round-trip through POST and GET with stored metadata ${JSON.stringify(metadata)}`,async t=>{
  const url='postgres://product-attributes-json-fixture',id='prod_attr'
  const prevDb=process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  try{
   const {service}=await productFixture(t,url,id,metadata)
   const req={params:{section:'product-attributes'},auth_context:{actor_id:'admin_1'},scope:{resolve:()=>service}} as any
   const res={setHeader(){},json:(value:any)=>value} as any
   await saveManagement({...req,body:{id,attributes:productAttributes}},res)
   const loaded=await getManagement({...req,query:{id}},res) as any
   assert.deepEqual(loaded.attributes,{...productAttributes,video_width:null,video_height:null,catalog_cover_video:null,cover_video_width:null,cover_video_height:null,semi_full_payment_only:true})
  }finally{
   if(prevDb===undefined)delete process.env.DATABASE_URL
   else process.env.DATABASE_URL=prevDb
  }
 })
}

test('GET admin product-reviews enriches product_title, product_thumbnail, and product_handle via batch pg.Pool query (Medusa id + legacy_id + graceful fallback)', async t => {
 const url = 'postgres://product-reviews-context-fixture'
 const prevDb = process.env.DATABASE_URL
 process.env.DATABASE_URL = url
 const pg = new PGlite()
 t.after(() => {
  if (prevDb === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = prevDb
  return pg.close()
 })
 await pg.exec(`
  CREATE TABLE product(id text PRIMARY KEY,title text,handle text,thumbnail text,metadata jsonb,updated_at timestamptz,deleted_at timestamptz);
  CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
 `)
 await pg.query(
  `INSERT INTO product(id,title,handle,thumbnail,metadata) VALUES
   ('prod_01','Custom Nameplate Moissanite Pendant','custom-nameplate-moissanite-pendant','https://img.365d4u.com/pendant-195024.jpg','{"legacy_id":"195024"}'::jsonb),
   ('prod_02','Iced Out Cuban Link Chain','iced-out-cuban-link-chain',NULL,'{"legacy":{"id":"208881","image":"https://img.365d4u.com/cuban-208881.jpg"}}'::jsonb),
   ('prod_deleted','Deleted Product','deleted-product','https://img.365d4u.com/deleted.jpg','{"legacy_id":"999999"}'::jsonb)`
 )
 await pg.query(`UPDATE product SET deleted_at = now() WHERE id = 'prod_deleted'`)
 await pg.query(
  `INSERT INTO d4u_content_record(id,key,payload) VALUES
   ('c1','product-reviews',$1::jsonb)`,
  [
   JSON.stringify({
    revision: 7,
    reviews: [
     { id: 'q1', product_id: '195024', reviewer_name: 'Marcus', content: 'Can yall make it say BKG', status: 'pending', review_date: '2026-12-30T10:00:00.000Z' },
     { id: 'q2', product_id: '208881', reviewer_name: 'Devin', content: 'Does it come in 20 inch?', status: 'approved', review_date: '2026-12-29T10:00:00.000Z' },
     { id: 'q3', product_id: 'prod_01', reviewer_name: 'Taylor', content: 'Is this real 925 silver?', status: 'approved', review_date: '2026-12-28T10:00:00.000Z' },
     { id: 'q4', product_id: '999999', reviewer_name: 'Jordan', content: 'Missing or deleted product fallback', status: 'approved', review_date: '2026-12-27T10:00:00.000Z' },
    ],
   }),
  ]
 )

 let queryCount = 0
 t.mock.method(database(url), 'query', async (sql: string, params?: any[]) => {
  queryCount += 1
  return pg.query(sql, params)
 })

 const directMap = await resolveReviewProductContext(['195024', '208881', 'prod_01', '999999', ''], pg as any)
 assert.equal(directMap.get('195024')?.product_title, 'Custom Nameplate Moissanite Pendant')
 assert.equal(directMap.get('195024')?.product_handle, 'custom-nameplate-moissanite-pendant')
 assert.equal(directMap.get('195024')?.product_thumbnail, 'https://img.365d4u.com/pendant-195024.jpg')
 assert.equal(directMap.get('208881')?.product_thumbnail, 'https://img.365d4u.com/cuban-208881.jpg')
 assert.equal(directMap.get('prod_01')?.product_handle, 'custom-nameplate-moissanite-pendant')
 assert.equal(directMap.has('999999'), false)

 queryCount = 0
 const res = { setHeader() {}, json: (v: any) => v } as any
 const payload = (await getManagement({ params: { section: 'product-reviews' }, query: {} } as any, res)) as any

 // 1 query for contentRecord + 1 query for private emails + 1 batch query for products = 3 total (no N+1)
 assert.equal(queryCount, 3)
 assert.equal(payload.reviews.length, 4)

 const byId = new Map<string, any>(payload.reviews.map((r: any) => [r.id, r]))
 assert.equal(byId.get('q1').product_title, 'Custom Nameplate Moissanite Pendant')
 assert.equal(byId.get('q1').product_thumbnail, 'https://img.365d4u.com/pendant-195024.jpg')
 assert.equal(byId.get('q1').product_handle, 'custom-nameplate-moissanite-pendant')
 assert.equal(byId.get('q2').product_title, 'Iced Out Cuban Link Chain')
 assert.equal(byId.get('q2').product_thumbnail, 'https://img.365d4u.com/cuban-208881.jpg')
 assert.equal(byId.get('q2').product_handle, 'iced-out-cuban-link-chain')
 assert.equal(byId.get('q3').product_title, 'Custom Nameplate Moissanite Pendant')
 assert.equal(byId.get('q4').product_title, undefined)
 assert.equal(byId.get('q4').product_thumbnail, undefined)
 assert.equal(byId.get('q4').product_handle, undefined)
})
