import { safeCatalogWrite } from './admin-product-status'
import { iamConfig, iamEnabled } from '../modules/staff-iam/config'
import { effective, hasAdminAccess, readDirectory } from '../modules/staff-iam/access'
import { MedusaError } from '@medusajs/framework/utils'
import { database } from '../modules/payment-shared/security'
import { feishuIdentity, feishuPermissions, FeishuUser } from './feishu-access'
import { ORDER_FILTERS, type OrderKind } from '../shared/contracts/order-center'
import type { StorefrontPreviewPermissions } from '../shared/contracts/customer-tools'

export const STAFF_PAGES = [
  {id:'category-preview',label:'分类页预览',paths:[],api:[]},
  {id:'category-edit',label:'分类页编辑',paths:[],api:[]},
  {id:'category-publish',label:'分类页发布',paths:[],api:[]},
  {id:'stories-read',label:'Stories 查看',paths:[],api:[]},
  {id:'stories-edit',label:'Stories 草稿编辑',paths:[],api:[]},
  {id:'stories-publish',label:'Stories 发布',paths:[],api:[]},
  {id:'landing-edit',label:'落地页草稿编辑',paths:[],api:[]},
  {id:'landing-preview',label:'落地页草稿预览',paths:[],api:[]},
  {id:'pay-cli-read',label:'收款账单 CLI 查看',paths:[],api:[]},
  {id:'pay-cli-create',label:'收款账单 CLI 开单与分发',paths:[],api:[]},
  {id:'pay-cli-manage',label:'收款账单 CLI 管理',paths:[],api:[]},
  {id:'store-settings-edit',label:'编辑店铺与网站设置',paths:['/settings/store'],api:['store-management/website','store-management/payments','store-management/payment-connections']},
  {id:'email-manage',label:'管理邮件模板与发信设置',paths:['/settings/store'],api:['email-management']},
  {id:'tracking-manage',label:'配置追踪渠道、派发与重放归因事件',paths:['/analytics/tracking'],api:['tracking']},
  {id:'tracking',label:'流量与归因',paths:['/analytics/tracking'],api:['tracking']},
  {id:'email-log',label:'邮件日志',paths:['/settings/store'],api:['email-management']},
  {id:'reviews',label:'店铺评价管理',paths:['/reviews'],api:['store-management/reviews']},
  {id:'product-reviews',label:'商品评价与问答',paths:['/reviews'],api:['store-management/product-reviews']},
  {id:'store-settings',label:'店铺设置查看',paths:['/settings/store','/settings/contact-channels'],api:['store-management/payments','store-management/payment-connections','store-management/website']},
  // No prefix grants. The two methods on this resource are matched exactly below.
  {id:'contact-channels-edit',label:'编辑联系渠道',paths:['/settings/contact-channels'],api:[]},
  {id:'invoices',label:'交易与账单查看',paths:['/payment-bills','/orders/legacy'],api:['invoices']},
  {id:'short-links',label:'短链管理',paths:['/short-links'],api:[]},
  {id:'custom-orders',label:'定制履约与推进',paths:['/unified-orders','/order-progress','/short-links','/payment-bills','/orders/custom','/orders/payment-cards'],api:['custom-orders','payment-cards']},
  {id:'orders',label:'产品订单与推进',paths:['/unified-orders','/order-progress','/short-links','/payment-bills','/orders','/orders/legacy'],api:['orders','draft-orders','order-management','legacy-orders']},
  {id:'products',label:'商品与分类管理',paths:['/products'],api:['products','product-variants','collections','product-categories','product-options','product-tags','product-types','store-management/product-attributes','r2-video-upload']},
  {id:'products-publish',label:'商品上架/下架',paths:['/products'],api:[]},
  {id:'customers',label:'客户档案',paths:['/customer-profiles','/customers'],api:['customers','customer-groups']},
  {id:'promotions',label:'促销与价目表',paths:['/marketing/promotions'],api:[]},
  {id:'inventory',label:'库存调整',paths:['/products'],api:['inventory-items','reservations','stock-locations']},
]
export const CUSTOM_ORDER_ROLES = ['staff', 'supervisor', 'finance', 'admin'] as const
export type StaffGrant={enabled:boolean;super_admin:boolean;pages:string[];create_invoices:boolean;manage_payment_limit:boolean;can_supervise?:boolean;custom_order_role?:typeof CUSTOM_ORDER_ROLES[number]}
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
export async function currentStaffGrant(id:string):Promise<StaffGrant|null>{
  const db=database(process.env.DATABASE_URL!)
  if (iamEnabled()) {
    const config=iamConfig()
    const {rows:[binding]}=await db.query(`SELECT b.upstream_subject FROM d4u_staff_iam_binding b
      JOIN "user" u ON u.id=b.user_id AND u.deleted_at IS NULL
      WHERE b.user_id=$1 AND b.issuer=$2 AND b.upstream_provider='feishu' AND b.upstream_app_id=$3
      AND b.subject IS NOT NULL AND lower(trim(u.email)) NOT IN ('support@365d4u.com','reply@365d4u.com')`,
      [id,config.issuer,config.appId])
    if(!binding) return null
    const directory=await readDirectory(db,config,binding.upstream_subject)
    const p=directory.people.get(binding.upstream_subject)
    if (!p || p.userId!==id) return null
    const access=effective(directory,p)
    const { isSuperAdmin,permissions }=access
    const has=(code:string)=>permissions.some(c=>c===code)
    return { enabled:hasAdminAccess(access),super_admin:isSuperAdmin,pages:STAFF_PAGES.filter(p=>has(p.id)).map(p=>p.id),
      create_invoices:has('create_invoices'),manage_payment_limit:has('manage_payment_limit'),
      can_supervise:has('custom_order.supervisor'),custom_order_role:has('custom_order.admin')?'admin':
        has('custom_order.finance')?'finance':has('custom_order.supervisor')?'supervisor':'staff' }
  }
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

export function authorizedOrderKinds(grant: StaffGrant | null): OrderKind[] {
  if (!grant?.enabled) return []
  const pages = { standard: 'orders', custom: 'custom-orders', invoice: 'invoices' }
  return ORDER_FILTERS.order_kind.filter(kind => grant.super_admin || grant.pages.includes(pages[kind]))
}

function hasCustomerAccess(grant: StaffGrant | null) {
  return grant?.enabled === true && (grant.super_admin === true || grant.pages.includes('customers'))
}

export function previewPermissions(grant: StaffGrant | null, issued?: StorefrontPreviewPermissions): StorefrontPreviewPermissions {
  const kinds = hasCustomerAccess(grant) ? authorizedOrderKinds(grant) : []
  const authorized_order_kinds = issued ? kinds.filter(kind => issued.authorized_order_kinds.includes(kind)) : kinds
  return {
    authorized_order_kinds,
    allowed_studio_orders: authorized_order_kinds.includes('custom') && (!issued || issued.allowed_studio_orders === true),
    // Keep the existing customer + order preview gate. Never upgrade older codes or sessions.
    allowed_chat_history: authorized_order_kinds.length > 0 && (!issued || issued.allowed_chat_history === true),
  }
}

export function canPublishProducts(grant?: StaffGrant | null) {
  return grant?.enabled === true && (grant.super_admin === true || grant.pages.includes('products-publish'))
}

const pdsLogsPath = /^\/admin\/order-media\/pds-logs\/?$/i

export function allowsStaffRequest(grant:StaffGrant|null,method:string,path:string){
  if(!grant?.enabled)return false
  const resource=path.split('?')[0]
  if (pdsLogsPath.test(resource))
    return method==='GET' && (grant.super_admin || grant.pages.some(p=>p==='store-settings' || p==='store-settings-edit'))
  if (/^\/admin\/tracking\/inquiry-summary\/?$/.test(resource))
    return method==='GET' && (grant.super_admin || grant.pages.some(p=>p==='tracking' || p==='tracking-manage'))
  const unified = grant.super_admin || grant.pages.includes('orders') || grant.pages.includes('custom-orders')
  if (/^\/admin\/order-progress(?:-links)?(?:\/|$)/.test(resource)) {
    return unified && (
      (method==='GET' && /^\/admin\/order-progress-links(?:\/(?:customers\/search|orders))?\/?$/.test(resource)) ||
      (method==='POST' && /^\/admin\/order-progress(?:-links(?:\/[\w-]{1,128}\/revoke)?)?\/?$/.test(resource))
    )
  }
  if (/^\/admin\/order-progress-queue(?:\/|$)/.test(resource)) {
    return unified &&
      ((method==='GET' && /^\/admin\/order-progress-queue\/?$/.test(resource)) ||
       (method==='POST' && /^\/admin\/order-progress-queue\/[A-Za-z0-9_-]{1,128}\/dismiss\/?$/.test(resource)))
  }
  if (/^\/admin\/short-links(?:\/|$)/.test(resource)) {
    const manage=grant.super_admin || grant.pages.includes('short-links')
    if (/^\/admin\/short-links\/?$/.test(resource))
      return (method==='GET' && (manage || unified)) || (method==='POST' && manage)
    return manage && method==='POST' && /^\/admin\/short-links\/(?:g|p|pay)\/[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}\/revoke\/?$/.test(resource)
  }
  if (/^\/admin\/unified-orders(?:\/|$)/.test(resource)) {
    if (!unified) return false
    const path = resource.slice('/admin/unified-orders'.length).replace(/\/$/,'')
    if (/^\/progress-notices\/batch(?:\/preview)?$/.test(path)) return method==='POST'
    if (/^\/progress-notices\/batches\/[a-f0-9-]{36}$/.test(path)) return method==='GET'
    if (/^\/(progress-notices\/batches\/[a-f0-9-]{36}\/notice-link|progress-notice-emails\/[a-f0-9-]{36}\/retry)$/.test(path)) return method==='POST'
    if (/^\/[\w-]{1,128}\/progress-notices$/.test(path)) return method==='GET' || method==='POST'
    if (/^\/[\w-]{1,128}\/progress-notices\/[\w-]{1,128}\/(retry|notice-link)$/.test(path)) return method==='POST'
    if (/^\/[^/]+\/manual-refunds$/.test(path)) return method==='POST' && financeGrant(grant)
    if (/^\/[A-Za-z0-9_-]{1,128}\/stage-media(?:\/(?:versions|presign))?$/.test(path)) return method==='POST'
    if (/^\/[A-Za-z0-9_-]{1,128}\/stage-media\/versions\/visibility$/.test(path)) return method==='PATCH'
    if (/^\/[A-Za-z0-9_-]{1,128}\/stage-media\/[A-Za-z0-9_-]{1,128}$/.test(path)) return method==='PATCH' || method==='DELETE'
    if (path==="/payment-links/claim") return method==="POST" && financeGrant(grant) && (grant.super_admin || grant.pages.includes("invoices"))
    return (method==='GET' && /^(?:\/[^/]+)?$/.test(path)) ||
      (method==='POST' && path==='') ||
      (method==='PATCH' && /^\/[^/]+\/(?:pricing|milestones)$/.test(path))
  }
  if (/^\/admin\/products\/prod_[\w-]{1,80}\/status$/.test(resource))
    return method === 'POST' && canPublishProducts(grant)
  if (/^\/admin\/customer-profiles(?:\/|$)/.test(resource)) {
    if (!hasCustomerAccess(grant)) return false
    const suffix = resource.slice('/admin/customer-profiles'.length).replace(/\/$/,'')
    return (method==='GET' && /^(?:\/[^/]+)?$/.test(suffix)) ||
      (method==='PATCH' && /^\/[^/]+$/.test(suffix)) ||
      (method==='POST' && /^(?:\/merge(?:\/preview)?|\/[^/]+\/identities(?:\/CID_[0-9A-F]{32}\/revoke)?)?$/.test(suffix))
  }
  if (resource.startsWith('/admin/customer-tools/')) {
    if (!hasCustomerAccess(grant)) return false
    return (method === 'GET' && resource === '/admin/customer-tools/search') ||
      (method === 'POST' && resource === '/admin/customer-tools/preview-codes' && authorizedOrderKinds(grant).length > 0)
  }
  if (resource.startsWith('/admin/category-preview/'))
    return method==='POST' && resource==='/admin/category-preview/handoff' &&
      (grant.super_admin || grant.pages.some(p=>['category-preview','category-edit','category-publish'].includes(p)))
  if (resource.startsWith('/admin/landing-preview/'))
    return method==='POST' && resource==='/admin/landing-preview/handoff' &&
      (grant.super_admin || grant.pages.some(p=>p==='landing-preview' || p==='landing-edit'))
  if(grant.super_admin)return true
  if (resource==='/admin/store-management/contact-channels') {
    const edit=grant.pages.includes('contact-channels-edit')
    return (method==='GET' && (edit || grant.pages.includes('store-settings') || grant.pages.includes('store-settings-edit'))) || (method==='POST' && edit)
  }
  const clean=resource.replace(/\/+$/,'')
  const has = (page:string) => grant.pages.includes(page)
  if (clean==='/admin/store-management/daily-sync') return (method==='GET' || method==='POST') && has('store-settings-edit')
  if (method==='POST' && clean==='/admin/store-management/website') return has('store-settings-edit')
  if (method==='GET' && financeGrant(grant) && /^\/admin\/store-management\/(?:payments|payment-connections)$/.test(clean)) return true
  if (clean.startsWith('/admin/comms/'))
    return method==='GET' ? has('email-log') || has('email-manage') :
      ['POST','PUT','DELETE'].includes(method) && has('email-manage')
  if (method==='POST' && clean==='/admin/email-management') return has('email-manage')
  if (/^\/admin\/tracking\/(?:schema|rules|audit)(?:\/|$)/.test(clean)) {
    const read = has('tracking') || has('tracking-manage')
    if (method==='GET') return read && /^\/admin\/tracking\/(?:schema|rules|audit)$/.test(clean)
    if (method==='POST' && /^\/admin\/tracking\/rules\/(?:validate|preview)$/.test(clean)) return read
    return has('tracking-manage') && ((method==='PUT' && clean==='/admin/tracking/rules') ||
      (method==='POST' && /^\/admin\/tracking\/rules\/(?:publish|rollback)$/.test(clean)))
  }
  if (method==='PUT' && /^\/admin\/tracking\/channels\/[a-z0-9_]+(?:\/secret)?$/.test(clean)) return has('tracking-manage')
  if (method==='POST' && /^\/admin\/tracking\/(?:dispatch|feeds\/refresh|events\/[\w.:-]{1,200}\/replay|channels\/[a-z0-9_]+\/test-event)$/.test(clean)) return has('tracking-manage')
  if (method==='POST' && clean==='/admin/order-center/events/replay') return grant.custom_order_role==='admin'
  if (method==='GET' && clean==='/admin/sms-consent-submissions') return has('customers')
  if (method==='POST' && /^\/admin\/customers\/cus_[\w-]+$/.test(clean)) return has('customers')
  if (method==='POST' && /^\/admin\/orders\/order_[\w-]+\/(?:cancel|fulfillments(?:\/[\w-]+\/(?:shipments|mark-as-delivered))?)$/.test(clean)) return has('orders')
  if (method==='GET' && clean==='/admin/stock-locations' && (has('orders') || has('products'))) return true
  if (clean === '/admin/products/option-governance' || clean.startsWith('/admin/products/option-governance/')) {
    if (!has('products')) return false
    if (method === 'GET') {
      return clean === '/admin/products/option-governance' || clean === '/admin/products/option-governance/products'
    }
    if (method === 'PUT') return clean === '/admin/products/option-governance/library'
    if (method === 'POST') return /^\/admin\/products\/option-governance\/merge\/(?:preview|apply)$/.test(clean)
    return false
  }
  if (has('products')) {
    if (method==='GET' && /^\/admin\/sales-channels\/[\w-]+$/.test(clean)) return true
    if (method==='POST' && /^\/admin\/(?:uploads|product-tags|product-categories(?:\/pcat_[\w-]+)?|product-options\/opt_[\w-]+)$/.test(clean)) return true
    if (method==='POST' && /^\/admin\/products(?:\/prod_[\w-]+(?:\/options\/(?:batch|opt_[\w-]+\/sync)|\/variants(?:\/variant_[\w-]+(?:\/inventory-items(?:\/[\w-]+)?)?)?)?)?$/.test(clean)) return true
    if (method==='DELETE' && /^\/admin\/(?:product-tags\/[\w-]+|products\/prod_[\w-]+\/variants\/variant_[\w-]+)$/.test(clean)) return true
  }
  if (/^\/admin\/custom-orders\/product-specs(?:\/[^/]+)?$/.test(clean)) {
    const products = grant.pages.includes('products')
    const custom = grant.pages.includes('custom-orders')
    if (method==='GET') return products || custom
    return method==='PUT' && clean.startsWith('/admin/custom-orders/product-specs/') &&
      (products || (custom && grant.custom_order_role==='admin'))
  }
  if (clean==='/admin/payment-bills' || clean.startsWith('/admin/payment-bills/')) {
    if (method==='GET' && /^\/admin\/payment-bills\/medusa_invoice\/[^/]+$/.test(clean)) return grant.pages.includes('invoices')
    if (method==='GET' && /^\/admin\/payment-bills\/(?:woo_legacy|woo_receipt|standard_checkout)\/[^/]+$/.test(clean)) return grant.pages.includes('orders')
    if (method==='GET' && /^\/admin\/payment-bills\/(?:self_serve_deposit(?:\/|:|%3A))?co_[\w-]+$/i.test(clean))
      return grant.pages.some(page=>page==='invoices'||page==='custom-orders')
    return ((method==='GET' && clean==='/admin/payment-bills') || (method==='POST' && clean==='/admin/payment-bills/pdf'))
      && grant.pages.some(page=>page==='invoices'||page==='orders'||page==='custom-orders')
  }
  if (method==='GET' && /^\/admin\/order-center(?:\/orders\/[^/]+|\/[^/]+)?$/.test(clean))
    return grant.pages.some(page=>['orders','custom-orders','invoices'].includes(page))
  if (method==='POST' && /^\/admin\/order-center\/orders\/[^/]+\/actions$/.test(clean))
    return unified
  if (/^\/admin\/shipping-fee-bills(?:\/|$)/.test(clean)) {
    if (method==='POST' && /^\/admin\/shipping-fee-bills\/[^/]+\/refund$/.test(clean)) return financeGrant(grant)
    const orders=grant.pages.some(p=>p==='orders'||p==='custom-orders')
    if (method==='GET') return (orders || financeGrant(grant)) && /^\/admin\/shipping-fee-bills(?:\/[^/]+)?$/.test(clean)
    return orders && method==='POST' && /^\/admin\/shipping-fee-bills(?:\/[^/]+\/cancel)?$/.test(clean)
  }
  if (method==='GET' && clean==='/admin/payment-reconciliation/anomalies') return financeGrant(grant)
  if (method==='POST' && /^\/admin\/store-management\/(?:payment-connections|payment-policy|payments)$/.test(clean))
    return financeGrant(grant)
  const reviewSection = /^\/admin\/store-management\/(reviews|product-reviews)$/.exec(clean)?.[1]
  if (method==='POST' && reviewSection) return grant.pages.includes(reviewSection)
  if (method==='POST' && grant.pages.includes('inventory') &&
      /^\/admin\/inventory-items\/[\w-]{1,128}\/location-levels(?:\/[\w-]{1,128})?$/.test(clean) && !/\/batch$/i.test(clean)) return true
  if (grant.pages.includes('promotions')) {
    if (method==='DELETE' && /^\/admin\/(?:promotions|price-lists)\/(?!batch$)[\w-]+$/.test(clean)) return true
    // The price picker needs the product list, never native product writes.
    if (method==='GET' && clean==='/admin/products' && !grant.pages.includes('products')) {
      const query = new URLSearchParams(path.slice(resource.length))
      return query.getAll('fields').length===1 && query.get('fields')==='id,title,status,*variants,*variants.prices' &&
        Array.from(query.keys()).every(key=>['fields','q','limit','offset'].includes(key))
    }
    if (method==='GET' && /^\/admin\/price-lists\/[\w-]+\/prices$/.test(clean)) return true
    if ((method==='GET' || method==='POST') && /^\/admin\/(?:promotions|price-lists)(?:\/(?!batch$)[\w-]+)?$/.test(clean)) return true
    if (method==='POST' && /^\/admin\/price-lists\/[\w-]+\/prices\/batch$/.test(clean)) return true
  }
  // No broad /admin GET grant: unknown endpoints and new plugins fail closed.
  if(method==='GET'&&['/admin/users/me','/admin/staff-access/me'].includes(clean))return true
  if(method==='GET'&&grant.pages.length===1&&grant.pages[0]==='contact-channels-edit')return false
  if(method==='GET'&&['/admin/feature-flags','/admin/stores','/admin/regions','/admin/currencies','/admin/countries','/admin/sales-channels'].includes(clean))return true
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
// Native schemas also accept metadata, incoming quantities and destructive batch operations.
// Only delegate fields used by the console. Native validation still runs afterwards.
export function allowsDelegatedWrite(path:string, body:any) {
  const clean=path.split('?')[0].replace(/\/+$/,'')
  if (clean.startsWith('/admin/inventory-items/')) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false
    const create=clean.endsWith('/location-levels')
    return Number.isSafeInteger(body.stocked_quantity) && body.stocked_quantity>=0 && body.stocked_quantity<=999_999_999 &&
      (!create || (typeof body.location_id==='string' && /^[\w-]{1,128}$/.test(body.location_id))) &&
      Object.keys(body).every(key=>key==='stocked_quantity' || (create && key==='location_id'))
  }
  if (clean.startsWith('/admin/customers/'))
    return !!body && Object.keys(body).every(key=>['first_name','last_name','phone'].includes(key))
  if (clean==='/admin/products') return !!body && body.status==='draft'
  if (/^\/admin\/products\/prod_[\w-]+$/.test(clean))
    return !!body && typeof body==='object' && !Array.isArray(body) && !('status' in body || 'variants' in body || 'options' in body || 'id' in body)
  return true
}

export async function requireStaffAccess(req:any,_res:any,next:any){
  if(!staffAccessEnabled() && !pdsLogsPath.test(req.originalUrl?.split('?')[0]))return next()
  const ctx=req.auth_context
  if(ctx?.actor_type!=='user'||!ctx.actor_id)throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Administrator sign-in is required')
  const grant=await currentStaffGrant(ctx.actor_id)
  if (/^\/admin\/tracking\/inquiry-summary\/?(?:\?|$)/.test(req.originalUrl) && !allowsStaffRequest(grant,req.method,req.originalUrl))
    return _res.status(403).json({code:'FORBIDDEN'})
  if(!allowsStaffRequest(grant,req.method,req.originalUrl) ||
    (!grant?.super_admin && req.method==='POST' && !allowsDelegatedWrite(req.originalUrl,req.body)))throw new MedusaError(MedusaError.Types.FORBIDDEN,'This account has not been assigned access to this page or action.')
  if (!grant?.super_admin && ['POST','DELETE'].includes(req.method) && /^\/admin\/(?:products|product-options)(?:\/|\?|$)/.test(req.originalUrl)) {
    if (!await safeCatalogWrite(req,canPublishProducts(grant))) throw new MedusaError(MedusaError.Types.FORBIDDEN,'Protected product or field')
  }
  req.staff_grant=grant
  next()
}
