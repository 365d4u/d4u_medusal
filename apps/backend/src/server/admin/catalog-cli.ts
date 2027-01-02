import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { catalogAccess, cliActor, requireCliStaffAuth } from '../../lib/catalog-cli/auth'
import { payRoute } from '../../lib/catalog-cli/pay'
import { bannerMediaRoute } from '../../lib/catalog-cli/banner-media'
import { pinsRoute } from '../../lib/catalog-cli/high-custom-pins'
import { categoryRoute } from '../../lib/catalog-cli/category'
import { status, audit, sample, refresh } from '../../lib/catalog-feeds/http'
import { catalogRoute, contentRoute } from '../../lib/catalog-cli/http'
import { landingRoute } from '../../lib/catalog-cli/landing'
import { storiesRoute } from '../../lib/catalog-cli/stories'
import {
  ContactChannelsError,
  saveHomepageSettings,
  websiteVersion,
} from '../../lib/contact-channels'
import { adminSlides } from '../../lib/homepage-banners'
import { contentRecord } from '../../lib/store-management'
import { attributions, events, replay as trackingReplay } from '../../lib/tracking/admin-http'
import { summary } from '../../lib/tracking/behavior-http'
import { channels, testEvent, updateChannel, updateSecret } from '../../lib/tracking/channel-http'
import {
  audit as trackingAudit,
  list as trackingRulesList,
  preview as trackingRulesPreview,
  publish as trackingRulesPublish,
  rollback as trackingRulesRollback,
  save as trackingRulesSave,
  schema as trackingSchema,
  validate as trackingRulesValidate,
} from '../../lib/tracking/rules-http'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressHandler,
  runExpressMiddleware,
} from '../core/express-bridge'

const CATEGORY_BODY_LIMIT = 256 * 1024
const MEDIA_BODY_LIMIT = 4 * 1024
const LANDING_BODY_LIMIT = 128 * 1024
const TRACKING_RULES_BODY_LIMIT = 256 * 1024
const PINS_BODY_LIMIT = 1024 * 1024
const STORIES_BODY_LIMIT = 2 * 1024 * 1024
const PAY_CLI_BODY_LIMIT = 64 * 1024

function bannersView(page: unknown) {
  return {
    slides: adminSlides(page),
    revision: websiteVersion(page),
    server_now: new Date().toISOString(),
  }
}

/**
 * Isolated top-level Fastify plugin for pure-PG `/admin/catalog-cli/*` content & ops
 * subdomains, including Step 5A catalog reads, product publication and content writes:
 * - `banners/*` (3 entries / 4 endpoints, incl. `banners/media/{prepare,complete}`)
 * - `stories/*` (11 entries / 12 endpoints)
 * - `high-custom-pins/*` (10 entries / 11 endpoints)
 * - `daily/*` (7 entries / 7 endpoints)
 * - `reviews/*` (7 entries / 8 endpoints)
 * - Landing drafts, category publication and catalog media
 * - Tracking including feed refresh, excluding event replay
 *
 * Security isolation contract (1:1 with `instrumentation.ts` & `src/api/middlewares.ts`):
 * - NEVER wrapped by standard Admin `authenticateStaffIam` Cookie auth or Admin RBAC.
 * - Root `staffAudit` enforces `acceptsCliVersion` (`D4U_CLI_MIN_VERSION` -> HTTP 426
 *   `CLI_UPGRADE_REQUIRED` + version headers + `Cache-Control: private, no-store`) and
 *   records all CLI requests in `d4u_staff_audit_log`.
 * - Root `crmIntegrationAccess` blocks `X-D4U-Integration-Key`.
 * - Plugin `preHandler` runs `[requireCliStaffAuth, catalogAccess]` after body parsing
 *   so body-aware RBAC (e.g. `stories/:placement/prepend` with `publish: true`) works 1:1.
 * - Pay routes remain on Express.
 */
