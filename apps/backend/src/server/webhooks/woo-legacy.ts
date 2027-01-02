import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { paymentFailure } from '../../lib/payment-alerts'
import { legacyGatewayResult } from '../../lib/woo-legacy-notices'
import { withGatewayBudget } from '../../modules/payment-shared/gateway-budget'
import { getExpressRequest } from '../core/express-bridge'

const WOO_LEGACY_BODY_LIMIT = 256 * 1024

function isUnsupportedContentEncoding(encoding: string | string[] | undefined): boolean {
  if (!encoding) return false
  const raw = Array.isArray(encoding) ? encoding.join(',') : encoding
  const normalized = raw.trim().toLowerCase()
  return normalized.length > 0 && normalized !== 'identity'
}

/**
 * Step 3C pure-PG `/webhooks/woo-legacy/:gateway` routes (`GET` & `POST`, 1 path entry / 2 endpoints).
 *
 * Guardrails (aligned with Express `middlewares.ts` + Carbon P0-12 / P1-08):
 * - Preserves exact raw `Buffer` on BOTH `request.rawBody` and `request.body` across
 *   `text/xml`, `application/x-www-form-urlencoded`, `application/json`, `text/plain`,
 *   and missing `Content-Type` (defaults missing `Content-Type` to `application/octet-stream`
 *   so Fastify 5 never rejects with HTTP 415).
 * - Rejects any non-`identity` `content-encoding` with HTTP 415 (compression bomb guard).
 * - Enforces `bodyLimit: 256 * 1024` (256 KiB).
 * - Wraps execution inside `withGatewayBudget`.
 * - Triggers `paymentFailure('webhook_5xx', channel)` whenever response status >= 500.
 */
export async function registerWebhookWooLegacyRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async legacyApp => {
    // Replace inherited JSON/text parsers in this isolated scope so every payload
    // arrives as a raw Buffer on both `request.rawBody` and `request.body`.
    legacyApp.removeAllContentTypeParsers()
    legacyApp.addContentTypeParser('*', { parseAs: 'buffer' }, (request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      request.rawBody = buf
      done(null, buf)
    })

    legacyApp.addHook('onRequest', async (request, reply) => {
      if (isUnsupportedContentEncoding(request.headers['content-encoding'])) {
        return reply.code(415).send({
          code: 'UNSUPPORTED_CONTENT_ENCODING',
          message: 'Unsupported content-encoding.',
        })
      }
      if (!request.headers['content-type']) {
        request.headers['content-type'] = 'application/octet-stream'
      }
    })

    legacyApp.addHook('onResponse', async (request, reply) => {
      if (reply.statusCode >= 500) {
        const pathname = (request.raw.url ?? request.url).split('?')[0]
        const channel = pathname.includes('paypal') ? 'paypal' : 'ocean'
        paymentFailure('webhook_5xx', channel)
      }
    })

    const handleLegacyWebhook = async (
      request: FastifyRequest<{ Params: { gateway: string } }>,
      reply: FastifyReply,
    ) => {
      reply.header('Cache-Control', 'no-store')
      reply.header('Referrer-Policy', 'no-referrer')
      if (process.env.WOO_LEGACY_WEBHOOKS_ENABLED === 'false') {
        return reply.code(404).type('text/plain; charset=utf-8').send('Not Found')
      }
      const expressReq = getExpressRequest(request)
      expressReq.body = Buffer.isBuffer(request.body)
        ? request.body
        : (request.rawBody ?? Buffer.alloc(0))
      expressReq.rawBody = request.rawBody ?? (expressReq.body as Buffer)
      try {
        const path = await withGatewayBudget(() => legacyGatewayResult(expressReq))
        if (path) {
          return reply.code(303).header('location', path).send()
        }
        return reply.code(200).type('text/plain; charset=utf-8').send('receive-ok')
      } catch {
        console.warn('Legacy gateway receipt rejected or not yet confirmed.')
        return reply.code(400).type('text/plain; charset=utf-8').send('notification-rejected')
      }
    }

    legacyApp.post<{ Params: { gateway: string } }>(
      '/webhooks/woo-legacy/:gateway',
      { bodyLimit: WOO_LEGACY_BODY_LIMIT },
      handleLegacyWebhook,
    )

    legacyApp.get<{ Params: { gateway: string } }>(
      '/webhooks/woo-legacy/:gateway',
      async (request, reply) => {
        if (!request.params.gateway.endsWith('-return')) {
          return reply.code(405).type('text/plain; charset=utf-8').send('Method Not Allowed')
        }
        return handleLegacyWebhook(request, reply)
      },
    )
  })
}
