import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Modules } from '@medusajs/framework/utils'
import { database } from '../../modules/payment-shared/security'
import { allowsStaffRequest, currentStaffGrant, staffAccessEnabled, type StaffGrant } from '../../lib/staff-access'
import { iamEnabled, passwordEnabled } from '../../modules/staff-iam/config'
import { accountIp, accountLimiter } from '../../lib/account-rate-limit'
import { AccountError } from '../../modules/customer-account/errors'
import { wooError } from '../../lib/woocommerce-contract'

export type MobileRequest = MedusaRequest<Record<string, unknown>>
type DeviceRequest = { headers: { authorization?: string } }
export type WooMobilePermission = 'read' | 'create'
export type WooMobileStaff = { id:string; email:string; first_name:string; last_name:string; canReadShopOrders?:boolean; canCreateInvoices?:boolean }

export function wooMobileReadOwner(staff:WooMobileStaff):string | undefined {
  return staff.canReadShopOrders === true ? undefined : staff.id
}
const cookieName = '__Host-woo-mobile-login'
const pairingSeconds = 5 * 60
const passwordPrefix = 'woo-mobile-device:'
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const hash = (s:string) => createHash('sha256').update(s).digest('hex')
const unauthorized = () => wooError('rest_not_logged_in', 'Valid store credentials are required.', 401)
const db = () => database(process.env.DATABASE_URL!)

export function requireWooMobileEnabled() {
  if (process.env.WOO_MOBILE_ENABLED !== 'true') throw wooError('rest_no_route', 'No route was found.', 404)
}

export function wooMobileOrigin() {
  const origin = process.env.STOREFRONT_URL?.replace(/\/$/, '')
  if (!origin || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) {
    throw wooError('woocommerce_not_ready', 'Mobile authorization is unavailable.', 503)
  }
  return origin
}

function checkOrigin(req:MobileRequest) {
  const origin = req.headers.origin
  if (origin !== undefined && origin !== wooMobileOrigin()) throw unauthorized()
  if (req.headers['sec-fetch-site'] === 'cross-site') throw unauthorized()
}

// IAM excludes these shared users from employee bindings. Only Woo may use their
// saved grants, keyed by the authenticated user ID and rechecked on every request.
const mobileAccounts = new Set(['reply@365d4u.com','support@365d4u.com'])
async function mobileGrant(id:string, email:string):Promise<StaffGrant|null> {
  if (!iamEnabled() || !mobileAccounts.has(email.toLowerCase())) return currentStaffGrant(id)
  // Check every binding, even one outside the current app or no longer active.
  const {rows} = await db().query(`SELECT r.payload FROM "user" u
    JOIN d4u_content_record r ON r.key='staff:'||u.id AND r.deleted_at IS NULL
    WHERE u.id=$1 AND u.email=$2 AND u.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM d4u_staff_iam_binding b WHERE b.user_id=u.id)`, [id,email])
  const saved = rows[0]?.payload
  if (saved?.enabled !== true || !Array.isArray(saved.pages)) throw unauthorized()
  return {
    enabled:true, super_admin:saved.super_admin === true, pages:saved.pages,
    create_invoices:saved.create_invoices === true, manage_payment_limit:false,
  }
}

async function staffById(id:string):Promise<WooMobileStaff> {
  const {rows} = await db().query('SELECT id,email,first_name,last_name FROM "user" WHERE id=$1 AND deleted_at IS NULL', [id])
  if (!rows[0]?.email) throw unauthorized()
  let canReadShopOrders = true
  let canCreateInvoices = true
  if (staffAccessEnabled()) {
    const grant = await mobileGrant(id,rows[0].email)
    canReadShopOrders = allowsStaffRequest(grant, 'GET', '/admin/orders')
    canCreateInvoices = allowsStaffRequest(grant, 'POST', '/admin/invoices')
    if (!canReadShopOrders && !canCreateInvoices && !allowsStaffRequest(grant, 'GET', '/admin/invoices')) {
      throw wooError('rest_forbidden', 'Order access is unavailable for this staff account.', 403)
    }
  }
  return {...rows[0], canReadShopOrders, canCreateInvoices}
}

