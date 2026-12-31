import type { FastifyInstance } from 'fastify'
import type { Connection } from '../../modules/customization/store'
import { runtimePreflight } from '../../lib/runtime-preflight'

export interface SystemRoutesOptions {
  preflight?: () => Promise<void>
  preflightEnv?: NodeJS.ProcessEnv
  preflightDb?: Connection
}

export async function registerSystemRoutes(
  app: FastifyInstance,
  options: SystemRoutesOptions = {},
): Promise<void> {
  const checkReady = options.preflight ?? (() => runtimePreflight(options.preflightEnv, options.preflightDb))

  app.get('/ready', async (_request, reply) => {
    reply.header('cache-control', 'private, no-store')
    try {
      await checkReady()
      return reply.code(200).send({ ready: true })
    } catch {
      return reply.code(503).send({ ready: false })
    }
  })
}
