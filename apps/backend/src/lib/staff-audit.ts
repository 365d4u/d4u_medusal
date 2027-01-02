import { transitionAuditCode } from './flow-transition-guards'
import { randomUUID } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { isCatalogCliVersion, pinActionKinds, SITE_PUBLISH_AUDIT_COMMANDS, type StaffAuditLog } from '../shared/contracts'
import { auditQueue } from '../modules/staff-iam/audit-queue'
import { staffIam, isTrustedConsoleBff } from '../modules/staff-iam/http'
import { iamConfig } from '../modules/staff-iam/config'
import { cliActor, acceptsCliVersion } from './catalog-cli/auth'
import { crmPrincipal } from './crm-integration-auth'
import { hubActor, hubPath } from './marketing-hub/auth'
import { pinScope } from '../shared/contracts/high-custom-pins'
import { auditActor, auditName } from '../modules/staff-iam/audit-actor'

function hubTarget(req:MedusaRequest,path:string) {
  const match = /^\/admin\/marketing-hub\/high-custom-pins\/([^/]+)\/(draft|publish|prepend|rollback|reset|validate)\/?$/i.exec(path)
  const scope = match && pinScope(match[1])
  const route = '/admin/marketing-hub/'+(match ? 'high-custom-pins/:scope/'+match[2].toLowerCase() : '*')
  return {route_template:route,action:req.method+' '+route,resource_type:match ? 'high_custom_pins' : null,resource_id:scope}
}

function hubFailure(req:MedusaRequest,route:string,scope:string|null) {
  const actor = hubActor(req)
  const action = route.split('/').at(-1)
  const kind = action==='draft' && req.method==='DELETE' ? 'revoke'
    : action==='prepend' ? ((req.body as {publish?:unknown})?.publish===true ? 'prepend_publish' : 'prepend_draft')
    : action
  return {scope:scope ?? undefined,action_kind:pinActionKinds.find(k=>k===kind),
    actor_mode:actor?.actor_mode,ai_task_id:actor?.ai_task_id,request_id:actor?.request_id}
}

const seen = new WeakSet<object>()
type ProductStatusChange = { product_id:string, before_status:string, after_status:string }
const nativeProductChanges = new WeakMap<object,ProductStatusChange>()
const committed = new WeakSet<object>()

export function noteNativeProductStatus(req: MedusaRequest, change: ProductStatusChange) {
  nativeProductChanges.set(req,change)
}

// The dedicated endpoint commits this row alongside the product, bypassing the best-effort queue.
export function productStatusAudit(req: MedusaRequest, change: ProductStatusChange, start: number): StaffAuditLog {
  const route = '/admin/products/:id/status'
  return {
    id:randomUUID(), request_id:randomUUID(), occurred_at:new Date().toISOString(),
    ...identity(req,false), http_method:'POST', route_template:route, action:'POST '+route,
    resource_type:'products', resource_id:change.product_id, status_code:200, outcome:'success',
    cli_version:null, cli_command:null, ip_hash:null, user_agent:null,
    duration_ms:Math.round(performance.now()-start),
    safe_summary_json:{ body_keys:['status'], query_keys:keys(req.query), ...change },
  }
}

