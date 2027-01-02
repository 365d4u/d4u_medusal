import { registerAdminProductsRoutes } from './products'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { runPgTransaction } from '../../db/pg-reader'
import { sharedPool } from '../../db/pool'
import { crmPrincipal } from '../../lib/crm-integration-auth'
import { createShortLink, listShortLinks, revokeShortLink } from '../../lib/short-links'
import { allowsStaffRequest, currentStaffGrant, type StaffGrant } from '../../lib/staff-access'
import {
  CustomizationError,
  type CustomizationRuntime,
} from '../../modules/customization/store'
import { smsConsentService } from '../../modules/sms-consent'
import { iamEnabled } from '../../modules/staff-iam/config'
import { authenticateStaffIam, staffIam } from '../../modules/staff-iam/http'
import {
  ContractValidationError,
  auditChannels,
  auditOutcomes,
  type StaffAuditPage,
} from '../../shared/contracts'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressMiddleware,
  type ExpressBridgeRequest,
} from '../core/express-bridge'
import { extractPathname } from '../core/routes-manifest'
import { registerAdminCommsRoutes } from './comms'
import { registerAdminCustomerRoutes } from './customers'
import { registerAdminCustomOrdersRoutes } from './custom-orders'
import { registerAdminInvoicesRoutes } from './invoices'
import { registerAdminOrderCenterRoutes } from './order-center'
import { registerAdminOrderMediaLogsRoute } from './order-media'
import { registerAdminOrderProgressRoutes } from './order-progress'
import { registerAdminPaymentBillsRoutes } from './payment-bills'
import { registerAdminR2UploadRoutes } from './r2-uploads'
import { registerAdminStaffAccessRoutes } from './staff-access'
import { registerAdminStep3cRoutes } from './step3c-ops'
import { registerAdminTrackingRoutes } from './tracking'
import { registerAdminUnifiedOrdersRoutes } from './unified-orders'

export interface AdminRoutesOptions {
  resolveStaffGrant?: (userId: string) => Promise<StaffGrant | null>
  authenticateIam?: typeof authenticateStaffIam
}

const auditDateSchema = z.string().datetime({ offset: true }).or(z.string().date())
const auditQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    actor_id: z.string().max(128).optional(),
    source_channel: z.enum(auditChannels).optional(),
    outcome: z.enum(auditOutcomes).optional(),
    http_method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).optional(),
    from: auditDateSchema.optional(),
    to: auditDateSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(2147483647).default(0),
  })
  .strict()

function sendShortLinkError(reply: FastifyReply, error: unknown) {
  if (error instanceof ContractValidationError) {
    return reply.code(error.httpStatus).send(error.toJSON())
  }
  if (error instanceof CustomizationError) {
    return reply.code(error.httpStatus).send({ code: error.code, message: error.message })
  }
  if ((error as { code?: string } | null)?.code === '23505') {
    return reply.code(409).send({ code: 'CONFLICT', message: 'Resource or payment already exists' })
  }
  return reply.code(500).send({
    code: 'CUSTOMIZATION_UNAVAILABLE',
    message: 'Request could not be completed',
  })
}

function resolveShortLinkActor(expressReq: ExpressBridgeRequest) {
  const ctx = expressReq.auth_context
  const grant = expressReq.staff_grant
  if (!ctx?.actor_id || ctx.actor_type !== 'user') {
    throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
  }
  if (!grant) {
    throw new CustomizationError(403, 'FORBIDDEN', 'Staff access required')
  }
  return {
    id: ctx.actor_id,
    can_manage_short_links: grant.super_admin || grant.pages.includes('short-links'),
  }
}

