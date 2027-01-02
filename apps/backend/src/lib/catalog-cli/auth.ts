import { randomUUID } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import {
  CATALOG_CLI_DEFAULT_MIN_VERSION, CATALOG_CLI_VERSION_HEADER, compareSemver, isCatalogCliVersion,
  type CliStaffUser, type CliDomain, type StaffPermission, DEFAULT_CLI_LATEST_VERSION,
} from '../../shared/contracts'
import { PinsError } from '../../modules/high-custom-pins/validation'
import { pinScope } from '../../shared/contracts/high-custom-pins'
import { cliAuthorization, cliIdentity } from '../../modules/staff-iam/cli'
import { audit, pool } from '../../modules/staff-iam/store'
import { iamConfig, iamEnabled } from '../../modules/staff-iam/config'

// Deliberately never set auth_context or a browser session for a CLI request.
const actors = new WeakMap<object, CliStaffUser>()
export const cliActor = (req: object) => actors.get(req)
const unauthorized = (res: MedusaResponse) => res.status(401).json({ message: '会话无效，请运行 d4u login 重新登录' })

export function cliVersionPolicy() {
  const { D4U_CLI_MIN_VERSION: minimum, D4U_CLI_LATEST_VERSION: latest } = process.env
  // Old release overrides cannot lower the compiled floor.
  const minVersion = isCatalogCliVersion(minimum) && compareSemver(minimum,CATALOG_CLI_DEFAULT_MIN_VERSION) > 0
    ? minimum : CATALOG_CLI_DEFAULT_MIN_VERSION
  const release = isCatalogCliVersion(latest) ? latest : DEFAULT_CLI_LATEST_VERSION
  const latestVersion = compareSemver(release, minVersion) < 0 ? minVersion : release
  return { minVersion, latestVersion }
}

export function acceptsCliVersion(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const current = req.get(CATALOG_CLI_VERSION_HEADER)
  const { minVersion, latestVersion } = cliVersionPolicy()
  res.setHeader('X-D4U-CLI-Min-Version', minVersion)
  res.setHeader('X-D4U-CLI-Latest-Version', latestVersion)
  if (!current || current.length > 32 || compareSemver(current, minVersion) < 0) {
    const details = {
      current_version: current ?? null, min_version: minVersion, latest_version: latestVersion,
      upgrade_command: 'd4u upgrade',
    }
    res.status(426).json({
      code: 'CLI_UPGRADE_REQUIRED',
      message: '当前 d4u CLI 版本过低（需 >= ' + minVersion + '），请先运行 d4u upgrade 升级后再继续操作。',
      ...(req.originalUrl?.startsWith('/admin/catalog-cli/site/') ? { details } : details),
    })
    return false
  }
  return true
}

export async function resolveCliActor(token?: string) {
  if (!iamEnabled()) return
  return (await cliIdentity(iamConfig(), token))?.user
}

export async function requireCliStaffAuth(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  if (!acceptsCliVersion(req,res)) return
  try {
    const actor = await resolveCliActor(cliAuthorization(req))
    if (!actor) return unauthorized(res)
    actors.set(req, actor)
  } catch {
    return res.status(503).json({ message: 'Staff directory unavailable' })
  }
  next()
}

