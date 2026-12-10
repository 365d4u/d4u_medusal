import { createHash } from 'node:crypto'

export const ACCESS_COOKIE_NAME = 'd4u_cust_at'
export const REFRESH_COOKIE_NAME = 'd4u_cust_rt'
export const REFRESH_EXP_COOKIE_NAME = 'd4u_cust_rt_exp'
export const AUTH_COOKIE_PATH = '/account'

export const DEFAULT_ACCESS_MAX_AGE_SECONDS = 900
export const REFRESH_FAMILY_TTL_SECONDS = 30 * 24 * 60 * 60 // 2,592,000s (30 days)
export const RECENT_REFRESH_TTL_MS = 8_000
export const MAX_REFRESH_CACHE_SIZE = 4_096
export const MAX_BFF_JSON_BODY_BYTES = 32 * 1024

export const SAFE_PATH_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export const BFF_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

export interface BffRuntimeOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
}

export interface BffUpstreamConfig {
  backendUrl: string
  publishableKey: string
}

export interface AuthTokenBundle {
  access_token: string
  refresh_token: string
  expires_in?: number
  customer?: unknown
  migrated_legacy_password?: boolean
}

export interface ParsedAuthCookies {
  accessToken: string | null
  refreshToken: string | null
  refreshExpMs: number | null
}

export type SingleFlightRefreshResult =
  | {
      ok: true
      access_token: string
      refresh_token: string
      expires_in: number
      customer: unknown
      familyExpMs: number
    }
  | {
      ok: false
      status: number
      code: string
      message: string
      clearCookies: boolean
      retryAfter?: string | null
    }

interface CachedRefreshEntry {
  result: Extract<SingleFlightRefreshResult, { ok: true }>
  expiresAtMs: number
}

interface RefreshSingleFlightState {
  inFlight: Map<string, Promise<SingleFlightRefreshResult>>
  recent: Map<string, CachedRefreshEntry>
}

const REFRESH_STATE_SYMBOL = Symbol.for('d4u.bff.refresh.state')

function getRefreshState(): RefreshSingleFlightState {
  const g = globalThis as Record<symbol, RefreshSingleFlightState | undefined>
  if (!g[REFRESH_STATE_SYMBOL]) {
    g[REFRESH_STATE_SYMBOL] = {
      inFlight: new Map(),
      recent: new Map(),
    }
  }
  return g[REFRESH_STATE_SYMBOL]!
}

/**
 * Clears in-memory single-flight refresh state. Intended strictly for unit tests.
 */
export function resetBffRefreshStateForTests(): void {
  const state = getRefreshState()
  state.inFlight.clear()
  state.recent.clear()
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function resolveBffUpstreamConfig(
  env: Record<string, string | undefined> = process.env
): { ok: true; config: BffUpstreamConfig } | { ok: false; response: Response } {
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    'http://localhost:9000'
  )
    .trim()
    .replace(/\/+$/, '')

  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()

  if (!publishableKey) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'BFF_CONFIG_UNAVAILABLE',
          message: 'Store API publishable key is not configured.',
        },
        { status: 503 }
      ),
    }
  }

  return {
    ok: true,
    config: { backendUrl, publishableKey },
  }
}

export function jsonBffResponse(
  body: unknown,
  options: {
    status?: number
    setCookies?: string[]
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...BFF_SECURITY_HEADERS,
    ...(options.extraHeaders ?? {}),
  })
  if (options.setCookies) {
    for (const cookie of options.setCookies) {
      headers.append('Set-Cookie', cookie)
    }
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  })
}

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed) return ''
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']')
    return endIdx > 0 ? trimmed.slice(0, endIdx + 1) : trimmed
  }
  const colonIdx = trimmed.indexOf(':')
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed
}

