import { sign, decode } from 'jsonwebtoken'
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { accountService } from '../src/modules/customer-account/account'
import type { PGlite } from '@electric-sql/pglite'
import { createCustomDraft } from '../src/workflows/customization/orders'
import { clerk, finance } from './customization-fixture'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { linkPromotions } from './order-center-fixture'
import { accountFixture } from './account-fixture'
import { AccountError } from '../src/modules/customer-account/errors'
import { tokenHash } from '../src/modules/customer-account/sessions'
import { accountLimiter } from '../src/lib/account-http'
import { accountMailer } from '../src/adapters/account-email'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import type { Row } from '../src/modules/customization/store'

export async function accountRoutes(t: TestContext, pg: PGlite, services: Row, base: string, secret: string, f: Awaited<ReturnType<typeof accountFixture>>) {
  const prefix = '/store/account'
  async function request(path: string, status: number, body?: Row, bearer?: string, method = body ? 'POST' : 'GET', headers: Row = {}) {
    const res = await fetch(base + path,{method,headers:{'content-type':'application/json','x-publishable-api-key':'pk_test',
      ...(bearer && {authorization:'Bearer '+bearer}),...headers},body:body && JSON.stringify(body)})
    if (path.startsWith(prefix)) {
      assert.equal(res.headers.get('cache-control'),'private, no-store, max-age=0')
      assert.equal(res.headers.get('pragma'),'no-cache')
      assert.equal(res.headers.get('referrer-policy'),'no-referrer')
      assert.equal(res.headers.get('x-content-type-options'),'nosniff')
    }
    if(status===429) assert.ok(Number(res.headers.get('retry-after'))>0)
    const result = await res.json() as Row
    if (status===429) assert.deepEqual({...result},{code:'RATE_LIMITED',retry_after_seconds:Number(res.headers.get('retry-after'))})
    assert.equal(res.status,status,method+' '+path+' '+JSON.stringify(result.code ?? result.message))
    return result
  }
  const api = (path:string,status:number,body?:Row,bearer?:string,method?:string)=>request(prefix+path,status,body,bearer,method)
  const nativeBearer = (session: Row) => {
    const provider = f.providers.find(p=>p.entity_id===session.customer.email && p.provider==='customer-emailpass')
    assert.ok(provider)
    return sign({actor_type:'customer',actor_id:session.customer.id,auth_identity_id:provider.auth_identity_id,auth_provider:'customer-emailpass'},secret)
  }
  async function assertNativeRoutesRevoked(...tokens: string[]) {
    for (const bearer of tokens) {
      for (const path of ['/store/customers/me','/store/customers/me/addresses','/store/customers/me/legacy-orders',
        '/store/customers/me/wishlist','/store/orders','/store/orders/fixture','/store/account/profile','/store/custom-orders',
        '/store/carts/test-cart','/store/shipping-options?cart_id=test-cart','/store/order-center/orders']) {
        assert.deepEqual(await request(path,401,undefined,bearer),{code:'SESSION_REVOKED'})
      }
      for (const path of ['/store/orders/fixture/transfer/cancel','/auth/session','/store/carts','/store/carts/fixture/customer','/store/checkout/attempts']) {
        assert.deepEqual(await request(path,401,{},bearer),{code:'SESSION_REVOKED'})
      }
    }
  }
  const email = 'pre@account.test'
  const code = (purpose:string)=>f.messages.filter(m=>m.email===email && m.purpose===purpose).at(-1)!.code
  const auth = (path:string,status:number,body:Row)=>api('/auth/'+path,status,body)
  const otp = (purpose = 'login')=>auth('otp/request',200,{email,purpose})
  const cool = ()=>pg.query("UPDATE d4u_customer_auth_otp SET created_at=now()-interval '2 minutes' WHERE email_normalized=$1",[email])
  const order = await createCustomDraft(services.customizationRuntime, {
    actor: clerk, body: { customer_id: 'cus_account', customer_email: email, product_total_cents: 15000, shipping_fee_cents: 500 },
  })
  await recordCustomPayment(services.customizationRuntime,{ actor:finance,id:order.id,
    body:{ amount_cents:5900,note:'Account deposit',idempotency_key:'account-deposit' } })
  await linkPromotions(pg)
  await pg.query(`INSERT INTO d4u_custom_artifact(id,custom_order_id,stage,kind,url,title,media_urls,uploaded_by_staff_id)
    VALUES ('account-review',$1,1,'other','https://example.test','Review','[]','test')`,[order.id])
  let session: Row, second: Row

  await t.test('publishable key, bearer-only ownership, CRM root rejection, private headers and log redaction', async()=>{
    await request(prefix+'/profile',401,undefined,undefined,'GET',{cookie:'fixture=session'})
    const noKey=await fetch(base+prefix+'/auth/refresh',{method:'POST'})
    assert.equal(noKey.status,400)
    await noKey.body?.cancel()
    for(const key of ['','machine']) {
      const r=await fetch(base+prefix+'/auth/refresh',{method:'POST',headers:{'x-d4u-integration-key':key}})
      assert.equal(r.status,403)
      assert.equal(r.headers.get('cache-control'),'private, no-store, max-age=0')
      assert.equal((await r.json() as Row).code,'CRM_SCOPE_FORBIDDEN')
    }
    const bearer = sign({actor_type:'customer',actor_id:'cus_account',auth_identity_id:'fixture'},secret)
    const body = {metadata:{legacy_id:123,source:'wordpress'}}
    assert.equal((await request('/store/customers',410,body,bearer)).code,'NATIVE_CUSTOMER_REGISTRATION_DISABLED')
    await request('/store/customers/me',400,body,bearer)
    await request('/store/orders?fields=*d4u_customer_auth_otp',400)
    assert.equal(redactWooUrl('/store/account/auth/google?id_token=secret&code=123456'),'/store/account/auth/google')
  })
  await t.test('native customer registration stops before Medusa registration and customer creation',async()=>{
    for (const path of ['/auth/customer/customer-emailpass/register','/auth/customer/emailpass/register','/store/customers']) {
      for (const address of ['Alice@gmail.com','alice@gmail.com']) {
        const body = path === '/store/customers' ? {email:address} : {email:address,password:'TestOnly123'}
        const result = await request(path,410,body)
        assert.equal(result.code,'NATIVE_CUSTOMER_REGISTRATION_DISABLED')
        assert.match(result.message,/\/store\/account\/auth\//)
      }
    }
  })
  await t.test('OTP cooldown and expiry, replacement, five committed wrong attempts and single-use verification', async()=>{
    await auth('otp/request',400,{email,purpose:'set_password'})
    const receipt = await otp()
    assert.deepEqual(receipt,{ok:true,purpose:'login',cooldown_seconds:60,expires_in_seconds:600})
    await auth('otp/request',429,{email})
    const bad = (c:string)=>c==='000000'?'111111':'000000'
    const first = code('login')
    const row=(await pg.query<Row>('SELECT * FROM d4u_customer_auth_otp')).rows[0]
    assert.match(row.code_hash,/^[a-f0-9]{64}$/)
    assert.match(row.request_ip_hash,/^[a-f0-9]{64}$/)
    for(let i=0;i<5;i++) assert.equal((await auth('otp/verify',401,{email,code:bad(first)})).code,'INVALID_OR_EXPIRED_CODE')
    await auth('otp/verify',401,{email,code:first})
    assert.equal((await pg.query<Row>('SELECT attempt_count FROM d4u_customer_auth_otp WHERE id=$1',[row.id])).rows[0].attempt_count,5)
    await cool()
    await otp()
    await pg.query("UPDATE d4u_customer_auth_otp SET expires_at=now()-interval '1 second'")
    await auth('otp/verify',401,{email,code:code('login')})
    await cool()
    await otp()
    const replaced = code('login')
    await cool()
    await otp()
    assert.notEqual(replaced,code('login'))
    await auth('otp/verify',401,{email,code:replaced})
    assert.equal(Number((await pg.query<Row>('SELECT count(*) n FROM d4u_customer_auth_otp WHERE consumed_at IS NULL')).rows[0].n),1)
    session=await auth('otp/verify',200,{email,code:code('login'),first_name:'First',device_label:'phone'})
    await auth('otp/verify',401,{email,code:code('login')})
    assert.equal(session.customer.id,'cus_account')
    assert.equal(session.customer.first_name,'pre')
    assert.equal(session.customer.last_name,null)
    assert.equal(session.customer.has_password,false)
    assert.equal(session.customer.active_session_count,1)
    assert.deepEqual((await request('/store/custom-orders',200,undefined,session.access_token)).orders.map(o=>o.id),[order.id])
    assert.deepEqual(session.customer.custom_orders_summary,{active_count:1,pending_review_count:1,unpaid_balance_cents:9600,unpaid_balances_by_currency:[{currency_code:'USD',amount_cents:9600}]})
    await request('/auth/session',403,{},session.access_token)
    const p=await api('/profile',200,undefined,session.access_token)
    assert.equal(p.metadata,undefined)
    await api('/profile',400,{email:'owner@x.test'},session.access_token,'PATCH')
    assert.equal((await api('/profile',200,{phone:'+1 222 111 1111'},session.access_token,'PATCH')).phone,'+1 222 111 1111')
  })
  await t.test('verified Google subject binds once and preserves its original customer when its email changes',async()=>{
    second=await auth('google',200,{id_token:'first'})
    const same=await auth('google',200,{id_token:'second'})
    assert.deepEqual(same.customer.linked_providers,['google'])
    assert.equal(same.customer.id,session.customer.id)
    assert.equal(same.customer.active_session_count,3)
    const expired = await auth('google',200,{id_token:'first'})
    await pg.query("UPDATE d4u_customer_refresh_session SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[tokenHash(expired.refresh_token)])
    await auth('refresh',401,{refresh_token:expired.refresh_token})
    assert.equal(f.users.length,1)
    await auth('logout',200,{refresh_token:same.refresh_token})
  })
  await t.test('third-party Google requires mailbox proof for both new and existing subjects',async()=>{
    const original=f.deps.google
    let address=email
    f.deps.google=async()=>({email:address,subject:'third-party',hosted_domain:null,allow_nonce_less_native:true,email_authoritative:false})
    try {
      for (const target of ['unclaimed@outlook.com',email]) {
        address=target
        assert.deepEqual(await auth('google',409,{id_token:'third'}),{code:'GOOGLE_EMAIL_VERIFICATION_REQUIRED'})
      }
      assert.equal(f.users.length,1)
      await cool()
      await otp()
      const correct=code('login')
      await auth('google',401,{id_token:'third',code:correct==='000000'?'111111':'000000'})
      const linked=await auth('google',200,{id_token:'third',code:correct})
      await auth('otp/verify',401,{email,code:correct})
      address='unrelated@outlook.com'
      const retained=await auth('google',200,{id_token:'third'})
      assert.equal(retained.customer.id,linked.customer.id)
      for (const token of [linked,retained]) await auth('logout',200,{refresh_token:token.refresh_token})
    } finally { f.deps.google=original }
  })
  await t.test('first login creates a native customer and reset receipts survive missing SMTP configuration',async()=>{
    const fresh = 'new@account.test'
    await auth('otp/request',200,{email:fresh})
    const delivered = f.messages.find(m=>m.email===fresh)!
    const created = await auth('otp/verify',200,{email:fresh,code:delivered.code,last_name:'New'})
    assert.equal(created.customer.email,fresh)
    assert.equal(created.customer.first_name,fresh.split('@')[0])
    assert.equal(created.customer.last_name,null)
    assert.deepEqual(created.customer.custom_orders_summary,{active_count:0,pending_review_count:0,unpaid_balance_cents:0,unpaid_balances_by_currency:[]})
    const configured = f.deps.mailer
    f.deps.mailer = () => { throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE') }
    try {
      for (const address of [fresh,'absent-no-smtp@account.test']) {
        assert.deepEqual(await auth('otp/request',200,{email:address,purpose:'password_reset'}),
          {ok:true,purpose:'password_reset',cooldown_seconds:60,expires_in_seconds:600})
      }
    } finally { f.deps.mailer=configured }
  })
  await t.test('first password requires its own emailed code and revokes other devices, then existing password must match',async()=>{
    await api('/password',401,{code:'000000',new_password:'NewPass123'},session.access_token)
    await api('/password/otp',200,{},session.access_token)
    await api('/password/otp',429,{},session.access_token)
    const claims=decode(session.access_token) as Row
    const legacy=sign({actor_type:'customer',actor_id:claims.actor_id,auth_identity_id:claims.auth_identity_id},secret)
    assert.deepEqual(await api('/profile',401,undefined,legacy),{code:'SESSION_REVOKED'})
    const done=await api('/password',200,{code:code('set_password'),new_password:'NewPass123',keep_refresh_token:session.refresh_token},session.access_token)
    await assertNativeRoutesRevoked(legacy,second.access_token)
    for (const token of [legacy,second.access_token]) {
      assert.deepEqual(await api('/profile',401,undefined,token),{code:'SESSION_REVOKED'})
      assert.deepEqual(await request('/store/custom-orders',401,undefined,token),{code:'SESSION_REVOKED'})
    }
    assert.equal(done.revoked_count,1)
    await auth('refresh',401,{refresh_token:second.refresh_token})
    await api('/password/otp',409,{},session.access_token)
    await api('/password',401,{code:code('set_password'),new_password:'Changed123'},session.access_token)
    await api('/password',401,{current_password:'wrong',new_password:'Changed123'},session.access_token)
    await api('/password',200,{current_password:'NewPass123',new_password:'Changed123',keep_refresh_token:session.refresh_token},session.access_token)
    second=await auth('password/login',200,{email,password:'Changed123'})
    assert.equal(second.customer.has_password,true)
  })
  await t.test('refresh rotates to a fresh JWT, reuse revokes its whole family, logout-all requires a bearer',async()=>{
    const current=await auth('refresh',200,{refresh_token:session.refresh_token})
    assert.notEqual(current.access_token,session.access_token)
    assert.notEqual(current.refresh_token,session.refresh_token)
    assert.equal((await auth('refresh',401,{refresh_token:session.refresh_token})).code,'SESSION_REVOKED')
    await auth('refresh',401,{refresh_token:current.refresh_token})
    const count=await pg.query<Row>("SELECT count(*) n FROM d4u_customer_refresh_session WHERE revoke_reason='reuse_detected'")
    assert.equal(Number(count.rows[0].n),2)
    await auth('logout',401,{all_devices:true})
    const native=nativeBearer(second)
    assert.equal((await api('/auth/logout',200,{all_devices:true},second.access_token)).revoked_count,1)
    await assertNativeRoutesRevoked(native,second.access_token)
    await auth('refresh',401,{refresh_token:second.refresh_token})
    assert.deepEqual(await api('/profile',401,undefined,second.access_token),{code:'SESSION_REVOKED'})
  })
  await t.test('reset hides existence, isolates purpose, rotates credentials and invalidates all existing devices',async()=>{
    session=await auth('password/login',200,{email,password:'Changed123'})
    const native=nativeBearer(session)
    const known=await otp('password_reset')
    const absent=await auth('otp/request',200,{email:'absent@account.test',purpose:'password_reset'})
    await accountService(f.deps).drainAuthMailOutbox()
    assert.deepEqual(known,absent)
    assert.equal(f.messages.some(m=>m.email==='absent@account.test'),false)
    await auth('otp/verify',401,{email,code:code('password_reset')})
    await auth('password/reset',400,{email,code:code('password_reset'),new_password:'weak'})
    second=await auth('password/reset',200,{email,code:code('password_reset'),new_password:'ResetPass123'})
    await assertNativeRoutesRevoked(native,session.access_token)
    await auth('refresh',401,{refresh_token:session.refresh_token})
    assert.equal(second.customer.active_session_count,1)
    const unknown=await auth('password/login',401,{email:'unregistered@foo.test',password:'x'})
    assert.deepEqual(await auth('password/login',401,{email,password:'Changed123'}),unknown)
    await auth('password/login',200,{email,password:'ResetPass123'})
  })
  await t.test('WP-only customer signs in by OTP and sets a first native password',async()=>{
    const wp='wp@account.test', password='Legacy 12345'
    await f.wordpress(wp,password)
    const archived=structuredClone(f.providers.find(p=>p.provider==='wordpress' && p.entity_id===wp)!)
    const denied={code:'INVALID_CREDENTIALS',message:'Invalid email or password.'}
    for (const value of ['wrong',password]) assert.deepEqual(await auth('password/login',401,{email:wp,password:value}),denied)
    assert.deepEqual(await request('/auth/customer/wordpress',401,{email:wp,password}),denied)
    assert.deepEqual(await request('/auth/customer/wordpress?email=WP%40ACCOUNT.TEST',401),denied)
    await auth('otp/request',200,{email:wp})
    const owner=await auth('otp/verify',200,{email:wp,code:f.messages.at(-1)!.code})
    const legacy=sign({actor_type:'customer',actor_id:owner.customer.id,auth_identity_id:archived.auth_identity_id,auth_provider:'wordpress'},secret)
    assert.deepEqual(await request('/auth/token/refresh',401,{},legacy),{code:'SESSION_REVOKED'})
    assert.equal(owner.customer.has_password,false)
    assert.equal((await api('/profile',200,undefined,owner.access_token)).has_password,false)
    await api('/password/otp',200,{},owner.access_token)
    assert.equal(f.messages.at(-1)!.purpose,'set_password')
    await api('/password',200,{code:f.messages.at(-1)!.code,new_password:'NewNative123'},owner.access_token)
    assert.deepEqual(f.providers.find(p=>p.id===archived.id),archived)
    const native=f.providers.find(p=>p.provider==='customer-emailpass' && p.entity_id===wp)!
    assert.equal(Buffer.from(native.provider_metadata.password,'base64').subarray(0,6).toString(),'scrypt')
    assert.equal((await auth('password/login',200,{email:wp,password:'NewNative123'})).customer.has_password,true)
    assert.deepEqual(await auth('password/login',401,{email:wp,password}),denied)
  })
  await t.test('Web GIS requires a signed nonce, binds the 409 continuation and refuses reuse',async()=>{
    const original=f.deps.google
    const address='thirdparty@outside.test'
    const challenge=await auth('google/challenge',200,{})
    assert.equal(challenge.expires_in_seconds,300)
    const body={id_token:'same',challenge_token:challenge.challenge_token}
    f.deps.google=async()=>({email:address,subject:'web-sub',nonce:challenge.nonce,hosted_domain:null,email_authoritative:false})
    try {
      const invalid={code:'INVALID_GOOGLE_CHALLENGE'}
      assert.deepEqual(await auth('google',401,{id_token:'same'}),invalid)
      assert.deepEqual(await auth('google',409,body),{code:'GOOGLE_EMAIL_VERIFICATION_REQUIRED'})
      assert.deepEqual(await auth('google',401,body),invalid)
      await auth('otp/request',200,{email:address})
      const code=f.messages.at(-1)!.code
      assert.deepEqual(await auth('google',401,{...body,id_token:'different',code}),invalid)
      assert.deepEqual(await auth('google',401,{...body,code:code==='000000'?'111111':'000000'}),{code:'INVALID_OR_EXPIRED_CODE'})
      assert.equal((await auth('google',200,{...body,code})).customer.email,address)
      assert.deepEqual(await auth('google',401,{...body,code}),invalid)
      await auth('otp/verify',401,{email:address,code})
    } finally { f.deps.google=original }
  })
  await t.test('ambiguous mailboxes have the same anonymous password and reset responses as missing mailboxes',async()=>{
    const duplicate='duplicate@account.test', unknown='not-present@account.test'
    f.users.push(...['one','two'].map(id=>({id,email:duplicate,has_account:true})))
    const receipts: Row[]=[]
    for (const email of [duplicate,unknown]) {
      assert.deepEqual(await auth('password/login',401,{email,password:'anything'}),{code:'INVALID_CREDENTIALS',message:'Invalid email or password.'})
      receipts.push(await auth('otp/request',200,{email,purpose:'password_reset'}))
      await accountService(f.deps).drainAuthMailOutbox()
      const code=f.messages.find(m=>m.email===email)?.code==='000000'?'111111':'000000'
      assert.deepEqual(await auth('password/reset',401,{email,code,new_password:'Password123'}),{code:'INVALID_OR_EXPIRED_CODE'})
    }
    assert.deepEqual(receipts[0],receipts[1])
  })
  await t.test('mailbox takeover immediately rejects late native tokens even after the new password is installed',async t=>{
    const user=await f.deps.native.ensure('takeover@account.test')
    await f.deps.native.writePassword(user.id,user.email,'OldPass123')
    const old=await accountService(f.deps).login({email:user.email,password:'OldPass123'})
    const native=nativeBearer(old)
    await auth('otp/request',200,{email:user.email})
    const owner=await auth('otp/verify',200,{email:user.email,code:f.messages.at(-1)!.code})
    await assertNativeRoutesRevoked(native,old.access_token)
    const oldClaims=decode(native) as Row
    async function afterCutoff() {
      const cutoff=await pg.query<Row>(`SELECT floor(extract(epoch FROM tokens_revoked_before)) AS seconds
        FROM d4u_customer_credential_state WHERE customer_id=$1`,[user.id])
      return Number(cutoff.rows[0].seconds)+1
    }
    await assertNativeRoutesRevoked(sign({...oldClaims,iat:await afterCutoff()},secret))
    await api('/password/otp',200,{},owner.access_token)
    await api('/password',200,{code:f.messages.at(-1)!.code,new_password:'NewOwner123'},owner.access_token)
    const replacement=await request('/auth/customer/customer-emailpass',200,{email:user.email,password:'NewOwner123'})
    const newClaims=decode(replacement.token) as Row
    assert.notEqual(oldClaims.auth_identity_id,newClaims.auth_identity_id)
    const iat=await afterCutoff()
    await assertNativeRoutesRevoked(sign({...oldClaims,iat},secret))
    const active=sign({...newClaims,iat},secret)
    t.mock.method(services,'remoteQuery',async (query: Row)=>{
      if (query.entryPoint==='orders') return {rows:[],metadata:{count:0,skip:0,take:20}}
      assert.equal(query.__value.customer.__args.filters.id,user.id)
      return [user]
    })
    assert.equal((await request('/store/customers/me',200,undefined,active)).customer.id,user.id)
    assert.deepEqual((await request('/store/orders',200,undefined,active)).orders,[])
    assert.equal((await api('/profile',200,undefined,active)).id,user.id)
    assert.equal((await request('/auth/session',200,{},active)).user.actor_id,user.id)
  })
  await t.test('changing an established password revokes both bearer types on all native customer routes',async()=>{
    const user=await f.deps.native.ensure('change@account.test')
    await f.deps.native.writePassword(user.id,user.email,'Original123')
    await pg.query("INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source) VALUES($1,'account_verified')",[user.id])
    const old=await accountService(f.deps).login({email:user.email,password:'Original123'})
    const native=nativeBearer(old)
    await api('/profile',200,undefined,native)
    await api('/password',200,{current_password:'Original123',new_password:'Changed123'},old.access_token)
    await assertNativeRoutesRevoked(native,old.access_token)
  })
  await t.test('a bearer alone logs out its signed family and leaves the other device active',async()=>{
    const one=await auth('google',200,{id_token:'first',device_id:'phone'})
    const two=await auth('google',200,{id_token:'first',device_id:'tablet'})
    const rotated=await auth('refresh',200,{refresh_token:one.refresh_token,device_id:'phone'})
    await auth('logout',401,{current_device:true})
    const native=sign({actor_id:'unrelated',actor_type:'customer',auth_identity_id:'native'},secret)
    await api('/auth/logout',401,{current_device:true},native)
    await api('/auth/logout',400,{current_device:true,family_id:'other'},one.access_token)
    assert.deepEqual(await api('/auth/logout',200,{current_device:true},one.access_token),{ok:true,revoked_count:1})
    assert.deepEqual((await pg.query<Row>('SELECT rotation_receipt_ciphertext,rotation_grace_until FROM d4u_customer_refresh_session WHERE token_hash=$1',[tokenHash(one.refresh_token)])).rows[0],
      {rotation_receipt_ciphertext:null,rotation_grace_until:null})
    for (const token of [one,rotated]) {
      assert.deepEqual(await api('/profile',401,undefined,token.access_token),{code:'SESSION_REVOKED'})
      assert.deepEqual(await auth('refresh',401,{refresh_token:token.refresh_token,device_id:'phone'}),{code:'SESSION_REVOKED'})
    }
    await api('/profile',200,undefined,two.access_token)
    await auth('refresh',200,{refresh_token:two.refresh_token,device_id:'tablet'})
  })
  await t.test('logout-all immediately revokes native access and native refresh with a still-present provider',async()=>{
    const user=await f.deps.native.ensure('native-logout@account.test')
    await f.deps.native.writePassword(user.id,user.email,'Logout123')
    const provider=f.providers.find(p=>p.entity_id===user.email)!
    const legacy=sign({actor_type:'customer',actor_id:user.id,auth_identity_id:provider.auth_identity_id,auth_provider:'customer-emailpass'},secret)
    await api('/profile',200,undefined,legacy)
    assert.deepEqual(await api('/password',401,{current_password:'Logout123',new_password:'Changed123',keep_current_device:true},legacy),{code:'SESSION_REVOKED'})
    await api('/auth/logout',200,{all_devices:true},legacy)
    assert.deepEqual(await api('/profile',401,undefined,legacy),{code:'SESSION_REVOKED'})
    assert.deepEqual(await request('/auth/token/refresh',401,{},legacy),{code:'SESSION_REVOKED'})
  })
  await t.test('address ownership, native order filtering, isolated customer summaries and bounded throttles',async()=>{
    assert.deepEqual(await api('/addresses',200,undefined,second.access_token),{addresses:[]})
    await api('/addresses/addr_other',404,{city:'new'},second.access_token,'PATCH')
    await api('/addresses/addr_other',404,undefined,second.access_token,'DELETE')
    await api('/addresses',400,{country_code:'us',city:'X',address_1:'A'},second.access_token)
    const create = (country_code: string, extra: Row = {}) => api('/addresses',200,{
      first_name:'Elena',last_name:'Rossi',country_code,city:'City',address_1:'100 Street',
      phone:country_code==='GB'?'+44 7911 123456':'+1 416-555-2345',
      ...(country_code==='CA' ? {province:'BC',postal_code:'V6B 1A1'} : {}),
      is_default_shipping:true,is_default_billing:true,...extra,
    },second.access_token)
    const first = (await create('CA')).address
    const last = (await create('GB')).address
    assert.equal(first.country_code,'CA')
    assert.equal(first.phone,'+14165552345')
    assert.equal(last.phone,'+447911123456')
    const list = (await api('/addresses',200,undefined,second.access_token)).addresses
    assert.deepEqual(list.filter(a=>a.is_default_shipping || a.is_default_billing).map(a=>a.id),[last.id])
    const changed = (await api('/addresses/'+first.id,200,{is_default_shipping:true,country_code:'US',province:'NY',postal_code:'10022',address_2:null},second.access_token,'PATCH')).address
    assert.equal(changed.country_code,'US')
    assert.equal(changed.province,'NY')
    assert.equal(changed.postal_code,'10022')
    assert.equal(changed.address_2,null)
    assert.equal((await api('/addresses',200,undefined,second.access_token)).addresses.find(a=>a.id===first.id).province,'NY')
    assert.equal(changed.is_default_shipping,true)
    assert.equal(changed.customer_id,undefined)
    await api('/addresses/'+last.id,200,undefined,second.access_token,'DELETE')
    assert.equal((await api('/addresses',200,undefined,second.access_token)).addresses.length,1)
    await pg.exec(`INSERT INTO "order"(id,customer_id,display_id,status,currency_code,created_at,version,is_draft_order,deleted_at,metadata)
      SELECT id,owner,1,'pending','usd',now(),1,false,NULL,m::jsonb FROM (VALUES
      ('standard','cus_account','{}'),('other','someone','{}'),('c1','cus_account','{"custom_order_id":"x"}'),
      ('c2','cus_account','{"order_kind":"custom_bespoke"}'),('c3','cus_account','{"d4u_ledger_authority":"customization_module"}')) x(id,owner,m);
      INSERT INTO order_summary VALUES ('standard',1,'{"current_order_total":"10.53"}',NULL)`)
    const orders=await api('/orders?limit=1',200,undefined,second.access_token)
    assert.equal(orders.count,1)
    assert.deepEqual(orders.orders.map(o=>[o.id,o.total,o.metadata]),[['standard','10.53',undefined]])
    const empty=await api('/orders?offset=1',200,undefined,second.access_token)
    assert.deepEqual(empty.orders,[])
    assert.equal(empty.count,1)
    const limiter=accountLimiter(2,()=>1000)
    limiter([['a',1],['b',1]])
    assert.throws(()=>limiter([['c',10]]),{code:'RATE_LIMITED'})
    assert.throws(()=>{ const prev=process.env.PAID_SMTP_HOST; delete process.env.PAID_SMTP_HOST
      try { accountMailer() } finally { if (prev !== undefined) process.env.PAID_SMTP_HOST=prev } },{code:'EMAIL_DELIVERY_UNAVAILABLE'})
  })
  await t.test('legacy loopback can log in 35 different native customers without spending an IP budget',async()=>{
    for(let i=0;i<35;i++) {
      const user=await f.deps.native.ensure('loopback-'+i+'@account.test')
      await f.deps.native.writePassword(user.id,user.email,'KnownPass123')
      const result=await request('/auth/customer/customer-emailpass',200,{email:user.email,password:'KnownPass123'})
      assert.equal((decode(result.token) as Row).actor_id,user.id)
    }
  })
  await t.test('native GET and POST, account login and password change share eight attempts per canonical email',async()=>{
    const member=await f.deps.native.ensure('limit@account.test')
    await f.deps.native.writePassword(member.id,member.email,'Known pass123')
    const limited=await auth('password/login',200,{email:'limit@account.test',password:'Known pass123'})
    for(let i=0;i<3;i++) await request('/auth/customer/customer-emailpass',401,{email:' LIMIT@Account.Test ',password:'wrong'})
    for(let i=0;i<3;i++) await auth('password/login',401,{email:'limit@account.test',password:'wrong'})
    await api('/password',401,{current_password:'wrong',new_password:'New-pass123'},limited.access_token)
    await api('/password',429,{current_password:'wrong',new_password:'New-pass123'},limited.access_token)
    await auth('password/login',429,{email:'limit@account.test',password:'wrong'})
    for (const provider of ['wordpress','customer-emailpass']) {
      await request('/auth/customer/'+provider+'?email=%20LIMIT%40ACCOUNT.TEST%20',429)
      await request('/auth/customer/'+provider,429,{email:'LIMIT@ACCOUNT.TEST',password:'wrong'})
    }
  })
  await t.test('direct account login and password change retain the shared IP limit across different emails',async()=>{
    const user=await f.deps.native.ensure('ip-budget@account.test')
    await f.deps.native.writePassword(user.id,user.email,'KnownPass123')
    const signedIn=await accountService(f.deps).login({email:user.email,password:'KnownPass123'})
    for(let i=0;i<30;i++) {
      const res=await fetch(base+prefix+'/auth/password/login',{method:'POST',
        headers:{'content-type':'application/json','x-publishable-api-key':'pk_test'},
        body:JSON.stringify({email:'ip-attempt-'+i+'@account.test',password:'wrong'})})
      await res.body?.cancel()
      if(res.status===429) break
      assert.equal(res.status,401)
    }
    await auth('password/login',429,{email:user.email,password:'KnownPass123'})
    await api('/password',429,{current_password:'wrong',new_password:'NewPass123'},signedIn.access_token)
  })
}