const routes = new Map<string, 'staff' | readonly [CliDomain] | readonly [CliDomain, 'content_read']>([
  ['GET /admin/catalog-cli/whoami', 'staff'],
  ['GET /admin/catalog-cli/taxonomy', ['catalog', 'content_read']],
  ['POST /admin/catalog-cli/media/prepare', ['catalog']],
  ['POST /admin/catalog-cli/media/complete', ['catalog']],
  ['GET /admin/catalog-cli/products/list', ['catalog', 'content_read']],
  ['GET /admin/catalog-cli/products/status', ['catalog', 'content_read']],
  ['POST /admin/catalog-cli/products/upsert', ['catalog']],
  ['POST /admin/catalog-cli/products/publish', ['catalog']],
  ['POST /admin/catalog-cli/reviews/media/prepare', ['reviews']],
  ['POST /admin/catalog-cli/reviews/media/complete', ['reviews']],
  ['GET /admin/catalog-cli/reviews/list', ['reviews', 'content_read']],
  ['GET /admin/catalog-cli/reviews/status', ['reviews', 'content_read']],
  ['GET /admin/catalog-cli/reviews/policy', ['reviews']],
  ['POST /admin/catalog-cli/reviews/policy', ['reviews']],
  ['POST /admin/catalog-cli/reviews/upsert', ['reviews']],
  ['POST /admin/catalog-cli/reviews/moderate', ['reviews']],
  ['POST /admin/catalog-cli/daily/media/prepare', ['daily']],
  ['POST /admin/catalog-cli/daily/media/complete', ['daily']],
  ['GET /admin/catalog-cli/daily/list', ['daily', 'content_read']],
  ['GET /admin/catalog-cli/daily/status', ['daily', 'content_read']],
  ['POST /admin/catalog-cli/daily/upsert', ['daily']],
  ['POST /admin/catalog-cli/daily/publish', ['daily']],
  ['POST /admin/catalog-cli/daily/unpublish', ['daily']],
])

function landingPermissions(key: string): StaffPermission[] | undefined {
  if (key === 'GET /admin/catalog-cli/storefront/config') return ['store-settings','landing-edit']
  if (key === 'GET /admin/catalog-cli/catalog/list' || /^GET \/admin\/catalog-cli\/catalog\/products\/(?:[\w.-]|%[\da-fA-F]{2})+$/.test(key))
    return ['catalog-read','products']
  if (key === 'GET /admin/catalog-cli/landing/schema') return ['store-settings','landing-edit','landing-preview']
  if (/^POST \/admin\/catalog-cli\/landing\/(?:validate|preview|[\w-]+\/(?:refresh|revoke))$/.test(key)) return ['landing-edit']
  if (/^GET \/admin\/catalog-cli\/landing\/(?!validate$|preview$)[\w-]+(?:\/status)?$/.test(key)) return ['landing-edit','landing-preview']
}

