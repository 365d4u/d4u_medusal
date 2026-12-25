import {test} from 'node:test'
import assert from 'node:assert/strict'
import {allowsStaffRequest,currentFeishuPermissions,requireStaffAccess,StaffGrant,isFeishuAdministrator,defaultFeishuGrant,currentStaffGrant} from '../src/lib/staff-access'
import {database} from '../src/modules/payment-shared/security'
import {CustomerEmailPass,resolveEmailPassAuthService} from '../src/modules/customer-emailpass'

const viewer:StaffGrant={enabled:true,super_admin:false,pages:['invoices'],create_invoices:false,manage_payment_limit:false}
test('product publication grants exactly one write and no native or CLI editor privileges',()=>{
 const path='/admin/products/prod_1/status'
 const publisher={...viewer,pages:['products-publish']}
 for(const grant of [null,{...publisher,enabled:false},{...publisher,super_admin:true,enabled:false},
  {...viewer,pages:['products']},{...viewer,pages:['catalog-read']},{...viewer,pages:['category-publish']}])
  assert.equal(allowsStaffRequest(grant,'POST',path),false)
 assert.ok(allowsStaffRequest({...publisher,pages:['products','products-publish']},'POST',path))
 for(const grant of [publisher]) {
  assert.equal(allowsStaffRequest(grant,'POST',path),true)
  for(const method of ['GET','DELETE','PATCH','PUT'])
   assert.equal(allowsStaffRequest(grant,method,path),false)
  for(const other of [path+'/extra',path+'-other','/admin/products','/admin/products/batch',
   '/admin/products/prod_1','/admin/products/prod_1/variants','/admin/products/prod_1/variants/variant_1',
   '/admin/inventory-items','/admin/catalog-cli/products/publish','/admin/catalog-cli/products/upsert',
   '/admin/products/prod_1%2Fvariants/status','/admin/products/prod_1/variants/status'])
   for(const method of ['POST','DELETE','PATCH','PUT'])
    assert.equal(allowsStaffRequest(grant,method,other),false,method+' '+other)
 }
 for(const other of ['/admin/store-management/product-attributes','/admin/r2-video-upload','/admin/r2-media-upload/prepare'])
  assert.equal(allowsStaffRequest(publisher,'POST',other),false)
 assert.equal(allowsStaffRequest(publisher,'GET','/admin/products'),false)
 assert.equal(allowsStaffRequest({...viewer,super_admin:true},'POST','/admin/products/prod_1'),true)
})
test('contact editor grants only the contact resource, and store settings is read-only', () => {
 const path='/admin/store-management/contact-channels'
 const editor={...viewer,pages:['contact-channels-edit']}
 const reader={...viewer,pages:['store-settings']}
 const admin={...viewer,super_admin:true}
 for(const method of ['GET','POST']){
  for(const grant of [admin,editor,{...editor,pages:[...editor.pages,...reader.pages]}])
   assert.equal(allowsStaffRequest(grant,method,path+'?v=1'),true)
  assert.equal(allowsStaffRequest(reader,method,path),method==='GET')
  for(const grant of [null,viewer,{...viewer,pages:['email-log']},{...viewer,pages:['orders']},
   {...viewer,pages:[],custom_order_role:'finance' as const},{...admin,enabled:false},{...editor,enabled:false}])
   assert.equal(allowsStaffRequest(grant,method,path),false)
  for(const other of [path+'/',path+'/other',path+'-extra','/admin/stores','/admin/regions','/admin/store-management/website','/admin/store-management/payments',
   '/admin/store-management/payment-policy','/admin/store-management/payment-connections','/admin/staff-access',
   '/admin/staff-access/roles','/admin/orders','/admin/custom-orders','/admin/invoices','/admin/users'])
   assert.equal(allowsStaffRequest(editor,method,other),false,method+' '+other)
 }
 for(const method of ['PUT','PATCH','DELETE','HEAD','OPTIONS'])
  assert.equal(allowsStaffRequest(editor,method,path),false)
})
test('disabled staff cannot use contact endpoints even with an editor or administrator grant',async t=>{
 const original=process.env
 process.env={...original,STAFF_ACCESS_ENABLED:'true',DATABASE_URL:'postgres://disabled-contact-fixture'}
 t.after(()=>{process.env=original})
 const grant={...viewer,enabled:false,super_admin:true,pages:['contact-channels-edit']}
 t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[{payload:grant}]}))
 for(const method of ['GET','POST']){
  const req={auth_context:{actor_type:'user',actor_id:'disabled'},method,originalUrl:'/admin/store-management/contact-channels'}
  await assert.rejects(requireStaffAccess(req,{},()=>assert.fail('unauthorized')), {type:'forbidden'})
 }
})
test('Page access fails closed and view permissions never imply write or account management',()=>{
 assert.equal(allowsStaffRequest(null,'GET','/admin/invoices'),false)
 assert.equal(allowsStaffRequest(viewer,'GET','/admin/invoices?limit=20'),true)
 for(const path of ['/admin/customers','/admin/users','/admin/staff-access','/admin/invoices-export','/admin/api-keys'])assert.equal(allowsStaffRequest(viewer,'GET',path),false)
 for(const path of ['/admin/invoices','/admin/invoices/200005/payment-policy','/admin/users/me','/admin/staff-access'])assert.equal(allowsStaffRequest(viewer,'POST',path),false)
 assert.equal(allowsStaffRequest({...viewer,create_invoices:true},'POST','/admin/invoices'),true)
 assert.equal(allowsStaffRequest({...viewer,manage_payment_limit:true},'POST','/admin/invoices/200005/payment-policy'),true)
 assert.equal(allowsStaffRequest({...viewer,enabled:false,super_admin:true},'GET','/admin/users'),false)
 assert.equal(allowsStaffRequest({...viewer,super_admin:true},'POST','/admin/staff-access'),true)
 assert.equal(allowsStaffRequest({...viewer,pages:['products']},'GET','/admin/collections'),true)
 assert.equal(allowsStaffRequest(viewer,'GET','/admin/collections'),false)
})
test('Customer email credentials use an independent provider namespace',()=>{
 const base=resolveEmailPassAuthService()
 assert.equal(typeof base,'function')
 assert.equal((base as any).identifier,'emailpass')
 assert.equal(CustomerEmailPass.identifier,'customer-emailpass')
 assert.equal(CustomerEmailPass.DISPLAY_NAME,'Customer email/password')
 const provider=new CustomerEmailPass({logger:{} as any},{})
 assert.equal(provider.provider,'customer-emailpass')
 assert.equal(typeof provider.authenticate,'function')
 assert.equal(typeof provider.register,'function')
 assert.equal(typeof provider.update,'function')
 assert.throws(()=>resolveEmailPassAuthService({services:[]}),/Unable to resolve EmailPassAuthService/)
 assert.throws(()=>resolveEmailPassAuthService({services:[class UnrelatedProvider {}]}),/Unable to resolve EmailPassAuthService/)
})
test('Product managers can access product-attributes and r2-video-upload while unauthorized staff fail closed',()=>{
 const productManager:StaffGrant={enabled:true,super_admin:false,pages:['products'],create_invoices:false,manage_payment_limit:false}
 assert.equal(allowsStaffRequest(productManager,'GET','/admin/store-management/product-attributes?id=prod_1'),true)
 assert.equal(allowsStaffRequest(productManager,'POST','/admin/store-management/product-attributes'),true)
 assert.equal(allowsStaffRequest(productManager,'POST','/admin/r2-video-upload'),true)
 // Fail-closed on unsupported methods or unrelated admin mutations
 assert.equal(allowsStaffRequest(productManager,'DELETE','/admin/store-management/product-attributes'),false)
 assert.equal(allowsStaffRequest(productManager,'POST','/admin/store-management/payment-connections'),false)
 assert.equal(allowsStaffRequest(productManager,'POST','/admin/store-management/payments'),false)
 assert.equal(allowsStaffRequest(productManager,'POST','/admin/products'),true)
 // Staff without products page permission are rejected
 for(const grant of [
  viewer,
  {...viewer,pages:['orders']},
  {...viewer,pages:['store-settings']},
  {...productManager,enabled:false},
 ]){
  assert.equal(allowsStaffRequest(grant,'GET','/admin/store-management/product-attributes?id=prod_1'),false)
  assert.equal(allowsStaffRequest(grant,'POST','/admin/store-management/product-attributes'),false)
  assert.equal(allowsStaffRequest(grant,'POST','/admin/r2-video-upload'),false)
 }
})
test('Current account assignments revoke existing tokens and reject customer actors',async t=>{
 const original={...process.env};Object.assign(process.env,{STAFF_ACCESS_ENABLED:'true',DATABASE_URL:'postgres://staff-access-fixture'})
 let grant:any=viewer
 t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[{payload:grant}]}))
 try{
  let next=0;const req={auth_context:{actor_type:'user',actor_id:'user_test'},method:'GET',originalUrl:'/admin/invoices'}
  await requireStaffAccess(req,{},()=>next++);assert.equal(next,1)
  grant={...viewer,enabled:false};await assert.rejects(requireStaffAccess(req,{},()=>next++))
  await assert.rejects(requireStaffAccess({...req,auth_context:{actor_type:'customer',actor_id:'cus_test'}},{},()=>next++))
  assert.equal(next,1)
 }finally{for(const k of Object.keys(process.env))if(!(k in original))delete process.env[k];Object.assign(process.env,original)}
})
test('Feishu login resolves only explicitly allocated accounts and observes revocations',async t=>{
 const original={...process.env};Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_TENANT_KEY:'test-tenant',FEISHU_INVOICE_ACCESS:'app',FEISHU_ADMIN_BINDINGS:'{}',STAFF_ACCESS_ENABLED:'true',DATABASE_URL:'postgres://staff-feishu-fixture'})
 let binding:any=null,grant:any=null
 t.mock.method(database(process.env.DATABASE_URL!),'query',async(sql:string)=>({rows:sql.includes('FROM "user"')?(grant?[{payload:grant}]:[]):binding?[{payload:binding}]:[]}))
 const user={tenant_key:'test-tenant',open_id:'ou_example'}
 try{
  assert.equal((await currentFeishuPermissions(user)).admin_id,null)
  binding={enabled:true,user_id:'user_allocated'};grant={...viewer};assert.equal((await currentFeishuPermissions(user)).admin_id,'user_allocated')
  grant.enabled=false;assert.equal((await currentFeishuPermissions(user)).admin_id,null)
  grant.enabled=true;binding.enabled=false;assert.equal((await currentFeishuPermissions(user)).admin_id,null)
 }finally{for(const k of Object.keys(process.env))if(!(k in original))delete process.env[k];Object.assign(process.env,original)}
})
test('Automatic staff access never grants administrator status based on a name or saved manual grant',async t=>{
 const original={...process.env};Object.assign(process.env,{FEISHU_DEFAULT_ROLE:'invoice',FEISHU_TENANT_KEY:'tenant',FEISHU_ADMIN_IDENTITIES:'["open:ou_authorized","user:employee_verified"]',DATABASE_URL:'postgres://auto-staff-fixture'})
 let saved:any={enabled:true,super_admin:true,pages:['customers']},users:any[]=[]
 t.mock.method(database(process.env.DATABASE_URL!),'query',async(sql:string)=>sql.includes('FROM "user"')?{rows:[{id:'user_test',payload:saved}]}:{rows:users.map(feishu=>({feishu}))})
 try{
  const ordinary={tenant_key:'tenant',open_id:'ou_ordinary',name:'张胜超'}
  assert.equal(isFeishuAdministrator(ordinary),false)
  assert.equal(isFeishuAdministrator({...ordinary,name:'ada'}),false)
  assert.equal(isFeishuAdministrator({...ordinary,open_id:'ou_authorized'}),true)
  assert.equal(isFeishuAdministrator({...ordinary,user_id:'employee_verified'}),true)
  assert.equal(isFeishuAdministrator({...ordinary,tenant_key:'external',open_id:'ou_authorized'}),false)
  assert.deepEqual(await currentStaffGrant('user_test'),defaultFeishuGrant())
  users=[ordinary];assert.equal((await currentStaffGrant('user_test'))?.super_admin,false)
  users=[{...ordinary,open_id:'ou_authorized'}];assert.equal((await currentStaffGrant('user_test'))?.super_admin,true)
  saved={enabled:false,super_admin:true};assert.equal((await currentStaffGrant('user_test'))?.enabled,false)
 }finally{for(const k of Object.keys(process.env))if(!(k in original))delete process.env[k];Object.assign(process.env,original)}
})

