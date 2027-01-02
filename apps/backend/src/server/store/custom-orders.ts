import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { sharedPool } from '../../db/pool'
import { pgCustomizationRuntime } from '../../adapters/pg-customization-acl'
import { limitSelfServeDeposits } from '../../lib/account-http'
import { requestLimiter } from '../../lib/account-rate-limit'
import { paymentIp } from '../../lib/client-ip'
import { paymentCardPolicy } from '../../lib/custom-payment-policy'
import {
  cardDetail,
  detail,
  list,
  pgEndpoint,
  sessionFields,
} from '../../lib/customization-http-core'
import { limitPaymentReturns } from '../../lib/payment-return-limit'
import { AccountError } from '../../modules/customer-account/errors'
import { CustomizationError } from '../../modules/customization/store'
import { withGatewayBudget } from '../../modules/payment-shared/gateway-budget'
import { sha256 } from '../../modules/payment-shared/security'
import {
  assertGuestDepositRequest,
  ContractValidationError,
  SELF_SERVE_DEPOSIT_FIELDS,
} from '../../shared/contracts'
import { reviewCustomArtifact } from '../../workflows/customization/fulfillment'
import { createPaymentIntent, dispatchWallet } from '../../workflows/customization/intents'
import {
  issueSelfServeDeposit,
  startSelfServeDeposit,
} from '../../workflows/customization/self-serve-deposit'
import { requireCustomerBearer } from '../core/customer-auth'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

const guestDepositLimit = requestLimiter()

function isCompressed(encoding: string | string[] | undefined): boolean {
  if (!encoding) return false
  const val = (Array.isArray(encoding) ? encoding[0] : encoding).trim().toLowerCase()
  return val.length > 0 && val !== 'identity'
}

async function privateStoreHeaders(_request: FastifyRequest, reply: FastifyReply) {
  reply.header('cache-control', 'no-store')
  reply.header('referrer-policy', 'no-referrer')
}

/**
 * Step 3D pure-PG Store customization, payment-card, and guest-deposit routes
 * (8 path entries / 8 method+path endpoints).
 * Mounted inside `registerStoreRoutes` (publishable API key already validated).
 *
 * Honestly retained on Express (zero fake `req.scope` — can trigger `promoteDraftToMedusaOrder`
 * when `CUSTOM_NATIVE_ANCHOR_ENABLED=true`):
 * - POST /store/custom-orders/:id/payments
 * - POST /store/custom-orders/payment-intents/:id/capture
 * - POST /store/payment-cards/:token/intents
 * - POST /store/payment-cards/:token/payment-intents
 * - POST /store/payment-cards/:token/payment-intents/:intentId/capture
 * - POST /store/payment-cards/:token/payment-intents/:intentId/status
 * - POST /store/payment-cards/returns/confirm
 */
