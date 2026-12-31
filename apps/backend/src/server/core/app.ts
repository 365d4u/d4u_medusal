import Fastify, { type FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { sharedPool } from '../../db/pool'
import { crmIntegrationAccess } from '../../lib/crm-integration-auth'
import { registerShutdownHook, trackInFlightRequest } from '../../lib/graceful-shutdown'
import { staffAudit } from '../../lib/staff-audit'
import { registerAdminRoutes, type AdminRoutesOptions } from '../admin'
import { registerStoreRoutes, type StoreRoutesOptions } from '../store'
import { applyCorsHeaders, corsScopeForPath, type CorsConfig } from './cors'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressMiddleware,
} from './express-bridge'
import { extractPathname } from './routes-manifest'
import { registerSystemRoutes, type SystemRoutesOptions } from './system-routes'

export interface FastifyAppOptions {
  pool?: () => Pool
  cors?: CorsConfig
  system?: SystemRoutesOptions
  store?: StoreRoutesOptions
  admin?: AdminRoutesOptions
  registerShutdown?: boolean
  onHandled?: (info: { method: string; url: string; route: string }) => void
}

function mapStatusToMedusaType(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'invalid_data'
    case 401:
      return 'unauthorized'
    case 403:
      return 'forbidden'
    case 404:
      return 'not_found'
    case 409:
      return 'conflict'
    default:
      return 'unknown_error'
  }
}

export function buildFastifyApp(options: FastifyAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    routerOptions: {
      ignoreTrailingSlash: true,
    },
  })

  // Inject the single shared pg.Pool accessor without opening any additional pool.
  app.decorate('pgPool', options.pool ?? (() => sharedPool()))

  // Match Express body-parser semantics: empty JSON payload resolves to `{}` instead of 400.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_request, body, done) => {
      const text = typeof body === 'string' ? body : body.toString('utf8')
      if (!text.trim()) {
        done(null, {})
        return
      }
      try {
        done(null, JSON.parse(text))
      } catch (err) {
        const syntaxError = err instanceof Error ? err : new SyntaxError('Invalid JSON body')
        ;(syntaxError as { statusCode?: number }).statusCode = 400
        done(syntaxError, undefined)
      }
    },
  )

  // Root hooks: 1:1 parity with instrumentation.ts + express-loader.js + ApiLoader CORS.
  app.addHook('onRequest', async (request, reply) => {
    // 1. Track in-flight HTTP request for blue-green SIGTERM graceful drain.
    trackInFlightRequest(reply.raw)

    // 2. Standard security headers matching Medusa expressLoader.applySecurityHeaders.
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'SAMEORIGIN')
    reply.header('content-security-policy', "frame-ancestors 'self'")

    const expressReq = getExpressRequest(request)
    const expressRes = createExpressResponse(reply)

    // 3. Staff audit capture + /admin/staff/audit-logs header bans.
    const afterAudit = await runExpressMiddleware(staffAudit, expressReq, expressRes)
    if (!afterAudit || reply.sent) return reply

    // 4. CRM integration boundary guard (blocks X-D4U-Integration-Key from Fastify routes).
    const afterCrm = await runExpressMiddleware(crmIntegrationAccess, expressReq, expressRes)
    if (!afterCrm || reply.sent) return reply

    // 5. Domain CORS headers & OPTIONS preflight short-circuit (before publishable-key / IAM).
    const scope = corsScopeForPath(extractPathname(request.raw.url ?? request.url))
    if (scope && applyCorsHeaders(request, reply, scope, options.cors)) {
      return reply
    }
  })

  // Sync parsed body onto the Express bridge request so staffAudit captures body_keys accurately.
  app.addHook('preValidation', async request => {
    const expressReq = getExpressRequest(request)
    expressReq.body = request.body
  })

  if (options.onHandled) {
    const notify = options.onHandled
    app.addHook('onResponse', async request => {
      notify({
        method: request.method,
        url: request.raw.url ?? request.url,
        route: request.routeOptions?.url ?? extractPathname(request.raw.url ?? request.url),
      })
    })
  }

  // Unified error handler keeping Medusa / Express JSON response shape compatible.
  app.setErrorHandler((error, _request, reply) => {
    const rawStatus =
      (error as { statusCode?: number; status?: number }).statusCode ??
      (error as { status?: number }).status ??
      500
    const statusCode =
      typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500
    const errorType =
      (error as { type?: string }).type ?? mapStatusToMedusaType(statusCode)
    const errorCode = (error as { code?: string }).code

    if (statusCode >= 500) {
      return reply.code(statusCode).send({
        code: 'unknown_error',
        type: 'unknown_error',
        message: 'An unknown error occurred.',
      })
    }

    return reply.code(statusCode).send({
      ...(errorCode && !errorCode.startsWith('FST_') ? { code: errorCode } : {}),
      type: errorType,
      message: error instanceof Error ? error.message : 'Invalid request',
    })
  })

  // Mount isolated domain plugins: System, Store, Admin.
  void app.register(async instance => {
    await registerSystemRoutes(instance, options.system)
  })
  void app.register(async instance => {
    await registerStoreRoutes(instance, options.store)
  })
  void app.register(async instance => {
    await registerAdminRoutes(instance, options.admin)
  })

  if (options.registerShutdown !== false) {
    registerShutdownHook(
      'fastify-server',
      async () => {
        await app.close()
      },
      { phase: 'resources' },
    )
  }

  return app
}
