import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode } from 'jsonwebtoken'
import type { AccountClaims } from '../src/modules/customer-account/sessions'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'
import { protectCartMetadata,protectSessionProjection,validateCartBearer } from '../src/lib/storefront-cart-access'
import { POST as transfer } from '../src/api/store/carts/[id]/customer/route'
import { shippingContext } from '../src/workflows/hooks/shipping'
import { minimumShippingRule } from '../src/scripts/configure-store'
import { database } from '../src/modules/payment-shared/security'
import { crmIntegrationAccess } from '../src/lib/crm-integration-auth'
import { POST as updateCart } from '../src/api/store/carts/[id]/route'
import { storefrontPostgres } from './storefront-postgres'
import { Modules } from '@medusajs/framework/utils'
import { transferCartCustomerWorkflowId } from '@medusajs/medusa/core-flows'

test('verified single guest upgrades in place and subsequent guest order leaves password, OTP and Google on registered customer',async t=>{
  const {pg}=await fixture();t.after(()=>pg.close())
  const f=await accountFixture(pg,'test')
  const s=accountService(f.deps),user=f.users[0],email=user.email
  await s.requestOtp({email},'local')
  assert.equal((await s.verifyOtp({email,code:f.messages.at(-1)!.code})).customer.id,user.id)
  assert.equal(user.has_account,true)
  await s.passwordOtp(user.id,'local')
  await s.changePassword(user.id,{code:f.messages.at(-1)!.code,new_password:'AccountPass123'})
  const guest={id:'guest-purchase',email:email.toUpperCase(),has_account:false}
  f.users.unshift(guest)
  assert.equal((await s.login({email,password:'AccountPass123'})).customer.id,user.id)
  await pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes'")
  await s.requestOtp({email},'local')
  assert.equal((await s.verifyOtp({email,code:f.messages.at(-1)!.code})).customer.id,user.id)
  assert.equal((await s.google({id_token:'first'})).customer.id,user.id)
  assert.equal(guest.has_account,false)
  f.users.push({...user,id:'duplicate'})
  await assert.rejects(s.login({email,password:'AccountPass123'}),{status:401,code:'INVALID_CREDENTIALS'})
  f.users.splice(0,f.users.length,guest,{...guest,id:'other-guest'})
  await assert.rejects(f.deps.native.ensure(email),{status:409,code:'IDENTITY_CONFLICT'})
})

