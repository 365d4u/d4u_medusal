import { randomBytes, timingSafeEqual } from 'node:crypto'
import { devicesForStaff, issueWooMobilePassword, listWooMobileDevices, requireWooMobileEnabled, requireWooMobileStaff,
  revokeWooMobileDevice, setPairingSession, wooMobileLogin, wooMobileOrigin, wooMobileUser, wooPairingSession } from './woo-mobile-auth'
import { WooError, wooError } from './woocommerce-contract'

const loginPath = '/wp-login.php'
const adminPath = '/wp-admin/'
const noncePath = '/wp-admin/admin-ajax.php?action=rest-nonce'
const approvalPath = '/wp-admin/authorize-application.php'
const approvedCallback = 'woocommerce://application-password'
const consentCookie = '__Host-woo-mobile-consent'

const escapeHTML = (s:string) => s.replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const hidden = (name:string,value:string) => '<input type="hidden" name="'+name+'" value="'+escapeHTML(value)+'">'
const fields = '<p><label>365D4U staff email <input type="text" name="log" id="user_login" autocomplete="username" required></label></p>'+
  '<p><label>Medusa password <input type="password" name="pwd" id="user_pass" autocomplete="current-password" required></label></p>'

function page(title:string,body:string,dashboard=false) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+
    title+'</title></head><body'+(dashboard?' class="wp-admin index-php"':'')+'><main><h1>'+title+'</h1>'+body+'</main></body></html>'
}

function mobileEndpoint(fn:(req:any,res:any)=>Promise<any>) {
  return async (req:any,res:any) => {
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    try {
      requireWooMobileEnabled()
      return await fn(req,res)
    } catch (error) {
      const e = error instanceof WooError ? error : wooError('rest_error','Mobile authorization is unavailable.',500)
      return res.status(e.status).json({code:e.code,message:e.message,data:{status:e.status}})
    }
  }
}

export const mobileLoginPage = mobileEndpoint(async (_req,res) => {
  return res.type('html').send(page('Sign in to Woo order entry','<form name="loginform" id="loginform" method="post" action="'+loginPath+'">'+fields+'<button>Sign in</button></form>'))
})

export const mobileLoginPost = mobileEndpoint(async (req,res) => {
  let staff
  try {staff=await wooMobileLogin(req)} catch(e) {
    if (!(e instanceof WooError) || ![401,403].includes(e.status)) throw e
    // WordPress uses a rendered error on bad site credentials; native clients parse login_error.
    return res.type('html').send(page('Sign in to Woo order entry','<p id="login_error">Unable to sign in with these store credentials.</p>'))
  }
  setPairingSession(res,staff)
  const origin = wooMobileOrigin()
  const redirect = req.body?.redirect_to
  return res.redirect(302,origin+([origin+noncePath,noncePath].includes(redirect) ? noncePath : adminPath))
})

export const mobileAdminPage = mobileEndpoint(async (req,res) => {
  let session
  try { session=await wooPairingSession(req,false) } catch(e) {
    if (e instanceof WooError && e.status===401) return res.redirect(302,wooMobileOrigin()+loginPath)
    throw e
  }
  const devices=await devicesForStaff(session.staff)
  const rows=devices.map(d=>'<li>'+escapeHTML(d.name)+' <form method="post" action="'+adminPath+'">'+hidden('uuid',d.uuid)+hidden('_wpnonce',session.nonce)+'<button>Revoke</button></form></li>').join('')
  return res.type('html').send(page('Paired Woo devices','<div id="dashboard-widgets-wrap">'+(rows?'<ul>'+rows+'</ul>':'<p>No devices paired.</p>')+'</div>',true))
})

export const mobileAdminRevoke = mobileEndpoint(async (req,res) => {
  await wooPairingSession(req,true)
  await revokeWooMobileDevice(req,String(req.body?.uuid || ''))
  return res.redirect(303,wooMobileOrigin()+adminPath)
})

export const mobileNonce = mobileEndpoint(async (req,res) => {
  if (req.query?.action!=='rest-nonce') throw wooError('rest_no_route','Unknown action.',404)
  const {nonce} = await wooPairingSession(req,false)
  return res.type('text/plain').send(nonce)
})

// Woo iOS uses this single fixed callback. Keep it independent of request Host and caller-controlled redirect URLs.
function approvalInput(input:any) {
  const name=input?.app_name, appId=input?.app_id
  if (input?.success_url!==approvedCallback || typeof name!=='string' || !name.trim() || name.length>200 ||
    typeof appId!=='string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(appId)) {
    throw wooError('rest_invalid_param','Invalid Woo application authorization request.')
  }
  return {name,appId}
}

export const mobileApprovalPage = mobileEndpoint(async (req,res) => {
  const {name,appId}=approvalInput(req.query)
  const csrf=randomBytes(32).toString('hex')
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self' woocommerce://application-password; base-uri 'none'; frame-ancestors 'none'")
  res.setHeader('Set-Cookie',consentCookie+'='+csrf+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=300')
  return res.type('html').send(page('Authorize Woo','<p>Allow '+escapeHTML(name)+' to view orders and sales reports with your staff account. Staff with invoice creation access can also create orders.</p>'+
    '<form method="post" action="'+approvalPath+'">'+fields+hidden('app_name',name)+hidden('app_id',appId)+hidden('success_url',approvedCallback)+hidden('csrf',csrf)+'<button>Sign in and authorize</button></form>'))
})

export const mobileApprovalPost = mobileEndpoint(async (req,res) => {
  const {name,appId}=approvalInput(req.body)
  const consent=String(req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(consentCookie+'='))?.slice(consentCookie.length+1)
  const csrf=req.body?.csrf
  if (!consent || !/^[a-f0-9]{64}$/.test(consent) || typeof csrf!=='string' || !/^[a-f0-9]{64}$/.test(csrf) ||
    !timingSafeEqual(Buffer.from(consent),Buffer.from(csrf))) throw wooError('rest_forbidden','Start a new authorization request.',403)
  const origin = wooMobileOrigin()
  const staff = await wooMobileLogin(req)
  const device = await issueWooMobilePassword(staff,name,appId)
  const params = new URLSearchParams({site_url:origin,user_login:staff.email,password:device.password})
  res.setHeader('Set-Cookie',consentCookie+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
  // Express redirect() also includes the URL in an HTML response body. Send only the callback header.
  return res.status(302).set('Location',approvedCallback+'?'+params).end()
})

export const mobileUser = mobileEndpoint(async (req,res) => {
  const staff = req.headers.authorization ? await requireWooMobileStaff(req,'read') : (await wooPairingSession(req,true)).staff
  return res.json(wooMobileUser(staff))
})

export const mobilePasswords = mobileEndpoint(async (req,res) => res.json(await listWooMobileDevices(req)))
export const mobileNewPassword = mobileEndpoint(async (req,res) => {
  const {staff} = await wooPairingSession(req,true)
  return res.status(201).json(await issueWooMobilePassword(staff,req.body?.name,req.body?.app_id))
})
export const mobileRevokePassword = mobileEndpoint(async (req,res) => {
  await revokeWooMobileDevice(req,String(req.params.uuid))
  return res.status(200).json({deleted:true,previous:{uuid:req.params.uuid}})
})
