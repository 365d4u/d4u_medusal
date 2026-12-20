import { randomUUID } from 'node:crypto'
import { MedusaError } from '@medusajs/framework/utils'
import { database } from '../modules/payment-shared/security'
import { feishuIdentity, feishuPermissions, FeishuUser } from './feishu-access'

export const STAFF_PAGES = [
  {id:'tracking',label:'Tracking reports',paths:['/tracking'],api:['tracking']},
  {id:'email-log',label:'Email log',paths:['/settings/email-log','/email-log'],api:['email-management']},
  {id:'reviews',label:'Store reviews',paths:['/reviews'],api:['store-management/reviews']},
  {id:'product-reviews',label:'Product comments',paths:['/product-reviews'],api:['store-management/product-reviews']},
  {id:'store-settings',label:'Store settings',paths:['/settings/store-settings','/store-settings'],api:['store-management/payments','store-management/payment-connections','store-management/website']},
  {id:'invoices',label:'Invoices',paths:['/order-center','/invoices'],api:['invoices']},
  {id:'custom-orders',label:'Custom orders',paths:['/custom-orders'],api:['custom-orders','payment-cards']},
  {id:'orders',label:'Orders',paths:['/order-center','/orders','/draft-orders','/order-management','/legacy-orders'],api:['orders','draft-orders','order-management','legacy-orders']},
  {id:'products',label:'Products',paths:['/products','/collections','/categories','/product-options'],api:['products','product-variants','collections','product-categories','product-options','product-tags','product-types','store-management/product-attributes','r2-video-upload']},
  {id:'customers',label:'Customers',paths:['/customers','/customer-groups'],api:['customers','customer-groups']},
  {id:'inventory',label:'Inventory',paths:['/inventory','/reservations'],api:['inventory-items','reservations','stock-locations']},
]
export const CUSTOM_ORDER_ROLES = ['staff', 'supervisor', 'finance', 'admin'] as const
export type StaffGrant={enabled:boolean;super_admin:boolean;pages:string[];create_invoices:boolean;manage_payment_limit:boolean;custom_order_role?:typeof CUSTOM_ORDER_ROLES[number]}
export function automaticFeishuAccess(){return process.env.STAFF_IAM_ENABLED!=='true' && process.env.FEISHU_DEFAULT_ROLE==='invoice'}
export function isFeishuAdministrator(user:FeishuUser,env:NodeJS.ProcessEnv=process.env){
  if(!user||!env.FEISHU_TENANT_KEY||user.tenant_key!==env.FEISHU_TENANT_KEY)return false
  const ids:unknown=JSON.parse(env.FEISHU_ADMIN_IDENTITIES||'[]')
  if(!Array.isArray(ids))throw new Error('Invalid Feishu administrator identity configuration')
  return [`open:${user.open_id}`,...(user.union_id?[`union:${user.union_id}`]:[]),...(user.user_id?[`user:${user.user_id}`]:[])].some(id=>ids.includes(id))
}
export function defaultFeishuGrant(user?:FeishuUser):StaffGrant{
  const admin=!!user&&isFeishuAdministrator(user)
  return {enabled:true,super_admin:admin,pages:['invoices'],create_invoices:true,manage_payment_limit:admin}
}
export async function readAccessRecord(key:string){
  const {rows}=await database(process.env.DATABASE_URL!).query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',[key])
  return rows[0]?.payload||null
}
export async function writeAccessRecord(key:string,payload:any){
  await database(process.env.DATABASE_URL!).query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`,['access_'+randomUUID(),key,JSON.stringify(payload)])
}
export async function currentStaffGrant(id:string):Promise<StaffGrant|null>{
  const db=database(process.env.DATABASE_URL!)
  const {rows}=await db.query(`SELECT u.id,r.payload FROM "user" u LEFT JOIN d4u_content_record r ON r.key=$2 AND r.deleted_at IS NULL WHERE u.id=$1 AND u.deleted_at IS NULL`,[id,'staff:'+id])
  if(!rows.length)return null
  const saved=rows[0].payload
  if(!automaticFeishuAccess()||saved?.enabled===false)return saved||null
  const bindings=await db.query(`SELECT s.payload->'user' AS feishu FROM d4u_content_record b JOIN d4u_content_record s ON s.key=replace(b.key,'feishu-binding:','feishu-seen:') AND s.deleted_at IS NULL WHERE b.key LIKE 'feishu-binding:%' AND b.payload->>'user_id'=$1 AND b.payload->>'enabled'='true' AND b.deleted_at IS NULL`,[id])
  // In automatic mode no saved/manual grant, email match or display name can
  // make an administrator. Only the operator-configured verified identity list can.
  const administrator=bindings.rows.find(row=>isFeishuAdministrator(row.feishu))
  return defaultFeishuGrant(administrator?.feishu)
}
export async function ensureFeishuStaff(user:FeishuUser){
  const permissions=feishuPermissions(user)
  if(!automaticFeishuAccess()||!permissions.invoice)return
  const identity=feishuIdentity(user),db=await database(process.env.DATABASE_URL!).connect()
  try{
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['feishu-staff:'+identity])
    const found=await db.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',['feishu-binding:'+identity])
    if(found.rows[0]?.payload){await db.query('COMMIT');return}
    const id='user_'+identity
    const prior=await db.query('SELECT id,deleted_at FROM "user" WHERE id=$1',[id])
    if(prior.rows[0]?.deleted_at)throw new Error('This staff account is disabled')
    await db.query(`INSERT INTO "user"(id,email,first_name,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(id) DO NOTHING`,[id,identity+'@staff.invalid',user.name||'Feishu staff'])
    for(const [key,payload] of [['staff:'+id,{...defaultFeishuGrant(user),automatic_feishu:true}],['feishu-binding:'+identity,{enabled:true,user_id:id,automatic_feishu:true}]] as [string,any][]){
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['access_'+randomUUID(),key,JSON.stringify(payload)])
    }
    await db.query('COMMIT')
  }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
export async function currentFeishuPermissions(user:FeishuUser){
  const permissions=feishuPermissions(user)
  const binding=process.env.FEISHU_ADMIN_ONLY==='true'?null:await readAccessRecord('feishu-binding:'+feishuIdentity(user))
  // DB assignments take precedence over legacy environment bindings, including revocations.
  const admin_id=binding?(binding.enabled?binding.user_id:null):permissions.admin_id
  if(!admin_id)return {...permissions,admin_id:null}
  const grant=await currentStaffGrant(admin_id)
  return {...permissions,admin_id:staffAccessEnabled()&&!grant?.enabled?null:admin_id}
}
export function staffAccessEnabled(env: NodeJS.ProcessEnv=process.env) {
  return env.STAFF_IAM_ENABLED==='true' || env.STAFF_ACCESS_ENABLED==='true' || env.NODE_ENV==='production' || env.BUSINESS_ENVIRONMENT==='production' ||
    !(['test','development'].includes(env.NODE_ENV ?? '') || env.BUSINESS_ENVIRONMENT==='test' || env.NODE_TEST_CONTEXT)
}

export function financeGrant(grant?: StaffGrant | null) {
  return grant?.enabled===true && (grant.super_admin===true ||
    grant.custom_order_role==='finance' || grant.custom_order_role==='admin')
}

export async function hasFinanceAccess(req: any) {
  const ctx = req.auth_context
  if (ctx?.actor_type!=='user' || !ctx.actor_id) return false
  return financeGrant(req.staff_grant ?? await currentStaffGrant(ctx.actor_id))
}

export function allowsStaffRequest(grant:StaffGrant|null,method:string,path:string){
  if(!grant?.enabled)return false
  if(grant.super_admin)return true
  const clean=path.split('?')[0].replace(/\/+$/,'')
  if (/^\/admin\/custom-orders\/product-specs(?:\/[^/]+)?$/.test(clean)) {
    const products = grant.pages.includes('products')
    const custom = grant.pages.includes('custom-orders')
    if (method==='GET') return products || custom
    return method==='PUT' && clean.startsWith('/admin/custom-orders/product-specs/') &&
      (products || (custom && grant.custom_order_role==='admin'))
  }
  if (clean==='/admin/payment-bills' || clean.startsWith('/admin/payment-bills/')) {
    if (method==='GET' && /^\/admin\/payment-bills\/medusa_invoice\/[^/]+$/.test(clean)) return grant.pages.includes('invoices')
    if (method==='GET' && /^\/admin\/payment-bills\/woo_legacy\/[^/]+$/.test(clean)) return grant.pages.includes('orders')
    return ((method==='GET' && clean==='/admin/payment-bills') || (method==='POST' && clean==='/admin/payment-bills/pdf'))
      && grant.pages.some(page=>page==='invoices'||page==='orders')
  }
  if (method==='GET' && /^\/admin\/order-center\/orders(?:\/[^/]+)?$/.test(clean))
    return grant.pages.some(page=>['orders','custom-orders','invoices'].includes(page))
  if (method==='POST' && /^\/admin\/order-center\/orders\/[^/]+\/actions$/.test(clean))
    return grant.pages.includes('custom-orders')
  if (/^\/admin\/shipping-fee-bills(?:\/|$)/.test(clean)) {
    if (method==='POST' && /^\/admin\/shipping-fee-bills\/[^/]+\/refund$/.test(clean)) return financeGrant(grant)
    const orders=grant.pages.some(p=>p==='orders'||p==='custom-orders')
    if (method==='GET') return (orders || financeGrant(grant)) && /^\/admin\/shipping-fee-bills(?:\/[^/]+)?$/.test(clean)
    return orders && method==='POST' && /^\/admin\/shipping-fee-bills(?:\/[^/]+\/cancel)?$/.test(clean)
  }
  if (method==='GET' && clean==='/admin/payment-reconciliation/anomalies') return financeGrant(grant)
  if (method==='POST' && /^\/admin\/store-management\/(?:payment-connections|payment-policy|payments)$/.test(clean))
    return financeGrant(grant)
  // No broad /admin GET grant: unknown endpoints and new plugins fail closed.
  if(method==='GET'&&['/admin/users/me','/admin/staff-access/me','/admin/feature-flags','/admin/stores','/admin/regions','/admin/currencies','/admin/countries','/admin/sales-channels'].includes(clean))return true
  if(method==='GET')return STAFF_PAGES.some(p=>grant.pages.includes(p.id)&&p.api.some(prefix=>clean==='/admin/'+prefix||clean.startsWith('/admin/'+prefix+'/')))
  if(grant.pages.includes('custom-orders')){
    if(method==='PATCH' && /^\/admin\/custom-orders\/[^/]+$/.test(clean))return true
    if(method==='POST' && (clean==='/admin/custom-orders'||clean==='/admin/custom-orders/drafts'||clean==='/admin/payment-cards'||
      /^\/admin\/custom-orders\/payment-intents\/[^/]+\/refund$/.test(clean)||
      /^\/admin\/custom-orders\/refunds\/[^/]+\/close$/.test(clean)||
      /^\/admin\/custom-orders\/outbox\/[^/]+\/(retry|replay)$/.test(clean)||
      /^\/admin\/payment-cards\/[^/]+\/(cancel|payments)$/.test(clean)||
      /^\/admin\/custom-orders\/[^/]+\/artifacts\/[^/]+\/review$/.test(clean)||
      /^\/admin\/custom-orders\/[^/]+\/(ship|complete|quote-revisions|artifacts|payments|refunds|advance-stage|cancel)$/.test(clean)))return true
  }
  if(method==='POST'&&clean==='/admin/invoices')return grant.pages.includes('invoices')&&grant.create_invoices===true
  if(method==='POST'&&/^\/admin\/invoices\/\d+(?:\/(?:resend|void))?$/.test(clean))return grant.pages.includes('invoices')&&grant.create_invoices===true
  if(method==='POST'&&/^\/admin\/invoices\/\d+\/payment-policy$/.test(clean))return grant.pages.includes('invoices')&&grant.manage_payment_limit===true
  if(method==='POST'&&(clean==='/admin/store-management/product-attributes'||clean==='/admin/r2-video-upload'))return grant.pages.includes('products')
  if(method==='POST'&&/^\/admin\/r2-media-upload\/(prepare|complete)$/.test(clean))return grant.pages.includes('products')
  return false
}
export async function requireStaffAccess(req:any,_res:any,next:any){
  if(!staffAccessEnabled())return next()
  const ctx=req.auth_context
  if(ctx?.actor_type!=='user'||!ctx.actor_id)throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Administrator sign-in is required')
  const grant=await currentStaffGrant(ctx.actor_id)
  if(!allowsStaffRequest(grant,req.method,req.originalUrl))throw new MedusaError(MedusaError.Types.FORBIDDEN,'This account has not been assigned access to this page or action.')
  req.staff_grant=grant
  next()
}
