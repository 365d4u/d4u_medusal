import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import type { TestContext } from 'node:test'
import express from 'express'
import cookies from 'cookie-parser'
import session from 'express-session'
import { createMedusaContainer } from '@medusajs/framework/utils'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import loadApi from '@medusajs/medusa/loaders/api'
import { register } from '../instrumentation'
import { previewCache } from '../src/lib/storefront-preview-redis'
import { PREVIEW_HEADERS } from '../src/shared/contracts'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { database,sha256 } from '../src/modules/payment-shared/security'

export async function masterRouter(t:TestContext,base:string,
  accountDependencies?:import('../src/modules/customer-account/account').AccountDependencies) {
  const app = express(), server = app.listen(0,'127.0.0.1')
  await once(server,'listening')
  const saved = {...process.env}
  t.after(()=>{server.closeAllConnections();server.close();process.env=saved})
  const origin = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  Object.assign(process.env,{
    NODE_ENV:'test',STAFF_IAM_ENABLED:'true',STAFF_CONSOLE_ORIGIN:'',STAFF_CONSOLE_BASE_PATH:'',
    STAFF_IAM_UPSTREAM_APP_ID:'test-app',IAM_ISSUER:'https://issuer.example.org',
    IAM_CLIENT_ID:'iam-client',IAM_CLIENT_SECRET:randomToken(),IAM_SCOPES:'openid profile',
    IAM_RESOURCE:origin+'/resource',IAM_INTERNAL_RESOURCE:origin+'/internal',
    IAM_REDIRECT_URI:origin+'/auth/staff/iam/callback',STAFF_IAM_TOKEN_ENCRYPTION_KEY:randomToken(),
    JWT_SECRET:randomToken(),COOKIE_SECRET:randomToken(),
  })
  const secret = process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET = randomToken()
  const records = new Map<string,string>()
  t.mock.method(previewCache,'rateAllowed',async()=>true)
  t.mock.method(previewCache,'save',async(key:string,value:object)=>{records.set(key,JSON.stringify(value))})
  t.mock.method(previewCache,'read',async(key:string)=>records.get(key) ?? null)
  t.mock.method(previewCache,'consume',async(key:string)=>{
    const value = records.get(key)
    records.delete(key)
    return value ?? null
  })
  const config = iamConfig(),sid=randomToken(),pg=database(process.env.DATABASE_URL!)
  await pg.query(`INSERT INTO "user"(id,email) VALUES ('staff-1','staff@example.test');
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('binding','https://issuer.example.org','subject','staff-1','feishu','test-app','open-1','Tester');
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','test-app','open-1','Tester',true);
    INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,permissions)
      VALUES ('feishu','test-app','open-1','{orders}')`)
  await pg.query(`INSERT INTO d4u_staff_iam_session(id,session_token_hash,issuer,subject,iam_session_id,
    client_id,user_id,access_token_enc,scopes_json,expires_at) VALUES
    ('local',$1,$2,'subject','upstream',$3,'staff-1',$4,'[]',now()+interval '1 hour')`,
    [sha256(sid),config.issuer,config.clientId,seal(config.key,'session:local','staff-1')])
  const scope = createMedusaContainer()
  const ignore = ()=>{}
  const services = {
    configModule:configManager.loadConfig({projectConfig:{projectConfig:{http:{
      jwtSecret:process.env.JWT_SECRET!,cookieSecret:process.env.COOKIE_SECRET!,
      adminCors:origin,storeCors:origin,authCors:origin,
    }}},baseDir:process.cwd()}),
    logger:{debug:ignore,warn:ignore,error:ignore,info:ignore},
    ...(accountDependencies && {accountDependencies,query:{async graph({entity,filters}:any) {
      return {data:entity==='api_key' && filters.token==='pk_test'?[{token:'pk_test',sales_channels_link:[]}]:[]}
    }}}),
    auth:{async listProviderIdentities(){return []}},
  }
  for (const [key,value] of Object.entries(services)) scope.register(key,asValue(value))
  app.use(cookies(),session({secret:process.env.COOKIE_SECRET!,resave:false,saveUninitialized:false}))
  app.use((req:any,_res,next)=>{req.scope=scope;next()})
  register()
  await loadApi({app,container:scope as any,plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}]})
  const preview = async (customer_id:string,studioOrders=true)=>{
    const issued = await fetch(origin+'/admin/customer-tools/preview-codes',{method:'POST',
      headers:{origin,'content-type':'application/json',cookie:'d4u_staff_iam_sid='+sid},body:JSON.stringify({customer_id})})
    assert.equal(issued.status,200)
    const issuedBody = await issued.json()
    assert.equal(issuedBody.allowed_studio_orders,studioOrders)
    assert.equal(issuedBody.allowed_chat_history,true)
    const {code} = issuedBody
    const url = origin+'/api/internal/storefront-preview'
    const exchange = await fetch(url+'/exchange',{method:'POST',headers:{'content-type':'application/json',
      [PREVIEW_HEADERS.internal]:secret},body:JSON.stringify({code})})
    assert.equal(exchange.status,200)
    const sessionBody = await exchange.json()
    assert.equal(sessionBody.allowed_studio_orders,studioOrders)
    assert.equal(sessionBody.allowed_chat_history,true)
    const {preview_token,view_id} = sessionBody
    return (path='/studio-orders')=>fetch(url+path,{headers:{[PREVIEW_HEADERS.internal]:secret,
      [PREVIEW_HEADERS.session]:preview_token,[PREVIEW_HEADERS.view]:view_id}})
  }
  const api = async (path:string,status:number,body?:unknown,login=true,method=body?'POST':'GET',headers:Record<string,string>={})=>{
    const response = await fetch(origin+base+path,{method,
      headers:{...headers,origin,'content-type':'application/json',cookie:login?'d4u_staff_iam_sid='+sid:''},
      body:body?JSON.stringify(body):undefined})
    const text = await response.text()
    assert.equal(response.status,status,path+' '+text.slice(0,100))
    if (response.ok) assert.match(response.headers.get('cache-control')??'',/no-store/)
    return text.startsWith('{') ? JSON.parse(text) : {}
  }
  return {api,preview,origin,scope}
}
