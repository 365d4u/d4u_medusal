import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'

export function createFeishuFlow(target,now=Date.now()){
 return {state:randomBytes(32).toString('base64url'),verifier:randomBytes(48).toString('base64url'),actor:target==='admin'?'user':'invoice_staff',expires:now+300000}
}
export function validateFeishuFlow(flow,state,now=Date.now()){
 if(!flow||!['user','invoice_staff'].includes(flow.actor)||!Number.isFinite(flow.expires)||flow.expires<now||flow.expires>now+300000||typeof state!=='string'||typeof flow.state!=='string'||state.length!==flow.state.length||!timingSafeEqual(Buffer.from(state),Buffer.from(flow.state)))throw new Error('Feishu sign-in expired. Please try again.')
 return flow
}
export function mountFeishuLogin(app,{cookie,setCookie,medusa,backend}){
 const enabled=()=>process.env.FEISHU_ENABLED==='true'&&!!process.env.FEISHU_APP_ID&&!!process.env.FEISHU_BRIDGE_SECRET&&/^https:\/\//.test(process.env.STOREFRONT_URL||'')
 const adminOnly=()=>process.env.FEISHU_ADMIN_ONLY==='true'
 const origin=()=>process.env.FEISHU_CALLBACK_ORIGIN||process.env.STOREFRONT_URL
 const consoleOrigin=process.env.FEISHU_CONSOLE_ORIGIN||''
 if(consoleOrigin&&(
  !adminOnly()||process.env.COOKIE_SECURE!=='true'||process.env.FEISHU_CONSOLE_BASE_PATH!=='/app'||
  ![consoleOrigin,origin()].every(value=>value.startsWith('https://')&&new URL(value).origin===value)
 ))throw new Error('Feishu console requires secure admin-only origins')
 const separate=consoleOrigin&&consoleOrigin!==origin()
 const flowCookie=consoleOrigin?'__Host-d4u_feishu_flow':'d4u_feishu_flow'
 const atHost=(req,base)=>req.headers.host===new URL(base).host
 // The registered OAuth callback and console share this single server process.
 // Only a short-lived, one-use handle crosses hosts. The initiating browser
 // must still present the signed console-only cookie with its state and PKCE.
 const pending=new Map()
 const fail=res=>res.redirect(303,consoleOrigin+'/app/login?sso_error=1')
 const privateResponse=res=>res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})
 app.get('/api/staff/feishu/config',(_req,res)=>res.set('Cache-Control','no-store').json({enabled:enabled(),adminOnly:adminOnly()}))
 app.get('/api/staff/feishu/start',(req,res)=>{
  if(!enabled())return res.status(503).send('Feishu sign-in is not configured yet.')
  if(adminOnly()&&req.query.target!=='admin')return res.sendStatus(404)
  if(consoleOrigin&&!atHost(req,consoleOrigin))return privateResponse(res).redirect(302,consoleOrigin+'/api/staff/feishu/start?target=admin')
  const flow=createFeishuFlow(req.query.target)
  setCookie(res,flowCookie,JSON.stringify(flow),300,'Lax')
  const url=new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize')
  url.search=new URLSearchParams({client_id:process.env.FEISHU_APP_ID,response_type:'code',redirect_uri:origin()+'/api/staff/feishu/callback',state:flow.state,code_challenge:createHash('sha256').update(flow.verifier).digest('base64url'),code_challenge_method:'S256'}).toString()
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).redirect(302,url.href)
 })
 app.get('/api/staff/feishu/callback',(req,res)=>{
  privateResponse(res)
  if(consoleOrigin&&!atHost(req,origin()))return res.sendStatus(404)
  if(!separate)return finish(req,res,req.query)
  const {state,code,error}=req.query
  if(!enabled()||error||typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state)||
   typeof code!=='string'||!code||code.length>2048||pending.size>=512)return fail(res)
  const ticket=randomBytes(32).toString('base64url')
  const timer=setTimeout(()=>pending.delete(ticket),45000)
  timer.unref()
  pending.set(ticket,{state,code,timer,expires:Date.now()+45000})
  return res.redirect(303,consoleOrigin+'/api/staff/feishu/finish?ticket='+ticket)
 })
 app.get('/api/staff/feishu/finish',(req,res)=>{
  privateResponse(res)
  if(!separate||!atHost(req,consoleOrigin))return res.sendStatus(404)
  const {ticket}=req.query
  const entry=pending.get(ticket)
  if(!entry)return fail(res)
  pending.delete(ticket)
  clearTimeout(entry.timer)
  if(entry.expires<=Date.now())return fail(res)
  return finish(req,res,entry)
 })
 async function finish(req,res,query){
  let actor=adminOnly()?'user':'invoice_staff'
  let stage='state'
  try{
   if(!enabled())throw new Error('Feishu sign-in is not configured')
   const flow=validateFeishuFlow(JSON.parse(cookie(req,flowCookie)||'null'),query.state)
   if(adminOnly()&&flow.actor!=='user')throw new Error('Administrator sign-in is required')
   actor=flow.actor
   setCookie(res,flowCookie,'',0,'Lax')
   if(query.error||typeof query.code!=='string')throw new Error('Feishu authorization was not completed')
   const assertion=JSON.stringify({actor:flow.actor,code:query.code,verifier:flow.verifier,redirect_uri:origin()+'/api/staff/feishu/callback',timestamp:Date.now()})
   const signature=createHmac('sha256',process.env.FEISHU_BRIDGE_SECRET).update(assertion).digest('hex')
   stage='authentication'
   const login=await medusa('/auth/'+flow.actor+'/feishu',{method:'POST',body:{assertion,signature}})
   const {token}=login
   if(!token||login.mfa_required||login.verification_required)throw new Error('Feishu sign-in requires additional verification')
   if(flow.actor==='user'){
    // Bridge the existing production admin-only OAuth flow into the same-origin console.
    if(adminOnly() && process.env.FEISHU_CONSOLE_BASE_PATH==='/app' && process.env.COOKIE_SECURE==='true'){
     stage='permissions'
     const {user}=await medusa('/admin/users/me',{token})
     const {grant}=await medusa('/admin/staff-access/me',{token})
     if(!user?.id||grant?.enabled!==true||grant.super_admin!==true)throw new Error('Administrator account is unavailable')
     const attrs={path:'/app',secure:true,httpOnly:true,sameSite:'lax'}
     res.clearCookie('d4u_console_iam_sid',attrs)
     res.clearCookie('d4u_console_iam_tx',attrs)
     res.cookie('d4u_admin_token',token,{...attrs,maxAge:8*3600*1000})
     return res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).redirect(303,'/app/orders')
    }
    stage='session'
    // The internal hop is HTTP, but the browser authenticated over our configured
    // HTTPS origin. Medusa's secure session cookie requires this proxy context.
    const result=await fetch(backend+'/auth/session',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Forwarded-Proto':new URL(origin()).protocol.slice(0,-1)},body:'{}',signal:AbortSignal.timeout(10000)})
    if(!result.ok)throw new Error('Unable to start the administrator session')
    const cookies=result.headers.getSetCookie();if(!cookies.length)throw new Error('Administrator session cookie was not created')
    stage='permissions'
    let destination='/app/orders'
    if(adminOnly()){
     const {user}=await medusa('/admin/users/me',{token})
     if(!user?.id)throw new Error('Administrator account is unavailable')
    }else{
     const access=await medusa('/admin/staff-access/me',{token})
     if(!access.grant?.super_admin)destination='/app/billing'
    }
    for(const value of cookies)res.append('Set-Cookie',value+(process.env.COOKIE_SECURE==='true'&&!/;\s*secure/i.test(value)?'; Secure':''))
    return res.redirect(303,destination)
   }
   setCookie(res,'d4u_feishu',token,8*3600,process.env.COOKIE_SECURE==='true'?'None':'Lax')
   return res.redirect(303,'/invoices/new/')
  }catch(error){
   console.warn(JSON.stringify({event:'feishu_callback_failed',stage,status:Number.isInteger(error?.status)?error.status:null}))
   setCookie(res,flowCookie,'',0,'Lax')
   // Never put authorization codes, upstream errors or credentials in a URL.
   return res.redirect(303,actor==='user'?'/app/login?sso_error=1':'/invoices/new/?sso_error=1')
  }
 }
}
