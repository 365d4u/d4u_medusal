import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { database } from '../src/modules/payment-shared/security'
import { hashScryptPassword } from '../src/lib/auth/scrypt-password'
import { issueWooMobilePassword, requireWooMobileStaff, wooMobileReadOwner } from '../src/compat/woo-mobile/auth'
import { mobileAdminPage, mobileApprovalPage, mobileApprovalPost, mobileLoginPage, mobileLoginPost, mobileNewPassword,
  mobileNonce, mobilePasswords, mobileRevokePassword, mobileUser } from '../src/compat/woo-mobile/auth-http'

function response() {
  return {
    statusCode:200, headers:{} as Record<string,string>, body:undefined as any,
    setHeader(k:string,v:string){this.headers[k]=v;return this},
    set(k:string,v:string){return this.setHeader(k,v)},
    status(n:number){this.statusCode=n;return this},
    type(_v:string){return this},
    send(v:any){this.body=v;return this}, json(v:any){return this.send(v)},
    end(){return this},
    redirect(n:number,url:string){return this.status(n).set('Location',url)},
  }
}

test('Direct Woo site login, renewable device passwords, browser pairing and access revocation',async t=>{
  const env={...process.env}, origin='https://woo.example'
  Object.assign(process.env,{WOO_MOBILE_ENABLED:'true', COOKIE_SECRET:'a'.repeat(40), STOREFRONT_URL:origin,
    STAFF_ACCESS_ENABLED:'true',STAFF_IAM_ENABLED:'false',STAFF_PASSWORD_LOGIN_ENABLED:'true',
    FEISHU_DEFAULT_ROLE:'',DATABASE_URL:'postgres://mobile-auth-test'})
  const sql=new PGlite()
  t.after(async()=>{
    await sql.close()
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env,env)
  })
  await sql.exec(`CREATE TABLE "user"(id text PRIMARY KEY,email text,first_name text,last_name text,deleted_at timestamptz);
    CREATE TABLE auth_identity(id text PRIMARY KEY,app_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE provider_identity(id text PRIMARY KEY,entity_id text NOT NULL,provider text NOT NULL,auth_identity_id text NOT NULL,provider_metadata jsonb,deleted_at timestamptz);
    CREATE TABLE auth_mfa_factor(id text PRIMARY KEY,auth_identity_id text NOT NULL,provider text NOT NULL,status text NOT NULL,deleted_at timestamptz);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX active_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    INSERT INTO "user" VALUES ('staff_1','staff@example.com','Test','Staff',null);
    INSERT INTO auth_identity VALUES ('identity_1','{"user_id":"staff_1"}'::jsonb,null);
    INSERT INTO d4u_content_record(id,key,payload) VALUES ('grant_1','staff:staff_1','{"enabled":true,"pages":["invoices"],"create_invoices":true}');`)
  const login={log:'Staff@example.com',pwd:'staff password'}
  const pwdHash=await hashScryptPassword(login.pwd,{logN:10,r:8,p:1})
  await sql.query(`INSERT INTO provider_identity VALUES ('prov_1','staff@example.com','emailpass','identity_1',$1::jsonb,null)`,[JSON.stringify({password:pwdHash})])
  t.mock.method(database(process.env.DATABASE_URL!),'query',(query:string,args:any[])=>sql.query(query,args))
  const scope={resolve:()=>{throw new Error('Unexpected scope.resolve')}}
  const call = async (handler:any, req:any={})=>{
    const res=response()
    await handler({headers:{},body:{},query:{},scope,...req},res)
    return res
  }
  const loginPage=await call(mobileLoginPage)
  assert.match(loginPage.body,/name="loginform"/)
  const deniedLogin=await call(mobileLoginPost,{headers:{origin},body:{...login,pwd:'wrong'}})
  assert.match(deniedLogin.body,/login_error/); assert.ok(!deniedLogin.headers['Set-Cookie'])
  const nonceURL=origin+'/wp-admin/admin-ajax.php?action=rest-nonce'
  const signedIn=await call(mobileLoginPost,{headers:{origin},body:{...login,redirect_to:nonceURL}})
  assert.equal(signedIn.headers.Location,nonceURL)
  assert.match(signedIn.headers['Set-Cookie'],/; Secure; HttpOnly; SameSite=Strict/)
  const cookie=signedIn.headers['Set-Cookie'].split(';')[0]
  const session={cookie}
  const nonce=(await call(mobileNonce,{headers:session,query:{action:'rest-nonce'}})).body
  assert.match(nonce,/^[a-z0-9]+$/)
  const csrfHeaders={cookie,'x-wp-nonce':nonce,origin}
  assert.equal((await call(mobileNewPassword,{headers:session,body:{name:'iPhone'}})).statusCode,401)
  assert.equal((await call(mobileNewPassword,{headers:{...csrfHeaders,origin:'https://other.test'},body:{name:'iPhone'}})).statusCode,401)
  const paired=await call(mobileNewPassword,{headers:csrfHeaders,body:{name:'iPhone'}})
  assert.equal(paired.statusCode,201)
  const {password,uuid}=paired.body
  assert.equal((await call(mobileNewPassword,{headers:csrfHeaders,body:{name:'iPhone'}})).body.code,'application_password_duplicate_name')
  const basic={authorization:'Basic '+Buffer.from(login.log+':'+password).toString('base64')}
  const staff=await requireWooMobileStaff({headers:basic},'create')
  assert.equal(staff.id,'staff_1')
  assert.equal(wooMobileReadOwner(staff),'staff_1')
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{pages}','["orders","invoices"]') WHERE key='staff:staff_1'`)
  assert.equal(wooMobileReadOwner(await requireWooMobileStaff({headers:basic},'read')),undefined)
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{pages}','["invoices"]') WHERE key='staff:staff_1'`)
  assert.equal(wooMobileReadOwner(await requireWooMobileStaff({headers:basic},'read')),'staff_1')
  assert.deepEqual((await call(mobileUser,{headers:basic})).body.roles,['shop_manager'])
  assert.equal((await call(mobileNewPassword,{headers:basic,body:{name:'other'}})).statusCode,401)
  assert.equal((await call(mobileUser,{headers:{authorization:'Basic '+Buffer.from('ck_test:cs_test').toString('base64')}})).statusCode,401)
  const devices=(await call(mobilePasswords,{headers:csrfHeaders})).body
  assert.equal(devices.length,1); assert.equal(devices[0].uuid,uuid)
  assert.ok(!('digest' in devices[0])); assert.ok(!('password' in devices[0]))
  const stored=await sql.query("SELECT payload FROM d4u_content_record WHERE id=$1",['woo_device_'+uuid])
  assert.equal(stored.rows.length,1)
  assert.ok(!JSON.stringify(stored.rows).includes(password))
  assert.match((await call(mobileAdminPage,{headers:session})).body,/Revoke/)

  const app_id=randomUUID(), success_url='woocommerce://application-password'
  const query={app_name:'Woo iOS',app_id,success_url}
  assert.equal((await call(mobileApprovalPage,{query:{...query,success_url:'https://other.test'}})).statusCode,400)
  const approval=await call(mobileApprovalPage,{query})
  const consent=approval.headers['Set-Cookie'].split(';')[0]
  const body={...query,...login,csrf:consent.split('=')[1]}
  assert.equal((await call(mobileApprovalPost,{body})).statusCode,403)
  const approved=await call(mobileApprovalPost,{body,headers:{cookie:consent,origin}})
  assert.equal(approved.statusCode,302)
  const loc=new URL(approved.headers.Location)
  assert.equal(loc.protocol,'woocommerce:'); assert.equal(loc.host,'application-password')
  assert.equal(loc.searchParams.get('site_url'),origin); assert.equal(loc.searchParams.get('user_login'),staff.email)
  assert.ok(!approved.body)
  assert.equal((await call(mobileRevokePassword,{headers:basic,params:{uuid:app_id}})).statusCode,401)
  const separate=await issueWooMobilePassword({...staff,id:'staff_2'},query.app_name,app_id)
  assert.notEqual(separate.uuid,app_id)
  const browserBasic={authorization:'Basic '+Buffer.from(staff.email+':'+loc.searchParams.get('password')).toString('base64')}
  assert.equal((await call(mobileRevokePassword,{headers:browserBasic,params:{uuid:app_id}})).statusCode,200)
  assert.equal((await call(mobileUser,{headers:browserBasic})).statusCode,401)
  const pairedAgain=await issueWooMobilePassword(staff,query.app_name,app_id)
  assert.notEqual(pairedAgain.uuid,app_id); assert.notEqual(pairedAgain.uuid,separate.uuid)
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{create_invoices}','false') WHERE key='staff:staff_1'`)
  await assert.rejects(requireWooMobileStaff({headers:basic},'create'),{status:403})
  assert.equal(wooMobileReadOwner(await requireWooMobileStaff({headers:basic},'read')),'staff_1')
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{pages}','["orders"]') WHERE key='staff:staff_1'`)
  assert.equal(wooMobileReadOwner(await requireWooMobileStaff({headers:basic},'read')),undefined)
  await assert.rejects(requireWooMobileStaff({headers:basic},'create'),{status:403})
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{pages}','[]') WHERE key='staff:staff_1'`)
  await assert.rejects(requireWooMobileStaff({headers:basic},'read'),{status:403})
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{pages}','["invoices"]') WHERE key='staff:staff_1'`)
  await sql.exec(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{create_invoices}','true') WHERE key='staff:staff_1'`)
  assert.equal((await call(mobileRevokePassword,{headers:basic,params:{uuid}})).statusCode,200)
  await assert.rejects(requireWooMobileStaff({headers:basic},'read'),{status:401})
  process.env.WOO_MOBILE_ENABLED='false'
  assert.equal((await call(mobileLoginPage)).statusCode,404)
  await assert.rejects(requireWooMobileStaff({headers:basic},'create'),{status:404})
})
