import { noteAuditActor } from '../modules/staff-iam/audit-actor'
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import type { RequestHandler } from 'express'
import { equal, sha256 } from '../modules/payment-shared/security'
import LandingService, { active, LandingError } from '../modules/landing/service'
import { iamConfig } from '../modules/staff-iam/config'
import { staffIam } from '../modules/staff-iam/http'
import { previewSessionActive, randomToken } from '../modules/staff-iam/sessions'
import { LANDING_CODE_TTL_SECONDS, LANDING_SESSION_TTL_SECONDS, LANDING_PREVIEW_HEADERS,
  type LandingExchangeResponse, type LandingHandoffResponse } from '../shared/contracts'
import { allowsStaffRequest, currentStaffGrant } from './staff-access'
import { categoryCache, landingCache, type PreviewScope } from './landing-preview-redis'
import { landingSnapshot, waterfallQuery } from './catalog-cli/landing-snapshot'
import { identifier, invalid } from './catalog-cli/landing-catalog'
import CategoryPageService, { CategoryError } from '../modules/category-page/service'
import { CATEGORY_PREVIEW_HEADERS } from '../shared/contracts/category-page'
import { categoryPreviewData } from './catalog-cli/category-catalog'

const handoff = (scope: PreviewScope) => '/admin/'+scope+'-preview/handoff'
const cache = (scope: PreviewScope) => scope === 'landing' ? landingCache : categoryCache
async function getDraft(req: MedusaRequest, scope: PreviewScope, id: string) {
  return scope === 'landing' ? active(await req.scope.resolve<LandingService>('landing').getDraftById(id))
    : req.scope.resolve<CategoryPageService>('categoryPage').getDraftById(id)
}
const tokenPattern = /^[\w-]{43}$/
interface Ticket {
  draft_id: string
  actor: string
  local: string
  iam: string
  open: string
  expires: number
  scope: PreviewScope
  selection?: string
}

function privateHeaders(res: Pick<MedusaResponse,'setHeader'>) {
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('X-Robots-Tag','noindex, nofollow')
  res.setHeader('X-Content-Type-Options','nosniff')
}

export function landingFailure(res: MedusaResponse, e: unknown) {
  if (e instanceof LandingError) return res.status(e.status).json(e.details ?? { code:e.code })
  return res.status(503).json({ code:'LANDING_UNAVAILABLE' })
}
function denied(): never { throw new LandingError(403,'LANDING_FORBIDDEN') }
function expired(): never { throw new LandingError(401,'LANDING_SESSION_EXPIRED') }
function only(req: MedusaRequest, key: string) {
  const body = req.body
  if (Object.keys(req.query).length || !body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
      !Object.hasOwn(body,key) || typeof body[key] !== 'string') invalid()
  return body[key] as string
}

function guard(scope: PreviewScope): RequestHandler {
  return (req,res,next) => {
    privateHeaders(res)
    const path = req.originalUrl.split('?')[0]
    const secret = (scope === 'landing' ? process.env.LANDING_PREVIEW_INTERNAL_SECRET : process.env.CATEGORY_PREVIEW_INTERNAL_SECRET)?.trim()
      || process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET?.trim()
    if (!secret) return res.status(503).json({ code:scope.toUpperCase()+'_UNAVAILABLE' })
    const supplied = req.get(scope === 'landing' ? LANDING_PREVIEW_HEADERS.internal : CATEGORY_PREVIEW_HEADERS.internal)
    if (!supplied || !equal(sha256(supplied),sha256(secret)) ||
        !((req.method==='POST' && path==='/store/internal/'+scope+'-preview/exchange') ||
          (req.method==='GET' && new RegExp('^/store/internal/'+scope+'-preview/(?!exchange$)[\\w-]+$').test(path))))
      return res.status(403).json({ code:scope.toUpperCase()+'_FORBIDDEN' })
    next()
  }
}
export const guardLanding = guard('landing')
export const guardCategory = guard('category')

function previewFailure(scope: PreviewScope, res: MedusaResponse, e: unknown) {
  if (scope === 'landing') return landingFailure(res,e)
  if (e instanceof CategoryError || e instanceof LandingError)
    return res.status(e.status).json({code:e.code.replace('LANDING','CATEGORY')})
  return res.status(503).json({code:'CATEGORY_UNAVAILABLE'})
}

async function issue(scope: PreviewScope,req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  privateHeaders(res)
  try {
    const verified = staffIam(req)
    if (!verified || verified.context !== req.auth_context || req.get('x-d4u-integration-key') !== undefined) denied()
    const actor = verified.context.actor_id
    if (!allowsStaffRequest(await currentStaffGrant(actor),'POST',handoff(scope))) denied()
    const draft_id = identifier(only(req,'draft_id'))
    const draft = await getDraft(req,scope,draft_id)
    const code = randomToken(), now = Date.now()
    const expires = Math.min(now + LANDING_CODE_TTL_SECONDS*1000,Date.parse(draft.expires_at))
    const ticket: Ticket = { draft_id, actor, expires, scope, local:verified.localSessionId,
      iam:verified.context.user_metadata.iam.session_id,open:verified.openId }
    await cache(scope).issue(code,ticket,expires-now)
    return res.json({ code,expires_in_seconds:Math.floor((expires-now)/1000) } satisfies LandingHandoffResponse)
  } catch (e) { return previewFailure(scope,res,e) }
}

