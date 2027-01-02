import type { FastifyInstance } from 'fastify'
import { CommsError } from '../../lib/comms/registry'
import { crmStatusWebhook } from '../../lib/comms/sms/crm-status'
import { telnyxWebhook } from '../../lib/comms/sms/service'
import { managementDb } from '../../lib/store-management'
import { withGatewayBudget } from '../../modules/payment-shared/gateway-budget'
import { getExpressRequest } from '../core/express-bridge'
import { registerWebhookTrackingRoutes } from './tracking'
import { registerWebhookWooLegacyRoutes } from './woo-legacy'

export interface WebhookRoutesOptions {}

/**
 * Isolated Webhooks namespace for pure PG communications, tracking & woo-legacy webhooks.
 * Shared PSP webhooks (`/webhooks/oceanpayment`, `/hooks/payment/*`) remain on Express until Step 5B.
 */
export async function registerWebhookRoutes(
  app: FastifyInstance,
  _options: WebhookRoutesOptions = {},
): Promise<void> {
  // Capture raw wire bytes for non-JSON content types as well so unsigned or malformed
  // requests still reach signature verification cleanly.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (request, body, done) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
    request.rawBody = buf
    done(null, undefined)
  })

  // 1. POST /webhooks/comms/telnyx (128 KiB, Ed25519 signature over rawBody)
  app.post(
    '/webhooks/comms/telnyx',
    { bodyLimit: 128 * 1024 },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      try {
        const result = await withGatewayBudget(() =>
          telnyxWebhook(
            managementDb(),
            Buffer.from(request.rawBody ?? ''),
            expressReq.get('telnyx-timestamp') ?? '',
            expressReq.get('telnyx-signature-ed25519') ?? '',
          ),
        )
        return reply.send(result)
      } catch (error) {
        if (error instanceof CommsError) {
          return reply.code(error.status).send({ code: error.code })
        }
        return reply.code(503).send({ code: 'webhook_unavailable' })
      }
    },
  )

  // 2. POST /webhooks/comms/crm-status (128 KiB, HMAC-SHA256 signature over rawBody)
  app.post(
    '/webhooks/comms/crm-status',
    { bodyLimit: 128 * 1024 },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      try {
        const result = await withGatewayBudget(() =>
          crmStatusWebhook(
            managementDb(),
            Buffer.from(request.rawBody ?? ''),
            expressReq.get('X-D4U-Timestamp') ?? '',
            expressReq.get('X-D4U-Signature') ?? '',
          ),
        )
        return reply.send(result)
      } catch (error) {
        if (error instanceof CommsError) {
          return reply.code(error.status).send({ code: error.code })
        }
        return reply.code(503).send({ code: 'webhook_unavailable' })
      }
    },
  )

  // 3. POST /webhooks/tracking/crm-inquiry (128 KiB, HMAC-SHA256 over rawBody)
  await registerWebhookTrackingRoutes(app)

  // 4. GET/POST /webhooks/woo-legacy/:gateway (256 KiB raw Buffer, 415 encoding guard, webhook_5xx alert)
  await registerWebhookWooLegacyRoutes(app)
}