export async function registerCatalogCliRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', async (request, reply) => {
    if (request.method === 'OPTIONS') return
    const expressReq = getExpressRequest(request)
    const expressRes = createExpressResponse(reply)
    expressReq.body = request.body

    const afterAuth = await runExpressMiddleware(requireCliStaffAuth, expressReq, expressRes)
    if (!afterAuth || reply.sent) return reply

    const afterAccess = await runExpressMiddleware(catalogAccess, expressReq, expressRes)
    if (!afterAccess || reply.sent) return reply
  })

  for (const [path, handler] of [
    ['whoami', catalogRoute('whoami')],
    ['taxonomy', catalogRoute('taxonomy')],
    ['storefront/config', landingRoute('config')],
    ['catalog/list', landingRoute('list')],
    ['catalog/products/:handle', landingRoute('product')],
    ['products/list', catalogRoute('list')],
    ['products/status', catalogRoute('status')],
    ['categories/schema', categoryRoute('schema')],
    ['categories/:handle/diff', categoryRoute('diff')],
    ['categories/:handle/history', categoryRoute('history')],
    ['categories/:handle/page', categoryRoute('page')],
    ['tracking/feeds/status', status],
    ['tracking/feeds/audit', audit],
    ['tracking/feeds/sample', sample],
  ] as const) {
    app.get('/admin/catalog-cli/' + path, async (request, reply) => {
      await runExpressHandler(handler, request, reply)
    })
  }
  for (const [path, handler, bodyLimit] of [
    ['categories/:handle/draft/:draftId/revoke', categoryRoute('revoke'), CATEGORY_BODY_LIMIT],
    ['categories/:handle/draft', categoryRoute('draft'), CATEGORY_BODY_LIMIT],
    ['categories/:handle/revalidate', categoryRoute('revalidate'), CATEGORY_BODY_LIMIT],
    ['categories/media/complete', categoryRoute('complete'), CATEGORY_BODY_LIMIT],
    ['categories/media/prepare', categoryRoute('prepare'), CATEGORY_BODY_LIMIT],
    ['landing/:id/refresh', landingRoute('refresh'), LANDING_BODY_LIMIT],
    ['landing/preview', landingRoute('preview'), LANDING_BODY_LIMIT],
    ['media/complete', catalogRoute('complete'), MEDIA_BODY_LIMIT],
    ['media/prepare', catalogRoute('prepare'), MEDIA_BODY_LIMIT],
    ['tracking/feeds/refresh', refresh, 100 * 1024],
    ['tracking/events/:id/replay', trackingReplay, 100 * 1024],
    ['products/upsert', catalogRoute('upsert'), 100 * 1024],
    ['products/publish', catalogRoute('publish'), 100 * 1024],
    ['categories/:handle/publish', categoryRoute('publish'), CATEGORY_BODY_LIMIT],
    ['categories/:handle/reset', categoryRoute('reset'), CATEGORY_BODY_LIMIT],
    ['categories/:handle/rollback', categoryRoute('rollback'), CATEGORY_BODY_LIMIT],
  ] as const) {
    app.post('/admin/catalog-cli/' + path, { bodyLimit }, (request, reply) => runExpressHandler(handler, request, reply))
  }
  app.post('/admin/catalog-cli/categories/:handle/validate', { bodyLimit: CATEGORY_BODY_LIMIT }, async (request, reply) => {
    await runExpressHandler(categoryRoute('validate'), request, reply)
  })
  app.post('/admin/catalog-cli/landing/validate', { bodyLimit: LANDING_BODY_LIMIT }, async (request, reply) => {
    await runExpressHandler(landingRoute('validate'), request, reply)
  })

  // --- 1. banners/* (3 entries / 4 endpoints) ---
  const bannerMediaPrepare = bannerMediaRoute('prepare')
  const bannerMediaComplete = bannerMediaRoute('complete')

  app.get('/admin/catalog-cli/banners', async (_request, reply) => {
    return reply.send(bannersView(await contentRecord('homepage_settings')))
  })

  app.post('/admin/catalog-cli/banners', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    const actor = cliActor(expressReq)
    if (!actor) {
      return reply.code(401).send({ code: 'UNAUTHORIZED' })
    }
    const body = request.body as { slides?: unknown; revision?: unknown } | undefined
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !Array.isArray(body.slides) ||
      typeof body.revision !== 'string' ||
      Object.keys(body).length !== 2
    ) {
      return reply.code(400).send({
        type: 'invalid_data',
        message: 'Provide slides and revision.',
      })
    }
    try {
      return reply.send(
        bannersView(await saveHomepageSettings({ slides: body.slides }, body.revision, actor.user_id)),
      )
    } catch (error) {
      if (error instanceof ContactChannelsError) {
        return reply.code(error.status).send({
          code: error.code,
          message: error.message,
          revision: error.revision,
        })
      }
      throw error
    }
  })

  app.post(
    '/admin/catalog-cli/banners/media/prepare',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(bannerMediaPrepare, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/banners/media/complete',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(bannerMediaComplete, request, reply)
    },
  )

  // --- 2. stories/* (11 entries / 12 endpoints) ---
  const storiesList = storiesRoute('list')
  const storiesPrepare = storiesRoute('prepare')
  const storiesComplete = storiesRoute('complete')
  const storiesGet = storiesRoute('get')
  const storiesDiff = storiesRoute('diff')
  const storiesDraft = storiesRoute('draft')
  const storiesRevoke = storiesRoute('revoke')
  const storiesHistory = storiesRoute('history')
  const storiesPrepend = storiesRoute('prepend')
  const storiesPublish = storiesRoute('publish')
  const storiesRollback = storiesRoute('rollback')
  const storiesValidate = storiesRoute('validate')

  app.get('/admin/catalog-cli/stories', async (request, reply) => {
    await runExpressHandler(storiesList, request, reply)
  })

  app.post(
    '/admin/catalog-cli/stories/media/prepare',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesPrepare, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/stories/media/complete',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesComplete, request, reply)
    },
  )

  app.get('/admin/catalog-cli/stories/:placement', async (request, reply) => {
    await runExpressHandler(storiesGet, request, reply)
  })

  app.get('/admin/catalog-cli/stories/:placement/diff', async (request, reply) => {
    await runExpressHandler(storiesDiff, request, reply)
  })

  app.put(
    '/admin/catalog-cli/stories/:placement/draft',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesDraft, request, reply)
    },
  )

  app.delete('/admin/catalog-cli/stories/:placement/draft', async (request, reply) => {
    await runExpressHandler(storiesRevoke, request, reply)
  })

  app.get('/admin/catalog-cli/stories/:placement/history', async (request, reply) => {
    await runExpressHandler(storiesHistory, request, reply)
  })

  app.post(
    '/admin/catalog-cli/stories/:placement/prepend',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesPrepend, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/stories/:placement/publish',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesPublish, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/stories/:placement/rollback',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesRollback, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/stories/:placement/validate',
    { bodyLimit: STORIES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(storiesValidate, request, reply)
    },
  )

  // --- 3. high-custom-pins/* (10 entries / 11 endpoints) ---
  const pinsList = pinsRoute('list')
  const pinsGet = pinsRoute('get')
  const pinsDiff = pinsRoute('diff')
  const pinsDraft = pinsRoute('draft')
  const pinsRevoke = pinsRoute('revoke')
  const pinsHistory = pinsRoute('history')
  const pinsPrepend = pinsRoute('prepend')
  const pinsPublish = pinsRoute('publish')
  const pinsReset = pinsRoute('reset')
  const pinsRollback = pinsRoute('rollback')
  const pinsValidate = pinsRoute('validate')

  app.get('/admin/catalog-cli/high-custom-pins', async (request, reply) => {
    await runExpressHandler(pinsList, request, reply)
  })

  app.get('/admin/catalog-cli/high-custom-pins/:scope', async (request, reply) => {
    await runExpressHandler(pinsGet, request, reply)
  })

  app.get('/admin/catalog-cli/high-custom-pins/:scope/diff', async (request, reply) => {
    await runExpressHandler(pinsDiff, request, reply)
  })

  app.put(
    '/admin/catalog-cli/high-custom-pins/:scope/draft',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsDraft, request, reply)
    },
  )

  app.delete('/admin/catalog-cli/high-custom-pins/:scope/draft', async (request, reply) => {
    await runExpressHandler(pinsRevoke, request, reply)
  })

  app.get('/admin/catalog-cli/high-custom-pins/:scope/history', async (request, reply) => {
    await runExpressHandler(pinsHistory, request, reply)
  })

  app.post(
    '/admin/catalog-cli/high-custom-pins/:scope/prepend',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsPrepend, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/high-custom-pins/:scope/publish',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsPublish, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/high-custom-pins/:scope/reset',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsReset, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/high-custom-pins/:scope/rollback',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsRollback, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/high-custom-pins/:scope/validate',
    { bodyLimit: PINS_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(pinsValidate, request, reply)
    },
  )

  // --- 4. daily/* (7 entries / 7 endpoints) ---
  const dailyList = contentRoute('daily', 'list')
  const dailyStatus = contentRoute('daily', 'status')
  const dailyUpsert = contentRoute('daily', 'upsert')
  const dailyPublish = contentRoute('daily', 'publish')
  const dailyUnpublish = contentRoute('daily', 'unpublish')
  const dailyMediaPrepare = contentRoute('daily', 'prepare')
  const dailyMediaComplete = contentRoute('daily', 'complete')

  app.get('/admin/catalog-cli/daily/list', async (request, reply) => {
    await runExpressHandler(dailyList, request, reply)
  })

  app.get('/admin/catalog-cli/daily/status', async (request, reply) => {
    await runExpressHandler(dailyStatus, request, reply)
  })

  app.post('/admin/catalog-cli/daily/upsert', async (request, reply) => {
    await runExpressHandler(dailyUpsert, request, reply)
  })

  app.post('/admin/catalog-cli/daily/publish', async (request, reply) => {
    await runExpressHandler(dailyPublish, request, reply)
  })

  app.post('/admin/catalog-cli/daily/unpublish', async (request, reply) => {
    await runExpressHandler(dailyUnpublish, request, reply)
  })

  app.post(
    '/admin/catalog-cli/daily/media/prepare',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(dailyMediaPrepare, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/daily/media/complete',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(dailyMediaComplete, request, reply)
    },
  )

  // --- 5. reviews/* (7 entries / 8 endpoints) ---
  const reviewsList = contentRoute('reviews', 'list')
  const reviewsStatus = contentRoute('reviews', 'status')
  const reviewsPolicy = contentRoute('reviews', 'policy')
  const reviewsSavePolicy = contentRoute('reviews', 'save-policy')
  const reviewsUpsert = contentRoute('reviews', 'upsert')
  const reviewsModerate = contentRoute('reviews', 'moderate')
  const reviewsMediaPrepare = contentRoute('reviews', 'prepare')
  const reviewsMediaComplete = contentRoute('reviews', 'complete')

  app.get('/admin/catalog-cli/reviews/list', async (request, reply) => {
    await runExpressHandler(reviewsList, request, reply)
  })

  app.get('/admin/catalog-cli/reviews/status', async (request, reply) => {
    await runExpressHandler(reviewsStatus, request, reply)
  })

  app.get('/admin/catalog-cli/reviews/policy', async (request, reply) => {
    await runExpressHandler(reviewsPolicy, request, reply)
  })

  app.post('/admin/catalog-cli/reviews/policy', async (request, reply) => {
    await runExpressHandler(reviewsSavePolicy, request, reply)
  })

  app.post('/admin/catalog-cli/reviews/upsert', async (request, reply) => {
    await runExpressHandler(reviewsUpsert, request, reply)
  })

  app.post('/admin/catalog-cli/reviews/moderate', async (request, reply) => {
    await runExpressHandler(reviewsModerate, request, reply)
  })

  app.post(
    '/admin/catalog-cli/reviews/media/prepare',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(reviewsMediaPrepare, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/reviews/media/complete',
    { bodyLimit: MEDIA_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(reviewsMediaComplete, request, reply)
    },
  )

  // --- 6. landing/* pure PG subset (4 entries / 4 endpoints) ---
  const landingSchema = landingRoute('schema')
  const landingGet = landingRoute('get')
  const landingStatus = landingRoute('status')
  const landingRevoke = landingRoute('revoke')

  app.get('/admin/catalog-cli/landing/schema', async (request, reply) => {
    await runExpressHandler(landingSchema, request, reply)
  })

  app.get('/admin/catalog-cli/landing/:id/status', async (request, reply) => {
    await runExpressHandler(landingStatus, request, reply)
  })

  app.post(
    '/admin/catalog-cli/landing/:id/revoke',
    { bodyLimit: LANDING_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(landingRevoke, request, reply)
    },
  )

  app.get('/admin/catalog-cli/landing/:id', async (request, reply) => {
    await runExpressHandler(landingGet, request, reply)
  })

  // --- 7. tracking/* pure PG subset (14 entries / 15 endpoints) ---
  // Tracking replay stays on Express.
  app.get('/admin/catalog-cli/tracking/attributions', async (request, reply) => {
    await runExpressHandler(attributions, request, reply)
  })

  app.get('/admin/catalog-cli/tracking/audit', async (request, reply) => {
    await runExpressHandler(trackingAudit, request, reply)
  })

  app.get('/admin/catalog-cli/tracking/channels', async (request, reply) => {
    await runExpressHandler(channels, request, reply)
  })

  app.put('/admin/catalog-cli/tracking/channels/:channel', async (request, reply) => {
    await runExpressHandler(updateChannel, request, reply)
  })

  app.put('/admin/catalog-cli/tracking/channels/:channel/secret', async (request, reply) => {
    await runExpressHandler(updateSecret, request, reply)
  })

  app.post('/admin/catalog-cli/tracking/channels/:channel/test-event', async (request, reply) => {
    await runExpressHandler(testEvent, request, reply)
  })

  app.get('/admin/catalog-cli/tracking/events', async (request, reply) => {
    await runExpressHandler(events, request, reply)
  })

  app.get('/admin/catalog-cli/tracking/rules', async (request, reply) => {
    await runExpressHandler(trackingRulesList, request, reply)
  })

  app.put(
    '/admin/catalog-cli/tracking/rules',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(trackingRulesSave, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/tracking/rules/validate',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(trackingRulesValidate, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/tracking/rules/preview',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(trackingRulesPreview, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/tracking/rules/publish',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(trackingRulesPublish, request, reply)
    },
  )

  app.post(
    '/admin/catalog-cli/tracking/rules/rollback',
    { bodyLimit: TRACKING_RULES_BODY_LIMIT },
    async (request, reply) => {
      await runExpressHandler(trackingRulesRollback, request, reply)
    },
  )

  app.get('/admin/catalog-cli/tracking/schema', async (request, reply) => {
    await runExpressHandler(trackingSchema, request, reply)
  })

  // Scoped plugin for /admin/catalog-cli/tracking/inquiry-summary with middlewares.ts error parity.
  await app.register(async summaryApp => {
    summaryApp.setErrorHandler((error, request, reply) => {
      reply.header('cache-control', 'no-store')
      reply.header('referrer-policy', 'no-referrer')
      const raw =
        (error as { statusCode?: number; status?: number }).statusCode ??
        (error as { status?: number }).status ??
        500
      const status = typeof raw === 'number' && raw >= 400 && raw < 500 ? raw : 500
      return reply.code(status).send({
        code:
          status === 403
            ? 'FORBIDDEN'
            : status === 401
              ? 'AUTH_REQUIRED'
              : status === 500
                ? 'TRACKING_UNAVAILABLE'
                : request.method === 'GET'
                  ? 'UNSUPPORTED_FILTER'
                  : 'INVALID_BEHAVIOR',
      })
    })

    summaryApp.get('/admin/catalog-cli/tracking/inquiry-summary', async (request, reply) => {
      await runExpressHandler(summary, request, reply)
    })
  })

  // --- Step 3C Pure PG pay/invoices* read & link routes (3 entries / 4 endpoints) ---
  // Write routes (POST /invoices, POST /invoices/:number/resend, POST /invoices/:number/void)
  // stay on Express because legacy Medusa "order" invoices still require Medusa workflows/locking.
  await app.register(async payApp => {
    const payList = payRoute('list')
    const payGet = payRoute('get')
    const payLink = payRoute('link')

    payApp.setErrorHandler((error, _request, reply) => {
      const raw =
        (error as { statusCode?: number; status?: number }).statusCode ??
        (error as { status?: number }).status ??
        500
      const status = raw === 413 ? 413 : raw >= 400 && raw < 500 ? 400 : 500
      return reply.code(status).send({
        ok: false,
        request_id: randomUUID(),
        code: status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 500 ? 'INTERNAL_ERROR' : 'INVALID_BODY',
        message:
          status === 413
            ? 'Request payload exceeds 64kb limit.'
            : status === 500
              ? 'Pay CLI request failed.'
              : 'Invalid JSON request body.',
        retryable: status === 500,
        next_action:
          status === 500
            ? 'Retry or verify state with d4u pay get.'
            : 'Fix the request payload and retry.',
      })
    })

    payApp.get('/admin/catalog-cli/pay/invoices', async (request, reply) => {
      await runExpressHandler(payList, request, reply)
    })
    payApp.get<{ Params: { number: string } }>('/admin/catalog-cli/pay/invoices/:number', async (request, reply) => {
      await runExpressHandler(payGet, request, reply)
    })
    payApp.get<{ Params: { number: string } }>('/admin/catalog-cli/pay/invoices/:number/link', async (request, reply) => {
      await runExpressHandler(payLink, request, reply)
    })
    payApp.post<{ Params: { number: string } }>(
      '/admin/catalog-cli/pay/invoices/:number/link',
      { bodyLimit: PAY_CLI_BODY_LIMIT },
      async (request, reply) => {
        await runExpressHandler(payLink, request, reply)
      },
    )
  })
}