export function isLocalDirectHttpRequest(request: Request): boolean {
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()

  if (forwardedProto === 'https') {
    return false
  }

  let urlProto = 'https:'
  let urlHost = ''
  try {
    const parsed = new URL(request.url)
    urlProto = parsed.protocol.toLowerCase()
    urlHost = parsed.host
  } catch {
    return false
  }

  if (urlProto !== 'http:') {
    return false
  }

  const effectiveHost =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host')?.trim() ||
    urlHost

  const hostname = extractHostname(effectiveHost)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

export function isSecureCookieRequest(request: Request): boolean {
  return !isLocalDirectHttpRequest(request)
}

export function computeRefreshCookieMaxAge(
  existingFamilyExpMs?: number | null,
  nowMs = Date.now()
): { maxAgeSeconds: number; familyExpMs: number } {
  const maxAllowedExpMs = nowMs + REFRESH_FAMILY_TTL_SECONDS * 1000
  if (
    typeof existingFamilyExpMs === 'number' &&
    Number.isFinite(existingFamilyExpMs) &&
    existingFamilyExpMs > 0
  ) {
    const cappedExpMs = Math.min(existingFamilyExpMs, maxAllowedExpMs)
    const remainingSeconds = Math.max(
      0,
      Math.floor((cappedExpMs - nowMs) / 1000)
    )
    return {
      maxAgeSeconds: remainingSeconds,
      familyExpMs: cappedExpMs,
    }
  }
  return {
    maxAgeSeconds: REFRESH_FAMILY_TTL_SECONDS,
    familyExpMs: maxAllowedExpMs,
  }
}

export function serializeAccountCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean }
): string {
  const maxAge = Math.max(0, Math.floor(options.maxAge))
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${AUTH_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildAuthSetCookieHeaders(
  tokens: { access_token: string; refresh_token: string; expires_in?: number },
  options: {
    secure: boolean
    existingFamilyExpMs?: number | null
    nowMs?: number
  }
): string[] {
  const nowMs = options.nowMs ?? Date.now()
  const rawAccessTtl =
    typeof tokens.expires_in === 'number' &&
    Number.isFinite(tokens.expires_in) &&
    tokens.expires_in > 0
      ? Math.floor(tokens.expires_in)
      : DEFAULT_ACCESS_MAX_AGE_SECONDS

  const { maxAgeSeconds: refreshMaxAge, familyExpMs } =
    computeRefreshCookieMaxAge(options.existingFamilyExpMs, nowMs)

  const effectiveAccessMaxAge =
    refreshMaxAge > 0 ? Math.min(rawAccessTtl, refreshMaxAge) : rawAccessTtl

  return [
    serializeAccountCookie(ACCESS_COOKIE_NAME, tokens.access_token, {
      maxAge: effectiveAccessMaxAge,
      secure: options.secure,
    }),
    serializeAccountCookie(REFRESH_COOKIE_NAME, tokens.refresh_token, {
      maxAge: refreshMaxAge,
      secure: options.secure,
    }),
    serializeAccountCookie(REFRESH_EXP_COOKIE_NAME, String(familyExpMs), {
      maxAge: refreshMaxAge,
      secure: options.secure,
    }),
  ]
}

export function buildClearAuthSetCookieHeaders(options: {
  secure: boolean
}): string[] {
  return [
    serializeAccountCookie(ACCESS_COOKIE_NAME, '', {
      maxAge: 0,
      secure: options.secure,
    }),
    serializeAccountCookie(REFRESH_COOKIE_NAME, '', {
      maxAge: 0,
      secure: options.secure,
    }),
    serializeAccountCookie(REFRESH_EXP_COOKIE_NAME, '', {
      maxAge: 0,
      secure: options.secure,
    }),
  ]
}

export function parseCookieHeader(
  cookieHeader: string | null | undefined
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!cookieHeader) return out
  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=')
    if (idx <= 0) continue
    const key = segment.slice(0, idx).trim()
    const rawVal = segment.slice(idx + 1).trim()
    if (!key) continue
    try {
      out[key] = decodeURIComponent(rawVal)
    } catch {
      out[key] = rawVal
    }
  }
  return out
}