async function verify(req: MedusaRequest, raw: string | null, id?: string, scope: PreviewScope = 'landing') {
  if (!raw) expired()
  const ticket: Ticket = JSON.parse(raw)
  if (ticket?.scope !== scope || !Number.isSafeInteger(ticket.expires) || ticket.expires<=Date.now() ||
      (id && ticket.draft_id!==id) || ![ticket.actor,ticket.open,ticket.local,ticket.iam,ticket.draft_id]
        .every(v => typeof v==='string' && !!v)) expired()
  if (!await previewSessionActive(iamConfig(),ticket.local,ticket.iam,ticket.actor,ticket.open)) expired()
  noteAuditActor(req,{user_id:ticket.actor,open_id:ticket.open})
  if (!allowsStaffRequest(await currentStaffGrant(ticket.actor),'POST',handoff(scope))) denied()
  return ticket
}

async function exchange(scope: PreviewScope,req: MedusaRequest, res: MedusaResponse) {
  try {
    const code = only(req,'code')
    if (!tokenPattern.test(code)) expired()
    const ticket = await verify(req,await cache(scope).consume(code),undefined,scope)
    const draft = await getDraft(req,scope,ticket.draft_id)
    const preview_token = randomToken()
    if (ticket.expires <= Date.now()) expired()
    ticket.expires = Math.min(Date.now()+LANDING_SESSION_TTL_SECONDS*1000,Date.parse(draft.expires_at))
    if (!await cache(scope).save(preview_token,ticket,false)) expired()
    return res.json({ draft_id:ticket.draft_id, preview_token,expires_at:new Date(ticket.expires).toISOString() } satisfies LandingExchangeResponse)
  } catch (e) { return previewFailure(scope,res,e) }
}

export async function readLanding(req: MedusaStoreRequest, res: MedusaResponse) {
  try {
    const id = identifier(req.params.id)
    const token = req.get(LANDING_PREVIEW_HEADERS.session)
    if (!token || !tokenPattern.test(token)) expired()
    const service = req.scope.resolve<LandingService>('landing')
    // A revoked draft is gone even after all its device keys have been deleted.
    const draft = active(await service.getDraftById(id))
    const ticket = await verify(req,await landingCache.read(token),id)
    const query = waterfallQuery(req.query)
    const selection = sha256(JSON.stringify(query))
    const { response,hit } = await landingSnapshot(req.scope,draft,query,false,req.publishable_key_context?.sales_channel_ids ?? [])
    const current = active(await service.getDraftById(id))
    // On cache misses the upstream read can outlive a permission or session.
    if (!hit) await verify(req,await landingCache.read(token),id)
    if (current.revision !== response.draft.revision || current.product_revision !== response.draft.product_revision)
      throw new LandingError(409,'SNAPSHOT_CHANGED')
    const unchanged = hit && ticket.selection === selection && req.get('if-none-match') === response.etag
    ticket.selection = selection
    ticket.expires = Math.min(Date.now()+LANDING_SESSION_TTL_SECONDS*1000,Date.parse(current.expires_at))
    if (!await landingCache.save(token,ticket,true)) expired()
    res.setHeader('ETag',response.etag)
    res.setHeader(LANDING_PREVIEW_HEADERS.expires,new Date(ticket.expires).toISOString())
    if (unchanged) return res.status(304).end()
    // Express json()/send() otherwise turns a changed page or stale result into an implicit 304.
    res.setHeader('Content-Type','application/json; charset=utf-8')
    return res.status(200).end(JSON.stringify(response))
  } catch (e) { return landingFailure(res,e) }
}

export const issueLanding = issue.bind(null,'landing')
export const issueCategory = issue.bind(null,'category')
export const exchangeLanding = exchange.bind(null,'landing')
export const exchangeCategory = exchange.bind(null,'category')

export async function readCategory(req: MedusaStoreRequest,res: MedusaResponse) {
  try {
    const id = identifier(req.params.id)
    const token = req.get(CATEGORY_PREVIEW_HEADERS.session)
    if (!token || !tokenPattern.test(token)) expired()
    const service = req.scope.resolve<CategoryPageService>('categoryPage')
    const draft = await service.getDraftById(id)
    const ticket = await verify(req,await categoryCache.read(token),id,'category')
    const data = await categoryPreviewData(req.scope,draft,req.publishable_key_context?.sales_channel_ids ?? [])
    const current = await service.getDraftById(id)
    if (current.revision !== draft.revision) throw new CategoryError(409,'SNAPSHOT_CHANGED')
    await verify(req,await categoryCache.read(token),id,'category')
    ticket.expires = Math.min(Date.now()+LANDING_SESSION_TTL_SECONDS*1000,Date.parse(current.expires_at))
    if (!await categoryCache.save(token,ticket,true)) expired()
    res.setHeader(CATEGORY_PREVIEW_HEADERS.expires,new Date(ticket.expires).toISOString())
    return res.json(data)
  } catch (error) { return previewFailure('category',res,error) }
}
