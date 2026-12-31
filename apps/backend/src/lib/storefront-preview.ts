import { readStoreOrders, requireOrderMaster } from '../modules/customer-account/store-orders'
import { customerOrderAccess, hasFormalDecision } from '../modules/customer-account/customer-root'
import { noteAuditActor } from '../modules/staff-iam/audit-actor'
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { RequestHandler } from 'express'
import { previewRequest, previewService } from '../adapters/chat-preview'
import { resolveLocalChatOwner } from '../modules/customer-account/chat-owner'
import { chatStep, traceChat } from '../adapters/chat-diagnostics'
import { streamChatMedia } from '../adapters/chat-media'
import { parseChatMediaRange } from '../shared/contracts/chat-media-range'
import { flowStudioOrderDetail, flowStudioOrders } from '../adapters/flow-studio-orders'
import { createPgSnapshotReader } from '../db/pg-reader'
import { customizationRuntime } from '../adapters/medusa-customization-acl'
import { accountOrderQuery } from '../adapters/order-center-query'
import { AccountError } from '../modules/customer-account/errors'
import { accountDatabase } from '../modules/customer-account/database'
import { productsMode } from '../modules/customer-account/flow-products-config'
import { mailboxWhitespace } from '../modules/customer-account/flow-customer-candidates'
import { mirrorProducts, mirrorDetail, mirrorRows, shadowProducts } from '../modules/customer-account/flow-products-read'
import { excludeLocalCustomOrders } from '../modules/customer-account/studio-orders'
import { readOrderCenter } from '../modules/customization/order-center'
import { listOrders, orderDetail } from '../modules/customization/queries'
import { CustomizationError } from '../modules/customization/store'
import { equal, sha256 } from '../modules/payment-shared/security'
import { iamConfig, type IamConfig } from '../modules/staff-iam/config'
import { staffIam } from '../modules/staff-iam/http'
import { previewSessionActive, randomToken } from '../modules/staff-iam/sessions'
import { audit, pool, transaction } from '../modules/staff-iam/store'
import {
  accountEmail, AccountInputError, ContractValidationError, ORDER_FILTERS, parseOrderId, parseOrderQuery, studioOrderNumber,
  PREVIEW_CODE_TTL_SECONDS, PREVIEW_HEADERS, PREVIEW_SESSION_TTL_SECONDS, STOREFRONT_PREVIEW_SCOPE,
  type PreviewChatHistoryResponse, type PreviewCustomerSummary, type PreviewCustomOrdersMeta,
  type PreviewStudioOrderDetailResponse, type PreviewStudioOrdersResponse,
  type StorefrontPreviewCodeResponse, type StorefrontPreviewExchangeResponse, type StorefrontPreviewPermissions,
} from '../shared/contracts'
import { allowsStaffRequest, currentStaffGrant, previewPermissions, type StaffGrant } from './staff-access'
import { previewCache, previewKey } from './storefront-preview-redis'

const issuePath = '/admin/customer-tools/preview-codes'
const internal = '/api/internal/storefront-preview'
const readPath = /^\/(?:(?:order-center\/orders|custom-orders|unified-orders)(?:\/[A-Za-z0-9_-]{1,128})?|studio-orders(?:\/detail)?|chat-history(?:\/media)?)$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

interface PreviewGrant extends StorefrontPreviewPermissions {
  customer_scope?: string
  staff_open_id: string
  actor_user_id: string
  iam_session_id: string
  local_session_id: string
  customer_id: string
  created_at: number
  expires_at: number
}

interface Session extends PreviewGrant {
  view_id: string
  scope: typeof STOREFRONT_PREVIEW_SCOPE
}

class PreviewError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

function invalid(): never { throw new PreviewError(400, 'INVALID_PREVIEW_REQUEST') }
function expired(): never { throw new PreviewError(401, 'PREVIEW_EXPIRED') }
function forbidden(): never { throw new PreviewError(403, 'READ_ONLY_PREVIEW_FORBIDDEN') }

function privateHeaders(res: Pick<MedusaResponse, 'setHeader'>) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