export function readAuthCookies(request: Request): ParsedAuthCookies {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const accessToken = cookies[ACCESS_COOKIE_NAME]?.trim() || null
  const refreshToken = cookies[REFRESH_COOKIE_NAME]?.trim() || null
  const rawExp = cookies[REFRESH_EXP_COOKIE_NAME]?.trim() || ''
  let refreshExpMs: number | null = null
  if (/^\d{10,16}$/.test(rawExp)) {
    const parsed = Number(rawExp)
    if (Number.isFinite(parsed) && parsed > 0) {
      refreshExpMs = parsed
    }
  }
  return { accessToken, refreshToken, refreshExpMs }
}

function collectAllowedOrigins(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>()
  let urlProto = 'http'
  try {
    const parsed = new URL(request.url)
    urlProto = parsed.protocol.replace(':', '').toLowerCase()
    allowed.add(parsed.origin.toLowerCase())
  } catch {
    // Ignore malformed request URL
  }

  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()
  const proto = forwardedProto || urlProto

  const forwardedHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim()
  const hostHeader = request.headers.get('host')?.trim()

  for (const candidateHost of [forwardedHost, hostHeader]) {
    if (!candidateHost) continue
    try {
      allowed.add(new URL(`${proto}://${candidateHost}`).origin.toLowerCase())
      if (forwardedProto && forwardedProto !== urlProto) {
        allowed.add(new URL(`${urlProto}://${candidateHost}`).origin.toLowerCase())
      }
    } catch {
      // Ignore invalid host header
    }
  }

  const configuredSiteUrl = env.NEXT_PUBLIC_SITE_URL?.trim()
  if (configuredSiteUrl) {
    try {
      allowed.add(new URL(configuredSiteUrl).origin.toLowerCase())
    } catch {
      // Ignore invalid NEXT_PUBLIC_SITE_URL
    }
  }

  return allowed
}

function extractHeaderOrigin(rawValue: string | null): string | null {
  if (!rawValue) return null
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  try {
    return new URL(trimmed).origin.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Enforces same-origin CSRF checks (Origin or Referer fallback) and optional
 * `application/json` Content-Type verification for all mutating BFF routes.
 */
export function validateMutationRequest(
  request: Request,
  options: { requireJson?: boolean; env?: Record<string, string | undefined> } = {}
): Response | null {
  const { requireJson = true, env = process.env } = options
  const allowedOrigins = collectAllowedOrigins(request, env)

  const originHeader = request.headers.get('origin')
  const refererHeader = request.headers.get('referer')

  let candidateOrigin: string | null = null
  if (originHeader !== null) {
    candidateOrigin = extractHeaderOrigin(originHeader)
  } else if (refererHeader !== null) {
    candidateOrigin = extractHeaderOrigin(refererHeader)
  }

  if (!candidateOrigin || !allowedOrigins.has(candidateOrigin)) {
    return jsonBffResponse(
      {
        code: 'FORBIDDEN_ORIGIN',
        message: 'Cross-origin request rejected.',
      },
      { status: 403 }
    )
  }

  if (requireJson) {
    const contentType = request.headers.get('content-type') || ''
    if (!contentType.toLowerCase().includes('application/json')) {
      return jsonBffResponse(
        {
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Content-Type must be application/json.',
        },
        { status: 415 }
      )
    }
  }

  return null
}

export function validatePathId(
  value: string | undefined | null,
  field = 'id'
): { ok: true; value: string } | { ok: false; response: Response } {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || !SAFE_PATH_ID_PATTERN.test(trimmed)) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: `Invalid ${field}` },
        { status: 400 }
      ),
    }
  }
  return { ok: true, value: trimmed }
}

export async function readAllowedJsonBody(
  request: Request,
  allowedKeys: readonly string[]
): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }
> {
  let rawText: string
  try {
    rawText = await request.text()
  } catch {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Failed to read request body.' },
        { status: 400 }
      ),
    }
  }

  if (Buffer.byteLength(rawText, 'utf8') > MAX_BFF_JSON_BODY_BYTES) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Request body exceeds allowed size.' },
        { status: 413 }
      ),
    }
  }

  if (!rawText.trim()) {
    return { ok: true, body: {} }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Expected a valid JSON object.' },
        { status: 400 }
      ),
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Expected a JSON object.' },
        { status: 400 }
      ),
    }
  }

  const allowedSet = new Set(allowedKeys)
  const record = parsed as Record<string, unknown>
  const filtered: Record<string, unknown> = {}

  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: `Unsupported field: ${key}` },
          { status: 400 }
        ),
      }
    }
    if (record[key] !== undefined) {
      filtered[key] = record[key]
    }
  }

  return { ok: true, body: filtered }
}