// Both pairing flows share a bounded window, independent of customer login quotas.
const limitPairing = accountLimiter()
export async function wooMobileLogin(req:MobileRequest) {
  requireWooMobileEnabled()
  checkOrigin(req)
  const {log, pwd} = req.body || {}
  if (typeof log !== 'string' || log.length > 254 || typeof pwd !== 'string' || !pwd || pwd.length > 1024) throw unauthorized()
  const email = log.trim().toLowerCase()
  if (!passwordEnabled() || !email || email.includes(':')) throw unauthorized()
  try {
    limitPairing([['ip:'+accountIp(req),30], ['email:'+hash(email),8]])
  } catch (error) {
    if (error instanceof AccountError) throw wooError('rest_rate_limited','Try again later.',429)
    throw error
  }
  const auth = req.scope.resolve(Modules.AUTH)
  const response = await auth.authenticate('emailpass', {body:{email,password:pwd}})
  const id = response.authIdentity?.app_metadata?.user_id
  if (!response.success || !response.authIdentity?.id || typeof id !== 'string' || !id) throw unauthorized()
  // Direct emailpass authentication does not complete Medusa's MFA challenge.
  // Woo's password-only form cannot be used to pair an MFA-protected account.
  const factors = await auth.listAuthMfa({auth_identity_id:response.authIdentity.id, status:'enabled'}, {select:['id'], take:1})
  if (factors.length) throw unauthorized()
  const staff = await staffById(id)
  if (staff.email.toLowerCase() !== email) throw unauthorized()
  return staff
}

function sign(value:string) {
  const key = process.env.COOKIE_SECRET
  if (!key || key.length < 32) throw wooError('woocommerce_not_ready', 'Mobile authorization is unavailable.', 503)
  return createHmac('sha256', key).update('woo-mobile-v1\0').update(value).digest('hex')
}

function equalHex(left:unknown, right:string) {
  return typeof left === 'string' && /^[a-f0-9]{64}$/.test(left) && timingSafeEqual(Buffer.from(left,'hex'), Buffer.from(right,'hex'))
}

export function setPairingSession(res:MedusaResponse, staff:WooMobileStaff) {
  const data = Buffer.from(JSON.stringify({id:staff.id,until:Date.now()+pairingSeconds*1000,random:randomUUID()})).toString('base64url')
  const value = data + '.' + sign('session:' + data)
  res.setHeader('Set-Cookie', cookieName+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+pairingSeconds)
}

export async function wooPairingSession(req:MobileRequest, requireNonce:boolean) {
  requireWooMobileEnabled()
  if (!passwordEnabled()) throw unauthorized()
  const raw = String(req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)
  if (!raw || raw.length > 1200) throw unauthorized()
  const [data, signature, extra] = raw.split('.')
  if (extra !== undefined || !equalHex(signature, sign('session:'+data))) throw unauthorized()
  let payload:any
  try { payload = JSON.parse(Buffer.from(data,'base64url').toString()) } catch { throw unauthorized() }
  if (!payload || typeof payload.id !== 'string' || !Number.isFinite(payload.until) || payload.until < Date.now()) throw unauthorized()
  const nonce = sign('nonce:'+raw)
  if (requireNonce) {
    checkOrigin(req)
    if (!equalHex(req.headers['x-wp-nonce'] ?? req.body?._wpnonce, nonce)) throw unauthorized()
  }
  return {staff:await staffById(payload.id), nonce}
}

