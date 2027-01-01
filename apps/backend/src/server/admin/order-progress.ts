import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { createPgSnapshotReader, runPgTransaction } from '../../db/pg-reader'
import { sharedPool } from '../../db/pool'
import { resolveOrEnsureCustomerPg } from '../../lib/auth/pg-customer-master'
import { denyTransition, FlowTransitionError, requireProgressPayment } from '../../lib/flow-transition-guards'
import {
  issueProgressLink,
  listProgressLinks,
  progressInput,
  revokeProgressLink,
  searchProgressCustomers,
} from '../../modules/customer-account/order-progress'
import { dismissProgressQueue } from '../../modules/customer-account/progress-queue'
import { listProgressQueue } from '../../modules/customer-account/progress-queue-read'
import { progressCustomerOrders } from '../../modules/customer-account/progress-read'
import {
  CustomizationError,
  type CustomizationRuntime,
} from '../../modules/customization/store'
import {
  ContractValidationError,
  orderProgressFocusStages,
} from '../../shared/contracts'
import { createExpressResponse, getExpressRequest } from '../core/express-bridge'

const linkFiltersSchema = z.object({
  customer_no: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^(?:CUS[A-Z0-9_-]+|WEB_[A-F0-9]+)$/)
    .max(128)
    .optional(),
  status: z.enum(['active', 'revoked', 'expired', 'all']).optional(),
  q: z.string().trim().max(256).optional(),
})

const queueQuerySchema = z
  .object({
    status: z.enum(['pending', 'notified', 'confirmed', 'all']).optional(),
    bucket: z.enum(['all', ...orderProgressFocusStages]).optional(),
    q: z.string().trim().max(256).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict()

function sendCustomizationError(reply: FastifyReply, error: unknown) {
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

function hasPositiveAmount(item: unknown) {
  const fields = item as { amount_cents?: unknown; next_amount_cents?: unknown }
  return [fields?.amount_cents, fields?.next_amount_cents].some(
    value => (typeof value === 'number' || typeof value === 'string') && Number(value) > 0,
  )
}

export async function registerAdminOrderProgressRoutes(app: FastifyInstance): Promise<void> {
  // The parent Admin plugin has already verified IAM and the grant for this exact URL.
  for (const path of ['/admin/order-progress', '/admin/order-progress-links']) {
    app.post(path, { bodyLimit: 16 * 1024 }, async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      const req = getExpressRequest(request)
      try {
        const actor = req.auth_context
        if (actor?.actor_type !== 'user' || !actor.actor_id) {
          throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
        }
        const body = request.body ?? {}
        if (typeof body !== 'object' || Array.isArray(body)) {
          throw new CustomizationError(400, 'INVALID_BODY', 'Expected a JSON object')
        }
        const parsed = progressInput.safeParse({ ...body, created_by: actor.actor_id })
        if (!parsed.success) {
          // Conflicting aliases and out-of-schema amounts must still hit the policy guard.
          const { items } = body as { items?: unknown }
          if (hasPositiveAmount(body) || (Array.isArray(items) && items.some(hasPositiveAmount))) {
            requireProgressPayment()
          }
          throw new CustomizationError(400, 'INVALID_REQUEST', 'Select 1–20 products and valid milestone terms')
        }
        const db = sharedPool()
        const link = await issueProgressLink(db, parsed.data,
          input => resolveOrEnsureCustomerPg(db, input), runPgTransaction)
        return reply.code(201).send(link)
      } catch (error) {
        if (error instanceof FlowTransitionError) {
          return void denyTransition(req, createExpressResponse(reply) as any, error.reason)
        }
        return sendCustomizationError(reply, error)
      }
    })
  }

  // 1. GET /admin/order-progress-links
  app.get('/admin/order-progress-links', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const body = (request.query ?? {}) as Record<string, unknown>
      const limit = Number(body.limit ?? 20)
      const offset = Number(body.offset ?? 0)
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      ) {
        throw new CustomizationError(400, 'INVALID_PAGE', 'Invalid limit or offset')
      }
      const parsed = linkFiltersSchema.safeParse(body)
      if (!parsed.success) {
        throw new CustomizationError(400, 'INVALID_REQUEST', 'Check customer and status filters')
      }
      const reader = createPgSnapshotReader(sharedPool())
      return reply.code(200).send(await reader.snapshot(db => listProgressLinks(db, limit, offset, parsed.data)))
    } catch (error) {
      return sendCustomizationError(reply, error)
    }
  })

  // 2. GET /admin/order-progress-links/customers/search
  app.get('/admin/order-progress-links/customers/search', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const body = (request.query ?? {}) as Record<string, unknown>
      if (typeof body.q !== 'string' || !body.q.trim() || body.q.length > 256) {
        throw new CustomizationError(
          400,
          'INVALID_SEARCH',
          'Enter an email, CRM ID, CUS ID or order number',
        )
      }
      const reader = createPgSnapshotReader(sharedPool())
      return reply.code(200).send(await reader.snapshot(db => searchProgressCustomers(db, (body.q as string).trim())))
    } catch (error) {
      return sendCustomizationError(reply, error)
    }
  })

  // 3. GET /admin/order-progress-links/orders
  app.get('/admin/order-progress-links/orders', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const body = (request.query ?? {}) as Record<string, unknown>
      const no = typeof body.customer_no === 'string' ? body.customer_no.trim().toUpperCase() : ''
      if (!no || !/^(?:CUS[A-Z0-9_-]+|WEB_[A-F0-9]+)$/.test(no)) {
        throw new CustomizationError(400, 'INVALID_CUSTOMER', 'Select a customer number')
      }
      const reader = createPgSnapshotReader(sharedPool())
      return reply.code(200).send(await reader.snapshot(db => progressCustomerOrders(db, no)))
    } catch (error) {
      return sendCustomizationError(reply, error)
    }
  })

  // 4. POST /admin/order-progress-links/:id/revoke
  app.post<{ Params: { id: string } }>(
    '/admin/order-progress-links/:id/revoke',
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      try {
        const pgOnlyRuntime = {
          transaction: runPgTransaction,
        } as unknown as CustomizationRuntime
        return reply.code(200).send(await revokeProgressLink(pgOnlyRuntime, request.params.id))
      } catch (error) {
        return sendCustomizationError(reply, error)
      }
    },
  )

  // 5. GET /admin/order-progress-queue
  app.get('/admin/order-progress-queue', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      const parsed = queueQuerySchema.safeParse(request.query ?? {})
      if (!parsed.success) {
        throw new CustomizationError(400, 'INVALID_REQUEST', 'Check filters and pagination')
      }
      const reader = createPgSnapshotReader(sharedPool())
      return reply.code(200).send(await reader.snapshot(db => listProgressQueue(db, parsed.data)))
    } catch (error) {
      return sendCustomizationError(reply, error)
    }
  })

  // 6. POST /admin/order-progress-queue/:orderId/dismiss
  app.post<{ Params: { orderId: string } }>(
    '/admin/order-progress-queue/:orderId/dismiss',
    async (request, reply) => {
      reply.header('cache-control', 'private, no-store')
      try {
        const expressReq = getExpressRequest(request)
        const actorId = expressReq.auth_context?.actor_id
        if (!actorId || expressReq.auth_context?.actor_type !== 'user') {
          throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
        }
        return reply
          .code(200)
          .send(await dismissProgressQueue(sharedPool(), request.params.orderId, actorId))
      } catch (error) {
        return sendCustomizationError(reply, error)
      }
    },
  )
}