export function stripTokenFields<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value
  }
  const clone = { ...(value as Record<string, unknown>) }
  delete clone.access_token
  delete clone.refresh_token
  delete clone.token_type
  return clone as T
}

export function sanitizeAuthSuccessPayload(upstreamBody: Record<string, unknown>): {
  authenticated: true
  customer: unknown
  migrated_legacy_password?: true
} {
  return {
    authenticated: true,
    customer: upstreamBody.customer ?? null,
    ...(upstreamBody.migrated_legacy_password === true
      ? { migrated_legacy_password: true as const }
      : {}),
  }
}

function buildForwardedClientHeaders(
  request: Request,
  extra: Record<string, string> = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  }
  const forwardedFor = request.headers.get('x-forwarded-for')?.trim()
  if (forwardedFor) {
    headers['x-forwarded-for'] = forwardedFor
  }
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) {
    headers['x-real-ip'] = realIp
  }
  const userAgent = request.headers.get('user-agent')?.trim()
  if (userAgent) {
    headers['user-agent'] = userAgent
  }
  return headers
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function pruneRecentRefreshCache(
  recent: Map<string, CachedRefreshEntry>,
  nowMs: number
): void {
  for (const [k, entry] of recent.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      recent.delete(k)
    }
  }
  while (recent.size >= MAX_REFRESH_CACHE_SIZE) {
    const oldestKey = recent.keys().next().value
    if (oldestKey === undefined) break
    recent.delete(oldestKey)
  }
}

/**
 * Single-flight refresh deduplication keyed by sha256(refresh_token).
 * - Concurrent requests sharing the same refresh_token await a single upstream POST /store/account/auth/refresh.
 * - Successful rotations are cached for 8 seconds (bounded to 4,096 entries) so rapid parallel
 *   tab requests never trigger backend reuse_detected family revocation.
 * - Failures are NEVER cached and old refresh tokens are NEVER retried on indeterminate/5xx errors.
 */