function failure(res: MedusaResponse, error: unknown) {
  if (error instanceof AccountInputError) return res.status(400).json({ code:'INVALID_PREVIEW_REQUEST' })
  if (error instanceof AccountError && ['ORDER_MASTER_DISABLED','ORDER_NOT_FOUND','ORDER_ACCESS_DENIED'].includes(error.code))
    return res.status(error.status).json({ code:error.code })
  if (error instanceof PreviewError) return res.status(error.status).json({ code: error.code })
  if (error instanceof AccountError &&
      (error.code === 'STUDIO_ORDER_OWNER_CONFLICT' || error.code === 'STUDIO_ORDERS_UNAVAILABLE'))
    return res.status(error.status).json({ code: error.code })
  if (error instanceof ContractValidationError && error.code === 'INVALID_ORDER_QUERY')
    return res.status(400).json({ code: error.code })
  if ((error instanceof CustomizationError && error.httpStatus === 404) ||
      (error instanceof ContractValidationError && error.code === 'ORDER_NOT_FOUND'))
    return res.status(404).json({ code: 'ORDER_NOT_FOUND' })
  return res.status(503).json({ code: 'PREVIEW_UNAVAILABLE' })
}

// Guard the whole namespace including unknown paths and implicit HEAD handlers.
// Exchange is the only POST. No preview credential becomes a Medusa principal.
export const guardPreview: RequestHandler = (req, res, next) => {
  privateHeaders(res)
  const path = req.originalUrl.split('?')[0]
  if (!(req.method === 'POST' && path === internal + '/exchange') &&
      !(req.method === 'GET' && path.startsWith(internal) && readPath.test(path.slice(internal.length))))
    return res.status(403).json({ code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
  const secret = process.env.STOREFRONT_PREVIEW_INTERNAL_SECRET
  if (!secret?.trim()) return res.status(503).json({ code: 'PREVIEW_UNAVAILABLE' })
  const supplied = req.get(PREVIEW_HEADERS.internal)
  if (!supplied || !equal(sha256(secret), sha256(supplied)))
    return res.status(403).json({ code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
  next()
}

function onlyField(req: MedusaRequest, key: string): string {
  const body = req.body
  if (Object.keys(req.query).length || !body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body, key) || typeof body[key] !== 'string') invalid()
  return body[key]
}

async function customerSummary(customerId: string): Promise<PreviewCustomerSummary> {
  const { rows: [customer] } = await pool().query(
    'SELECT id,email,first_name,last_name FROM customer WHERE id=$1 AND deleted_at IS NULL', [customerId])
  if (!customer) throw new PreviewError(404, 'CUSTOMER_NOT_FOUND')
  return customer
}

async function previewCustomerScope(id:string) {
  if (!await hasFormalDecision(pool(),id)) return undefined
  const {email} = await customerSummary(id)
  const root = await customerOrderAccess(pool(),id,email?.trim().toLowerCase() ?? null)
  return root ? root.root_customer_no+':'+root.version : 'blocked'
}

export async function issuePreviewCode(req: AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }, res: MedusaResponse) {
  privateHeaders(res)
  try {
    const iam = staffIam(req)
    if (!iam || iam.context !== req.auth_context || req.get('x-d4u-integration-key') !== undefined) forbidden()
    const actor = iam.context.actor_id
    const grant = req.staff_grant ?? await currentStaffGrant(actor)
    if (!allowsStaffRequest(grant, 'POST', issuePath)) forbidden()
    const customer_id = onlyField(req, 'customer_id')
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(customer_id)) invalid()
    const config = iamConfig()
    if (!await previewCache.rateAllowed(previewKey(config, 'rate', iam.openId)))
      throw new PreviewError(429, 'PREVIEW_RATE_LIMITED')
    const customer_summary = await customerSummary(customer_id)
    const code = randomToken()
    const permissions = previewPermissions(grant)
    const now = Date.now()
    const record: PreviewGrant = {
      customer_scope:await previewCustomerScope(customer_id),
      staff_open_id: iam.openId, actor_user_id: actor, iam_session_id: iam.context.user_metadata.iam.session_id,
      local_session_id: iam.localSessionId, customer_id, ...permissions,
      created_at: now, expires_at: now + PREVIEW_CODE_TTL_SECONDS * 1000,
    }
    await previewCache.save(previewKey(config, 'code', code), record, PREVIEW_CODE_TTL_SECONDS)
    const response: StorefrontPreviewCodeResponse = {
      code, expires_in_seconds: PREVIEW_CODE_TTL_SECONDS, customer_summary, ...permissions,
    }
    return res.json(response)
  } catch (error) { return failure(res, error) }
}

function parseRecord(raw: string | null, view?: string): PreviewGrant {
  if (!raw) expired()
  const record = JSON.parse(raw)
  const ttl = view ? PREVIEW_SESSION_TTL_SECONDS : PREVIEW_CODE_TTL_SECONDS
  if (!record || ![record.customer_id, record.actor_user_id, record.staff_open_id, record.iam_session_id,
      record.local_session_id].every(v => typeof v === 'string' && v.trim()) ||
      !Array.isArray(record.authorized_order_kinds) ||
      !record.authorized_order_kinds.every(kind => ORDER_FILTERS.order_kind.includes(kind)) ||
      !Number.isSafeInteger(record.created_at) || !Number.isSafeInteger(record.expires_at) ||
      record.expires_at !== record.created_at + ttl * 1000 || record.expires_at <= Date.now() ||
      (view ? record.view_id !== view || record.scope !== STOREFRONT_PREVIEW_SCOPE : record.view_id || record.scope))
    expired()
  return { ...record, allowed_studio_orders: record.allowed_studio_orders === true,
    allowed_chat_history: record.allowed_chat_history === true }
}

async function revalidate(req:MedusaRequest, config: IamConfig, record: PreviewGrant) {
  if (!await previewSessionActive(config, record.local_session_id, record.iam_session_id,
    record.actor_user_id, record.staff_open_id)) expired()
  noteAuditActor(req,{user_id:record.actor_user_id,open_id:record.staff_open_id})
  const grant = await currentStaffGrant(record.actor_user_id)
  if (!allowsStaffRequest(grant, 'POST', issuePath)) forbidden()
  if (record.customer_scope!==await previewCustomerScope(record.customer_id)) expired()
  const permissions = previewPermissions(grant, record)
  if (!permissions.authorized_order_kinds.length) forbidden()
  if (record.expires_at <= Date.now()) expired()
  return permissions
}

export async function exchangePreviewCode(req: MedusaRequest, res: MedusaResponse) {
  try {
    const code = onlyField(req, 'code')
    if (!tokenPattern.test(code)) expired()
    const config = iamConfig()
    const record = parseRecord(await previewCache.consume(previewKey(config, 'code', code)))
    const permissions = await revalidate(req,config, record)
    const customer_summary = await customerSummary(record.customer_id)
    const preview_token = randomToken(), view_id = randomToken()
    const now = Date.now()
    const session: Session = {
      ...record, scope: STOREFRONT_PREVIEW_SCOPE, view_id, ...permissions,
      created_at: now, expires_at: now + PREVIEW_SESSION_TTL_SECONDS * 1000,
    }
    // A failed audit never creates a credential. Roll the audit back if Redis
    // fails, and release the opaque token only after the transaction commits.
    await transaction(async db => {
      await audit(db, config, record.actor_user_id, 'customer_storefront_preview', record.customer_id, {
        staff_open_id: record.staff_open_id, customer_id: record.customer_id, scope: session.scope,
        kinds: permissions.authorized_order_kinds, allowed_chat_history: permissions.allowed_chat_history,
      })
      await previewCache.save(previewKey(config, 'session', preview_token), session, PREVIEW_SESSION_TTL_SECONDS)
    })
    const response: StorefrontPreviewExchangeResponse = {
      preview_token, view_id, expires_at: new Date(session.expires_at).toISOString(),
      customer_summary, ...permissions,
    }
    return res.json(response)
  } catch (error) { return failure(res, error) }
}

async function readPreviewSession(req: MedusaRequest) {
  const token = req.get(PREVIEW_HEADERS.session), view = req.get(PREVIEW_HEADERS.view)
  if (!token || !view || !tokenPattern.test(token) || !tokenPattern.test(view)) expired()
  const config = iamConfig()
  const session = parseRecord(await previewCache.read(previewKey(config, 'session', token)), view)
  return { customerId: session.customer_id, viewId: view, ...await revalidate(req,config, session) }
}

async function previewMailbox(customerId: string, conflict: 'STUDIO_ORDER_OWNER_CONFLICT' | 'CHAT_ACCOUNT_CONFLICT',
  mirror = false) {
  // Read the target and check all live owners in one snapshot, both before and after remote reads.
  const { rows: [customer] } = await pool().query(`
    SELECT c.email, c.has_account, lower(btrim(c.email,$2)) AS mailbox_key, EXISTS (
      SELECT 1 FROM customer other
      WHERE other.deleted_at IS NULL AND other.id <> c.id
        AND lower(btrim(other.email,$2)) = lower(btrim(c.email,$2))
    ) AS shared_mailbox
    FROM customer c WHERE c.id=$1 AND c.deleted_at IS NULL`, [customerId,mirror ? mailboxWhitespace : ' '])
  if (!customer) throw new PreviewError(404, 'CUSTOMER_NOT_FOUND')
  if (mirror && !customer.has_account) return null
  try {
    const normalized = accountEmail(customer.email)
    if (normalized.includes('/')) return null
    // JS trim also strips Unicode spaces. Only send the exact key checked by PostgreSQL.
    if (customer.shared_mailbox || normalized !== customer.mailbox_key)
      throw new PreviewError(409, conflict)
    return normalized
  } catch (error) {
    if (error instanceof AccountInputError) return null
    throw error
  }
}

async function previewStudioOrders(req: MedusaRequest, customerId: string, mode: 'list' | 'detail',
  kinds: StorefrontPreviewPermissions['authorized_order_kinds']):
  Promise<PreviewStudioOrdersResponse | PreviewStudioOrderDetailResponse> {
  const number = req.query.order_no
  const fields = Object.keys(req.query)
  if (mode === 'list' ? fields.length !== 0 :
      fields.length !== 1 || typeof number !== 'string' || !studioOrderNumber.test(number)) invalid()

  const source = await hasFormalDecision(pool(),customerId,true) ? 'mirror' : productsMode()
  if (source === 'mirror') {
    // Preview stays entirely on the read path. A shared mailbox cannot grant
    // access to a different customer, even when reading by an old order number.
    const email = await previewMailbox(customerId, 'STUDIO_ORDER_OWNER_CONFLICT', true)
    const page = typeof number === 'string'
      ? null : await accountDatabase(pool()).run(db => mirrorProducts(db, customerId, email, kinds))
    const order = typeof number === 'string'
      ? await mirrorDetail(pool(), customerId, email, number) : null
    const current = await readPreviewSession(req)
    if (!current.allowed_studio_orders || kinds.some(kind => !current.authorized_order_kinds.includes(kind))) forbidden()
    if (current.customerId !== customerId || await previewMailbox(customerId, 'STUDIO_ORDER_OWNER_CONFLICT', true) !== email) expired()
    if (page) return page
    if (!order) throw new PreviewError(404, 'STUDIO_ORDER_NOT_FOUND')
    return { order }
  }

  const started = performance.now()
  // Pool queries release their connections before either Flow request starts.
  const email = await previewMailbox(customerId, 'STUDIO_ORDER_OWNER_CONFLICT')
  if (!email) {
    if (mode === 'detail') throw new PreviewError(404, 'STUDIO_ORDER_NOT_FOUND')
    return { orders: [], count: 0, empty_reason: 'missing_customer_email' }
  }
  async function recheck() {
    const current = await readPreviewSession(req)
    if (!current.allowed_studio_orders) forbidden()
    if (current.customerId !== customerId || await previewMailbox(customerId, 'STUDIO_ORDER_OWNER_CONFLICT') !== email) expired()
  }
  if (typeof number === 'string') {
    const detail = await flowStudioOrderDetail(email, number)
    await recheck()
    const [order] = await excludeLocalCustomOrders(pool(), customerId, detail ? [detail] : [])
    if (source === 'shadow') shadowProducts(order ? [order] : [], started, async () => {
      const row = await mirrorDetail(pool(), customerId, email, number)
      return row ? [row] : []
    })
    if (!order) throw new PreviewError(404, 'STUDIO_ORDER_NOT_FOUND')
    return { order }
  }
  const studio = await flowStudioOrders(email)
  await recheck()
  const orders = await excludeLocalCustomOrders(pool(), customerId, studio)
  if (source === 'shadow') shadowProducts(orders, started, () => mirrorRows(pool(), customerId, email))
  return { orders, count: orders.length }
}

export function previewChat(resource: 'history' | 'media') {
  const handle = async (req: MedusaRequest, res: MedusaResponse) => {
    try {
      chatStep('verify_account')
      const { customerId, viewId, allowed_chat_history } = await readPreviewSession(req)
      if (!allowed_chat_history) forbidden()
      const request = previewRequest(resource,req.query)
      if (resource === 'media' && req.headers.range !== undefined && !parseChatMediaRange(req.headers.range))
        throw new PreviewError(416, 'INVALID_RANGE')
      const email = await previewMailbox(customerId, 'CHAT_ACCOUNT_CONFLICT')
      const service = previewService()
      if (!service) {
        if (request.resource === 'media') throw new PreviewError(404,'MEDIA_UNAVAILABLE')
        const empty: PreviewChatHistoryResponse = {
          channel:request.query.channel ?? 'all',messages:[],earlier:null,
          empty_reason:email ? 'chat_not_configured' : 'missing_customer_email',
        }
        return res.json(empty)
      }

      const resolve = () => email ? resolveLocalChatOwner(accountDatabase(pool()),{id:customerId,email}) : null
      const owner = await resolve()
      const upstream = service(viewId,customerId,owner,request)
      async function recheck() {
        const current = await readPreviewSession(req)
        if (!current.allowed_chat_history) forbidden()
        if (current.viewId !== viewId || current.customerId !== customerId ||
            await previewMailbox(customerId, 'CHAT_ACCOUNT_CONFLICT') !== email) expired()
        const next = await resolve()
        if (!!owner !== !!next || owner?.crm_id !== next?.crm_id || owner?.cus_code !== next?.cus_code) expired()
      }
      if (request.resource === 'media') {
        const rawBridge = res as unknown as {
          rawStreamTarget?: () => import('node:http').ServerResponse
          hijackForRawStream?: () => import('node:http').ServerResponse
        }
        const targetRes = rawBridge.rawStreamTarget ? rawBridge.rawStreamTarget() : res
        return await streamChatMedia(
          { type: 'preview', url: upstream.endpoint },
          req.headers.range,
          targetRes,
          (_, init) => upstream.get(init ?? {}),
          async () => {
            await recheck()
            rawBridge.hijackForRawStream?.()
          },
        )
      }
      const page = await upstream.history()
      chatStep('recheck_account')
      await recheck()
      return res.json(page)
    } catch (error) {
      if (res.headersSent || res.destroyed) { res.destroy(); return }
      if (error instanceof AccountError) {
        if (error.code === 'INVALID_INPUT') return failure(res, new PreviewError(400, 'INVALID_PREVIEW_REQUEST'))
        if (error.code === 'RATE_LIMITED') res.setHeader('Retry-After', String(error.retryAfter ?? 60))
        if (['CHAT_ACCOUNT_CONFLICT', 'CHAT_UNAVAILABLE', 'MEDIA_UNAVAILABLE', 'INVALID_RANGE', 'RATE_LIMITED'].includes(error.code))
          return res.status(error.status).json({ code: error.code })
      }
      return failure(res, error)
    }
  }
  if (resource === 'media') return handle
  return (req:MedusaRequest,res:MedusaResponse) => traceChat(req.headers,
    req.query.earlier ? 'earlier' : req.query.channel ? 'thread' : 'list', () => handle(req,res))
}

export function previewOrders(resource: 'center' | 'custom' | 'studio' | 'unified', mode: 'list' | 'detail') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    try {
      const { customerId, authorized_order_kinds: kinds, allowed_studio_orders } = await readPreviewSession(req)
      if (resource==='unified') {
        requireOrderMaster()
        const modes:('standard'|'bespoke')[]=[]
        if (kinds.includes('standard')) modes.push('standard')
        if (allowed_studio_orders && kinds.includes('custom')) modes.push('bespoke')
        if (!modes.length) forbidden()
        const email=await previewMailbox(customerId,'STUDIO_ORDER_OWNER_CONFLICT',true)
        const result=await accountDatabase(pool()).run(work=>readStoreOrders(work,customerId,email,
          {preview:true,modes},{query:req.query,id:mode==='detail'?req.params.id:undefined}))
        const current=await readPreviewSession(req)
        if (current.customerId!==customerId || await previewMailbox(customerId,'STUDIO_ORDER_OWNER_CONFLICT',true)!==email) expired()
        if (kinds.some(kind=>!current.authorized_order_kinds.includes(kind)) ||
            (allowed_studio_orders && !current.allowed_studio_orders)) forbidden()
        return res.json(result)
      }
      if (resource === 'studio') {
        if (!allowed_studio_orders) forbidden()
        return res.json(await previewStudioOrders(req, customerId, mode, kinds))
      }
      if (resource === 'custom' && !kinds.includes('custom')) forbidden()
      if (mode === 'detail' && Object.keys(req.query).length) invalid()
      const id = mode === 'detail' ? parseOrderId(req.params.id) : undefined
      const reader = req.scope ? customizationRuntime(req.scope).reader : createPgSnapshotReader(pool())
      const result = await reader.snapshot(async db => {
        if (resource === 'center') {
          const query = parseOrderQuery(req.query)
          if (query.order_kind && !kinds.includes(query.order_kind)) forbidden()
          return readOrderCenter(db, { customerId, kinds, finance: false }, query, id)
        }
        const actor = { type: 'customer' as const, id: customerId }
        if (id) return orderDetail(db, id, actor)
        if (Object.keys(req.query).some(key => key !== 'limit' && key !== 'offset')) invalid()
        const { limit, offset } = parseOrderQuery({ limit: '50', ...req.query })
        if (limit > 50) invalid()
        const page = await listOrders(db, { limit, offset }, actor)
        const { sql, params } = accountOrderQuery(customerId)
        const { rows } = await db.query(sql, params)
        const meta: PreviewCustomOrdersMeta = {
          pending_approvals_count: rows.reduce((total, row) => total + Number(row.pending), 0),
        }
        return { ...page, ...meta }
      })
      return res.json(result)
    } catch (error) { return failure(res, error) }
  }
}
