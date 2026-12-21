import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createFeishuFlow,validateFeishuFlow} from '../src/feishu-login.mjs'
import {mountFeishuLogin} from '../src/feishu-login.mjs'
import express from 'express'
import {createHash,createHmac} from 'node:crypto'
import {createRequire} from 'node:module'
const backendRequire=createRequire(new URL('../../backend/package.json',import.meta.url))
const session=backendRequire('express-session')

test('separate admin domain finishes Feishu only in the initiating console browser',async t=>{
 const previous={...process.env}
 t.after(()=>{for(const k in process.env)if(!(k in previous))delete process.env[k];Object.assign(process.env,previous)})
 const consoleHost='staff.example.test',callbackHost='callback.example.test'
 Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_ADMIN_ONLY:'true',FEISHU_APP_ID:'cli_fixture',
  FEISHU_BRIDGE_SECRET:'fixture-secret',STOREFRONT_URL:'https://shop.example.test',COOKIE_SECURE:'true',
  FEISHU_CONSOLE_BASE_PATH:'/app',FEISHU_CONSOLE_ORIGIN:'https://'+consoleHost,FEISHU_CALLBACK_ORIGIN:'https://'+callbackHost})
 const routes=new Map()
 let exchanged=0,admin=true
 mountFeishuLogin({get:(path,fn)=>routes.set(path,fn)},{
  cookie:(req,key)=>req.cookies[key],setCookie:(res,key,value)=>{res.cookies[key]=value},
  medusa:async(path,{body})=>{
   if(path==='/auth/user/feishu'){
    exchanged++
    const data=JSON.parse(body.assertion)
    assert.equal(data.code,'single-use-authorization')
    assert.equal(data.redirect_uri,'https://'+callbackHost+'/api/staff/feishu/callback')
    return {token:'fixture-admin-token'}
   }
   if(path==='/admin/users/me')return {user:{id:'staff'}}
   assert.equal(path,'/admin/staff-access/me')
   return {grant:{enabled:true,super_admin:admin}}
  }
 })
 async function request(host,path,query={},cookies={}){
  const res={cookies:{},set(headers){this.headers=headers;return this},sendStatus(status){this.status=status},
   redirect(status,location){this.status=status;this.location=location},clearCookie(){},
   cookie(key,value,opts){this.cookies[key]=value;this.options=opts}}
  await routes.get('/api/staff/feishu/'+path)({headers:{host},query,cookies},res)
  return res
 }
 const old=await request(callbackHost,'start',{target:'admin'})
 assert.equal(old.location,'https://'+consoleHost+'/api/staff/feishu/start?target=admin')
 for(const mode of ['ok','no cookie','different browser','no permission']){
  admin=mode!=='no permission'
  const start=await request(consoleHost,'start',{target:'admin'})
  const params=new URL(start.location).searchParams
  const query={state:params.get('state'),code:'single-use-authorization'}
  assert.equal(params.get('redirect_uri'),'https://'+callbackHost+'/api/staff/feishu/callback')
  assert.equal((await request(consoleHost,'callback',query)).status,404)
  const hop=await request(callbackHost,'callback',query)
  assert.deepEqual(hop.cookies,{})
  assert.match(hop.location,/^https:\/\/staff\.example\.test\/api\/staff\/feishu\/finish\?ticket=[\w-]{43}$/)
  assert.equal(hop.headers['Referrer-Policy'],'no-referrer')
  const ticket=Object.fromEntries(new URL(hop.location).searchParams)
  const browser=mode==='no cookie'?{}:mode==='different browser'?(await request(consoleHost,'start',{target:'admin'})).cookies:start.cookies
  assert.equal((await request(callbackHost,'finish',ticket,browser)).status,404)
  const done=await request(consoleHost,'finish',ticket,browser)
  if(mode==='ok'){
   assert.equal(done.location,'/app/orders')
   assert.equal(done.cookies.d4u_admin_token,'fixture-admin-token')
   assert.equal(done.options.secure&&done.options.httpOnly,true)
   assert.equal(done.options.path,'/app')
   assert.equal(done.options.domain,undefined)
  }else assert.equal(done.cookies.d4u_admin_token,undefined)
  const replay=await request(consoleHost,'finish',ticket,start.cookies)
  assert.equal(replay.cookies.d4u_admin_token,undefined)
 }
 assert.equal(exchanged,2)
})