export async function registerAdminRoutes(
  app: FastifyInstance,
  options: AdminRoutesOptions = {},
): Promise<void> {
  const resolveGrant = options.resolveStaffGrant ?? currentStaffGrant
  const runIamAuth = options.authenticateIam ?? authenticateStaffIam

  // Admin domain boundary: mandatory authenticateStaffIam + active staff grant + RBAC.
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return

    const pathname = extractPathname(request.raw.url ?? request.url)
    const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname

    // Mirror middlewares.ts privateAccountHeaders on customer-profiles, r2-media-upload,
    // unified-orders, and order-media/pds-logs before auth checks so even 401/403 responses
    // stay private/no-store.
    if (
      /^\/admin\/(?:customer-profiles|r2-media-upload|unified-orders|order-media\/pds-logs)(?:\/|$)/i.test(
        normalizedPath,
      )
    ) {
      reply.header('cache-control', 'private, no-store, max-age=0')
      reply.header('pragma', 'no-cache')
    }
    // Mirror middlewares.ts privateStoreHeaders on /admin/tracking/inquiry-summary before auth.
    if (/^\/admin\/tracking\/inquiry-summary$/i.test(normalizedPath)) {
      reply.header('cache-control', 'no-store')
      reply.header('referrer-policy', 'no-referrer')
    }

    const expressReq = getExpressRequest(request)
    const expressRes = createExpressResponse(reply)

    const shouldContinue = await runExpressMiddleware(runIamAuth, expressReq, expressRes)
    if (!shouldContinue || reply.sent) return reply

    // Mirror adminIntegrationAccess strict IAM-only rules for customer-profiles & preview-codes.
    if (/^\/admin\/customer-profiles(?:\/|$)/i.test(normalizedPath) && !staffIam(expressReq)) {
      return reply.code(401).send({ code: 'IAM_LOGIN_REQUIRED' })
    }
    if (normalizedPath === '/admin/customer-tools/preview-codes' && !staffIam(expressReq)) {
      reply.header('cache-control', 'private, no-store')
      reply.header('referrer-policy', 'no-referrer')
      return reply.code(403).send({ code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
    }

    // Mirror Express adminIntegrationAccess: allow CRM S2S requests that already passed
    // root crmIntegrationAccess (X-D4U-Integration-Key + CRM path/method whitelist).
    if (crmPrincipal(expressReq)) {
      return
    }

    const ctx = expressReq.auth_context
    if (!ctx?.actor_id || ctx.actor_type !== 'user') {
      return reply.code(401).send({
        type: 'unauthorized',
        message: 'Administrator sign-in is required',
      })
    }

    if (iamEnabled() && staffIam(expressReq)?.context !== ctx) {
      return reply.code(401).send({
        code: 'IAM_LOGIN_REQUIRED',
        message: 'Sign in with IAM',
      })
    }

    const grant = await resolveGrant(ctx.actor_id)
    expressReq.staff_grant = grant

    if (!allowsStaffRequest(grant, expressReq.method, expressReq.originalUrl)) {
      return reply.code(403).send({
        type: 'forbidden',
        message: 'This account has not been assigned access to this page or action.',
      })
    }
  })

  // --- Step 2A Admin Pilot Routes ---

  // 1. GET /admin/sms-consent-submissions
  app.get('/admin/sms-consent-submissions', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    reply.header('referrer-policy', 'no-referrer')

    const query = (request.query ?? {}) as Record<string, unknown>
    const limit = query.limit ?? '20'
    const offset = query.offset ?? '0'
    const q = query.q ?? ''

    if (
      typeof limit !== 'string' ||
      !/^\d+$/.test(limit) ||
      +limit < 1 ||
      +limit > 100 ||
      typeof offset !== 'string' ||
      !/^\d+$/.test(offset) ||
      !Number.isSafeInteger(+offset) ||
      typeof q !== 'string' ||
      q.length > 190 ||
      /[\x00-\x1f]/.test(q)
    ) {
      return reply.code(400).send({
        code: 'INVALID_QUERY',
        message: 'Invalid search or pagination.',
      })
    }

    try {
      return reply.send(await smsConsentService().search(q.trim(), +limit, +offset))
    } catch {
      return reply.code(503).send({
        code: 'SEARCH_UNAVAILABLE',
        message: 'Unable to retrieve submissions.',
      })
    }
  })

  // 2. GET /admin/staff/audit-logs
  app.get('/admin/staff/audit-logs', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')

    const expressReq = getExpressRequest(request)
    const iam = staffIam(expressReq)
    if (
      !iam ||
      iam.context !== expressReq.auth_context ||
      expressReq.staff_grant?.super_admin !== true
    ) {
      return reply.code(403).type('text/plain; charset=utf-8').send('Forbidden')
    }

    const parsed = auditQuerySchema.safeParse(request.query ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ code: 'INVALID_AUDIT_FILTER' })
    }

    const { q, from, to, limit, offset, ...filters } = parsed.data
    const values: unknown[] = []
    const terms = Object.entries(filters).map(([key, value]) => `${key}=$${values.push(value)}`)
    if (from) terms.push(`occurred_at >= $${values.push(from)}`)
    if (to) terms.push(`occurred_at <= $${values.push(to)}`)
    if (q) {
      const param = `$${values.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%')}`
      terms.push(
        `(${['actor_name', 'actor_id', 'resource_id', 'action']
          .map(col => `${col} ILIKE ${param}`)
          .join(' OR ')})`,
      )
    }

    const base =
      ' FROM public.d4u_staff_audit_log' + (terms.length ? ' WHERE ' + terms.join(' AND ') : '')
    const {
      rows: [page],
    } = await sharedPool().query<{ count: number; logs: StaffAuditPage['logs'] }>(
      `SELECT (SELECT count(*)::int ${base}) AS count,
        COALESCE((SELECT json_agg(log) FROM (SELECT * ${base} ORDER BY occurred_at DESC,id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}) log),'[]') AS logs`,
      [...values, limit, offset],
    )
    return reply.send({
      logs: page.logs,
      count: page.count,
      limit,
      offset,
    } satisfies StaffAuditPage)
  })

  // 3. GET /admin/short-links
  app.get('/admin/short-links', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const expressReq = getExpressRequest(request)
      const actor = resolveShortLinkActor(expressReq)
      const query = (request.query ?? {}) as Record<string, unknown>
      const input = actor.can_manage_short_links ? query : { ...query, namespace: 'p' }
      return reply.code(200).send(await listShortLinks(input))
    } catch (error) {
      return sendShortLinkError(reply, error)
    }
  })

  // 4. POST /admin/short-links
  app.post('/admin/short-links', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const expressReq = getExpressRequest(request)
      const actor = resolveShortLinkActor(expressReq)
      const body = request.body ?? {}
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new CustomizationError(400, 'INVALID_BODY', 'Expected a JSON object')
      }
      return reply.code(201).send(await createShortLink(body, actor.id))
    } catch (error) {
      return sendShortLinkError(reply, error)
    }
  })

  // 5. POST /admin/short-links/:namespace/:code/revoke
  app.post<{ Params: { namespace: string; code: string } }>(
    '/admin/short-links/:namespace/:code/revoke',
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      try {
        const expressReq = getExpressRequest(request)
        resolveShortLinkActor(expressReq)
        const pgOnlyRuntime = {
          transaction: runPgTransaction,
        } as unknown as CustomizationRuntime
        return reply
          .code(200)
          .send(await revokeShortLink(pgOnlyRuntime, request.params.namespace, request.params.code))
      } catch (error) {
        return sendShortLinkError(reply, error)
      }
    },
  )

  // --- Step 2B-1 Pure PG Admin Core Domains ---
  await app.register(registerAdminProductsRoutes)
  await registerAdminStaffAccessRoutes(app)
  await registerAdminCommsRoutes(app)
  await registerAdminCustomerRoutes(app)
  await registerAdminOrderProgressRoutes(app)
  await registerAdminR2UploadRoutes(app)

  // --- Step 2B-2 Pure PG Standard Admin IAM Domains ---
  await registerAdminUnifiedOrdersRoutes(app)
  await registerAdminTrackingRoutes(app)
  await registerAdminOrderMediaLogsRoute(app)

  // --- Step 3B Pure PG Admin Invoice & Payment Bills Read/PDF Domains ---
  await registerAdminPaymentBillsRoutes(app)
  await registerAdminInvoicesRoutes(app)

  // --- Step 3C Pure PG Admin Ops/Reconciliation/Management Domains ---
  await registerAdminStep3cRoutes(app)

  // --- Step 3D Pure PG Admin Custom Orders, Payment Cards, Shipping Bills & Order Center ---
  await registerAdminCustomOrdersRoutes(app)
  await registerAdminOrderCenterRoutes(app)
}