export const categoryPreview: StaffPermission[] = ['category-preview','category-edit','category-publish']
export function categoryPermissions(key: string): StaffPermission[] | undefined {
  const route = key.replace(/^(GET|POST) \/admin\/catalog-cli\/categories\//, '$1 ')
  if (route === key) return
  if (/^GET (?:schema|[\w-]+\/(?:page|history))$/.test(route))
    return ['catalog-read','content-read','products',...categoryPreview]
  if (/^GET [\w-]+\/diff$/.test(route)) return categoryPreview
  if (/^POST (?:media\/(?:prepare|complete)|[\w-]+\/(?:validate|draft|draft\/[\w-]+\/revoke))$/.test(route))
    return ['category-edit']
  if (/^POST [\w-]+\/(?:publish|rollback|reset|revalidate)$/.test(route)) return ['category-publish']
}

interface CategoryEvent {
  target_id?: string
  target_handle?: string
  draft_id?: string
  draft_revision?: number
  from_version?: number | null
  to_version?: number | null
  config_sha256?: string | null
  changed_entity_fields?: string[]
  dry_run?: boolean
}
const events = new WeakMap<object,CategoryEvent>()
export function categoryAudit(req: object, fields: CategoryEvent) {
  events.set(req,{ ...events.get(req), ...fields })
}

// Record denied writes as well as completed ones. Never log upload tickets, preview tokens or bodies.
function trackCategory(req: MedusaRequest,res: MedusaResponse,actor: CliStaffUser) {
  const route = req.originalUrl.split('?')[0].split('/').slice(4)
  const action = route[0] === 'media' ? 'media.'+route[1] : route[1] === 'draft'
    ? 'draft.'+(route.length === 2 ? 'upsert' : 'revoke') : 'page.'+route[1]
  res.once?.('finish',()=>{
    const { target_id,...details } = events.get(req) ?? {}
    const status = res.statusCode
    void audit(pool(),iamConfig(),actor.user_id,'category.'+action,target_id ?? null,{
      target_type:'product_category',target_handle:route[0],...details,
      actor_open_id:actor.open_id,actor_name:actor.name,cli_version:req.get(CATALOG_CLI_VERSION_HEADER),
      status,
      outcome:status<400 ? 'succeeded' : status===403 ? 'forbidden_403' : status===409 ? 'conflict_409' : 'rejected_'+status,
    }).catch(()=>console.warn('Category audit write failed'))
  })
}

export function canPublishCatalog(actor: CliStaffUser) {
  return actor.is_super_admin || (actor.permissions.includes('products') && actor.permissions.includes('products-publish'))
}

export function pinsPermissions(key:string, _body?:unknown):['for-you-select'|'for-you-manage'] | undefined {
  const match = /^(GET|POST|PUT|DELETE) \/admin\/catalog-cli\/high-custom-pins(?:\/([\w-]+)(?:\/([\w-]+))?)?\/?$/.exec(key)
  if (!match || !pinScope(match[2])) return
  const [,method,scope,action] = match
  if (method === 'GET' && (!action || action === 'diff')) return ['for-you-select']
  if (!scope) return
  if ((method === 'GET' && action === 'history') || (method === 'DELETE' && action === 'draft') ||
      (method === 'POST' && ['reset','rollback'].includes(action))) return ['for-you-manage']
  if ((method === 'PUT' && action === 'draft') ||
      (method === 'POST' && ['validate','prepend','publish'].includes(action))) return ['for-you-select']
}

export function storiesPermissions(key:string, body:unknown):StaffPermission[] | undefined {
  const route = key.replace(/^(GET|POST|PUT|DELETE) \/admin\/catalog-cli\/stories(?=\/|$)/,'$1 ')
  if (route === key) return
  if (/^GET (?:\/(?:high-custom|homepage)(?:\/(?:diff|history))?)?$/.test(route) ||
      /^POST \/(?:high-custom|homepage)\/validate$/.test(route))
    return ['stories-read','stories-edit','stories-publish']
  if (/^(?:PUT|DELETE) \/(?:high-custom|homepage)\/draft$/.test(route) || /^POST \/media\/(?:prepare|complete)$/.test(route))
    return ['stories-edit']
  if (/^POST \/(?:high-custom|homepage)\/prepend$/.test(route))
    return [(body as {publish?:unknown})?.publish === true ? 'stories-publish' : 'stories-edit']
  if (/^POST \/(?:high-custom|homepage)\/(?:publish|rollback)$/.test(route)) return ['stories-publish']
}

export function payCliEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.D4U_CLI_PAY_ENABLED !== 'false'
}

export function payPermissions(key: string, body?: unknown): StaffPermission[] | undefined {
  const route = key.replace(/^(GET|POST) \/admin\/catalog-cli\/pay(?=\/|$)/, '$1 ')
  if (route === key) return
  const clean = route.replace(/\/+$/, '')
  if (clean === 'POST /invoices') return ['pay-cli-create']
  if (clean === 'GET /invoices') return ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage']
  if (/^GET \/invoices\/[^/]+(?:\/link)?$/.test(clean))
    return ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage']
  if (/^POST \/invoices\/[^/]+\/link$/.test(clean))
    return (body as { short?: unknown } | undefined)?.short === true
      ? ['pay-cli-create']
      : ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage']
  if (/^POST \/invoices\/[^/]+\/(?:resend|void)$/.test(clean)) return ['pay-cli-manage']
}