test('either order permission covers progress without granting customer identities or unrelated short links',()=>{
 for(const page of ['orders','custom-orders']){
  const grant={...viewer,pages:[page]}
  for(const suffix of ['unified-orders','order-progress-queue','order-progress-links','order-progress-links/orders',
    'order-progress-links/customers/search','short-links'])
   assert.ok(allowsStaffRequest(grant,'GET','/admin/'+suffix),suffix)
  for(const suffix of ['order-progress','order-progress-links','order-progress-links/OPL_1/revoke','order-progress-queue/ORD_1/dismiss'])
   assert.ok(allowsStaffRequest(grant,'POST','/admin/'+suffix),suffix)
  for(const suffix of ['short-links','short-links/p/abc/revoke','customer-tools/preview-codes','order-progress-links/anything'])
   assert.equal(allowsStaffRequest(grant,'POST','/admin/'+suffix),false,suffix)
  assert.ok(allowsStaffRequest({...grant,pages:[page,'customers']},'POST','/admin/customer-tools/preview-codes'))
 }
})

test('delegated stock, promotion and price changes are scoped by path, method and payload',async t=>{
 const original=process.env
 process.env={...original,STAFF_ACCESS_ENABLED:'true',DATABASE_URL:'postgres://stock-price-fixture'}
 t.after(()=>{process.env=original})
 let grant={...viewer,pages:['inventory']}
 t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[{payload:grant}]}))
 const authorize=async(method:string,originalUrl:string,body:object={})=>{
  let authorized=false
  await requireStaffAccess({auth_context:{actor_type:'user',actor_id:'employee'},method,originalUrl,body},{},()=>{authorized=true})
  assert.ok(authorized)
 }
 const levels='/admin/inventory-items/iitem_1/location-levels', level=levels+'/sloc_1'
 await authorize('POST',levels,{location_id:'sloc_1',stocked_quantity:0})
 await authorize('POST',level,{stocked_quantity:5})
 for(const body of [{stocked_quantity:-1},{stocked_quantity:1.5},{stocked_quantity:1,incoming_quantity:2},
    {stocked_quantity:1,location_id:'other'},{stocked_quantity:'10'},{stocked_quantity:1,metadata:{}}])
  await assert.rejects(authorize('POST',level,body),{type:'forbidden'})
 for(const path of ['/admin/inventory-items','/admin/inventory-items/iitem_1',levels+'/batch','/admin/stock-locations/sloc_1',
   '/admin/reservations','/admin/promotions','/admin/price-lists'])
  await assert.rejects(authorize('POST',path,{stocked_quantity:1}),{type:'forbidden'})
 await assert.rejects(authorize('DELETE',level),{type:'forbidden'})
 grant={...grant,pages:['promotions']}
 for(const base of ['/admin/promotions','/admin/price-lists']){
  for(const method of ['GET','POST']){
   await authorize(method,base)
   await authorize(method,base+'/id_1')
  }
  await authorize('DELETE',base+'/id_1')
 }
 const prices='/admin/price-lists/plist_1/prices'
 await authorize('GET',prices)
 await authorize('POST',prices+'/batch',{create:[],update:[],delete:[]})
 await authorize('POST',prices+'/batch',{delete:['price_1']})
 await authorize('GET','/admin/products?q=ring&fields=id%2Ctitle%2Cstatus%2C*variants%2C*variants.prices')
 await assert.rejects(authorize('GET','/admin/products?fields=*'),{type:'forbidden'})
 for(const path of [level,'/admin/products','/admin/products/prod_a/status','/admin/uploads'])
  await assert.rejects(authorize('POST',path,{stocked_quantity:1}),{type:'forbidden'})
})

