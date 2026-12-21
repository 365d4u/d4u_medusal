import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { MedusaResponse } from '@medusajs/framework/http'
import { wooMobileRoute } from './response'
import { devicePage, devicesForStaff, issueWooMobilePassword, listWooMobileDevices, type MobileRequest, requireWooMobileStaff,
  revokeWooMobileDevice, setPairingSession, wooMobileLogin, wooMobileOrigin, wooMobileUser, wooPairingSession } from './auth'
import { WooError, wooError } from '../../lib/woocommerce-contract'

const loginPath = '/wp-login.php'
const adminPath = '/wp-admin/'
const noncePath = '/wp-admin/admin-ajax.php?action=rest-nonce'
const approvalPath = '/wp-admin/authorize-application.php'
const iosCallback = 'woocommerce://application-password'
const androidCallback = 'woocommerce://login'
const consentCookie = '__Host-woo-mobile-consent'

const escapeHTML = (s:string) => s.replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const hidden = (name:string,value:string) => '<input type="hidden" name="'+name+'" value="'+escapeHTML(value)+'">'
const fields = '<p><label>365D4U staff email <input type="text" name="log" id="user_login" autocomplete="username" required></label></p>'+
  '<p><label>Medusa password <input type="password" name="pwd" id="user_pass" autocomplete="current-password" required></label></p>'
const loginForm = '<form name="loginform" id="loginform" method="post" action="'+loginPath+'">'+fields+'<button>Sign in</button></form>'

// Woo Android 26.2 NonceRestClient looks for the literal WP shake marker in the
// raw response and extracts text from div#login_error. Keep the marker inert.
const invalidCredentialsMarker = "<!-- document.querySelector('form').classList.add('shake') -->"
function loginError(req:MobileRequest) {
  const message = /^zh\b/i.test(req.headers['accept-language'] || 'zh')
    ? '登录失败，请核对 Medusa 后台的员工邮箱和密码。'
    : 'Sign-in failed. Check your Medusa staff email and password.'
  return '<div id="login_error" role="alert">'+message+'</div>'
}

async function signIn(req:MobileRequest) {
  try {
    return await wooMobileLogin(req)
  } catch (error) {
    if (error instanceof WooError && [401,403].includes(error.status)) return null
    throw error
  }
}

function page(title:string,body:string,dashboard=false) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+
    title+'</title></head><body'+(dashboard?' class="wp-admin index-php"':'')+'><main><h1>'+title+'</h1>'+body+'</main></body></html>'
}

export const mobileLoginPage = wooMobileRoute(async (_req,res) => {
  return res.type('html').send(page('Sign in to Woo order entry',loginForm))
})

export const mobileLoginPost = wooMobileRoute(async (req,res) => {
  const staff=await signIn(req)
  if (!staff) {
    const error = invalidCredentialsMarker + loginError(req)
    return res.type('html').send(page('Sign in to Woo order entry',error+loginForm))
  }
  const origin = wooMobileOrigin()
  setPairingSession(res,staff)
  const redirect = req.body?.redirect_to
  return res.redirect(302,origin+(redirect === origin+noncePath || redirect === noncePath ? noncePath : adminPath))
})

export const mobileAdminPage = wooMobileRoute(async (req,res) => {
  let session
  try { session=await wooPairingSession(req,false) } catch(e) {
    if (e instanceof WooError && e.status===401) {
      // The old production bookmark opens Medusa. Active pairing sessions keep the device page.
      const origin = wooMobileOrigin()
      return res.redirect(302,origin==='https://www.365d4u.com' ? 'https://madmin.365d4u.com/' : origin+loginPath)
    }
    throw e
  }
  const current = devicePage(req.query.page)
  const devices = await devicesForStaff(session.staff,current)
  const navigation = (current > 1 ? '<a href="?page='+(current-1)+'">Previous</a> ' : '') +
    (devices.length === 100 ? '<a href="?page='+(current+1)+'">Next</a>' : '')
  const rows=devices.map(d=>'<li>'+escapeHTML(d.name)+' <form method="post" action="'+adminPath+'">'+hidden('uuid',d.uuid)+hidden('_wpnonce',session.nonce)+'<button>Revoke</button></form></li>').join('')
  return res.type('html').send(page('Paired Woo devices','<div id="dashboard-widgets-wrap">'+(rows?'<ul>'+rows+'</ul>':'<p>No devices paired.</p>')+navigation+'</div>',true))
})

