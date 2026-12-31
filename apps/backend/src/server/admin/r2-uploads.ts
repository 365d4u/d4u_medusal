import type { FastifyInstance } from 'fastify'
import { handleR2MediaUpload } from '../../lib/r2-media-upload'
import { handleR2VideoUpload } from '../../lib/r2-video-upload'
import { createExpressResponse, getExpressRequest } from '../core/express-bridge'

function isCompressed(encoding: string | string[] | undefined): boolean {
  if (!encoding) return false
  const val = (Array.isArray(encoding) ? encoding[0] : encoding).trim().toLowerCase()
  return val.length > 0 && val !== 'identity'
}

export async function registerAdminR2UploadRoutes(app: FastifyInstance): Promise<void> {
  // 1. POST /admin/r2-media-upload/prepare (4 KiB JSON, inflate: false)
  app.post(
    '/admin/r2-media-upload/prepare',
    {
      bodyLimit: 4 * 1024,
      preParsing: async (request, reply) => {
        if (isCompressed(request.headers['content-encoding'])) {
          return reply.code(415).send({
            type: 'invalid_data',
            message: 'Content encoding unsupported',
          })
        }
      },
    },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      expressReq.body = request.body
      await handleR2MediaUpload(expressReq as any, expressRes as any, 'admin-product', 'prepare')
    },
  )

  // 2. POST /admin/r2-media-upload/complete (4 KiB JSON, inflate: false)
  app.post(
    '/admin/r2-media-upload/complete',
    {
      bodyLimit: 4 * 1024,
      preParsing: async (request, reply) => {
        if (isCompressed(request.headers['content-encoding'])) {
          return reply.code(415).send({
            type: 'invalid_data',
            message: 'Content encoding unsupported',
          })
        }
      },
    },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      expressReq.body = request.body
      await handleR2MediaUpload(expressReq as any, expressRes as any, 'admin-product', 'complete')
    },
  )

  // 3. POST /admin/r2-video-upload (4 KiB JSON)
  app.post(
    '/admin/r2-video-upload',
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      const expressReq = getExpressRequest(request)
      const expressRes = createExpressResponse(reply)
      const auth = expressReq.auth_context
      if (auth?.actor_type !== 'user' || !auth.actor_id) {
        return reply.code(401).send({ message: 'Administrator sign-in is required.' })
      }
      await handleR2VideoUpload(request.body, { kind: 'admin', actorId: auth.actor_id }, expressRes as any)
    },
  )
}