test('business operations have independent grants and read-only pages cannot mutate them',()=>{
 const rows:[string,string,string][]=[
  ['products','POST','products'],['products','POST','products/prod_a'],
  ['products','POST','products/prod_a/variants'],['products','POST','products/prod_a/options/batch'],
  ['products','POST','products/prod_a/variants/variant_a/inventory-items'],
  ['products','DELETE','products/prod_a/variants/variant_a'],['products','POST','product-options/opt_a'],
  ['products','POST','product-tags'],['products','DELETE','product-tags/ptag_a'],
  ['products','POST','product-categories/pcat_x'],['products','POST','uploads'],
  ['store-settings-edit','POST','store-management/website'],['store-settings-edit','GET','store-management/daily-sync'],
  ['store-settings-edit','POST','store-management/daily-sync'],['email-manage','POST','email-management'],
  ['tracking-manage','POST','tracking/dispatch'],['tracking-manage','POST','tracking/events/evt_a/replay'],
  ['orders','POST','orders/order_a/fulfillments'],['orders','POST','orders/order_a/fulfillments/ful_1/shipments'],
  ['orders','POST','orders/order_a/fulfillments/ful_1/mark-as-delivered'],['orders','POST','orders/order_a/cancel'],
  ['customers','POST','customers/cus_1'],['customers','GET','sms-consent-submissions'],
 ]
 for(const [page,method,path] of rows){
  const check=(pages:string[],enabled=true)=>allowsStaffRequest({...viewer,pages,enabled},method,'/admin/'+path)
  assert.ok(check([page]),path)
  assert.equal(check([page],false),false,path)
  assert.equal(check(['tracking','email-log','store-settings','invoices']),false,path)
 }
 for(const role of ['staff','supervisor','admin','finance'] as const){
  const grant={...viewer,pages:[],custom_order_role:role}
  assert.equal(allowsStaffRequest(grant,'POST','/admin/order-center/events/replay'),role==='admin')
  for(const path of ['payments','payment-connections'])for(const method of ['POST','GET'])
   assert.equal(allowsStaffRequest(grant,method,'/admin/store-management/'+path),role==='finance'||role==='admin')
  assert.equal(allowsStaffRequest(grant,'POST','/admin/store-management/website'),false)
 }
 const grant={...viewer,pages:['orders','customers','products','store-settings-edit','tracking-manage','email-manage']}
 for(const path of ['payments/pay_a/refund','payments/pay_a/capture','orders/order_a/payment-sessions',
  'products/batch','products/prod_a/status','inventory-items/i/location-levels/l','store-management/payment-policy',
  'store-management/payment-connections','store-management/payments','tracking/events/replay','uploads/anything'])
  assert.equal(allowsStaffRequest(grant,'POST','/admin/'+path),false,path)
})

