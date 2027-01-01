import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { POST as feedback } from '../../api/store/feedback/route'
import {
  exchangeCategory, exchangeLanding, guardCategory, guardLanding, readCategory, readLanding,
} from '../../lib/landing-preview'
import { optionalCustomerBearer } from '../core/customer-auth'
import { createExpressResponse, getExpressRequest, runExpressHandler, runExpressMiddleware } from '../core/express-bridge'

export async function registerStoreContentRoutes(app: FastifyInstance) {
  // Feedback allows anonymous newsletters and store reviews. An explicit bearer
  // must always be verified. Product reviews require a customer in the handler.
  app.post('/store/feedback', { bodyLimit: 100 * 1024, preHandler: optionalCustomerBearer },
    (request, reply) => runExpressHandler(feedback, request, reply))

  // The parent Store hook validates the key and supplies sales channels.
  for (const [scope, guard, exchange, read] of [
    ['category', guardCategory, exchangeCategory, readCategory],
    ['landing', guardLanding, exchangeLanding, readLanding],
  ] as const) {
    const base = '/store/internal/' + scope + '-preview'
    const onRequest = async (request: FastifyRequest, reply: FastifyReply) => {
      const allowed = await runExpressMiddleware(guard, getExpressRequest(request), createExpressResponse(reply))
      if (!allowed || reply.sent) return reply
      const encoding = request.headers['content-encoding']?.trim().toLowerCase()
      if (request.method === 'POST' && encoding && encoding !== 'identity') {
        return reply.code(415).send({ type: 'invalid_data', message: 'Content encoding unsupported' })
      }
    }
    app.post(base + '/exchange', { onRequest, bodyLimit: 2 * 1024 },
      (request, reply) => runExpressHandler(exchange, request, reply))
    app.get(base + '/:id', { onRequest }, (request, reply) => runExpressHandler(read, request, reply))
  }
}