export function markAuditCommitted(req: MedusaRequest) {
  committed.add(req)
}
const cliPath = /^\/(admin\/catalog-cli|auth\/staff\/iam\/cli)(?:\/|$)/i
const siteCliPath = /^\/admin\/catalog-cli\/site(?:\/|$)/i
const siteCommands = new Set<string>(SITE_PUBLISH_AUDIT_COMMANDS)
export const resolvedSiteCommand = new WeakMap<object, (typeof SITE_PUBLISH_AUDIT_COMMANDS)[number]>()
const siteRoutes = /^\/admin\/catalog-cli\/site\/(snapshot|status|previews(?:\/upload-url)?|publish|releases|rollback)\/?$/i
const payCliPath = /^\/admin\/catalog-cli\/pay(?:\/|$)/i
const command = /^(?:pay (?:create|list|get|link|resend|void|update-contact)|feeds (?:status|audit|sample|refresh)|tracking (?:schema|audit|rules (?:list|set|validate|preview|publish|rollback)|channels list|channel set|secret set|verify-meta (?:list|set|rm)|test-event|events list|summary|replay|attribution show)|login|logout|whoami|banner (?:list|upload|add|update|schedule|enable|disable|reorder|remove)|pins (?:list|get|validate|set|prepend|remove|clear|diff|publish|revoke|history|rollback)|stories (?:list|get|media upload|validate|draft|prepend|diff|publish|history|rollback|revoke)|storefront config|category (?:schema|update|media upload|page (?:init|get|validate|draft|diff|revoke|publish|history|rollback|reset|revalidate))|landing (?:schema|validate|preview|get|status|refresh|revoke)|(?:catalog|product|category|reviews?|daily|customer-say) (?:get|list)|(?:catalog|reviews|daily) (?:validate|push|status)|catalog taxonomy|(?:catalog|daily) publish|daily unpublish|reviews (?:approve|hide|trash|policy))$/
const fields = ['rules','upsert','remove','expected_revision','target_version','restore_draft','confirm_production','hours','config','entity_patch','expected_live_version','confirm_publish','dry_run','version','slot','restore_entity','id','title','status','handle','sku','variants','items','products','images','media','price','quantity','metadata','description','options','from_values','to_value','sync_variant_titles','add_to_library','roleIds','directGrant','revision','permissions','enabled','action','draft_id','limit','offset','q','search','sort','export','preview','from','to','category','rating','ids','handles','fields','order','note','short','confirmed','contact_version']
const payOnlyFields = ['email']
const keys = (obj: unknown, pay = false) => (pay ? [...fields, ...payOnlyFields] : fields).filter(k => obj && Object.hasOwn(obj,k))
// Before Express resolves a route (including early denials), retain only known literals.
const literals = new Set(('admin pay link resend void contact tracking rules inquiry-summary feeds audit sample auth staff store api internal exchange catalog-cli banners high-custom-pins stories prepend categories page draft diff history rollback reset revalidate category-preview iam cli start poll logout login console exchange callback whoami taxonomy products product-categories option-governance option-suggestions library sync apply catalog media prepare complete reviews daily landing storefront schema config validate preview refresh revoke list status get upsert publish unpublish moderate orders custom-orders order-center actions invoices payment-cards order-progress order-progress-links order-progress-queue dismiss payment-bills drafts cancel refund capture customers customer-tools customer-profiles identities merge preview-codes store-management staff-access roles employees directory sync detail me users export download landing-preview storefront-preview handoff session').split(' '))
const internalId = /^(?:prod|order|cus|user|draft|role|review|daily|inv|pay|co|CO|pcol|variant|pcat|cpd|cpr|prv|ord|cart)_[a-zA-Z0-9_-]{1,80}$|^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function target(req: MedusaRequest, path: string) {
  if (siteCliPath.test(path)) {
    const detail = /^\/admin\/catalog-cli\/site\/(previews|approvals)\/[^/]+(\/decision)?\/?$/i.exec(path)
    const route = siteRoutes.exec(path)?.[1] ?? (detail ? detail[1]+'/:id'+(detail[2] ?? '') : '*')
    const template = '/admin/catalog-cli/site/'+route.toLowerCase()
    return {route_template:template,resource_type:'site',resource_id:null,action:req.method+' '+template}
  }
  if (/^\/admin\/short-links(?:\/|$)/i.test(path)) {
    const template=/^\/admin\/short-links\/?$/i.test(path) ? '/admin/short-links' : '/admin/short-links/:namespace/:code/revoke'
    return {route_template:template,resource_type:'short-links',resource_id:null,action:req.method+' '+template}
  }
  if (/^\/admin\/(?:catalog-cli\/)?tracking\/inquiry-summary\/?$/i.test(path))
    return {route_template:path,resource_type:'tracking',resource_id:null,action:req.method+' '+path}
  const parts = path.split('/').filter(Boolean).slice(0,12)
  const route = req.route?.path
  const template = typeof route === 'string' && route.startsWith('/') && route.length > 1
    ? route : '/' + parts.map(p => literals.has(p) ? p : ':id').join('/')
  const resource = parts[parts[1] === 'catalog-cli' || parts[1] === 'internal' || parts[1] === 'staff' ? 2 : 1]
  const body = req.body as {id?:unknown, draft_id?:unknown}
  const id = parts.find(p => internalId.test(p)) ?? body?.id ?? body?.draft_id
  return { route_template:template, resource_type:literals.has(resource) ? resource : null,
    resource_id:typeof id === 'string' && internalId.test(id) ? id : null,
    action:req.method+' '+template }
}

