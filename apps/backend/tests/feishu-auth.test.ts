import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {feishuIdentity,feishuPermissions,verifyFeishuBridge} from '../src/lib/feishu-access'
import {requireFeishuAccess} from '../src/lib/feishu-middleware'
import FeishuAuth from '../src/modules/feishu-auth/service'
import {database} from '../src/modules/payment-shared/security'

const user={tenant_key:'tenant-test',open_id:'ou_test',union_id:'on_test',name:'Example'}
const env={FEISHU_ENABLED:'true',FEISHU_TENANT_KEY:'tenant-test'}
const secret='test-only-bridge-key-with-at-least-32-characters',origin='https://example.invalid'
test('Feishu grants fail closed, bind stable IDs and never match by email or name',()=>{
 assert.equal(feishuPermissions(user,env).invoice,false)
 assert.equal(feishuPermissions(user,{...env,FEISHU_INVOICE_ALLOWLIST:'["union:on_test"]'}).invoice,true)
 assert.equal(feishuPermissions(user,{...env,FEISHU_INVOICE_ALLOWLIST:'["Example"]'}).invoice,false)
 assert.equal(feishuPermissions(user,{...env,FEISHU_INVOICE_ACCESS:'app'}).admin_id,null)
 assert.throws(()=>feishuPermissions({...user,tenant_key:'other'},env))
 assert.throws(()=>feishuPermissions(user,{...env,FEISHU_ENABLED:'false'}))
 assert.throws(()=>feishuPermissions(user,{...env,FEISHU_ADMIN_BINDINGS:'{"union:on_test":"user_1","open:ou_test":"user_2"}'}))
 assert.notEqual(feishuIdentity(user),feishuIdentity({...user,tenant_key:'other'}))
})
test('Admin-only mode grants only the configured Feishu employee, without invoice access',()=>{
 const policy={...env,FEISHU_ADMIN_ONLY:'true',FEISHU_INVOICE_ACCESS:'app',FEISHU_ADMIN_BINDINGS:'{"user:employee_id":"user_existing"}'}
 assert.deepEqual(feishuPermissions({...user,user_id:'employee_id'},policy),{invoice:false,admin_id:'user_existing'})
 assert.deepEqual(feishuPermissions({...user,user_id:'another_employee'},policy),{invoice:false,admin_id:null})
 assert.throws(()=>feishuPermissions({...user,tenant_key:'external',user_id:'employee_id'},policy))
})
test('Admin-only login rejects other employees before recording or linking their identity',async t=>{
 const original={...process.env}
 Object.assign(process.env,env,{FEISHU_ADMIN_ONLY:'true',FEISHU_ADMIN_BINDINGS:'{"user:employee_id":"user_existing"}',FEISHU_BRIDGE_SECRET:secret,STOREFRONT_URL:origin,DATABASE_URL:'postgres://admin-only-test'})
 const query=t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[]}))
 const fetchMock=t.mock.method(globalThis,'fetch',async(url:any)=>new Response(JSON.stringify(String(url).endsWith('/oauth/token')
  ?{code:0,access_token:'fixture-token'}:{code:0,data:{...user,user_id:'other_employee'}})))
 const attempt=(actor:string)=>{
  const assertion=JSON.stringify({actor,timestamp:Date.now(),code:'code-once',verifier:'v'.repeat(64),redirect_uri:origin+'/api/staff/feishu/callback'})
  return new FeishuAuth().authenticate({actor_type:actor,body:{assertion,signature:createHmac('sha256',secret).update(assertion).digest('hex')}} as any,{} as any)
 }
 try{
  assert.equal((await attempt('invoice_staff')).success,false)
  assert.equal(fetchMock.mock.callCount(),0)
  assert.equal((await attempt('user')).success,false)
  assert.equal(fetchMock.mock.callCount(),2)
  assert.equal(query.mock.callCount(),0)
 }finally{for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original)}
})
test('The login bridge rejects tampering, expiry, actor escalation and callback replacement',()=>{
 const make=(overrides={})=>JSON.stringify({actor:'invoice_staff',timestamp:100000,code:'code-once',verifier:'v'.repeat(64),redirect_uri:origin+'/api/staff/feishu/callback',...overrides})
 const sign=(s:string)=>createHmac('sha256',secret).update(s).digest('hex')
 const request=make();assert.equal(verifyFeishuBridge(request,sign(request),secret,'invoice_staff',origin,100000).code,'code-once')
 assert.throws(()=>verifyFeishuBridge(request+' ',sign(request),secret,'invoice_staff',origin,100000))
 assert.throws(()=>verifyFeishuBridge(request,sign(request),secret,'user',origin,100000))
 assert.throws(()=>verifyFeishuBridge(request,sign(request),secret,'invoice_staff',origin,200001))
 const bad=make({redirect_uri:'https://other.invalid/callback'});assert.throws(()=>verifyFeishuBridge(bad,sign(bad),secret,'invoice_staff',origin,100000))
})
test('Revoked or invoice-only identities cannot use administrator endpoints',async t=>{
 const original={...process.env};Object.assign(process.env,env,{FEISHU_INVOICE_ACCESS:'app',FEISHU_ADMIN_BINDINGS:'{}',DATABASE_URL:'postgres://revocation-test'})
 t.mock.method(database(process.env.DATABASE_URL!),'query',async()=>({rows:[]}))
 try{
  let permitted=false;const ctx={auth_provider:'feishu',actor_type:'invoice_staff',actor_id:feishuIdentity(user),user_metadata:{feishu:user}}
  await requireFeishuAccess({auth_context:ctx},{},()=>permitted=true);assert.equal(permitted,true)
  await assert.rejects(requireFeishuAccess({auth_context:{...ctx,actor_type:'user',actor_id:'user_admin'}},{},()=>{}))
  process.env.FEISHU_ENABLED='false';await assert.rejects(requireFeishuAccess({auth_context:ctx},{},()=>{}))
 }finally{for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original)}
})
test('Code exchange obtains verified identity, persists a restricted actor and discards Feishu tokens',async t=>{
 const original={...process.env},url='postgres://feishu-unit-fixture'
 Object.assign(process.env,env,{FEISHU_INVOICE_ACCESS:'app',FEISHU_ADMIN_BINDINGS:'{}',FEISHU_BRIDGE_SECRET:secret,STOREFRONT_URL:origin,DATABASE_URL:url})
 const pool=database(url),queries:any[]=[]
 t.mock.method(pool,'query',async(...args:any[])=>{queries.push(args);return {rows:[]}})
 let exchanges=0
 t.mock.method(globalThis,'fetch',async(url:any,options:any)=>{
  if(String(url)==='https://open.feishu.cn/open-apis/authen/v2/oauth/token'){exchanges++;assert.equal(options.headers['Content-Type'],'application/json; charset=utf-8');assert.equal(JSON.parse(options.body).code_verifier,'v'.repeat(64));assert.equal(JSON.parse(options.body).redirect_uri,origin+'/api/staff/feishu/callback');return new Response(JSON.stringify({code:0,access_token:'never-persist-this-token'}))}
  assert.equal(String(url),'https://open.feishu.cn/open-apis/authen/v1/user_info');assert.equal(options.headers.Authorization,'Bearer never-persist-this-token')
  return new Response(JSON.stringify({code:0,data:user}))
 })
 const provider=new FeishuAuth(),id={id:'authid_test',provider_identities:[]}
 const identities:any={retrieve:async()=>id,update:async(_id:any,data:any)=>({...id,provider_identities:[{provider:'feishu',...data}]})}
 try{
  const assertion=JSON.stringify({actor:'invoice_staff',timestamp:Date.now(),code:'code-once',verifier:'v'.repeat(64),redirect_uri:origin+'/api/staff/feishu/callback'})
  const result=await provider.authenticate({actor_type:'invoice_staff',body:{assertion,signature:createHmac('sha256',secret).update(assertion).digest('hex')}} as any,identities)
  assert.equal(result.success,true);assert.equal(result.authIdentity?.app_metadata?.user_id,null);assert.equal(result.authIdentity?.app_metadata?.invoice_staff_id,feishuIdentity(user));assert.equal(exchanges,1)
  assert.equal(JSON.stringify([result,queries]).includes('never-persist-this-token'),false)
  const missing={retrieve:async()=>{throw Object.assign(new Error('Not linked'),{type:'not_found'})},
    create:t.mock.fn(async()=>id)}
  const unlinked=await provider.authenticate({actor_type:'invoice_staff',body:{assertion,
    signature:createHmac('sha256',secret).update(assertion).digest('hex')}} as any,missing as any)
  assert.equal(unlinked.success,false)
  assert.equal(missing.create.mock.callCount(),0)
 }finally{for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original)}
})

test('PKCE rejection fails closed without retrying or disclosing upstream secrets',async t=>{
 const original={...process.env}
 Object.assign(process.env,env,{FEISHU_BRIDGE_SECRET:secret,STOREFRONT_URL:origin})
 let exchanges=0
 t.mock.method(globalThis,'fetch',async()=>{
  exchanges++
  return new Response(JSON.stringify({code:20049,error_description:'sensitive-upstream-value',access_token:'unexpected-token'}),{status:400})
 })
 try{
  const assertion=JSON.stringify({actor:'user',timestamp:Date.now(),code:'single-use-code',verifier:'v'.repeat(64),redirect_uri:origin+'/api/staff/feishu/callback'})
  const result=await new FeishuAuth().authenticate({actor_type:'user',body:{assertion,signature:createHmac('sha256',secret).update(assertion).digest('hex')}} as any,{} as any)
  assert.deepEqual(result,{success:false,error:'Feishu token exchange failed (HTTP 400; code 20049).'})
  assert.equal(exchanges,1)
 }finally{for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original)}
})
