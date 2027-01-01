import type { FastifyInstance } from 'fastify'
import { reviewUploadAccess } from '../../lib/feedback-access'
import { handleR2MediaUpload } from '../../lib/r2-media-upload'
import { handleR2VideoUpload } from '../../lib/r2-video-upload'
import { reviewCustomerAuth } from '../core/customer-auth'
import { runExpressHandler } from '../core/express-bridge'

export async function registerReviewUploadRoutes(app: FastifyInstance) {
  const review = { bodyLimit: 4 * 1024, preHandler: reviewCustomerAuth }
  for (const action of ['prepare', 'complete'] as const) {
    app.post('/store/review-media-upload/' + action, {
      ...review,
      preParsing: async (request, reply) => {
        reply.header('cache-control', 'no-store')
        reply.header('referrer-policy', 'no-referrer')
        const encoding = request.headers['content-encoding']?.trim().toLowerCase()
        if (encoding && encoding !== 'identity') {
          return reply.code(415).send({ type: 'invalid_data', message: 'Content encoding unsupported' })
        }
      },
    }, (request, reply) => runExpressHandler(
      (req, res) => handleR2MediaUpload(req, res, 'store-review', action), request, reply))
  }

  app.post('/store/review-video-upload', review, (request, reply) => runExpressHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const access = await reviewUploadAccess(req, res, req.body?.action === 'complete' ? 'complete' : 'prepare')
    if (access) await handleR2VideoUpload(access.input, access, res)
  }, request, reply))
}