// Successful publishing and draft writes insert this row on the mutation connection before COMMIT.
export function contentAudit(req:MedusaRequest, start:number, details:(
  {placement:string} | {scope:string;previous_revision:number}
) & {
  version:number|null; previous_version:number|null; revision:number; count:number; summary:string
}):StaffAuditLog {
  const cmd = req.get('x-d4u-cli-command')
  const hub = hubActor(req)
  const path = req.originalUrl.split('?')[0]
  return {
    id:randomUUID(),request_id:randomUUID(),occurred_at:new Date().toISOString(),
    ...identity(req,!hub),...(hub ? hubTarget(req,path) : target(req,path)),
    ...('scope' in details && {resource_type:'high_custom_pins'}),resource_id:'scope' in details ? details.scope : details.placement,
    http_method:req.method,status_code:200,outcome:'success',cli_version:hub ? null : req.get('x-d4u-cli-version') ?? null,
    cli_command:!hub && cmd && command.test(cmd) ? cmd : null,ip_hash:null,user_agent:null,
    duration_ms:Math.round(performance.now()-start),
    safe_summary_json:{ body_keys:keys(req.body),query_keys:[],...details },
  }
}

export function staffAuditIdentity(req: MedusaRequest) {
  return identity(req,false)
}

export function payCliAuditRow(
  req: MedusaRequest,
  requestId: string,
  start: number,
  options: {
    status_code: number
    outcome: StaffAuditLog['outcome']
    resource_id?: string | null
    action?: string
    summary?: Omit<StaffAuditLog['safe_summary_json'], 'body_keys' | 'query_keys'>
  },
): StaffAuditLog {
  const rawPath = (req.originalUrl ?? '').split('?')[0]
  const resolved = target(req, rawPath)
  const version = req.get?.('x-d4u-cli-version')
  const valid = isCatalogCliVersion(version) && version.length <= 32 ? version : null
  const cmd = req.get?.('x-d4u-cli-command')
  const ua = valid && req.get?.('user-agent') === 'd4u-cli/' + valid ? 'd4u-cli/' + valid : null
  return {
    id: randomUUID(),
    request_id: requestId,
    occurred_at: new Date().toISOString(),
    ...identity(req, true),
    http_method: req.method,
    route_template: resolved.route_template,
    action: options.action ?? resolved.action,
    resource_type: 'pay',
    resource_id: options.resource_id ?? resolved.resource_id,
    status_code: options.status_code,
    outcome: options.outcome,
    cli_version: valid,
    cli_command: cmd && cmd.length <= 64 && command.test(cmd) ? cmd : null,
    ip_hash: null,
    user_agent: ua,
    duration_ms: Math.max(0, Math.round(performance.now() - start)),
    safe_summary_json: {
      body_keys: keys(req.body, true),
      query_keys: keys(req.query, true),
      ...(options.summary ?? {}),
    },
  }
}

function identity(req: MedusaRequest, cli: boolean) {
  if (hubPath.test(req.originalUrl?.split('?')[0] ?? '')) {
    const actor = hubActor(req)
    return {actor_type:actor ? 'staff' : 'anonymous',actor_id:actor?.actor_id ?? null,
      actor_open_id:actor?.open_id ?? null,actor_name:actor?.name ?? null,source_channel:'marketing_hub'} as const
  }
  const user = cliActor(req) ?? auditActor(req)
  const iam = cli ? undefined : staffIam(req)
  const crm = crmPrincipal(req)
  const context = cli ? undefined : (req as any).auth_context
  const native = ['user','invoice_staff'].includes(context?.actor_type) ? context.actor_id : null
  let web = false
  try { web = !!(iam || user) && isTrustedConsoleBff(req,iamConfig()) } catch { /* unconfirmed */ }
  const name = user?.name ?? iam?.profile.display_name
  return {
    actor_type:cli && user ? 'cli_staff' : crm ? 'crm_integration' : iam || user || native ? 'staff' : 'anonymous',
    actor_id:user?.user_id ?? crm?.id ?? iam?.context.actor_id ?? native ?? null,
    actor_open_id:user?.open_id ?? iam?.openId ?? null,
    actor_name:auditName(name),
    source_channel:cli ? 'cli' : crm ? 'crm' : web ? 'admin_web' : 'unknown',
  } satisfies Partial<StaffAuditLog>
}

