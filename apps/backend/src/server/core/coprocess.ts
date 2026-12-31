import http, {
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { FastifyInstance } from 'fastify'
import { buildFastifyApp, type FastifyAppOptions } from './app'
import {
  FASTIFY_COPROCESS_ROUTES,
  createRouteMatcher,
  type FastifyRouteEntry,
  type RouteMatcher,
} from './routes-manifest'

export interface FastifyCoprocessOptions extends FastifyAppOptions {
  routes?: readonly FastifyRouteEntry[]
  env?: NodeJS.ProcessEnv
  enabled?: () => boolean
}

export interface FastifyCoprocess {
  readonly app: FastifyInstance
  readonly matcher: RouteMatcher
  isEnabled(): boolean
  canHandle(req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>): boolean
  prepare(): Promise<FastifyInstance>
  dispatch(req: IncomingMessage, res: ServerResponse, fallback: RequestListener): void
  attachToServer(server: Server): () => void
  close(): Promise<void>
}

export function isFastifyCoprocessEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FASTIFY_COPROCESS_ENABLED !== 'false'
}

export function createFastifyCoprocess(options: FastifyCoprocessOptions = {}): FastifyCoprocess {
  const env = options.env ?? process.env
  const isEnabled = options.enabled ?? (() => isFastifyCoprocessEnabled(env))
  const matcher = createRouteMatcher(options.routes ?? FASTIFY_COPROCESS_ROUTES)
  const app = buildFastifyApp(options)

  let readyApp: FastifyInstance | undefined
  let readyPromise: Promise<FastifyInstance> | undefined
  let closed = false

  function prepare(): Promise<FastifyInstance> {
    if (readyApp) return Promise.resolve(readyApp)
    if (!readyPromise) {
      readyPromise = Promise.resolve(app.ready()).then(
        () => {
          readyApp = app
          return app
        },
        err => {
          readyPromise = undefined
          throw err
        },
      )
    }
    return readyPromise
  }

  function canHandle(req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>): boolean {
    if (closed || !isEnabled()) return false
    return matcher.match(req.method, req.url, req.headers) !== undefined
  }

  function dispatch(req: IncomingMessage, res: ServerResponse, fallback: RequestListener): void {
    if (!canHandle(req)) {
      fallback(req, res)
      return
    }

    if (readyApp) {
      readyApp.routing(req, res)
      return
    }

    // Pause stream while awaiting first-tick readiness so body bytes are never lost.
    req.pause()
    void prepare().then(
      instance => {
        if (closed || !isEnabled()) {
          req.resume()
          fallback(req, res)
          return
        }
        instance.routing(req, res)
      },
      err => {
        console.error('[fastify-coprocess] Failed to initialize Fastify; falling back to Express:', err)
        req.resume()
        fallback(req, res)
      },
    )
  }

  function attachToServer(server: Server): () => void {
    const existing = server.listeners('request') as RequestListener[]
    server.removeAllListeners('request')

    const fallback: RequestListener = (req, res) => {
      for (const listener of existing) {
        listener.call(server, req, res)
      }
    }

    const wrapped: RequestListener = (req, res) => {
      dispatch(req, res, fallback)
    }

    server.on('request', wrapped)

    return () => {
      server.removeListener('request', wrapped)
      for (const listener of existing) {
        server.on('request', listener)
      }
    }
  }

  async function close(): Promise<void> {
    if (closed) return
    closed = true
    readyApp = undefined
    readyPromise = undefined
    await app.close()
  }

  return {
    app,
    matcher,
    isEnabled,
    canHandle,
    prepare,
    dispatch,
    attachToServer,
    close,
  }
}

export interface InstallFastifyCoprocessOptions extends FastifyCoprocessOptions {
  /**
   * When true (default for Medusa startup via instrumentation.ts), intercepts the
   * next `http.createServer(listener)` call made by `@medusajs/medusa/dist/commands/start.js`
   * and immediately restores `http.createServer`.
   */
  once?: boolean
  /**
   * Eagerly invoke `coprocess.prepare()` during installation so Fastify is already
   * ready before Medusa begins accepting traffic. Defaults to true.
   */
  eagerReady?: boolean
  /**
   * Override the test-environment guard (`NODE_ENV === 'test'` / `NODE_TEST_CONTEXT`).
   * Used by dedicated coprocess integration tests.
   */
  force?: boolean
}

export interface InstalledFastifyCoprocess {
  readonly coprocess: FastifyCoprocess
  uninstall(): void
  close(): Promise<void>
}

let activeInstallation: InstalledFastifyCoprocess | undefined

export function getInstalledFastifyCoprocess(): InstalledFastifyCoprocess | undefined {
  return activeInstallation
}

/**
 * Installs the outermost `http.Server` coprocess dispatcher by wrapping `http.createServer`
 * before Medusa's `start.js` constructs its HTTP server. Never calls `fastify.listen()`
 * and never opens an extra port or process.
 */
export function installFastifyCoprocess(
  options: InstallFastifyCoprocessOptions = {},
): InstalledFastifyCoprocess | undefined {
  if (!options.force && (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT)) {
    return undefined
  }
  if (activeInstallation) return activeInstallation

  const coprocess = createFastifyCoprocess(options)
  const onceOnly = options.once !== false
  const originalCreateServer = http.createServer
  let installed = true

  const restoreCreateServer = () => {
    if (!installed) return
    installed = false
    if (http.createServer === patchedCreateServer) {
      http.createServer = originalCreateServer
    }
  }

  const wrapRequestListener = (listener: RequestListener): RequestListener => {
    return function fastifyCoprocessListener(this: Server, req: IncomingMessage, res: ServerResponse) {
      coprocess.dispatch(req, res, (nextReq, nextRes) => {
        listener.call(this, nextReq, nextRes)
      })
    }
  }

  const patchedCreateServer = function createServerWithFastifyCoprocess(
    this: unknown,
    ...args: unknown[]
  ): Server {
    if (typeof args[0] === 'function') {
      const wrapped = wrapRequestListener(args[0] as RequestListener)
      if (onceOnly) restoreCreateServer()
      return originalCreateServer.call(this, wrapped)
    }
    if (typeof args[1] === 'function') {
      const wrapped = wrapRequestListener(args[1] as RequestListener)
      if (onceOnly) restoreCreateServer()
      return originalCreateServer.call(this, args[0] as http.ServerOptions, wrapped)
    }
    return (originalCreateServer as (...a: unknown[]) => Server).apply(this, args)
  } as typeof http.createServer

  http.createServer = patchedCreateServer

  if (options.eagerReady !== false) {
    void coprocess.prepare().catch(err => {
      console.error('[fastify-coprocess] Eager Fastify readiness failed:', err)
    })
  }

  const installation: InstalledFastifyCoprocess = {
    coprocess,
    uninstall() {
      restoreCreateServer()
      if (activeInstallation === installation) {
        activeInstallation = undefined
      }
    },
    async close() {
      installation.uninstall()
      await coprocess.close()
    },
  }

  activeInstallation = installation
  return installation
}
