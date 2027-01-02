import { appendVaryHeader } from './cors'
import { STATUS_CODES, type ServerResponse } from 'node:http'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { PublishableKeyContext } from './publishable-key'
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
  readonly protocol: 'http' | 'https'
  readonly secure: boolean
  readonly headers: FastifyRequest['headers']
  readonly publishable_key_context?: PublishableKeyContext
  readonly ip: string
  readonly socket: FastifyRequest['raw']['socket']
  readonly query: Record<string, unknown>
  readonly params: Record<string, unknown>
  readonly cookies: Record<string, string>
  readonly route: { path: string }
  body: unknown
  rawBody?: Buffer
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
  is(...types: string[]): string | false | null
}

export interface ExpressBridgeResponse {
  statusCode: number
  readonly headersSent: boolean
  readonly destroyed: boolean
  readonly writableFinished: boolean
  readonly responded: boolean
  set(name: string, value: string | number | readonly string[]): ExpressBridgeResponse
  setHeader(name: string, value: string | number | readonly string[]): ExpressBridgeResponse
  getHeader(name: string): ReturnType<FastifyReply['getHeader']>
  append(name: string, value: string | readonly string[]): ExpressBridgeResponse
  type(contentType: string): ExpressBridgeResponse
  status(code: number): ExpressBridgeResponse
  json(payload: unknown): ExpressBridgeResponse
  send(payload?: unknown): ExpressBridgeResponse
  end(payload?: string | Buffer): ExpressBridgeResponse
  vary(field: string): ExpressBridgeResponse
  sendStatus(code: number): ExpressBridgeResponse
  redirect(url: string): ExpressBridgeResponse
  redirect(status: number, url: string): ExpressBridgeResponse
  cookie(name: string, value: string, options?: ExpressCookieOptions): ExpressBridgeResponse
  clearCookie(name: string, options?: ExpressCookieOptions): ExpressBridgeResponse
  once(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
  off(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
  removeListener(event: 'finish' | 'close', listener: () => void): ExpressBridgeResponse
  destroy(): ExpressBridgeResponse
  rawStreamTarget(): ServerResponse
  hijackForRawStream(): ServerResponse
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

/**
 * Appends one or more Set-Cookie header values onto a FastifyReply without
 * overwriting previously added cookies and without Fastify 5's duplicate
 * array-append quirk. Always preserves all Set-Cookie values as an ordered array.
 */
export function appendSetCookie(
  reply: FastifyReply,
  cookieHeader: string | readonly string[],
): string[] {
  const existing = reply.getHeader('set-cookie')
  const current = !existing
    ? []
    : Array.isArray(existing)
      ? existing.map(String)
      : [String(existing)]
  const additions = (Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader]).map(String)
  const combined = [...current, ...additions]
  reply.removeHeader('set-cookie')
  reply.header('set-cookie', combined)
  return combined
}

function resolveMimeType(input: string): string {
  const normalized = input.trim().toLowerCase()
  if (normalized === 'html' || normalized === '.html') return 'text/html; charset=utf-8'
  if (normalized === 'json' || normalized === '.json') return 'application/json; charset=utf-8'
  if (normalized === 'text' || normalized === 'txt' || normalized === '.txt') {
    return 'text/plain; charset=utf-8'
  }
  return input
}

function matchesMediaType(actualMime: string, expected: string): boolean {
  const target = expected.trim().toLowerCase()
  if (!target) return false
  if (target === '*/*') return true
  if (target === 'json') {
    return actualMime === 'application/json' || actualMime.endsWith('+json')
  }
  if (target === 'html') return actualMime === 'text/html'
  if (target === 'text') return actualMime === 'text/plain'
  if (target === 'urlencoded') return actualMime === 'application/x-www-form-urlencoded'
  if (target.endsWith('/*')) {
    return actualMime.startsWith(target.slice(0, -1))
  }
  if (target.startsWith('+')) {
    return actualMime.endsWith(target)
  }
  return actualMime === target
}

function matchRequestContentType(
  headers: FastifyRequest['headers'],
  types: readonly string[],
): string | false | null {
  const hasBody =
    headers['transfer-encoding'] !== undefined ||
    (headers['content-length'] !== undefined && headers['content-length'] !== '')
  if (!hasBody) return null

  const rawType = headers['content-type']
  const headerValue = Array.isArray(rawType) ? rawType[0] : rawType
  if (!headerValue) return false
  const actualMime = headerValue.split(';')[0].trim().toLowerCase()
  if (!actualMime) return false

  for (const candidate of types) {
    if (matchesMediaType(actualMime, candidate)) return candidate
  }
  return false
}

export function getExpressRequest(request: FastifyRequest): ExpressBridgeRequest {
  const existing = requestBridgeMap.get(request)
  if (existing) return existing

  const originalUrl = request.raw.url ?? request.url
  const cookies = parseCookieHeader(request.headers.cookie)

  const resolveProtocol = (): 'http' | 'https' => {
    const sock = request.raw.socket as { encrypted?: boolean } | undefined
    if (sock?.encrypted) return 'https'
    // Mirrors Medusa's express-loader `app.set('trust proxy', 1)` behavior.
    const forwarded = request.headers['x-forwarded-proto']
    const rawProto = Array.isArray(forwarded) ? forwarded[0] : forwarded
    if (rawProto) {
      const first = rawProto.split(',')[0]?.trim().toLowerCase()
      if (first === 'https') return 'https'
    }
    return 'http'
  }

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
    get protocol() {
      return resolveProtocol()
    },
    get secure() {
      return resolveProtocol() === 'https'
    },
    get headers() {
      return request.headers
    },
    get publishable_key_context() {
      return request.publishableKeyContext
    },
    get ip() {
      return request.ip
    },
    get socket() {
      return request.raw.socket
    },
    get query() {
      // fast-querystring uses a custom prototype. Keep a plain record on the
      // request so repeated reads see middleware writes and replacement queries.
      const query = request.query as Record<string, unknown> | null | undefined
      if (query != null && Object.getPrototypeOf(query) === Object.prototype) return query
      const plain = { ...query }
      request.query = plain
      return plain
    },
    get params() {
      return (request.params ?? {}) as Record<string, unknown>
    },
    cookies,
    get route() {
      return { path: request.routeOptions?.url ?? originalUrl.split('?')[0] }
    },
    body: request.body,
    get rawBody() {
      return request.rawBody
    },
    set rawBody(value: Buffer | undefined) {
      request.rawBody = value
    },
    get(name: string): string | undefined {
      const lower = name.toLowerCase()
      const value = lower === 'referer' || lower === 'referrer'
        ? (request.headers.referer ?? request.headers.referrer)
        : request.headers[lower]
      if (Array.isArray(value)) return value.join(', ')
      return typeof value === 'string' ? value : undefined
    },
    is(...types: string[]): string | false | null {
      return matchRequestContentType(request.headers, types)
    },
  }

  requestBridgeMap.set(request, bridged)
  return bridged
}

export function hijackForRawStream(reply: FastifyReply): ServerResponse {
  const headers = reply.getHeaders()
  for (const [key, val] of Object.entries(headers)) {
    if (val !== undefined && !reply.raw.hasHeader(key)) {
      reply.raw.setHeader(key, val as string | number | readonly string[])
    }
  }
  reply.hijack()
  return reply.raw
}

export function createExpressResponse(reply: FastifyReply): ExpressBridgeResponse {
  let pendingStatus = 200
  let responded = false
  let hijacked = false

  const res: ExpressBridgeResponse = {
    get statusCode() {
      return reply.raw.headersSent ? reply.raw.statusCode : (reply.statusCode || pendingStatus)
    },
    set statusCode(code: number) {
      pendingStatus = code
      reply.code(code)
    },
    get headersSent() {
      return reply.raw.headersSent || reply.sent
    },
    get destroyed() {
      return reply.raw.destroyed
    },
    get writableFinished() {
      return reply.raw.writableFinished
    },
    get responded() {
      return responded || hijacked || reply.sent
    },
    set(name: string, value: string | number | readonly string[]) {
      return res.setHeader(name, value)
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      if (name.toLowerCase() === 'set-cookie') {
        const normalized = Array.isArray(value) ? value.map(String) : String(value)
        appendSetCookie(reply, normalized)
        return res
      }
      reply.header(name, Array.isArray(value) ? [...value] : (value as string | number))
      return res
    },
    getHeader(name: string) {
      return reply.getHeader(name)
    },
    append(name: string, value: string | readonly string[]) {
      if (name.toLowerCase() === 'set-cookie') {
        appendSetCookie(reply, value)
        return res
      }
      const existing = reply.getHeader(name)
      const current = existing === undefined
        ? []
        : Array.isArray(existing)
          ? existing.map(String)
          : [String(existing)]
      const additions = (Array.isArray(value) ? value : [value]).map(String)
      reply.header(name, [...current, ...additions])
      return res
    },
    type(contentType: string) {
      reply.type(resolveMimeType(contentType))
      return res
    },
    status(code: number) {
      pendingStatus = code
      reply.code(code)
      return res
    },
    json(payload: unknown) {
      if (!responded && !hijacked && !reply.sent) {
        responded = true
        reply.code(pendingStatus).send(payload)
      }
      return res
    },
    send(payload?: unknown) {
      if (!responded && !hijacked && !reply.sent) {
        responded = true
        reply.code(pendingStatus).send(payload)
      }
      return res
    },
    end(payload?: string | Buffer) {
      return res.send(payload)
    },
    vary(field: string) {
      appendVaryHeader(reply, field)
      return res
    },
    sendStatus(code: number) {
      if (!responded && !hijacked && !reply.sent) {
        responded = true
        pendingStatus = code
        reply.code(code).type('text/plain; charset=utf-8').send(STATUS_CODES[code] ?? String(code))
      }
      return res
    },
    redirect(statusOrUrl: number | string, maybeUrl?: string) {
      if (!responded && !hijacked && !reply.sent) {
        responded = true
        const code = typeof statusOrUrl === 'number' ? statusOrUrl : 302
        const target = typeof statusOrUrl === 'number' ? (maybeUrl ?? '/') : statusOrUrl
        pendingStatus = code
        reply.code(code).header('location', target).send()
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
    destroy() {
      reply.raw.destroy()
      return res
    },
    rawStreamTarget() {
      return reply.raw
    },
    hijackForRawStream() {
      if (!hijacked) {
        hijacked = true
        responded = true
        return hijackForRawStream(reply)
      }
      return reply.raw
    },
  }

  return res
}

export async function runExpressHandler(
  handler: (req: any, res: any) => unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const expressReq = getExpressRequest(request)
  const expressRes = createExpressResponse(reply)
  expressReq.body = request.body
  await handler(expressReq, expressRes)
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
