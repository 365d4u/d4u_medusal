import {test} from 'node:test'
import assert from 'node:assert/strict'
import {database} from '../src/modules/payment-shared/security'
import {PAYMENT_METHODS,validatePaymentSettings,assertMethodEnabled,publicReviews,validateReview,reviewImport,validateCommentThreads,validateWebsiteContent,validAdminMediaUrl} from '../src/lib/store-management'
import {GET as getManagement,POST as saveManagement} from '../src/api/admin/store-management/[section]/route'
import {isSemiFullPaymentOnly} from '../src/lib/catalog-pricing'
import {assertCatalogSession} from '../src/lib/catalog-checkout'
import {EMAIL_DEFAULTS,validateTemplates,renderMailTemplate} from '../src/lib/email-management'
import {allowsStaffRequest,STAFF_PAGES} from '../src/lib/staff-access'
import {reportFilter} from '../src/lib/admin-order-report'
test('Payment settings require unique known providers, valid limits and at least one enabled method',()=>{
 const value={methods:PAYMENT_METHODS.map(m=>({...m,enabled:true})),ocean:{enabled:true,threshold:1000}}
 assert.equal(validatePaymentSettings(value).ocean.threshold,1000)
 assert.throws(()=>validatePaymentSettings({...value,methods:value.methods.map(m=>({...m,enabled:false}))}))
 assert.throws(()=>validatePaymentSettings({...value,methods:[value.methods[0],value.methods[0],value.methods[1]]}))
 assert.throws(()=>validatePaymentSettings({...value,ocean:{enabled:true,threshold:-1}}))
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

test('Product video saves use scoped R2 uploads and stored review media can be retained',async t=>{
 const config={BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',
  PUBLIC_BACKEND_URL:'https://testmedusa.365d4u.com',R2_PREFIX:'test_c365/medusa/',R2_PUBLIC_URL:'https://img.3654u.top',
  DATABASE_URL:'postgres://test-admin-media-fixture'}
 const previous=Object.fromEntries(Object.keys(config).map(key=>[key,process.env[key]]))
 Object.assign(process.env,config)
 try{
  t.mock.method(database(config.DATABASE_URL),'connect',async()=>({query:async()=>({rows:[]}),release(){}}))
  const saved:any[]=[]
  const previouslySaved='https://img.3654u.top/c365/2026/04/an-older-video.mp4'
  const service={retrieveProduct:async()=>({id:'prod_media_fixture',metadata:{legacy:{video:previouslySaved}}}),
   updateProducts:async(_id:string,update:any)=>{saved.push(update);return update}}
  const attributes={specifications:'',short_description:'',personal_summary:'',checkout_summary:'',cd_no:'',
   is_semi:false,is_ready_to_ship:true,semi_deposit:false,full_payment_only:false,show_on_checkout:false,sort:0}
  const save=(video:string)=>saveManagement({params:{section:'product-attributes'},body:{id:'prod_media_fixture',
   attributes:{...attributes,video}},auth_context:{actor_id:'test-admin'},scope:{resolve:()=>service}} as any,{json:(value:any)=>value} as any)
  const r2='https://img.3654u.top/test_c365/medusa/new-video.mp4'
  await save(r2)
  await save(previouslySaved)
  await assert.rejects(()=>save('https://img.3654u.top/c365/medusa/wrong-stage.mp4'),/store media library/)
  await assert.rejects(()=>save('https://img.3654u.top.evil.invalid/test_c365/medusa/spoofed.mp4'),/store media library/)
  assert.deepEqual(saved.map(row=>row.metadata.legacy.video),[r2,previouslySaved])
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
 assert.equal(STAFF_PAGES.filter(p=>p.id==='orders').length,1)
 assert.equal(STAFF_PAGES.some(p=>['order-management','legacy-orders','promotions','prices'].includes(p.id)),false)
 for(const endpoint of ['/admin/orders','/admin/legacy-orders','/admin/order-management','/admin/order-management/pdf']){
  assert.equal(allowsStaffRequest(grant,'GET',endpoint),true)
  assert.equal(allowsStaffRequest(grant,'POST',endpoint),false)
  assert.equal(allowsStaffRequest({...grant,pages:['invoices']},'GET',endpoint),false)
 }
})

test('Full payment only toggle dual-writes legacy fields and immediately blocks deposit checkout',async t=>{
 assert.equal(isSemiFullPaymentOnly({semi_full_payment_only:true}),true)
 assert.equal(isSemiFullPaymentOnly({full_payment_only:true}),true)
 assert.equal(isSemiFullPaymentOnly({semi_full_payment_only:false,full_payment_only:true}),false)
 assert.equal(isSemiFullPaymentOnly({}),false)

 const url='postgres://full-payment-only-fixture'
 const prevDb=process.env.DATABASE_URL
 process.env.DATABASE_URL=url
 try{
  let storedMetadata:any={legacy:{parity_version:1,id:9001,semi_full_payment_only:true}}
  t.mock.method(database(url),'connect',async()=>({query:async()=>({rows:[]}),release(){}}))
  const service={
   retrieveProduct:async()=>({id:'prod_semi_1',title:'Semi product',metadata:storedMetadata}),
   updateProducts:async(_id:string,update:any)=>{storedMetadata=update.metadata;return {id:'prod_semi_1',metadata:storedMetadata}},
  }
  const reqBase={params:{section:'product-attributes'},auth_context:{actor_id:'admin_1'},scope:{resolve:()=>service}} as any
  const res={setHeader(){},json:(value:any)=>value} as any

  // GET normalizes legacy semi_full_payment_only into full_payment_only for admin UI
  const loaded:any=await getManagement({...reqBase,query:{id:'prod_semi_1'}},res)
  assert.equal(loaded.attributes.full_payment_only,true)
  assert.equal(loaded.attributes.semi_full_payment_only,true)

  const baseAttributes={specifications:'',short_description:'',personal_summary:'',checkout_summary:'',cd_no:'',
   is_semi:true,is_ready_to_ship:false,semi_deposit:true,show_on_checkout:false,sort:0,video:''}

  // Admin saves full_payment_only: true -> dual-writes both keys
  await saveManagement({...reqBase,body:{id:'prod_semi_1',attributes:{...baseAttributes,full_payment_only:true}}},res)
  assert.equal(storedMetadata.legacy.full_payment_only,true)
  assert.equal(storedMetadata.legacy.semi_full_payment_only,true)

  // catalog-checkout immediately rejects deposit variant
  const depositVariant={title:'Deposit',regular_price:100,price:100,options:{Payment:'Deposit'}}
  t.mock.method(database(url),'query',async()=>({
   rows:[{quantity:1,unit_price:100,title:'Deposit',variant_metadata:{catalog_pricing:depositVariant},product_metadata:storedMetadata}],
  }))
  await assert.rejects(()=>assertCatalogSession(url,'payses_deposit_1'),/requires full payment/)

  // Admin unchecks full_payment_only: false -> clears both keys and deposit checkout passes
  await saveManagement({...reqBase,body:{id:'prod_semi_1',attributes:{...baseAttributes,full_payment_only:false}}},res)
  assert.equal(storedMetadata.legacy.full_payment_only,false)
  assert.equal(storedMetadata.legacy.semi_full_payment_only,false)
  await assert.doesNotReject(()=>assertCatalogSession(url,'payses_deposit_1'))
 }finally{
  if(prevDb===undefined)delete process.env.DATABASE_URL
  else process.env.DATABASE_URL=prevDb
 }
})