export async function refreshWithSingleFlight(
  refreshToken: string,
  existingFamilyExpMs: number | null,
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<SingleFlightRefreshResult> {
  const configResult = resolveBffUpstreamConfig(runtime.env)
  if (!configResult.ok) {
    return {
      ok: false,
      status: 503,
      code: 'BFF_CONFIG_UNAVAILABLE',
      message: 'Store API publishable key is not configured.',
      clearCookies: false,
    }
  }

  const nowFn = runtime.nowMs ?? Date.now
  const nowMs = nowFn()
  const state = getRefreshState()
  const key = sha256Hex(refreshToken)

  const cached = state.recent.get(key)
  if (cached) {
    if (cached.expiresAtMs > nowMs) {
      return cached.result
    }
    state.recent.delete(key)
  }

  const inFlight = state.inFlight.get(key)
  if (inFlight) {
    return inFlight
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  const executeRefresh = async (): Promise<SingleFlightRefreshResult> => {
    try {
      const upstreamRes = await fetchImpl(
        `${backendUrl}/store/account/auth/refresh`,
        {
          method: 'POST',
          headers: buildForwardedClientHeaders(request, {
            'Content-Type': 'application/json',
            'x-publishable-api-key': publishableKey,
          }),
          body: JSON.stringify({ refresh_token: refreshToken }),
          cache: 'no-store',
        }
      )

      const parsed = await parseJsonSafe(upstreamRes)
      const retryAfter = upstreamRes.headers.get('retry-after')

      if (upstreamRes.ok) {
        const accessToken =
          typeof parsed.access_token === 'string' ? parsed.access_token.trim() : ''
        const nextRefreshToken =
          typeof parsed.refresh_token === 'string'
            ? parsed.refresh_token.trim()
            : ''

        if (!accessToken || !nextRefreshToken) {
          return {
            ok: false,
            status: 502,
            code: 'INVALID_AUTH_RESPONSE',
            message: 'Upstream refresh response was incomplete.',
            clearCookies: false,
          }
        }

        const completeNow = nowFn()
        const { familyExpMs } = computeRefreshCookieMaxAge(
          existingFamilyExpMs,
          completeNow
        )
        const expiresIn =
          typeof parsed.expires_in === 'number' &&
          Number.isFinite(parsed.expires_in) &&
          parsed.expires_in > 0
            ? Math.floor(parsed.expires_in)
            : DEFAULT_ACCESS_MAX_AGE_SECONDS

        const successResult: Extract<SingleFlightRefreshResult, { ok: true }> = {
          ok: true,
          access_token: accessToken,
          refresh_token: nextRefreshToken,
          expires_in: expiresIn,
          customer: parsed.customer ?? null,
          familyExpMs,
        }

        pruneRecentRefreshCache(state.recent, completeNow)
        state.recent.set(key, {
          result: successResult,
          expiresAtMs: completeNow + RECENT_REFRESH_TTL_MS,
        })

        return successResult
      }

      if (upstreamRes.status === 401) {
        return {
          ok: false,
          status: 401,
          code:
            typeof parsed.code === 'string' && parsed.code.trim()
              ? parsed.code
              : 'SESSION_REVOKED',
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message
              : 'Your session has expired. Please sign in again.',
          clearCookies: true,
          retryAfter,
        }
      }

      return {
        ok: false,
        status: upstreamRes.status,
        code:
          typeof parsed.code === 'string' && parsed.code.trim()
            ? parsed.code
            : `HTTP_${upstreamRes.status}`,
        message:
          typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message
            : 'Unable to refresh session right now.',
        clearCookies: false,
        retryAfter,
      }
    } catch {
      // Indeterminate network failure: NEVER cache and NEVER retry with the old refresh token.
      return {
        ok: false,
        status: 503,
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Unable to reach the authentication service right now.',
        clearCookies: false,
      }
    }
  }

  const promise = executeRefresh().finally(() => {
    if (state.inFlight.get(key) === promise) {
      state.inFlight.delete(key)
    }
  })

  state.inFlight.set(key, promise)
  return promise
}

export interface ProxyAuthenticatedOptions extends BffRuntimeOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  upstreamPath: string
  body?: Record<string, unknown>
  buildBody?: (ctx: { refreshToken: string | null }) => Record<string, unknown>
  extraUpstreamHeaders?: Record<string, string>
}

export interface ProxyAuthenticatedRawResult {
  status: number
  body: Record<string, unknown>
  setCookies: string[]
  retryAfter: string | null
}

/**
 * Core authenticated proxy returning raw status/body/cookies so callers like
 * `/account/api/auth/session` and `/account/api/auth/logout` can customize response shapes.
 */
export async function executeAuthenticatedMedusa(
  request: Request,
  options: ProxyAuthenticatedOptions
): Promise<ProxyAuthenticatedRawResult> {
  const configResult = resolveBffUpstreamConfig(options.env)
  if (!configResult.ok) {
    return {
      status: 503,
      body: {
        code: 'BFF_CONFIG_UNAVAILABLE',
        message: 'Store API publishable key is not configured.',
      },
      setCookies: [],
      retryAfter: null,
    }
  }

  const secure = isSecureCookieRequest(request)
  const nowFn = options.nowMs ?? Date.now
  const fetchImpl = options.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  const cookies = readAuthCookies(request)
  let currentAccessToken = cookies.accessToken
  let currentRefreshToken = cookies.refreshToken
  let currentRefreshExpMs = cookies.refreshExpMs
  let didRefresh = false
  let setCookies: string[] = []

  if (!currentAccessToken && !currentRefreshToken) {
    return {
      status: 401,
      body: {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      setCookies: [],
      retryAfter: null,
    }
  }

  const performRefresh = async (): Promise<ProxyAuthenticatedRawResult | null> => {
    if (!currentRefreshToken) {
      return {
        status: 401,
        body: {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        setCookies: buildClearAuthSetCookieHeaders({ secure }),
        retryAfter: null,
      }
    }

    didRefresh = true
    const refreshed = await refreshWithSingleFlight(
      currentRefreshToken,
      currentRefreshExpMs,
      request,
      options
    )

    if (!refreshed.ok) {
      return {
        status: refreshed.status,
        body: {
          code: refreshed.code,
          message: refreshed.message,
        },
        setCookies: refreshed.clearCookies
          ? buildClearAuthSetCookieHeaders({ secure })
          : [],
        retryAfter: refreshed.retryAfter ?? null,
      }
    }

    currentAccessToken = refreshed.access_token
    currentRefreshToken = refreshed.refresh_token
    currentRefreshExpMs = refreshed.familyExpMs
    setCookies = buildAuthSetCookieHeaders(refreshed, {
      secure,
      existingFamilyExpMs: refreshed.familyExpMs,
      nowMs: nowFn(),
    })
    return null
  }

  if (!currentAccessToken && currentRefreshToken) {
    const failure = await performRefresh()
    if (failure) return failure
  }

  const callUpstream = async () => {
    const resolvedBody = options.buildBody
      ? options.buildBody({ refreshToken: currentRefreshToken })
      : options.body

    const headers = buildForwardedClientHeaders(request, {
      'x-publishable-api-key': publishableKey,
      Authorization: `Bearer ${currentAccessToken}`,
      ...(options.method === 'POST' || options.method === 'PATCH'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.extraUpstreamHeaders ?? {}),
    })

    const upstreamRes = await fetchImpl(`${backendUrl}${options.upstreamPath}`, {
      method: options.method,
      headers,
      cache: 'no-store',
      ...(options.method === 'POST' || options.method === 'PATCH'
        ? { body: JSON.stringify(resolvedBody ?? {}) }
        : {}),
    })

    const parsed = await parseJsonSafe(upstreamRes)
    return {
      status: upstreamRes.status,
      body: stripTokenFields(parsed),
      retryAfter: upstreamRes.headers.get('retry-after'),
    }
  }

  try {
    let result = await callUpstream()
    if (result.status === 401 && !didRefresh && currentRefreshToken) {
      const failure = await performRefresh()
      if (failure) return failure
      result = await callUpstream()
    }

    if (result.status === 401 && !currentRefreshToken) {
      setCookies = buildClearAuthSetCookieHeaders({ secure })
    }

    return {
      status: result.status,
      body: result.body,
      setCookies,
      retryAfter: result.retryAfter,
    }
  } catch {
    return {
      status: 503,
      body: {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Unable to reach the store service right now.',
      },
      setCookies,
      retryAfter: null,
    }
  }
}

export async function proxyAuthenticatedMedusa(
  request: Request,
  options: ProxyAuthenticatedOptions
): Promise<Response> {
  const result = await executeAuthenticatedMedusa(request, options)
  return jsonBffResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: result.retryAfter
      ? { 'Retry-After': result.retryAfter }
      : undefined,
  })
}

/**
 * Shared handler for public authentication endpoints that issue a fresh
 * 30-day refresh session family (`otp/verify`, `password/login`, `password/reset`, `google`).
 * Always strips `access_token` and `refresh_token` from the JSON response body.
 */
export async function handlePublicAuthIssue(
  request: Request,
  upstreamPath: string,
  allowedKeys: readonly string[],
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const configResult = resolveBffUpstreamConfig(runtime.env)
  if (!configResult.ok) return configResult.response

  const parsedBody = await readAllowedJsonBody(request, allowedKeys)
  if (!parsedBody.ok) return parsedBody.response

  const fetchImpl = runtime.fetchImpl ?? fetch
  const nowFn = runtime.nowMs ?? Date.now
  const secure = isSecureCookieRequest(request)
  const { backendUrl, publishableKey } = configResult.config

  try {
    const upstreamRes = await fetchImpl(`${backendUrl}${upstreamPath}`, {
      method: 'POST',
      headers: buildForwardedClientHeaders(request, {
        'Content-Type': 'application/json',
        'x-publishable-api-key': publishableKey,
      }),
      body: JSON.stringify(parsedBody.body),
      cache: 'no-store',
    })

    const parsed = await parseJsonSafe(upstreamRes)
    const retryAfter = upstreamRes.headers.get('retry-after')

    if (!upstreamRes.ok) {
      return jsonBffResponse(stripTokenFields(parsed), {
        status: upstreamRes.status,
        extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
      })
    }

    const accessToken =
      typeof parsed.access_token === 'string' ? parsed.access_token.trim() : ''
    const refreshToken =
      typeof parsed.refresh_token === 'string' ? parsed.refresh_token.trim() : ''

    if (!accessToken || !refreshToken) {
      return jsonBffResponse(
        {
          code: 'INVALID_AUTH_RESPONSE',
          message: 'Authentication response was incomplete.',
        },
        { status: 502 }
      )
    }

    const setCookies = buildAuthSetCookieHeaders(
      {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in:
          typeof parsed.expires_in === 'number' ? parsed.expires_in : undefined,
      },
      {
        secure,
        existingFamilyExpMs: null,
        nowMs: nowFn(),
      }
    )

    return jsonBffResponse(sanitizeAuthSuccessPayload(parsed), {
      status: 200,
      setCookies,
    })
  } catch {
    return jsonBffResponse(
      {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Authentication service is temporarily unavailable.',
      },
      { status: 503 }
    )
  }
}

/**
 * Shared handler for public JSON POST endpoints that do not issue cookies
 * (e.g. `POST /store/account/auth/otp/request`).
 */
export async function handlePublicAuthForward(
  request: Request,
  upstreamPath: string,
  allowedKeys: readonly string[],
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const configResult = resolveBffUpstreamConfig(runtime.env)
  if (!configResult.ok) return configResult.response

  const parsedBody = await readAllowedJsonBody(request, allowedKeys)
  if (!parsedBody.ok) return parsedBody.response

  const fetchImpl = runtime.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  try {
    const upstreamRes = await fetchImpl(`${backendUrl}${upstreamPath}`, {
      method: 'POST',
      headers: buildForwardedClientHeaders(request, {
        'Content-Type': 'application/json',
        'x-publishable-api-key': publishableKey,
      }),
      body: JSON.stringify(parsedBody.body),
      cache: 'no-store',
    })

    const parsed = await parseJsonSafe(upstreamRes)
    const retryAfter = upstreamRes.headers.get('retry-after')

    return jsonBffResponse(stripTokenFields(parsed), {
      status: upstreamRes.status,
      extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
    })
  } catch {
    return jsonBffResponse(
      {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Authentication service is temporarily unavailable.',
      },
      { status: 503 }
    )
  }
}

export function parsePaginationQuery(
  searchParams: URLSearchParams,
  options: { maxLimit?: number } = {}
):
  | { ok: true; queryString: string }
  | { ok: false; response: Response } {
  const maxLimit = options.maxLimit ?? 50
  const allowed = new Set(['limit', 'offset'])
  const out = new URLSearchParams()

  for (const key of searchParams.keys()) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: `Unsupported query parameter: ${key}` },
          { status: 400 }
        ),
      }
    }
  }

  const rawLimit = searchParams.get('limit')
  if (rawLimit !== null) {
    if (!/^\d{1,4}$/.test(rawLimit)) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Invalid limit' },
          { status: 400 }
        ),
      }
    }
    const limitNum = Number(rawLimit)
    if (limitNum < 1 || limitNum > maxLimit) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Invalid limit' },
          { status: 400 }
        ),
      }
    }
    out.set('limit', String(limitNum))
  }

  const rawOffset = searchParams.get('offset')
  if (rawOffset !== null) {
    if (!/^\d{1,10}$/.test(rawOffset)) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Invalid offset' },
          { status: 400 }
        ),
      }
    }
    const offsetNum = Number(rawOffset)
    if (offsetNum < 0 || offsetNum > 2_147_483_647) {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Invalid offset' },
          { status: 400 }
        ),
      }
    }
    out.set('offset', String(offsetNum))
  }

  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}