export async function registerStoreCustomOrdersRoutes(app: FastifyInstance): Promise<void> {
  // 1. /store/custom-orders/* (5 endpoints; Customer Bearer + validateAccountAccess + privateStoreHeaders + gateway budget)
  await app.register(async customApp => {
    customApp.addHook('onRequest', privateStoreHeaders)

    const customList = pgEndpoint('customer', list)
    const customDetail = pgEndpoint('customer', detail)
    const customReview = pgEndpoint(
      'customer',
      reviewCustomArtifact,
      200,
      new Set(['decision', 'review_note']),
    )
    const customCreateIntent = pgEndpoint('customer', createPaymentIntent, 201, sessionFields)
    const customSelfServeDeposit = pgEndpoint(
      'customer',
      startSelfServeDeposit,
      201,
      new Set(SELF_SERVE_DEPOSIT_FIELDS),
    )

    const runBudgeted = (handler: any) => async (request: FastifyRequest, reply: FastifyReply) => {
      await withGatewayBudget(() => runExpressHandler(handler, request, reply))
    }

    customApp.get('/store/custom-orders', { preHandler: requireCustomerBearer }, runBudgeted(customList))
    customApp.get('/store/custom-orders/:id', { preHandler: requireCustomerBearer }, runBudgeted(customDetail))
    customApp.post(
      '/store/custom-orders/:id/artifacts/:artifactId/review',
      { preHandler: requireCustomerBearer },
      runBudgeted(customReview),
    )
    customApp.post(
      '/store/custom-orders/:id/payment-intents',
      { preHandler: requireCustomerBearer },
      runBudgeted(customCreateIntent),
    )
    customApp.post(
      '/store/custom-orders/self-serve-deposit',
      {
        bodyLimit: 8 * 1024,
        preHandler: async (request, reply) => {
          await requireCustomerBearer(request, reply)
          if (reply.sent) return reply
          const expressReq = getExpressRequest(request)
          const expressRes = createExpressResponse(reply)
          expressReq.body = request.body
          const ok = await runExpressMiddleware(limitSelfServeDeposits, expressReq, expressRes)
          if (!ok || reply.sent) return reply
        },
      },
      runBudgeted(customSelfServeDeposit),
    )
  })

  // 2. /store/payment-cards/* (2 pure-PG endpoints: GET /:token & POST /:token/payment-intents/:intentId/dispatch)
  await app.register(async cardApp => {
    cardApp.addHook('onRequest', privateStoreHeaders)

    const cardView = pgEndpoint('card', async (rt, command) => ({
      ...(await cardDetail(rt, command)),
      payment_policy: await paymentCardPolicy(),
    }))
    const cardDispatch = pgEndpoint('card', dispatchWallet, 200, new Set(['return_ref']))

    cardApp.get('/store/payment-cards/:token', async (request, reply) => {
      await withGatewayBudget(() => runExpressHandler(cardView as any, request, reply))
    })

    cardApp.post(
      '/store/payment-cards/:token/payment-intents/:intentId/dispatch',
      {
        bodyLimit: 2 * 1024,
        preHandler: async (request, reply) => {
          const expressReq = getExpressRequest(request)
          const expressRes = createExpressResponse(reply)
          expressReq.body = request.body
          const ok = await runExpressMiddleware(limitPaymentReturns, expressReq, expressRes)
          if (!ok || reply.sent) return reply
        },
      },
      async (request, reply) => {
        await withGatewayBudget(() => runExpressHandler(cardDispatch as any, request, reply))
      },
    )
  })

  // 3. POST /store/guest-deposits (8 KiB JSON, inflate: false, IP/email/session rate-limit, privateStoreHeaders)
  await app.register(async guestApp => {
    guestApp.addHook('onRequest', privateStoreHeaders)

    guestApp.setErrorHandler((error, _request, reply) => {
      reply.header('cache-control', 'no-store')
      reply.header('referrer-policy', 'no-referrer')
      const status = (error as { statusCode?: number }).statusCode
      if (status === 413) {
        return reply.code(413).send({ code: 'PAYLOAD_TOO_LARGE' })
      }
      if (status && status >= 400 && status < 500) {
        return reply.code(status).send({ code: 'INVALID_BODY' })
      }
      return reply.code(503).send({ code: 'DEPOSIT_UNAVAILABLE' })
    })

    guestApp.post(
      '/store/guest-deposits',
      {
        bodyLimit: 8 * 1024,
        preParsing: async (request, reply) => {
          if (isCompressed(request.headers['content-encoding'])) {
            return reply.code(415).send({ code: 'UNSUPPORTED_ENCODING' })
          }
        },
      },
      async (request, reply) => {
        reply.header('cache-control', 'no-store')
        reply.header('referrer-policy', 'no-referrer')
        const expressReq = getExpressRequest(request)
        try {
          const session = expressReq.get('x-d4u-deposit-session')
          if (expressReq.get('origin') || !session || !/^[A-Za-z0-9_-]{43}$/.test(session)) {
            return reply.code(403).send({ code: 'FORBIDDEN' })
          }
          const { email, ...depositReq } = assertGuestDepositRequest(
            request.body,
            request.headers['idempotency-key'],
          )
          await guestDepositLimit(
            [
              ['guest-deposit:ip:' + (paymentIp(expressReq as any) || 'unknown'), 30],
              ['guest-deposit:email:' + sha256(email), 10],
              ['guest-deposit:session:' + sha256(session), 12],
            ],
            'guest-deposit:replay:' +
              sha256(JSON.stringify([session, depositReq.idempotency_key, email, depositReq])),
          )
          const result = await issueSelfServeDeposit(
            pgCustomizationRuntime({ pool: sharedPool() }),
            depositReq,
            { email, session },
            request.publishableKeyContext?.sales_channel_ids ?? [],
          )
          return reply.code(201).send(result)
        } catch (error) {
          if (error instanceof AccountError && error.status === 429) {
            reply.header('retry-after', String(error.retryAfter ?? 60))
            return reply.code(429).send({ code: 'RATE_LIMITED' })
          }
          if (error instanceof ContractValidationError) {
            return reply.code(error.httpStatus).send({ code: error.code })
          }
          if (
            error instanceof CustomizationError &&
            ['NOT_FOUND', 'CARD_EXPIRED', 'PAYMENT_CONFLICT'].includes(error.code)
          ) {
            return reply.code(error.httpStatus).send({ code: error.code })
          }
          return reply.code(503).send({ code: 'DEPOSIT_UNAVAILABLE' })
        }
      },
    )
  })
}
