import { STATUS_CODES } from 'node:http'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { StaffGrant } from '../../lib/staff-access'

export interface ExpressCookieOptions {
  httpOnly?: boolean
  secure?: boolean
  sameSite?: boolean | 'lax' | 'strict' | 'none'
  path?: string
  domain?: string
  maxAge?: number
  expires?: Date
}

export interface ExpressBridgeRequest {
  readonly method: string
  readonly url: string
  readonly originalUrl: string
  readonly headers: FastifyRequest['headers']
  readonly socket: FastifyRequest['raw']['socket']
  readonly query: Record<string, unknown>
  readonly params: Record<string, unknown>
  readonly cookies: Record<string, string>
  readonly route: { path: string }
  body: unknown
  session?: Record<string, unknown>
  auth_context?: {
    actor_id?: string
    actor_type?: string
    auth_provider?: string
    user_metadata?: Record<string, unknown>
    [key: string]: unknown
  }
  staff_grant?: StaffGrant | null
  get(name: string): string | undefined
}

export interface ExpressBridgeResponse {
  statusCode: number
  readonly writableFinished: boolean
  readonly responded: boolean
  setHeader(name: string, value: string | number | readonly string[]): ExpressBridgeResponse
  getHeader(name: string): ReturnType<FastifyReply['getHeader']>
  status(code: number): ExpressBridgeResponse
  json(payload: unknown): ExpressBridgeResponse
  send(payload?: unknown): ExpressBridgeResponse
  sendStatus(code: number): ExpressBridgeResponse
  cookie(name: string, value: string, options?: ExpressCookieOptions): ExpressBridgeResponse
  clearCookie(name: string, options?: ExpressCookieOptions): ExpressBridgeResponse
  once(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
  off(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
  removeListener(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
}

const requestBridgeMap = new WeakMap<FastifyRequest, ExpressBridgeRequest>()

export function parseCookieHeader(header: string | string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null)
  const raw = Array.isArray(header) ? header.join('; ') : header
  if (!raw) return cookies
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    if (!key || Object.hasOwn(cookies, key)) continue
    let val = part.slice(idx + 1).trim()
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1)
    }
    try {
      cookies[key] = decodeURIComponent(val)
    } catch {
      cookies[key] = val
    }
  }
  return cookies
}

function serializeCookie(name: string, value: string, options: ExpressCookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`]
  if (options.maxAge !== undefined && Number.isFinite(options.maxAge)) {
    parts.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`)
  }
  if (options.domain) parts.push(`Domain=${options.domain}`)
  parts.push(`Path=${options.path ?? '/'}`)
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`)
  if (options.httpOnly) parts.push('HttpOnly')
  if (options.secure) parts.push('Secure')
  if (options.sameSite) {
    const sameSite = options.sameSite === true ? 'Strict'
      : options.sameSite === 'lax' ? 'Lax'
      : options.sameSite === 'strict' ? 'Strict'
      : 'None'
    parts.push(`SameSite=${sameSite}`)
  }
  return parts.join('; ')
}

function appendSetCookie(reply: FastifyReply, cookieHeader: string) {
  const existing = reply.getHeader('set-cookie')
  if (!existing) {
    reply.header('set-cookie', cookieHeader)
  } else if (Array.isArray(existing)) {
    reply.header('set-cookie', [...existing, cookieHeader])
  } else {
    reply.header('set-cookie', [String(existing), cookieHeader])
  }
}

export function getExpressRequest(request: FastifyRequest): ExpressBridgeRequest {
  const existing = requestBridgeMap.get(request)
  if (existing) return existing

  const originalUrl = request.raw.url ?? request.url
  const cookies = parseCookieHeader(request.headers.cookie)
  const routePath = request.routeOptions?.url ?? originalUrl.split('?')[0]

  const bridged: ExpressBridgeRequest = {
    get method() {
      return request.method
    },
    get url() {
      return originalUrl
    },
    get originalUrl() {
      return originalUrl
    },
    get headers() {
      return request.headers
    },
    get socket() {
      return request.raw.socket
    },
    get query() {
      return (request.query ?? {}) as Record<string, unknown>
    },
    get params() {
      return (request.params ?? {}) as Record<string, unknown>
    },
    cookies,
    route: { path: routePath },
    body: request.body,
    get(name: string): string | undefined {
      const lower = name.toLowerCase()
      const value = lower === 'referer' || lower === 'referrer'
        ? (request.headers.referer ?? request.headers.referrer)
        : request.headers[lower]
      if (Array.isArray(value)) return value.join(', ')
      return typeof value === 'string' ? value : undefined
    },
  }

  requestBridgeMap.set(request, bridged)
  return bridged
}

export function createExpressResponse(reply: FastifyReply): ExpressBridgeResponse {
  let pendingStatus = 200
  let responded = false

  const res: ExpressBridgeResponse = {
    get statusCode() {
      return reply.raw.headersSent ? reply.raw.statusCode : (reply.statusCode || pendingStatus)
    },
    set statusCode(code: number) {
      pendingStatus = code
      reply.code(code)
    },
    get writableFinished() {
      return reply.raw.writableFinished
    },
    get responded() {
      return responded || reply.sent
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      reply.header(name, Array.isArray(value) ? [...value] : value as string | number)
      return res
    },
    getHeader(name: string) {
      return reply.getHeader(name)
    },
    status(code: number) {
      pendingStatus = code
      reply.code(code)
      return res
    },
    json(payload: unknown) {
      if (!responded && !reply.sent) {
        responded = true
        reply.code(pendingStatus).send(payload)
      }
      return res
    },
    send(payload?: unknown) {
      if (!responded && !reply.sent) {
        responded = true
        reply.code(pendingStatus).send(payload)
      }
      return res
    },
    sendStatus(code: number) {
      if (!responded && !reply.sent) {
        responded = true
        pendingStatus = code
        reply.code(code).type('text/plain; charset=utf-8').send(STATUS_CODES[code] ?? String(code))
      }
      return res
    },
    cookie(name: string, value: string, options?: ExpressCookieOptions) {
      appendSetCookie(reply, serializeCookie(name, value, options))
      return res
    },
    clearCookie(name: string, options?: ExpressCookieOptions) {
      appendSetCookie(reply, serializeCookie(name, '', {
        ...options,
        maxAge: undefined,
        expires: new Date(0),
      }))
      return res
    },
    once(event: 'finish' | 'close', listener: () => void) {
      reply.raw.once(event, listener)
      return res
    },
    off(event: 'finish' | 'close', listener: () => void) {
      reply.raw.off(event, listener)
      return res
    },
    removeListener(event: 'finish' | 'close', listener: () => void) {
      reply.raw.removeListener(event, listener)
      return res
    },
  }

  return res
}

export async function runExpressMiddleware(
  middleware: (req: any, res: any, next: (err?: unknown) => void) => unknown,
  req: ExpressBridgeRequest,
  res: ExpressBridgeResponse,
): Promise<boolean> {
  let nextCalled = false
  let nextError: unknown

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (err?: unknown) => {
      if (settled) return
      settled = true
      if (err !== undefined) {
        nextError = err
        reject(err)
      } else {
        resolve()
      }
    }

    const next = (err?: unknown) => {
      nextCalled = true
      finish(err)
    }

    try {
      const maybePromise = middleware(req, res, next)
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        ;(maybePromise as PromiseLike<unknown>).then(
          () => {
            if (!settled) finish()
          },
          err => finish(err),
        )
      } else if (!settled && (res.responded || nextCalled)) {
        finish()
      }
    } catch (err) {
      finish(err)
    }
  })

  if (nextError !== undefined) throw nextError
  return !res.responded
}
