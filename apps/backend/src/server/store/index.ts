import { registerStoreContentRoutes } from './content'
import { registerStoreCatalogRoutes } from './catalog'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { sharedPool } from '../../db/pool'
import { accountIp } from '../../lib/account-rate-limit'
import { ContactChannelsError, readPublicContactChannels } from '../../lib/contact-channels'
import { guestFavoriteLimits } from '../../lib/guest-favorites-http'
import { limitProgress } from '../../lib/order-progress-http'
import { limitSmsConsentRequest } from '../../lib/sms-consent-http'
import { catalogContext } from '../../lib/storefront-catalog-detail'
import { limitTrackingIp } from '../../lib/tracking/store-http'
import { accountDatabase } from '../../modules/customer-account/database'
import { AccountError } from '../../modules/customer-account/errors'
import { resolveProgressLink } from '../../modules/customer-account/order-progress'
import type { Connection } from '../../modules/customization/store'
import { legacyContentService } from '../../modules/legacy-content'
import {
  guestTokenHash,
  issueGuestSession,
  listGuestFavorites,
  updateGuestFavorite,
} from '../../modules/legacy-content/guest-favorites'
import { smsConsentService } from '../../modules/sms-consent'
import { storiesService } from '../../modules/stories/service'
import {
  AccountInputError,
  SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ERRORS,
  SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  SMS_CONSENT_SUCCESS_WITH_SMS,
  accountInput,
  guestFavoriteTokenHeader,
  liveChatOrderRequired,
  accountInvalidCredentials,
  validateSmsConsentSubmission,
  type AccountRateLimited,
  type SmsConsentSubmissionResponse,
} from '../../shared/contracts'
import { StoryPlacementSchema } from '../../shared/contracts/stories'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressMiddleware,
} from '../core/express-bridge'
import {
  PUBLISHABLE_KEY_HEADER,
  createPublishableKeyValidator,
  type PublishableKeyContext,
  type PublishableKeyQueryRunner,
} from '../core/publishable-key'
import { registerAccountRoutes } from './account'
import { registerStoreCustomOrdersRoutes } from './custom-orders'
import { registerCustomerRoutes } from './customers'
import { registerStoreInvoicesRoutes } from './invoices'
import { registerStoreOrderCenterRoutes } from './order-center'
import { registerReviewUploadRoutes } from './review-uploads'
import { registerStoreStaffRoutes } from './staff'
import { registerStoreTrackingRoutes } from './tracking'

declare module 'fastify' {
  interface FastifyRequest {
    publishableKeyContext?: PublishableKeyContext
  }
}

export interface StoreRoutesOptions {
  publishableKeyValidator?: ReturnType<typeof createPublishableKeyValidator>
  db?: () => PublishableKeyQueryRunner
  smsConsentRateLimiter?: (req: Parameters<typeof accountIp>[0]) => Promise<void>
  guestFavoritesRateLimiter?: ReturnType<typeof guestFavoriteLimits>
  progressRateLimiter?: typeof limitProgress
  trackingRateLimiter?: typeof limitTrackingIp
}

const RESTRICTED_STORE_FIELDS_PATTERN =
  /d4u_(?:custom|crm|customer)_|custom_orders?\b|crm_(?:contact_id|conversation_id|agent_id|channel)\b/i

const trackResolveSchema = z.object({ token: z.string().regex(/^pt_[A-Za-z0-9_-]{43}$/) }).strict()

const defaultGuestFavoriteLimit = guestFavoriteLimits()

function sendAccountError(reply: FastifyReply, error: AccountError) {
  if (error.code === liveChatOrderRequired.code) {
    return reply.code(403).send(liveChatOrderRequired)
  }
  if (error.code === accountInvalidCredentials.code) {
    return reply.code(401).send(accountInvalidCredentials)
  }
  if (error.status === 429) {
    const body: AccountRateLimited = {
      code: 'RATE_LIMITED',
      retry_after_seconds: error.retryAfter ?? 60,
    }
    reply.header('retry-after', String(body.retry_after_seconds))
    return reply.code(429).send(body)
  }
  return reply.code(error.status).send({ code: error.code })
}