test('Internal HTTP session hop preserves the HTTPS context required for a real secure cookie',async()=>{
 const previous={...process.env};Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_APP_ID:'cli_fixture',FEISHU_BRIDGE_SECRET:'fixture-secret-with-more-than-32-characters',STOREFRONT_URL:'https://example.invalid',COOKIE_SECURE:'true'})
 const backendApp=express()
 backendApp.use(session({secret:'fixture-only-session-secret',proxy:true,resave:false,saveUninitialized:false,cookie:{secure:true,httpOnly:true,sameSite:'lax'}}))
 backendApp.post('/auth/session',(req,res)=>{req.session.auth_context={actor_type:'user',actor_id:'fixture-only'};res.json({success:true})})
 const api=backendApp.listen(0,'127.0.0.1');await new Promise(r=>api.once('listening',r));const backend='http://127.0.0.1:'+api.address().port
 const app=express()
 mountFeishuLogin(app,{backend,cookie:req=>req.headers.cookie,setCookie:(res,name,value)=>res.append('Set-Cookie',name+'='+encodeURIComponent(value)),medusa:async route=>route==='/auth/user/feishu'?{token:'fixture-token'}:{grant:{super_admin:false}}})
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port
 try{
  const noProxy=await fetch(backend+'/auth/session',{method:'POST'});assert.equal(noProxy.status,200);assert.equal(noProxy.headers.get('set-cookie'),null)
  const flow=createFeishuFlow('admin')
  const done=await fetch(base+'/api/staff/feishu/callback?state='+flow.state+'&code=fixture',{redirect:'manual',headers:{cookie:JSON.stringify(flow)}})
  assert.equal(done.headers.get('location'),'/app/billing')
  const cookie=done.headers.getSetCookie().find(value=>value.startsWith('connect.sid='))
  assert.ok(cookie);assert.match(cookie,/; Secure/);assert.match(cookie,/; HttpOnly/)
 }finally{await new Promise(r=>server.close(r));await new Promise(r=>api.close(r));for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
})