export function staffAudit(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const rawPath = req.originalUrl.split('?')[0]
  const path = rawPath.toLowerCase().replace(/\/+$/,'')
  if (seen.has(req) || !/^\/(admin|store\/staff|auth\/staff|api\/internal\/storefront-preview|store\/internal\/(?:landing|category)-preview)(?:\/|$)/.test(path)) return next()
  // The exchange records staff and customer access. Timeline pages and video seeks
  // are strictly read-only, including the asynchronous database audit writer.
  if (req.method === 'GET' && /^\/api\/internal\/storefront-preview\/chat-history(?:\/media)?$/.test(rawPath)) return next()
  seen.add(req)
  const hub = hubPath.test(rawPath)
  const cli = cliPath.test(path)
  const lookup = path === '/admin/staff/audit-logs'
  if (lookup) res.setHeader('Cache-Control','private, no-store')
  const sensitive = /(?:inquiry-summary|preview|short-links|customer-tools|customer-profiles|export|download|staff-access|permissions|\/roles\b)/.test(path) ||
    ['export','preview','download'].some(k => Object.hasOwn(req.query ?? {},k))
  if (cli || ['POST','PATCH','PUT','DELETE'].includes(req.method) || (sensitive && !lookup)) {
    const start = performance.now()
    let done = false
    const record = (closed: boolean) => {
      if (done || committed.has(req)) return
      done = true
      try {
        const status = closed && !res.writableFinished ? 499 : res.statusCode
        if (hub && status<400) return
        const resource = hub ? hubTarget(req,rawPath) : target(req,rawPath)
        const errorCode = !hub && status === 403 ? transitionAuditCode(req) : undefined
        const version = cli && req.get('x-d4u-cli-version')
        const cmd = cli && (resolvedSiteCommand.get(req) ?? req.get('x-d4u-cli-command'))
        const validCommand = cmd && cmd.length <= 64 && (siteCliPath.test(path) ? siteCommands.has(cmd) : command.test(cmd))
        const valid = isCatalogCliVersion(version) && version.length <= 32 ? version : null
        const isPay = payCliPath.test(rawPath)
        auditQueue.add({
          id:randomUUID(), request_id:randomUUID(), occurred_at:new Date().toISOString(),
          ...identity(req,cli), ...resource, http_method:req.method,
          cli_version:valid, cli_command:validCommand ? cmd : null,
          ip_hash:null, user_agent:valid && req.get('user-agent') === 'd4u-cli/'+valid ? 'd4u-cli/'+valid : null,
          duration_ms:Math.round(performance.now()-start), status_code:status,
          outcome:status === 401 || status === 403 || status === 426 ? 'denied' : status >= 400 ? 'error' : 'success',
          safe_summary_json:{ body_keys:hub ? [] : keys(req.body,isPay), query_keys:hub ? [] : keys(req.query,isPay),
            ...(siteCliPath.test(path) && {actor_mode:req.get('x-d4u-actor-mode') === 'ai' ? 'ai_assisted' : 'human'}),
            ...(hub && hubFailure(req,resource.route_template,resource.resource_id)),
            ...(status < 400 && nativeProductChanges.get(req)),
            ...(status >= 400 && {error_code:errorCode ?? (status === 426 ? 'CLI_UPGRADE_REQUIRED' : 'HTTP_'+status)}) },
        })
      } catch { console.error('staff audit capture failed') }
    }
    res.once('finish',() => record(false))
    res.once('close',() => record(true))
  }
  if (lookup && (req.get('authorization') || req.get('x-d4u-integration-key') !== undefined))
    return res.sendStatus(403)
  if (cli && path !== '/auth/staff/iam/cli/logout' && !acceptsCliVersion(req,res)) return
  next()
}