export async function issueWooMobilePassword(staff:WooMobileStaff, name:unknown, appId?:unknown) {
  if (typeof name !== 'string' || !name.trim() || name.length>200 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw wooError('rest_invalid_param', 'A valid application name is required.')
  }
  if (appId !== undefined && (typeof appId !== 'string' || !uuidPattern.test(appId))) throw wooError('rest_invalid_param', 'Invalid application identifier.')
  const uuid = randomUUID()
  const password = uuid.replace(/-/g,'') + randomBytes(24).toString('hex')
  const created = new Date().toISOString()
  const metadata = {uuid, name:name.trim(), created, app_id:appId || '', owner:staff.id, digest:hash(password)}
  // A stable name key serializes duplicate pairing attempts from the same device.
  const key = passwordPrefix + staff.id + ':' + (appId || hash(metadata.name))
  const {rows} = await db().query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES($1,$2,$3,now(),now()) ON CONFLICT DO NOTHING RETURNING id`, ['woo_device_'+uuid,key,JSON.stringify(metadata)])
  if (!rows.length) throw wooError('application_password_duplicate_name','An application password with that name already exists.',409)
  return {uuid, name:metadata.name, app_id:metadata.app_id, password, created, last_used:null, last_ip:null}
}

async function passwordPrincipal(req:DeviceRequest) {
  const match = /^Basic ([a-zA-Z0-9+/]+=*)$/i.exec(String(req.headers.authorization || ''))
  if (!match || match[1].length>1400) throw unauthorized()
  const basic = Buffer.from(match[1], 'base64').toString()
  const index = basic.indexOf(':')
  const email = basic.slice(0,index).toLowerCase()
  const password = basic.slice(index+1).replace(/ /g,'')
  if (index<1 || !/^[a-f0-9]{80}$/.test(password)) throw unauthorized()
  const uuid = password.slice(0,32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
  const {rows} = await db().query('SELECT payload FROM d4u_content_record WHERE id=$1 AND deleted_at IS NULL', ['woo_device_'+uuid])
  const record = rows[0]?.payload
  if (!equalHex(record?.digest, hash(password)) || record.uuid !== uuid || typeof record.owner !== 'string' || !record.owner) throw unauthorized()
  const staff = await staffById(record.owner)
  if (email !== staff.email.toLowerCase()) throw unauthorized()
  return {staff,uuid,appId:record.app_id as string}
}

// Re-evaluate backend grants for every device request, including already paired devices.
export async function requireWooMobileStaff(req:DeviceRequest, permission:WooMobilePermission):Promise<WooMobileStaff> {
  requireWooMobileEnabled()
  const {staff} = await passwordPrincipal(req)
  if (permission === 'create' && !staff.canCreateInvoices) throw wooError('rest_forbidden','Order entry is unavailable for this staff account.',403)
  return staff
}

export function devicePage(value: unknown) {
  if (value === undefined) return 1
  if (typeof value !== 'string' || !/^[1-9]\d{0,6}$/.test(value)) throw wooError('rest_invalid_param','Invalid device page.')
  return Number(value)
}

export async function listWooMobileDevices(req:MobileRequest) {
  const {staff} = await wooPairingSession(req,true)
  return devicesForStaff(staff,devicePage(req.query.page))
}

export async function devicesForStaff(staff:WooMobileStaff, page:number) {
  const {rows} = await db().query<{uuid:string;name:string;app_id:string;created:string}>(`SELECT payload->>'uuid' AS uuid,payload->>'name' AS name,payload->>'app_id' AS app_id,
    payload->>'created' AS created FROM d4u_content_record WHERE starts_with(key,$1) AND payload->>'owner'=$2
    AND deleted_at IS NULL ORDER BY created_at DESC,id LIMIT 100 OFFSET $3`,[passwordPrefix+staff.id+':',staff.id,(page-1)*100])
  return rows
}

export async function revokeWooMobileDevice(req:MobileRequest, uuid:string) {
  requireWooMobileEnabled()
  if (!uuidPattern.test(uuid)) throw wooError('rest_invalid_param','Invalid application password identifier.')
  const principal = req.headers.authorization ? await passwordPrincipal(req) : await wooPairingSession(req,true)
  // Woo's browser fallback saves the app_id it sent as its local credential UUID.
  // Accept this alias within the owner's devices. Basic-authenticated devices can only revoke themselves.
  let deviceId:string
  if ('uuid' in principal) {
    if (uuid!==principal.uuid && uuid!==principal.appId) throw unauthorized()
    deviceId='woo_device_'+principal.uuid
  } else {
    const {rows}=await db().query(`SELECT id FROM d4u_content_record WHERE deleted_at IS NULL AND payload->>'owner'=$1
      AND (id=$2 OR key=$3) ORDER BY (id=$2) DESC LIMIT 1`,[principal.staff.id,'woo_device_'+uuid,passwordPrefix+principal.staff.id+':'+uuid])
    deviceId=rows[0]?.id || ''
  }
  const result = await db().query(`UPDATE d4u_content_record SET deleted_at=now(),updated_at=now()
    WHERE id=$1 AND payload->>'owner'=$2 AND deleted_at IS NULL RETURNING id`,[deviceId,principal.staff.id])
  if (!result.rows.length) throw wooError('rest_application_password_not_found','Application password not found.',404)
}

export function wooMobileUser(staff:WooMobileStaff) {
  const nickname = [staff.first_name,staff.last_name].filter(Boolean).join(' ') || staff.email
  return {id:parseInt(hash(staff.id).slice(0,12),16) || 1,email:staff.email,username:staff.email,
    name:nickname,first_name:staff.first_name || '',last_name:staff.last_name || '',nickname,roles:['shop_manager']}
}