export const mobileAdminRevoke = wooMobileRoute(async (req,res) => {
  await wooPairingSession(req,true)
  await revokeWooMobileDevice(req,String(req.body?.uuid || ''))
  return res.redirect(303,wooMobileOrigin()+adminPath)
})

export const mobileNonce = wooMobileRoute(async (req,res) => {
  if (req.query?.action!=='rest-nonce') throw wooError('rest_no_route','Unknown action.',404)
  const {nonce} = await wooPairingSession(req,false)
  return res.type('text/plain').send(nonce)
})

// The iOS flow supplies a UUID. Woo Android uses only app_name and its own fixed callback.
function approvalInput(input:Record<string,unknown>) {
  const name=input?.app_name, appId=input?.app_id
  if (typeof name==='string' && name.trim() && name.length<=200 && !/[\u0000-\u001f\u007f]/.test(name)) {
    if (input.success_url===androidCallback && appId===undefined) {
      return {name,appId:undefined,callback:androidCallback}
    }
    if (input.success_url===iosCallback && typeof appId==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(appId)) {
      return {name,appId,callback:iosCallback}
    }
  }
  throw wooError('rest_invalid_param','Invalid Woo application authorization request.')
}

function approvalForm(res:MedusaResponse,{name,appId,callback}:ReturnType<typeof approvalInput>,error='') {
  const csrf=randomBytes(32).toString('hex')
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self' "+callback+"; base-uri 'none'; frame-ancestors 'none'")
  res.setHeader('Set-Cookie',consentCookie+'='+csrf+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=300')
  return res.type('html').send(page('Authorize Woo',error+'<p>Allow '+escapeHTML(name)+' to view orders and sales reports with your staff account. Staff with invoice creation access can also create orders.</p>'+
    '<form method="post" action="'+approvalPath+'">'+fields+hidden('app_name',name)+(appId ? hidden('app_id',appId) : '')+
    hidden('success_url',callback)+hidden('csrf',csrf)+'<button>Sign in and authorize</button></form>'))
}

export const mobileApprovalPage = wooMobileRoute(async (req,res) => approvalForm(res,approvalInput(req.query)))

export const mobileApprovalPost = wooMobileRoute(async (req,res) => {
  const approval=approvalInput(req.body)
  const consent=String(req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(consentCookie+'='))?.slice(consentCookie.length+1)
  const csrf=req.body?.csrf
  if (!consent || !/^[a-f0-9]{64}$/.test(consent) || typeof csrf!=='string' || !/^[a-f0-9]{64}$/.test(csrf) ||
    !timingSafeEqual(Buffer.from(consent),Buffer.from(csrf))) throw wooError('rest_forbidden','Start a new authorization request.',403)
  const origin = wooMobileOrigin()
  const staff = await signIn(req)
  if (!staff) return approvalForm(res,approval,loginError(req))
  const {name,appId,callback}=approval
  const device = await issueWooMobilePassword(staff,name,appId)
  const params = new URLSearchParams({site_url:origin,user_login:staff.email,password:device.password})
  res.setHeader('Set-Cookie',consentCookie+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
  // Express redirect() also includes the URL in an HTML response body. Send only the callback header.
  return res.status(302).set('Location',callback+'?'+params).end()
})

export const mobileUser = wooMobileRoute(async (req,res) => {
  const staff = req.headers.authorization ? await requireWooMobileStaff(req,'read') : (await wooPairingSession(req,true)).staff
  return res.json(wooMobileUser(staff))
})

export const mobilePasswords = wooMobileRoute(async (req,res) => res.json(await listWooMobileDevices(req)))
export const mobileNewPassword = wooMobileRoute(async (req,res) => {
  const {staff} = await wooPairingSession(req,true)
  return res.status(201).json(await issueWooMobilePassword(staff,req.body?.name,req.body?.app_id))
})
export const mobileRevokePassword = wooMobileRoute(async (req,res) => {
  await revokeWooMobileDevice(req,String(req.params.uuid))
  return res.status(200).json({deleted:true,previous:{uuid:req.params.uuid}})
})