test('native draft and variant edits cannot change publication, internal anchors, ownership or customer identity', async t=>{
 const original=process.env
 process.env={...original,STAFF_ACCESS_ENABLED:'true',DATABASE_URL:'postgres://catalog-guard-fixture'}
 t.after(()=>{process.env=original})
 const grant={...viewer,pages:['products','customers']}
 t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[{payload:grant}]}))
 const scope={resolve:()=>({
  retrieveProduct:async(id:string)=>({id,metadata:{internal_only:id==='prod_system'},variants:[{id:'variant_a'}]}),
  retrieveProductOption:async()=>({products:[{metadata:{internal_only:true}}]}),
 })}
 const save=(path:string,body:object,method='POST')=>requireStaffAccess({
  auth_context:{actor_type:'user',actor_id:'employee'},method,originalUrl:'/admin/'+path,body,scope,
 },{},()=>true)
 await save('products',{title:'Ring',status:'draft'})
 await save('products/prod_a',{title:'Pendant'})
 await save('products/prod_a/variants/variant_a',{title:'Small'})
 await save('customers/cus_a',{first_name:'Alex'})
 for(const [path,body] of [
  ['products',{status:'published'}],['products',{status:'draft',variants:[{sku:'CUSTOM-JEWELRY-GENERIC'}]}],
  ['products/prod_a',{status:'draft'}],['products/prod_a',{status:'published'}],['products/prod_a',{sales_channels:[]}],
  ['products/prod_a',{metadata:{legacy:{internal_only:true}}}],['products/prod_system',{metadata:{}}],
  ['products/prod_a/variants/variant_other',{title:'Small'}],['products/prod_a/variants',{sku:'CUSTOM-JEWELRY-GENERIC'}],
  ['product-options/opt_x',{title:'Other'}],['customers/cus_a',{email:'replacement@example.org'}],
 ] as const) await assert.rejects(save(path,body),{type:'forbidden'},path)
 await assert.rejects(save('products/prod_system/variants/variant_a',{},'DELETE'),{type:'forbidden'})
})