function guestFavoritesTransaction<T>(run: (tx: Connection) => Promise<T>): Promise<T> {
  return accountDatabase(sharedPool()).run(work => work.transaction(run))
}

function isCompressed(encoding: string | string[] | undefined): boolean {
  if (!encoding) return false
  const val = (Array.isArray(encoding) ? encoding[0] : encoding).trim().toLowerCase()
  return val.length > 0 && val !== 'identity'
}

export async function registerStoreRoutes(
  app: FastifyInstance,
  options: StoreRoutesOptions = {},
): Promise<void> {
  const publishableKeyValidator =
    options.publishableKeyValidator ?? createPublishableKeyValidator({ db: options.db })
  const checkSmsConsentRateLimit = options.smsConsentRateLimiter ?? limitSmsConsentRequest
  const checkGuestFavoritesLimit = options.guestFavoritesRateLimiter ?? defaultGuestFavoriteLimit
  const checkProgressLimit = options.progressRateLimiter ?? limitProgress

  // Store domain boundary: publishable API key + protected custom-order fields check.
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return

    const check = await publishableKeyValidator.validate(request.headers[PUBLISHABLE_KEY_HEADER])
    if (!check.ok) {
      return reply.code(check.status).send(check.body)
    }
    request.publishableKeyContext = check.context

    // The Express protectCustomOrderFields matcher excludes custom-orders, payment-cards, and account namespaces.
    const routeUrl = request.routeOptions.url ?? ''
    if (
      routeUrl.startsWith('/store/account/') ||
      routeUrl === '/store/custom-orders' ||
      routeUrl.startsWith('/store/custom-orders/') ||
      routeUrl.startsWith('/store/payment-cards/')
    )
      return
    const query = (request.query ?? {}) as Record<string, unknown>
    const fields = query.fields
    if (
      fields !== undefined &&
      (typeof fields !== 'string' || RESTRICTED_STORE_FIELDS_PATTERN.test(fields))
    ) {
      return reply.code(400).send({ code: 'INVALID_FIELDS', message: 'Unsupported Store fields' })
    }
  })

  // 1. GET /store/contact-channels
  app.get('/store/contact-channels', async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    try {
      return reply.send(await readPublicContactChannels())
    } catch (error) {
      if (error instanceof ContactChannelsError) {
        return reply.code(error.status).send({ code: error.code })
      }
      throw error
    }
  })

  // 2. GET /store/shared-wishlist/:token
  app.get<{ Params: { token: string } }>('/store/shared-wishlist/:token', async (request, reply) => {
    const token = request.params.token
    if (!/^[\da-f-]{36}$/i.test(token)) {
      return reply.code(404).send({ message: 'Share link not found' })
    }
    const [row] = await legacyContentService().listContentRecords({ key: `share:${token}` })
    if (!row || row.payload.expires_at < Date.now()) {
      return reply.code(404).send({ message: 'This share link has expired' })
    }
    return reply.send({ ids: row.payload.ids })
  })

  // 3. GET /store/stories/:placement
  app.get<{ Params: { placement: string } }>('/store/stories/:placement', async (request, reply) => {
    const placement = StoryPlacementSchema.safeParse(request.params.placement)
    if (!placement.success) {
      return reply.code(404).send({ code: 'UNKNOWN_PLACEMENT' })
    }
    return reply.send(await storiesService().store(placement.data))
  })

  // 4. POST /store/sms-consent (scoped plugin for 8 KiB body limit & safe parser error redaction)
  await app.register(async smsApp => {
    smsApp.setErrorHandler((error, _request, reply) => {
      reply.header('cache-control', 'no-store')
      reply.header('referrer-policy', 'no-referrer')
      const statusCode = (error as { statusCode?: number }).statusCode
      if (statusCode === 413) {
        return reply.code(413).send({
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds 8 KiB limit.',
        })
      }
      if (statusCode && statusCode >= 400 && statusCode < 500) {
        return reply.code(400).send({
          code: 'INVALID_BODY',
          message: SMS_CONSENT_ERRORS.INVALID_BODY,
        })
      }
      return reply.code(503).send({
        code: 'SUBMISSION_UNAVAILABLE',
        message: 'Unable to save your submission. Please try again.',
      })
    })

    smsApp.post(
      '/store/sms-consent',
      {
        bodyLimit: 8 * 1024,
        preParsing: async (request, reply) => {
          reply.header('cache-control', 'no-store')
          reply.header('referrer-policy', 'no-referrer')
          try {
            await checkSmsConsentRateLimit(request.raw)
          } catch (error) {
            if (error instanceof AccountError && error.status === 429) {
              reply.header('retry-after', String(error.retryAfter))
              return reply.code(429).send({
                code: 'RATE_LIMITED',
                message: SMS_CONSENT_ERRORS.RATE_LIMITED,
                retry_after_seconds: error.retryAfter,
              })
            }
            throw error
          }
        },
      },
      async (request, reply) => {
        reply.header('cache-control', 'no-store')
        reply.header('referrer-policy', 'no-referrer')

        const result = validateSmsConsentSubmission(request.body)
        if (!result.ok) {
          return reply.code(400).send({ code: result.code, message: result.message })
        }

        let id: string | null = null
        if (!result.honeypot) {
          try {
            const ua = Array.isArray(request.headers['user-agent'])
              ? request.headers['user-agent'][0]
              : request.headers['user-agent']
            id = await smsConsentService().record(result.value, accountIp(request.raw), ua)
          } catch {
            return reply.code(503).send({
              code: 'SUBMISSION_UNAVAILABLE',
              message: 'Unable to save your submission. Please try again.',
            })
          }
        }

        const sms_consent = result.honeypot ? result.sms_consent : result.value.sms_consent
        const response: SmsConsentSubmissionResponse = {
          ok: true,
          id,
          sms_consent,
          consent_copy_version: SMS_CONSENT_COPY_VERSION,
          message: sms_consent
            ? SMS_CONSENT_SUCCESS_WITH_SMS
            : SMS_CONSENT_SUCCESS_WITHOUT_SMS,
        }
        return reply.code(201).send(response)
      },
    )
  })

  // 5. GET /store/catalog/context (pure PG replacement for pricing-coupled store routes)
  app.get('/store/catalog/context', async (request, reply) => {
    const channels = request.publishableKeyContext?.sales_channel_ids
    if (!channels?.length) {
      return reply.code(403).send({ code: 'SALES_CHANNEL_REQUIRED' })
    }
    const context = await catalogContext(channels, { fresh: true })
    return context
      ? reply.send(context)
      : reply.code(404).send({ code: 'CATALOG_CONTEXT_NOT_FOUND' })
  })

  await app.register(registerStoreCatalogRoutes)
  await app.register(registerStoreContentRoutes)
  await app.register(registerAccountRoutes)
  await app.register(registerCustomerRoutes)
  await app.register(registerReviewUploadRoutes)
  await app.register(registerStoreInvoicesRoutes)
  await app.register(registerStoreStaffRoutes)
  await app.register(registerStoreCustomOrdersRoutes)
  await app.register(registerStoreOrderCenterRoutes)

  // 6. /store/tracking/* pure PG routes (GET config + POST behavior and events)
  await registerStoreTrackingRoutes(app, {
    trackingRateLimiter: options.trackingRateLimiter,
  })

  // 7. GET/POST /store/guest-favorites & POST /store/guest-favorites/session (pure PG, 2 KiB limit)
  await app.register(async favApp => {
    const handleGuestFavorite = (operation: 'issue' | 'list' | 'update') => {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        reply.header('cache-control', 'private, no-store')
        reply.header('pragma', 'no-cache')
        try {
          const context = request.publishableKeyContext
          if (!context?.key || !context.sales_channel_ids?.length) {
            throw new AccountError(403, 'SALES_CHANNEL_REQUIRED')
          }
          if (request.headers.origin !== undefined) {
            throw new AccountError(403, 'FORBIDDEN')
          }
          const ip = accountIp(request.raw)
          if (operation === 'issue') {
            await checkGuestFavoritesLimit(ip, operation)
            accountInput.empty(request.body)
            return reply.code(201).send(await guestFavoritesTransaction(issueGuestSession))
          }
          const hash = guestTokenHash(request.headers[guestFavoriteTokenHeader])
          if (operation === 'update') {
            const input = accountInput.guestFavorite(request.body)
            await checkGuestFavoritesLimit(ip, operation, hash, input.product_id)
            return reply.send(
              await guestFavoritesTransaction(tx =>
                updateGuestFavorite(tx, hash, context.sales_channel_ids, input),
              ),
            )
          }
          await checkGuestFavoritesLimit(ip, operation, hash)
          return reply.send(await guestFavoritesTransaction(tx => listGuestFavorites(tx, hash)))
        } catch (error) {
          if (error instanceof AccountInputError) {
            return reply.code(400).send({ code: 'INVALID_INPUT' })
          }
          if (error instanceof AccountError) {
            return sendAccountError(reply, error)
          }
          return reply.code(503).send({ code: 'FAVORITES_UNAVAILABLE' })
        }
      }
    }

    favApp.addHook('onRequest', async (_request, reply) => {
      reply.header('cache-control', 'private, no-store, max-age=0')
      reply.header('pragma', 'no-cache')
    })

    favApp.get('/store/guest-favorites', handleGuestFavorite('list'))
    favApp.post('/store/guest-favorites', { bodyLimit: 2 * 1024 }, handleGuestFavorite('update'))
    favApp.post('/store/guest-favorites/session', { bodyLimit: 2 * 1024 }, handleGuestFavorite('issue'))
  })

  // 8. POST /store/track/resolve (Step 2B-1 pure PG: 2 KiB JSON, inflate: false, redacted parser errors, limitProgress)
  // Note: POST /store/track/confirm stays in Express (issueFlowCard uses Modules.PRODUCT + Query graph).
  await app.register(async trackApp => {
    trackApp.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, _body, done) => {
      done(null, undefined)
    })

    trackApp.setErrorHandler((error, _request, reply) => {
      reply.header('cache-control', 'private, no-store')
      reply.header('referrer-policy', 'no-referrer')
      const statusCode = (error as { statusCode?: number; status?: number }).statusCode
        ?? (error as { status?: number }).status
      return reply.code(statusCode === 413 ? 413 : 400).send({ code: 'INVALID_BODY' })
    })

    trackApp.post(
      '/store/track/resolve',
      {
        bodyLimit: 2 * 1024,
        preParsing: async (request, reply) => {
          reply.header('cache-control', 'private, no-store')
          reply.header('referrer-policy', 'no-referrer')
          if (isCompressed(request.headers['content-encoding'])) {
            return reply.code(400).send({ code: 'INVALID_BODY' })
          }
        },
        preHandler: async (request, reply) => {
          const expressReq = getExpressRequest(request)
          const expressRes = createExpressResponse(reply)
          expressReq.body = request.body
          const shouldContinue = await runExpressMiddleware(checkProgressLimit, expressReq, expressRes)
          if (!shouldContinue || reply.sent) return reply
        },
      },
      async (request, reply) => {
        reply.header('cache-control', 'private, no-store')
        reply.header('referrer-policy', 'no-referrer')
        const expressReq = getExpressRequest(request)
        const parsed = trackResolveSchema.safeParse(request.body)
        if (
          !expressReq.is('application/json') ||
          Object.keys(expressReq.query).length ||
          !parsed.success
        ) {
          return reply.code(400).send({ code: 'INVALID_REQUEST' })
        }
        try {
          const result = await resolveProgressLink(sharedPool(), parsed.data.token)
          return reply.code(result.status === 'not_found' ? 404 : 200).send(result)
        } catch {
          return reply.code(503).send({ code: 'PROGRESS_UNAVAILABLE' })
        }
      },
    )
  })
}
