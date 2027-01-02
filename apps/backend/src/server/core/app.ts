import { publicFeed } from '../../lib/catalog-feeds/http'
import Fastify, { type FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { sharedPool } from '../../db/pool'
import { crmIntegrationAccess } from '../../lib/crm-integration-auth'
import { registerShutdownHook, trackInFlightRequest } from '../../lib/graceful-shutdown'
import { resolvedSiteCommand, staffAudit } from '../../lib/staff-audit'
import { registerAdminRoutes, type AdminRoutesOptions } from '../admin'
import { registerCatalogCliRoutes } from '../admin/catalog-cli'
import { registerSitePublishRoutes } from '../admin/site-publish'
import { noteAuditActor } from '../../modules/staff-iam/audit-actor'
import { registerAdminFlowSyncRoutes } from '../admin/flow-sync'
import { registerMarketingHubRoutes } from '../admin/marketing-hub'
import { registerAdminOrderMediaPdsImportRoutes } from '../admin/order-media'
import { registerAuthRoutes, type AuthRoutesOptions } from '../auth'
import { registerInternalRoutes, type InternalRoutesOptions } from '../internal'
import { registerStoreRoutes, type StoreRoutesOptions } from '../store'
import { registerWebhookRoutes, type WebhookRoutesOptions } from '../webhooks'
import { registerWooCompatRoutes } from '../woo-compat'
import { applyCorsHeaders, corsScopeForPath, type CorsConfig } from './cors'
import {
  createExpressResponse,
  getExpressRequest,
  runExpressMiddleware,
  runExpressHandler,
} from './express-bridge'
import { extractPathname } from './routes-manifest'
import { registerSystemRoutes, type SystemRoutesOptions } from './system-routes'

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer
  }
}

export interface FastifyAppOptions {
  pool?: () => Pool
  cors?: CorsConfig
  system?: SystemRoutesOptions
  auth?: AuthRoutesOptions
  internal?: InternalRoutesOptions
  webhooks?: WebhookRoutesOptions
  store?: StoreRoutesOptions
  admin?: AdminRoutesOptions
  registerShutdown?: boolean
  onHandled?: (info: { method: string; url: string; route: string }) => void
}

const RAW_BODY_PRESERVE_PREFIXES = [
  '/api/internal/iam/session-revoked',
  '/webhooks/comms/',
  '/webhooks/tracking/crm-inquiry',
  '/webhooks/woo-legacy/',
  '/admin/marketing-hub',
  '/admin/marketing-hub/',
] as const

const RAW_BUFFER_BODY_PATHS = new Set(['/api/internal/iam/session-revoked'])

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

export function shouldPreserveRawBody(pathname: string): boolean {
  const normalized = normalizePath(pathname).toLowerCase()
  return RAW_BODY_PRESERVE_PREFIXES.some(prefix =>
    prefix.endsWith('/') ? normalized.startsWith(prefix) : normalized === prefix,
  )
}

export function isRawBufferBodyPath(pathname: string): boolean {
  return RAW_BUFFER_BODY_PATHS.has(normalizePath(pathname).toLowerCase())
}

function mapMedusaTypeToStatus(type: unknown): number | undefined {
  switch (type) {
    case 'invalid_data':
    case 'invalid_argument':
    case 'not_allowed':
      return 400
    case 'unauthorized':
      return 401
    case 'forbidden':
      return 403
    case 'not_found':
      return 404
    case 'conflict':
      return 409
    case 'duplicate_error':
    case 'payment_authorization_error':
      return 422
    default:
      return undefined
  }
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
      // Catalog handles accept 255 characters. Domain validators enforce shorter IDs.
      maxParamLength: 256,
    },
  })

  // Inject the single shared pg.Pool accessor without opening any additional pool.
  app.decorate('pgPool', options.pool ?? (() => sharedPool()))

  // Parse application/json from raw Buffer so HMAC/Ed25519 routes retain exact wire bytes
  // while keeping Express body-parser semantics (empty JSON payload resolves to `{}`).
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (request, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      const pathname = extractPathname(request.raw.url ?? request.url)

      if (shouldPreserveRawBody(pathname)) {
        request.rawBody = buf
      }

      if (isRawBufferBodyPath(pathname)) {
        const encoding = request.headers['content-encoding']
        if (encoding && String(encoding).toLowerCase() !== 'identity') {
          const err = new Error('Content encoding unsupported') as Error & { statusCode?: number }
          err.statusCode = 415
          done(err, undefined)
          return
        }
        done(null, buf)
        return
      }

      const text = buf.toString('utf8')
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

    // 3. Staff audit capture + /admin/staff/audit-logs header bans + CLI version gate.
    const afterAudit = await runExpressMiddleware(staffAudit, expressReq, expressRes)
    if (!afterAudit || reply.sent) return reply

    // 4. CRM integration boundary guard (validates X-D4U-Integration-Key against CRM whitelist and populates crmPrincipal).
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
      mapMedusaTypeToStatus((error as { type?: unknown }).type) ??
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

  // Public XML feeds are outside the publishable-key boundary.
  app.get('/feeds/:platform', async (request, reply) => {
    await runExpressHandler(publicFeed, request, reply)
  })

  // Mount isolated domain plugins: System, Auth, Internal, Webhooks, Store, Admin,
  // plus isolated independent-auth admin-prefixed domains (Marketing Hub, Catalog CLI, PDS Import).
  void app.register(async instance => {
    await registerSystemRoutes(instance, options.system)
  })
  void app.register(async instance => {
    await registerAuthRoutes(instance, options.auth)
  })
  void app.register(async instance => {
    await registerInternalRoutes(instance, options.internal)
  })
  void app.register(async instance => {
    await registerWebhookRoutes(instance, options.webhooks)
  })
  void app.register(async instance => {
    await registerStoreRoutes(instance, options.store)
  })
  void app.register(async instance => {
    await registerAdminRoutes(instance, options.admin)
  })
  void app.register(async instance => {
    await registerMarketingHubRoutes(instance)
  })
  void app.register(async instance => {
    await registerCatalogCliRoutes(instance)
  })
  void app.register(async instance => {
    await registerSitePublishRoutes(instance, {
      pool: options.pool ?? sharedPool,
      audit: (request, user, command) => {
        const target = getExpressRequest(request)
        noteAuditActor(target, user)
        resolvedSiteCommand.set(target, command)
      },
    })
  })
  void app.register(async instance => {
    await registerAdminOrderMediaPdsImportRoutes(instance)
  })
  void app.register(async instance => {
    await registerAdminFlowSyncRoutes(instance)
  })
  // Isolated one-way P0 Woo Mobile & CRM compatibility plugin (top-level registration only).
  void app.register(async instance => {
    await registerWooCompatRoutes(instance)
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