test('Backend Feishu sign-in sends ordinary staff straight to invoices and administrators to their pages',async t=>{
 const previous={...process.env};Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_APP_ID:'cli_fixture',FEISHU_BRIDGE_SECRET:'fixture-secret-with-more-than-32-characters',STOREFRONT_URL:'https://example.invalid'})
 let administrator=false
 const app=express(),realFetch=globalThis.fetch
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  if(String(url)!=='http://backend.invalid/auth/session')return realFetch(url,options)
  assert.equal(options.headers['X-Forwarded-Proto'],'https')
  return new Response('{}',{headers:{'Set-Cookie':'connect.sid=backend-session; HttpOnly; Secure; Path=/'}})
 })
 mountFeishuLogin(app,{backend:'http://backend.invalid',cookie:(req,name)=>{const value=req.headers.cookie?.split('; ').find(v=>v.startsWith(name+'='));return value?decodeURIComponent(value.slice(name.length+1)):null},setCookie:(res,name,value,maxAge)=>res.append('Set-Cookie',name+'='+encodeURIComponent(value)+'; Max-Age='+maxAge+'; HttpOnly'),medusa:async(route)=>{
  if(route==='/auth/user/feishu')return {token:'private-user-token'}
  assert.equal(route,'/admin/staff-access/me');return {grant:{super_admin:administrator}}
 }})
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port
 try{
  for(const isAdmin of [false,true]){
   administrator=isAdmin
   const start=await fetch(base+'/api/staff/feishu/start?target=admin',{redirect:'manual'}),cookie=start.headers.get('set-cookie').split(';')[0],flow=JSON.parse(decodeURIComponent(cookie.split('=')[1]))
   const done=await fetch(base+'/api/staff/feishu/callback?state='+flow.state+'&code=fixture',{redirect:'manual',headers:{cookie}})
   assert.equal(done.headers.get('location'),isAdmin?'/app/orders':'/app/billing')
   assert.ok(done.headers.get('set-cookie').includes('connect.sid=backend-session'))
  }
 }finally{await new Promise(r=>server.close(r));for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
})
test('Admin-only mode starts only administrator sign-in and uses the existing user profile',async t=>{
 const previous={...process.env}
 Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_ADMIN_ONLY:'true',FEISHU_APP_ID:'cli_fixture',FEISHU_BRIDGE_SECRET:'fixture-secret-with-more-than-32-characters',STOREFRONT_URL:'https://example.invalid'})
 const app=express(),routes=[],realFetch=globalThis.fetch
 t.mock.method(globalThis,'fetch',async(url,options)=>String(url)==='http://backend.invalid/auth/session'
  ?new Response('{}',{headers:{'Set-Cookie':'connect.sid=backend-session; HttpOnly; Secure; Path=/'}})
  :realFetch(url,options))
 mountFeishuLogin(app,{backend:'http://backend.invalid',cookie:req=>req.headers.cookie,setCookie:()=>{},medusa:async route=>{
  routes.push(route)
  return route==='/auth/user/feishu'?{token:'fixture-user-token'}:{user:{id:'existing-user'}}
 }})
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port
 try{
  const denied=await fetch(base+'/api/staff/feishu/start',{redirect:'manual'});assert.equal(denied.status,404)
  const allowed=await fetch(base+'/api/staff/feishu/start?target=admin',{redirect:'manual'});assert.equal(allowed.status,302)
  const flow=createFeishuFlow('admin')
  const done=await fetch(base+'/api/staff/feishu/callback?state='+flow.state+'&code=fixture',{redirect:'manual',headers:{cookie:JSON.stringify(flow)}})
  assert.equal(done.headers.get('location'),'/app/orders')
  assert.deepEqual(routes,['/auth/user/feishu','/admin/users/me'])
 }finally{await new Promise(r=>server.close(r));for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
})
test('OAuth flow binds callback to a browser state, expires and has independent PKCE material',()=>{
 const flow=createFeishuFlow('invoices',100000),other=createFeishuFlow('invoices',100000)
 assert.equal(flow.actor,'invoice_staff');assert.equal(createFeishuFlow('admin').actor,'user')
 assert.notEqual(flow.state,other.state);assert.notEqual(flow.state,flow.verifier)
 assert.equal(validateFeishuFlow(flow,flow.state,100001),flow)
 assert.throws(()=>validateFeishuFlow(flow,other.state,100001))
 assert.throws(()=>validateFeishuFlow(flow,flow.state,400001))
 assert.throws(()=>validateFeishuFlow(null,flow.state,100001))
})
test('Browser OAuth callback enforces state, uses a signed server exchange and keeps tokens out of redirects',async()=>{
 const previous={...process.env};Object.assign(process.env,{FEISHU_ENABLED:'true',FEISHU_APP_ID:'cli_fixture',FEISHU_BRIDGE_SECRET:'fixture-secret-with-more-than-32-characters',STOREFRONT_URL:'https://example.invalid'})
 const app=express();let exchanges=0,expectedChallenge
 mountFeishuLogin(app,{backend:'http://invalid',cookie:(req,name)=>{const value=req.headers.cookie?.split('; ').find(v=>v.startsWith(name+'='));return value?decodeURIComponent(value.slice(name.length+1)):null},setCookie:(res,name,value,maxAge)=>res.append('Set-Cookie',name+'='+encodeURIComponent(value)+'; Max-Age='+maxAge+'; HttpOnly'),medusa:async(route,{body})=>{
  exchanges++;assert.equal(route,'/auth/invoice_staff/feishu');assert.equal(createHmac('sha256',process.env.FEISHU_BRIDGE_SECRET).update(body.assertion).digest('hex'),body.signature);assert.equal(JSON.parse(body.assertion).code,'single-use-fixture');assert.equal(createHash('sha256').update(JSON.parse(body.assertion).verifier).digest('base64url'),expectedChallenge);return {token:'private-token-fixture'}
 }})
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port
 try{
  const start=await fetch(base+'/api/staff/feishu/start',{redirect:'manual'});assert.equal(start.status,302)
  const url=new URL(start.headers.get('location')),cookie=start.headers.get('set-cookie').split(';')[0],flow=JSON.parse(decodeURIComponent(cookie.split('=')[1]))
  expectedChallenge=url.searchParams.get('code_challenge');assert.equal(url.searchParams.get('code_challenge_method'),'S256')
  assert.equal(url.origin,'https://accounts.feishu.cn');assert.equal(url.searchParams.get('code_challenge'),createHash('sha256').update(flow.verifier).digest('base64url'));assert.equal(url.searchParams.has('scope'),false)
  const invalid=await fetch(base+'/api/staff/feishu/callback?state=wrong&code=single-use-fixture',{redirect:'manual',headers:{cookie}});assert.equal(invalid.headers.get('location'),'/invoices/new/?sso_error=1');assert.equal(exchanges,0)
  const done=await fetch(base+'/api/staff/feishu/callback?state='+flow.state+'&code=single-use-fixture',{redirect:'manual',headers:{cookie}});assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/invoices/new/');assert.equal(exchanges,1);assert.ok(done.headers.get('set-cookie').includes('HttpOnly'));assert.ok(done.headers.get('set-cookie').includes('Max-Age=0'));assert.equal(done.headers.get('location').includes('token'),false)
 }finally{await new Promise(r=>server.close(r));for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
})

test('Admin SSO uses the callback host, one-use 45s ticket and /app-only console session', async t => {
  const previous = process.env
  const consoleOrigin = 'https://console.example.test'
  const callbackOrigin = 'https://callback.example.test'
  process.env = {
    ...previous, STOREFRONT_URL: consoleOrigin, FEISHU_CALLBACK_ORIGIN: callbackOrigin,
    FEISHU_CONSOLE_ORIGIN: consoleOrigin, FEISHU_CONSOLE_BASE_PATH: '/app',
    FEISHU_ENABLED: 'true', FEISHU_APP_ID: 'fixture', FEISHU_BRIDGE_SECRET: 'test-only',
    FEISHU_ADMIN_ONLY: 'true', COOKIE_SECURE: 'true',
  }
  t.after(() => { process.env = previous })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const routes = new Map()
  const cookies = new Map()
  const exchanges = []
  mountFeishuLogin({ get: (path, handler) => routes.set(path, handler) }, {
    cookie: (_req, key) => cookies.get(key),
    setCookie: (_res, key, value) => cookies.set(key, value),
    medusa: async (path, options) => {
      if (path === '/auth/user/feishu') {
        exchanges.push(JSON.parse(options.body.assertion))
        return { token: 'fixture-session' }
      }
      if (path === '/admin/users/me') return { user: { id: 'staff' } }
      assert.equal(path, '/admin/staff-access/me')
      return { grant: { enabled: true, super_admin: true } }
    },
  })
  async function visit(path, origin, query) {
    const res = {
      set(headers) { this.headers = headers; return this },
      redirect(status, location) { this.status = status; this.location = location },
      sendStatus(status) { this.status = status },
      clearCookie() {},
      cookie(key, value, attrs) { this.session = { key, value, attrs } },
    }
    await routes.get('/api/staff/feishu/' + path)({ headers: { host: new URL(origin).host }, query }, res)
    return res
  }
  async function authorize() {
    const start = await visit('start', consoleOrigin, { target: 'admin' })
    const url = new URL(start.location)
    const flow = JSON.parse(cookies.get('__Host-d4u_feishu_flow'))
    assert.equal(url.searchParams.get('redirect_uri'), callbackOrigin + '/api/staff/feishu/callback')
    assert.equal(url.searchParams.get('state'), flow.state)
    const returned = await visit('callback', callbackOrigin, { state: flow.state, code: 'fixture-authorization' })
    assert.equal(returned.status, 303)
    assert.equal(returned.headers['Referrer-Policy'], 'no-referrer')
    const finish = new URL(returned.location)
    assert.equal(finish.origin + finish.pathname, consoleOrigin + '/api/staff/feishu/finish')
    assert.deepEqual([...finish.searchParams.keys()], ['ticket'])
    return { ticket: finish.searchParams.get('ticket') }
  }
  const ticket = await authorize()
  assert.equal((await visit('finish', callbackOrigin, ticket)).status, 404)
  now += 44999
  const done = await visit('finish', consoleOrigin, ticket)
  assert.equal(done.location, '/app/orders')
  assert.equal(done.session.key, 'd4u_admin_token')
  assert.equal(done.session.attrs.path, '/app')
  assert.ok(done.session.attrs.httpOnly && done.session.attrs.secure)
  assert.equal(exchanges[0].redirect_uri, callbackOrigin + '/api/staff/feishu/callback')
  const failure = consoleOrigin + '/app/login?sso_error=1'
  assert.equal((await visit('finish', consoleOrigin, ticket)).location, failure)
  const late = await authorize()
  now += 45000
  assert.equal((await visit('finish', consoleOrigin, late)).location, failure)
  assert.equal(exchanges.length, 1)
})