export function catalogAccess(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const path = req.originalUrl.split('?')[0]
  const key = req.method + ' ' + path
  if (/^\/admin\/catalog-cli\/pay(?:\/|$)/.test(path)) {
    const actor = cliActor(req)
    if (!actor) return unauthorized(res)
    const request_id = randomUUID()
    if (!payCliEnabled()) {
      return res.status(503).json({
        ok: false, request_id, code: 'PAY_CLI_DISABLED',
        message: 'd4u pay CLI is currently disabled.',
        retryable: false, next_action: 'Use the admin console or contact an administrator.',
      })
    }
    const required = payPermissions(key, req.body)
    if (!required) {
      return res.status(403).json({
        ok: false, request_id, code: 'FORBIDDEN_ACTION',
        message: 'Outside CLI pay scope',
        retryable: false, next_action: 'Use a supported d4u pay command.',
      })
    }
    if (actor.is_super_admin || required.some(p => actor.permissions.includes(p))) return next()
    const needed = required[0]
    return res.status(403).json({
      ok: false, request_id, code: 'FORBIDDEN',
      permission: needed,
      message: 'Missing CLI pay permission: ' + needed,
      retryable: false, next_action: `Request '${needed}' permission from an administrator.`,
    })
  }
  const pins = pinsPermissions(key)
  const tracking:StaffPermission[]|undefined =
    /^POST \/admin\/catalog-cli\/tracking\/rules\/(?:validate|preview)$/.test(key) ? ['tracking','tracking-manage'] :
    /^(?:PUT \/admin\/catalog-cli\/tracking\/rules|POST \/admin\/catalog-cli\/tracking\/rules\/(?:publish|rollback))$/.test(key) ? ['tracking-manage'] :
    /^GET \/admin\/catalog-cli\/tracking\/(schema|audit|rules|channels|events|attributions|inquiry-summary|feeds\/(?:status|audit|sample))$/.test(key) ? ['tracking','tracking-manage'] :
    /^(?:PUT \/admin\/catalog-cli\/tracking\/channels\/[a-z0-9_]+(?:\/secret)?|POST \/admin\/catalog-cli\/tracking\/(?:feeds\/refresh|channels\/[a-z0-9_]+\/test-event|events\/[\w.:-]{1,200}\/replay))$/.test(key)
      ? ['tracking-manage'] : undefined
  const banners: StaffPermission[] | undefined = key === 'GET /admin/catalog-cli/banners'
    ? ['store-settings','store-settings-edit']
    : /^POST \/admin\/catalog-cli\/banners(?:\/media\/(?:prepare|complete))?$/.test(key) ? ['store-settings-edit'] : undefined
  const required = banners ?? tracking ?? pins ?? storiesPermissions(key,req.body) ?? categoryPermissions(key) ?? landingPermissions(key)
  if (required) {
    const actor = cliActor(req)
    if (!actor) return unauthorized(res)
    if (req.method === 'POST' && key.startsWith('POST /admin/catalog-cli/categories/')) trackCategory(req,res,actor)
    if (actor.is_super_admin || required.some(p => actor.permissions.includes(p))) return next()
    if (key==='GET /admin/catalog-cli/tracking/inquiry-summary') return res.status(403).json({code:'FORBIDDEN'})
    if (pins) {
      const error = PinsError.permission(pins[0])
      return res.status(error.status).json({code:error.code,...error.details})
    }
    return res.status(403).json({ permission: required.join(' or '), message: 'Missing CLI permission' })
  }
  const scope = routes.get(key)
  if (!scope) return res.status(403).json({ message: 'Outside CLI scope' })
  const actor = cliActor(req)
  if (!actor) return unauthorized(res)
  if (key === 'POST /admin/catalog-cli/products/publish' && !canPublishCatalog(actor))
    return res.status(403).json({ permission:'products and products-publish', message:'Missing CLI publication permission' })
  if (scope !== 'staff' && !scope.some(domain => actor.cli_domains.includes(domain))) {
    const [domain] = scope
    const permission = domain === 'reviews' ? 'reviews' : 'products'
    return res.status(403).json({ permission, message: 'Missing permission: ' + permission })
  }
  next()
}