test('cart metadata blocks reserved keys and stores cleaned attribution',()=>{
  const res:any={status(n){this.code=n;return this},json(b){this.body=b}}
  for(const key of ['d4u_ledger_authority','order_kind','custom_order_id','d4u_custom_secret','d4u_cart_merge_pending','d4u_cart_merge_into','source','legacy_id',
    'is_invoice','invoice_id','INVOICE_CURRENCY','no_ocean_limit','woo_compat','source_type','is_crm_order','is_respond_order',
    '_wc_order_attribution_source_type','_WC_ORDER_ATTRIBUTION_SOURCE_TYPE','woo_mobile_staff_id','woo_mobile_draft_id','woo_mobile_fees','_crm','_respond',
    '_payment_link_token','_cus365d_fee_id','_cus365d_fee_key','payment_stage','_payment_stage','payment-type','pa_payment-type'])
    protectCartMetadata({body:{metadata:{[key]:true}}} as any,res,()=>assert.fail())
  assert.equal(res.code,400);assert.deepEqual(res.body,{code:'INVALID_INPUT'})
  const req:any={body:{metadata:{d4u_attribution_v1:{last_touch:{utm_id:'a\u0000b'}},other:'original'}}}
  let passed=false
  protectCartMetadata(req,res,()=>{passed=true});assert.ok(passed)
  assert.deepEqual(req.body.metadata,{d4u_attribution_v1:{last_touch:{utm_id:'ab'}},other:'original'})
})
test('guest resetting a password becomes the same registered customer and can bind a cart with the new bearer',async t=>{
  const {pg}=await fixture()
  t.after(()=>pg.close())
  const f=await accountFixture(pg,'test'), service=accountService(f.deps)
  const user=f.users[0], email=user.email
  assert.equal(user.has_account,false)
  await service.requestOtp({email,purpose:'password_reset'},'local')
  await service.drainAuthMailOutbox()
  const session=await service.reset({email,code:f.messages.at(-1)!.code,new_password:'FreshPass123'})
  const claims=decode(session.access_token) as AccountClaims
  assert.equal(f.users.length,1)
  assert.equal(user.has_account,true)
  assert.equal(claims.actor_id,user.id)
  assert.equal(await f.deps.native.identityCustomer(claims.auth_identity_id!),user.id)
  await service.checkAccess(claims)
  assert.equal((await service.profile(user.id)).has_password,true)
  assert.equal((await service.login({email,password:'FreshPass123'})).customer.id,user.id)
  const url='postgres://guest-reset-fixture'
  const previous=process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  t.after(()=>{if (previous===undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previous})
  const lock=new URL(url); lock.searchParams.set('application_name','d4u_storefront_locks')
  const cart:any={id:'guest-cart',customer_id:null,sales_channel_id:'sc_main'}
  t.mock.method(database(lock.href),'connect',async()=>({query:async(sql)=>({rows:sql.includes('WHERE c.id=$1')?[cart]:[]}),release(){}}))
  const req:any={params:{id:cart.id},headers:{authorization:'Bearer '+session.access_token},auth_context:claims,queryConfig:{fields:['customer_id']},
    publishable_key_context:{sales_channel_ids:['sc_main']},
    scope:{resolve(name){return name==='query'?{graph:async({entity})=>({data:[entity==='customer'?user:cart]})}:{run:async(workflow,{input})=>{
      assert.equal(workflow,transferCartCustomerWorkflowId)
      assert.equal(input.customer_id,user.id)
      cart.customer=user
      cart.customer_id=input.customer_id
    }}}}}
  const res:any={setHeader(){},status(n){this.code=n;return this},json(b){this.body=b}}
  await transfer(req,res)
  assert.equal(res.code,200)
  assert.equal(res.body.cart.customer_id,user.id)
  assert.equal(res.body.cart.customer.has_account,true)
})

test('a signed-in customer claims a guest-email cart once and cannot claim another registered customer’s cart',async t=>{
  const url='postgres://cart-access-fixture'
  process.env.DATABASE_URL=url
  const lock=new URL(url);lock.searchParams.set('application_name','d4u_storefront_locks')
  const registered={id:'alice',email:'buyer@example.test',has_account:true}
  const guest={id:'guest',email:registered.email,has_account:false}
  let cart={id:'cart',email:guest.email,customer_id:guest.id,customer:guest,sales_channel_id:'sc_main'},calls=0
  t.mock.method(database(lock.href),'connect',async()=>({query:async(sql)=>({
    rows:sql.includes('WHERE c.id=$1')?[{...cart,has_account:cart.customer.has_account}]:[],
  }),release(){}}))
  const req:any={headers:{authorization:'Bearer fixture'},params:{id:'cart'},auth_context:{actor_id:registered.id,actor_type:'customer'},scope:{
    resolve(key){return key==='query'?{graph:async({entity,filters})=>({data:[entity==='customer'?{...registered,id:filters.id}:cart]})}:{run:async(workflow,{input})=>{
      assert.equal(workflow,transferCartCustomerWorkflowId)
      assert.deepEqual([input.id,input.customer_id],[cart.id,registered.id])
      calls++
      cart={...cart,customer_id:registered.id,customer:registered}
    }}}},
    queryConfig:{fields:['id','email','customer_id']},publishable_key_context:{sales_channel_ids:['sc_main']}}
  const res:any={setHeader(){},status(n){this.code=n;return this},json(b){this.body=b}}
  let passed=false
  await validateCartBearer({headers:{}} as any,res,()=>{passed=true})
  assert.ok(passed)
  for (let i=0;i<2;i++) {
    await transfer(req,res)
    assert.equal(res.code,200)
    assert.equal(res.body.cart.customer_id,registered.id)
    assert.equal(calls,1)
  }
  req.auth_context.actor_id='bob'
  await transfer(req,res);assert.equal(res.code,409);assert.equal(res.body.code,'CART_OWNERSHIP_CONFLICT');assert.equal(calls,1)
})
test('CRM credentials are rejected at every checkout route with private headers',()=>{
  for(const path of ['','/chk_opaque','/chk_opaque/complete']){
    const req={originalUrl:'/store/checkout/attempts'+path,method:'POST',get:()=> 'machine'}
    const res:any={headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(b){this.body=b}}
    crmIntegrationAccess(req,res,()=>assert.fail())
    assert.equal(res.code,403);assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(res.headers['X-Content-Type-Options'],'nosniff')
  }
})
test('US and international free delivery use the pre-coupon $300.00 boundary',async()=>{
  for(const [amount,expected] of [['299.99',false],['300.00',true],['300.01',true]] as const) {
    const {output}=await shippingContext({cart:{items:[{unit_price:amount,quantity:1}],total:'250.00',discount_total:'50'}})
    for(const zone of ['United States','International']){
      const eligible=minimumShippingRule(zone).every(rule=>output[rule.attribute]===rule.value)
      assert.equal(eligible,zone==='United States'||expected)
    }
  }
})

test('public native cart retains legacy provider data and hides storefront SDK payloads',()=>{
  const res:any={json(body){return body}}
  protectSessionProjection({} as any,res,()=>{})
  const sessions=[{id:'old',data:{fields:{old:'signed'}}},{id:'new',data:{return_profile:'next_storefront',fields:{private:'signed'}},context:{}}]
  const body=res.json({cart:{payment_collection:{payment_sessions:sessions}}})
  assert.deepEqual(body.cart.payment_collection.payment_sessions,[{id:'old',data:{fields:{old:'signed'}}},{id:'new'}])
  const deletion = {id:'line',object:'line-item',deleted:true,parent:{id:'cart',payment_collection:{payment_sessions:sessions}}}
  assert.deepEqual(res.json(deletion),{...deletion,parent:{id:'cart',payment_collection:body.cart.payment_collection}})
  assert.equal(deletion.parent.payment_collection.payment_sessions[1].data.return_profile,'next_storefront')
})

if (process.env.STOREFRONT_TEST_PG_URL) test('PG17 concurrent native updates preserve first touch and advance only to a later last touch',async t=>{
  const {url,pool} = await storefrontPostgres(t)
  const lockUrl=new URL(url)
  lockUrl.searchParams.set('application_name','d4u_storefront_locks')
  const previous=process.env.DATABASE_URL
  process.env.DATABASE_URL=url
  t.after(async()=>{
    await database(lockUrl.href).end()
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL=previous
  })
  await pool.query(`CREATE TABLE cart(id text,sales_channel_id text,customer_id text,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE customer(id text,has_account boolean,deleted_at timestamptz);
    INSERT INTO cart VALUES('cart','sc_a',null,'{}',null)`)
  let entered!: ()=>void, release!: ()=>void
  const firstEntered=new Promise<void>(resolve=>{entered=resolve})
  const proceed=new Promise<void>(resolve=>{release=resolve})
  const request = async (tab:string, date:string, wait=false) => {
    const touch={utm_campaign:tab,landing_path:'/product/ring',captured_at:date+'T00:00:00Z'}
    const body={metadata:{d4u_attribution_v1:{first_touch:touch,last_touch:touch}}}
    const req:any={params:{id:'cart'},headers:{},publishable_key_context:{sales_channel_ids:['sc_a']},body,
      validatedBody:body,queryConfig:{fields:['id','metadata']},scope:{resolve(key){
        if (key===Modules.WORKFLOW_ENGINE) return {run:async(_id,{input})=>{
          if (wait) { entered(); await proceed }
          await pool.query('UPDATE cart SET metadata=metadata || $1::jsonb WHERE id=$2',[input.metadata,input.id])
        }}
        return async()=>(await pool.query("SELECT id,metadata FROM cart WHERE id='cart'")).rows
      }}}
    const res:any={status(code){assert.equal(code,200);return this},json(value){this.body=value}}
    await updateCart(req,res)
    return res.body.cart.metadata.d4u_attribution_v1
  }
  const publicLast={landing_path:'/shop',captured_at:'2026-12-02T00:00:00Z'}
  const privateFirst={landing_path:'/pay/secret_token_123',utm_campaign:'sensitive'}
  await pool.query('UPDATE cart SET metadata=$1',[{d4u_attribution_v1:{first_touch:privateFirst,last_touch:publicLast}}])
  const first=request('one','2026-12-01',true)
  await firstEntered
  const second=request('two','2026-12-03')
  let waiting=false
  try {
    const deadline=Date.now()+5000
    while (!waiting && Date.now()<deadline) {
      const {rows:[state]}=await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE
        application_name='d4u_storefront_locks' AND wait_event='advisory') AS waiting`)
      waiting=state.waiting
      if (!waiting) await new Promise(resolve=>setTimeout(resolve,10))
    }
  } finally { release() }
  const [recovered,merged]=await Promise.all([first,second])
  assert.ok(waiting,'second writer must wait until the first native update has committed')
  assert.deepEqual(recovered,{first_touch:{utm_campaign:'one',landing_path:'/product/ring',captured_at:'2026-12-01T00:00:00Z'},
    last_touch:publicLast})
  assert.deepEqual(merged.first_touch,recovered.first_touch)
  assert.equal(merged.last_touch.utm_campaign,'two')
  assert.deepEqual(await request('stale','2026-12-02'),merged)
  await pool.query("UPDATE cart SET metadata=jsonb_set(metadata,'{d4u_attribution_v1,last_touch}',$1::jsonb)",
    [{landing_path:'/account/orders',captured_at:'2026-12-30T00:00:00Z'}])
  assert.deepEqual(await request('public','2026-12-04'),{first_touch:recovered.first_touch,
    last_touch:{utm_campaign:'public',landing_path:'/product/ring',captured_at:'2026-12-04T00:00:00Z'}})
})
