import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { enqueueCrmInquiry } from '../../lib/tracking/crm-inquiry'
import { withGatewayBudget } from '../../modules/payment-shared/gateway-budget'
import { trackingService } from '../../modules/tracking/service'
import { CrmInquiryWebhookSchema, TrackingInputError } from '../../shared/contracts'
import { getExpressRequest } from '../core/express-bridge'

const CRM_INQUIRY_BODY_LIMIT = 128 * 1024

/**
 * Pure PG `/webhooks/tracking/crm-inquiry` endpoint.
 * Mirrors `middlewares.ts`: 128 KiB rawBody HMAC-SHA256 verification, `withGatewayBudget`,
 * and redacted parser/error handling (`{ ok: false }`).
 */
export async function registerWebhookTrackingRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async trackingWebhookApp => {
    trackingWebhookApp.setErrorHandler((error, _request, reply) => {
      const raw =
        (error as { statusCode?: number; status?: number }).statusCode ??
        (error as { status?: number }).status
      const status = !process.env.MEDUSA_TRACKING_WEBHOOK_SECRET?.trim()
        ? 401
        : raw === 413
          ? 413
          : 400
      return reply.code(status).send({ ok: false })
    })

    trackingWebhookApp.post(
      '/webhooks/tracking/crm-inquiry',
      { bodyLimit: CRM_INQUIRY_BODY_LIMIT },
      async (request, reply) => {
        return withGatewayBudget(async () => {
          const expressReq = getExpressRequest(request)
          const secret = process.env.MEDUSA_TRACKING_WEBHOOK_SECRET
          const timestamp = expressReq.get('X-D4U-Timestamp') ?? ''
          const signature = /^sha256=([0-9a-f]{64})$/i.exec(
            expressReq.get('X-D4U-Signature') ?? '',
          )
          const raw = request.rawBody
          if (
            !secret?.trim() ||
            !raw ||
            !signature ||
            !/^\d{1,12}$/.test(timestamp) ||
            Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
          ) {
            return reply.code(401).send({ ok: false })
          }
          const expected = createHmac('sha256', secret)
            .update(timestamp + '.')
            .update(raw)
            .digest()
          if (!timingSafeEqual(expected, Buffer.from(signature[1], 'hex'))) {
            return reply.code(401).send({ ok: false })
          }

          // Parse only the authenticated wire bytes, never a loosely parsed body.
          let body: unknown
          try {
            body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(raw)))
          } catch {
            return reply.code(400).send({ ok: false })
          }
          const parsed = CrmInquiryWebhookSchema.safeParse(body)
          if (!parsed.success || parsed.data.eventId !== expressReq.get('X-D4U-Event-Id')) {
            return reply.code(400).send({ ok: false })
          }
          try {
            const result = await enqueueCrmInquiry(trackingService().db, parsed.data)
            return reply.code(200).send(result)
          } catch (error) {
            return reply
              .code(error instanceof TrackingInputError ? 400 : 503)
              .send({ ok: false })
          }
        })
      },
    )
  })
}
