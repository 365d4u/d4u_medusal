import { visitorIp, visitorUserAgent } from '../../../../packages/contracts/src/tracking-client.ts'
import { createHash, randomBytes } from 'node:crypto'
import {
  readBoundedJson,
  readBoundedText,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bounded-json.ts'
import { parseAnonymousId } from './tracking/attribution.ts'
import { cartDraftCookie, draftCookie, rotateDraftGenCookie } from './checkout-draft-cookie.ts'

export {
  readBoundedJson,
  readBoundedText,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
}

export const ACCESS_COOKIE_NAME = 'd4u_cust_at'
export const REFRESH_COOKIE_NAME = 'd4u_cust_rt'
export const DEVICE_ID_COOKIE_NAME = 'd4u_cust_did'
export const AUTH_COOKIE_PATH = '/account'

const STOREFRONT_COMMERCE_COOKIE_NAMES = [
  'd4u_web_cart_v1',
  'd4u_web_chk_v1',
  'd4u_web_rcpt_v1',
] as const

export const DEFAULT_ACCESS_MAX_AGE_SECONDS = 900
export const REFRESH_FAMILY_TTL_SECONDS = 30 * 24 * 60 * 60 // 2,592,000s (30 days)
export const MAX_IN_FLIGHT_REFRESHES = 1_024
export const MAX_BFF_JSON_BODY_BYTES = 32 * 1024
export const UPSTREAM_FETCH_TIMEOUT_MS = 8_000
export const STUDIO_PRODUCTS_TIMEOUT_MS = 15_000
export const SYNC_OTP_UPSTREAM_TIMEOUT_MS = 12_000
// Login mail gets 15s after OTP issuance. Leave room for the database and response.
export const LOGIN_OTP_UPSTREAM_TIMEOUT_MS = 20_000
export const GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS = 15_000
export const MAX_UPSTREAM_AUTH_RESPONSE_BYTES = 256 * 1024
export const MAX_UPSTREAM_PROXY_RESPONSE_BYTES = 1024 * 1024

const ISO_8601_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/

export const SAFE_PATH_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
export const VALID_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

/**
 * Business-logic 401 error codes that MUST NEVER be misinterpreted as an expired
 * access token (no refresh attempt, no upstream write replay, no cookie clear).
 */
export const NON_SESSION_401_CODES: ReadonlySet<string> = new Set([
  'INVALID_CREDENTIALS',
  'INVALID_OR_EXPIRED_CODE',
])

const SESSION_401_CODES: ReadonlySet<string> = new Set([
  'UNAUTHORIZED',
  'AUTH_REQUIRED',
  'SESSION_REVOKED',
  'TOKEN_EXPIRED',
  'ORDER_SIGN_IN_REQUIRED',
])

export const BFF_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

export interface RequestAuthContext {
  accessToken: string | null
  refreshToken: string | null
  deviceId: string | null
  didRefresh: boolean
  sessionCleared: boolean
  setCookies: string[]
}

export interface BffRuntimeOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
  timeoutMs?: number
  maxInFlightRefreshes?: number
  maxResponseBytes?: number
  authContext?: RequestAuthContext
}

export interface BffUpstreamConfig {
  backendUrl: string
  publishableKey: string
}

export interface AuthTokenBundle {
  access_token: string
  refresh_token: string
  device_id: string
  expires_in?: number
  refresh_expires_at: string
  customer?: unknown
}

export interface ParsedAuthCookies {
  accessToken: string | null
  refreshToken: string | null
  deviceId: string | null
}

export type SingleFlightRefreshResult =
  | {
      ok: true
      access_token: string
      refresh_token: string
      device_id: string
      expires_in: number
      refresh_expires_at: string
      customer: unknown
    }
  | {
      ok: false
      status: number
      code: string
      message: string
      clearCookies: boolean
      retryAfter?: string | null
    }

interface RefreshSingleFlightState {
  inFlight: Map<string, Promise<SingleFlightRefreshResult>>
}

const REFRESH_STATE_SYMBOL = Symbol.for('d4u.bff.refresh.state')

function getRefreshState(): RefreshSingleFlightState {
  const g = globalThis as Record<symbol, RefreshSingleFlightState | undefined>
  if (!g[REFRESH_STATE_SYMBOL]) {
    g[REFRESH_STATE_SYMBOL] = {
      inFlight: new Map(),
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
}

export function getBffRefreshInFlightCountForTests(): number {
  return getRefreshState().inFlight.size
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function generateDeviceId(): string {
  return randomBytes(32).toString('base64url')
}

export function isValidDeviceId(value: string | null | undefined): value is string {
  return typeof value === 'string' && VALID_DEVICE_ID_PATTERN.test(value)
}

/**
 * Inspects a JWT access token's `exp` claim (without signature verification, which
 * remains authoritative on the backend) to detect locally expired JWTs before
 * dispatching upstream business requests. Opaque or malformed tokens return `false`.
 */
export function isJwtAccessTokenExpired(
  token: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (typeof token !== 'string') return false
  const parts = token.trim().split('.')
  if (parts.length !== 3 || !parts[1]) return false
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8')
    const payload = JSON.parse(payloadJson) as Record<string, unknown>
    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp)
    ) {
      return false
    }
    return payload.exp * 1000 <= nowMs
  } catch {
    return false
  }
}

interface UpstreamJsonResponse {
  media?: Response
  status: number
  ok: boolean
  headers: Headers
  body: Record<string, unknown>
}

async function readUpstreamTextBounded(
  response: Response,
  controller: AbortController,
  isTimedOut: () => boolean,
  maxBytes: number
): Promise<string> {
  return readBoundedText(response, maxBytes, {
    signal: controller.signal,
    isTimedOut,
  })
}

function parseJsonObjectSafe(rawText: string): Record<string, unknown> {
  if (!rawText) return {}
  try {
    const parsed = JSON.parse(rawText)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * Performs an upstream fetch AND consumes the full response body under a single
 * AbortController deadline and streaming response byte limit. The timer is cleared
 * ONLY after the entire response body finishes reading or aborts.
 */
export async function fetchUpstreamJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; maxResponseBytes?: number; streamMedia?: boolean } = {}
): Promise<UpstreamJsonResponse> {
  const effectiveTimeout =
    typeof options.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : UPSTREAM_FETCH_TIMEOUT_MS

  const effectiveMaxBytes =
    typeof options.maxResponseBytes === 'number' &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : MAX_UPSTREAM_AUTH_RESPONSE_BYTES

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, effectiveTimeout)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    })
    // Only an authenticated media route opts into streaming. Errors still follow
    // the bounded JSON and normal session-refresh path below.
    if (options.streamMedia && (response.status === 200 || response.status === 206)) {
      return { status: response.status, ok: true, headers: response.headers, body: {}, media: response }
    }
    const rawText = await readUpstreamTextBounded(
      response,
      controller,
      () => timedOut,
      effectiveMaxBytes
    )
    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      body: parseJsonObjectSafe(rawText),
    }
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      throw new UpstreamTimeoutError()
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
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

export function mergeSetCookieHeaders(
  ...cookieLists: ReadonlyArray<readonly string[] | undefined>
): string[] {
  const byName = new Map<string, string>()
  const unkeyed: string[] = []
  for (const list of cookieLists) {
    if (!list) continue
    for (const header of list) {
      if (!header) continue
      const eqIdx = header.indexOf('=')
      if (eqIdx <= 0) {
        unkeyed.push(header)
        continue
      }
      const name = header.slice(0, eqIdx).trim()
      if (!name) {
        unkeyed.push(header)
        continue
      }
      byName.delete(name)
      byName.set(name, header)
    }
  }
  return [...byName.values(), ...unkeyed]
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
    for (const cookie of mergeSetCookieHeaders(options.setCookies)) {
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

function isLoopbackHost(hostValue: string): boolean {
  const hostname = extractHostname(hostValue)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

export function isLocalDirectHttpRequest(request: Request): boolean {
  const rawForwardedProto = request.headers.get('x-forwarded-proto')
  if (rawForwardedProto) {
    const protos = rawForwardedProto
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
    if (protos.some((proto) => proto !== 'http')) {
      return false
    }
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

  if (!isLoopbackHost(urlHost)) {
    return false
  }

  const hostHeader = request.headers.get('host')?.trim()
  if (hostHeader && !isLoopbackHost(hostHeader)) {
    return false
  }

  const rawForwardedHost = request.headers.get('x-forwarded-host')
  if (rawForwardedHost) {
    const hosts = rawForwardedHost
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
    if (hosts.some((host) => !isLoopbackHost(host))) {
      return false
    }
  }

  return true
}

/**
 * Production enforces `Secure: true` unconditionally unless the explicit local
 * loopback smoke-test override `ALLOW_LOCAL_HTTP_AUTH_COOKIES=1` is set AND the
 * request is a genuine loopback HTTP request without `x-forwarded-proto: https`.
 */
export function isSecureCookieRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env
): boolean {
  const isProduction = env.NODE_ENV === 'production'
  if (isProduction && env.ALLOW_LOCAL_HTTP_AUTH_COOKIES !== '1') {
    return true
  }
  return !isLocalDirectHttpRequest(request)
}

/**
 * Validates and parses the backend's authoritative ISO-8601 `refresh_expires_at` timestamp.
 * Strictly verifies real Gregorian calendar dates (rejecting overflow dates like 2027-02-30
 * or non-leap 2025-02-29 while accepting valid leap days like 2028-02-29).
 * Returns null if missing, empty, non-ISO, invalid calendar date, or unparseable (fail-closed).
 */
export function parseAuthoritativeRefreshExpiresAt(
  value: unknown
): { iso: string; expiresAtMs: number } | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null

  const match = ISO_8601_TIMESTAMP_PATTERN.exec(trimmed)
  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const tzSign = match[9]
  const tzHour = match[10] !== undefined ? Number(match[10]) : 0
  const tzMinute = match[11] !== undefined ? Number(match[11]) : 0

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    return null
  }

  // Verify exact Gregorian calendar date without Date rollover (e.g. rejects 2027-02-30, 2025-02-29).
  const calendarCheck = new Date(Date.UTC(year, month - 1, day))
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() + 1 !== month ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null
  }

  const parsedMs = Date.parse(trimmed)
  if (!Number.isFinite(parsedMs)) {
    return null
  }

  const offsetMinutes =
    tzSign === '+'
      ? tzHour * 60 + tzMinute
      : tzSign === '-'
        ? -(tzHour * 60 + tzMinute)
        : 0
  const localWallDate = new Date(parsedMs + offsetMinutes * 60_000)
  if (
    localWallDate.getUTCFullYear() !== year ||
    localWallDate.getUTCMonth() + 1 !== month ||
    localWallDate.getUTCDate() !== day ||
    localWallDate.getUTCHours() !== hour ||
    localWallDate.getUTCMinutes() !== minute ||
    localWallDate.getUTCSeconds() !== second
  ) {
    return null
  }

  return { iso: trimmed, expiresAtMs: parsedMs }
}

/**
 * Computes refresh & device cookie `Max-Age` from backend's authoritative
 * ISO-8601 `refresh_expires_at` timestamp. Throws if missing or invalid
 * (never fabricates a 30-day fallback lifetime).
 */
export function computeRefreshMaxAgeFromAuthoritative(
  refreshExpiresAt: string | null | undefined,
  nowMs = Date.now()
): { maxAgeSeconds: number; expiresAtMs: number } {
  const parsed = parseAuthoritativeRefreshExpiresAt(refreshExpiresAt)
  if (!parsed) {
    throw new Error(
      'Upstream authentication response is missing a valid authoritative refresh_expires_at timestamp.'
    )
  }
  const remainingSeconds = Math.max(
    0,
    Math.floor((parsed.expiresAtMs - nowMs) / 1000)
  )
  return {
    maxAgeSeconds: remainingSeconds,
    expiresAtMs: parsed.expiresAtMs,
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
  tokens: {
    access_token: string
    refresh_token: string
    device_id: string
    expires_in?: number
    refresh_expires_at: string
  },
  options: {
    secure: boolean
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

  const { maxAgeSeconds: refreshMaxAge } = computeRefreshMaxAgeFromAuthoritative(
    tokens.refresh_expires_at,
    nowMs
  )

  // If the authoritative refresh family has 0 remaining seconds, expire access cookie too.
  const effectiveAccessMaxAge =
    refreshMaxAge <= 0 ? 0 : Math.min(rawAccessTtl, refreshMaxAge)

  return [
    serializeAccountCookie(ACCESS_COOKIE_NAME, tokens.access_token, {
      maxAge: effectiveAccessMaxAge,
      secure: options.secure,
    }),
    serializeAccountCookie(REFRESH_COOKIE_NAME, tokens.refresh_token, {
      maxAge: refreshMaxAge,
      secure: options.secure,
    }),
    serializeAccountCookie(DEVICE_ID_COOKIE_NAME, tokens.device_id, {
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
    serializeAccountCookie(DEVICE_ID_COOKIE_NAME, '', {
      maxAge: 0,
      secure: options.secure,
    }),
  ]
}

export function buildClearStorefrontCommerceCookieHeaders(options: {
  secure: boolean
}): string[] {
  return STOREFRONT_COMMERCE_COOKIE_NAMES.map((name) => {
    const parts = [
      `${name}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ]
    if (options.secure) {
      parts.push('Secure')
    }
    return parts.join('; ')
  })
}

export function buildClearSessionAndCommerceCookieHeaders(options: {
  secure: boolean
  env?: Record<string, string | undefined>
}): string[] {
  const rotatedGen = rotateDraftGenCookie(options.env)
  return [
    ...buildClearAuthSetCookieHeaders(options),
    ...buildClearStorefrontCommerceCookieHeaders(options),
    draftCookie(''),
    cartDraftCookie(''),
    ...(rotatedGen ? [rotatedGen] : []),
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
  const rawDeviceId = cookies[DEVICE_ID_COOKIE_NAME]?.trim() || null
  const deviceId = isValidDeviceId(rawDeviceId) ? rawDeviceId : null
  return { accessToken, refreshToken, deviceId }
}

/**
 * Creates a mutable request-scoped authentication context initialized from the
 * incoming request's HttpOnly cookies so multi-step BFF handlers reuse freshly
 * rotated access/refresh tokens and emit Set-Cookie headers exactly once.
 */
export function createRequestAuthContext(request: Request): RequestAuthContext {
  const cookies = readAuthCookies(request)
  return {
    accessToken: cookies.accessToken,
    refreshToken: cookies.refreshToken,
    deviceId: cookies.deviceId,
    didRefresh: false,
    sessionCleared: false,
    setCookies: [],
  }
}

function parseExactHttpOrigin(
  rawUrl: string,
  options: { requireHttps?: boolean } = {}
): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (options.requireHttps) {
      if (parsed.protocol !== 'https:') {
        return null
      }
    } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

function isStrictProductionOriginMode(
  request: Request,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.NODE_ENV !== 'production') {
    return false
  }
  if (env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' && isLocalDirectHttpRequest(request)) {
    return false
  }
  return true
}

function collectAllowedOrigins(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>()
  const strictProduction = isStrictProductionOriginMode(request, env)
  const appOriginRaw = env.APP_ORIGIN?.trim() || ''
  const siteUrlRaw = env.NEXT_PUBLIC_SITE_URL?.trim() || ''

  // In production (unless ALLOW_LOCAL_HTTP_AUTH_COOKIES=1 AND the request is a
  // genuine local loopback HTTP request), ONLY configured `https:` origins in
  // APP_ORIGIN / NEXT_PUBLIC_SITE_URL are allowed. Never accept `http:` origins
  // and NEVER fall back to the request Host header (fail-closed).
  if (strictProduction) {
    for (const raw of [appOriginRaw, siteUrlRaw]) {
      if (!raw) continue
      const parsedOrigin = parseExactHttpOrigin(raw, { requireHttps: true })
      if (parsedOrigin) {
        allowed.add(parsedOrigin)
      }
    }
    return allowed
  }

  // Non-production or explicit local HTTP smoke mode:
  // When a controlled site origin is configured, ONLY configured origin(s) are accepted.
  // Never widen the allowlist with Host or X-Forwarded-Host headers.
  if (appOriginRaw || siteUrlRaw) {
    for (const raw of [appOriginRaw, siteUrlRaw]) {
      if (!raw) continue
      const parsedOrigin = parseExactHttpOrigin(raw)
      if (parsedOrigin) {
        allowed.add(parsedOrigin)
      }
    }
    return allowed
  }

  // Fallback when no canonical site origin is configured: match strictly against
  // a single validated Host (or request URL host) and a single scheme. Never trust X-Forwarded-Host.
  let parsedUrl: URL
  try {
    parsedUrl = new URL(request.url)
  } catch {
    return allowed
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return allowed
  }

  const rawHostHeader = request.headers.get('host')?.trim() || ''
  let singleHost = parsedUrl.host
  if (rawHostHeader) {
    if (/[\s,/@\\]/.test(rawHostHeader)) {
      return allowed
    }
    singleHost = rawHostHeader
  }

  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()

  const singleProto =
    parsedUrl.protocol === 'https:' || forwardedProto === 'https'
      ? 'https:'
      : 'http:'

  const fallbackOrigin = parseExactHttpOrigin(`${singleProto}//${singleHost}`)
  if (fallbackOrigin) {
    allowed.add(fallbackOrigin)
  }

  return allowed
}

function extractHeaderOrigin(rawValue: string | null): string | null {
  if (!rawValue) return null
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  return parseExactHttpOrigin(trimmed)
}

export function isExactJsonContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase()
  return mediaType === 'application/json'
}

/**
 * Enforces same-origin CSRF checks (Origin or Referer fallback) and optional
 * exact `application/json` Content-Type verification for all mutating BFF routes.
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
    const contentType = request.headers.get('content-type')
    if (!isExactJsonContentType(contentType)) {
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

function payloadTooLargeResponse(): Response {
  return jsonBffResponse(
    {
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds 32 KiB limit.',
    },
    { status: 413 }
  )
}

/**
 * Streams a JSON request body with a strict 32 KiB byte cap, rejecting
 * oversized Content-Length headers upfront and cancelling the stream immediately
 * if accumulated chunks exceed MAX_BFF_JSON_BODY_BYTES.
 */
export async function readJsonObjectBody(request: Request, maxBytes = MAX_BFF_JSON_BODY_BYTES): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }
> {
  const rawContentLength = request.headers.get('content-length')?.trim()
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, response: payloadTooLargeResponse() }
    }
  }

  let rawText = ''
  if (request.body) {
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel()
          } catch {
            // Ignore stream cancellation errors.
          }
          return { ok: false, response: payloadTooLargeResponse() }
        }
        chunks.push(value)
      }
    } catch {
      return {
        ok: false,
        response: jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Failed to read request body.' },
          { status: 400 }
        ),
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore if reader already released.
      }
    }

    if (totalBytes > 0) {
      const combined = new Uint8Array(totalBytes)
      let offset = 0
      for (const chunk of chunks) {
        combined.set(chunk, offset)
        offset += chunk.byteLength
      }
      rawText = new TextDecoder('utf-8').decode(combined)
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

  return { ok: true, body: parsed as Record<string, unknown> }
}

export async function readAllowedJsonBody(
  request: Request,
  allowedKeys: readonly string[],
  maxBytes = MAX_BFF_JSON_BODY_BYTES
): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }
> {
  const parsed = await readJsonObjectBody(request, maxBytes)
  if (!parsed.ok) return parsed
  const allowedSet = new Set(allowedKeys)
  const record = parsed.body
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
} {
  return {
    authenticated: true,
    customer: upstreamBody.customer ?? null,
  }
}

/**
 * Classifies whether an upstream 401 strictly represents a session-authentication
 * failure (expired/revoked access token or missing session).
 * Only returns true when:
 * - `body.code` is one of the explicit known session-auth codes
 *   (`UNAUTHORIZED`, `AUTH_REQUIRED`, `SESSION_REVOKED`, `TOKEN_EXPIRED`), OR
 * - `body.code` is absent AND `body.message === 'Unauthorized'` (exact Medusa framework 401).
 * Empty bodies, malformed JSON, unknown codes, business 401s, or non-standard messages
 * (e.g. MFA prompts) return false so they pass through untouched without refreshing or clearing cookies.
 */
export function isSessionAuth401(
  status: number,
  body: Record<string, unknown>
): boolean {
  if (status !== 401) return false
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (code) {
    return SESSION_401_CODES.has(code)
  }
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  return message === 'Unauthorized'
}

// Ingress must overwrite these headers. Only opt into Cloudflare on trusted deployments.
export function visitorHeaders(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  const ip = visitorIp(
    env.TRUST_CF_CONNECTING_IP === 'true' && request.headers.get('cf-connecting-ip'),
    request.headers.get('x-forwarded-for'),
    request.headers.get('x-real-ip')
  )
  const ua = visitorUserAgent(request.headers.get('user-agent'))
  return {
    ...(ip && { 'x-forwarded-for': ip }),
    ...(ua && { 'user-agent': ua }),
  }
}

export function buildForwardedClientHeaders(
  request: Request,
  extra: Record<string, string> = {},
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
    ...visitorHeaders(request, env),
  }
  // Preserve valid downstream proxy hops for the account rate limiter's right-to-left walk.
  const chain = request.headers.get('x-forwarded-for')?.split(',').map(ip => visitorIp(ip)).filter(Boolean)
  if (chain?.length) {
    const first = headers['x-forwarded-for']
    headers['x-forwarded-for'] = (first && first !== chain[0] ? [first, ...chain] : chain).join(', ')
  }
  const realIp = visitorIp(request.headers.get('x-real-ip'))
  if (realIp) headers['x-real-ip'] = realIp
  return headers
}

function resolveDefaultProxyResponseLimit(upstreamPath: string): number {
  if (
    upstreamPath.startsWith('/store/account/auth/') ||
    upstreamPath.startsWith('/store/account/password') ||
    upstreamPath === '/store/account/profile'
  ) {
    return MAX_UPSTREAM_AUTH_RESPONSE_BYTES
  }
  return MAX_UPSTREAM_PROXY_RESPONSE_BYTES
}

/**
 * Single-flight in-process refresh deduplication keyed by sha256(refresh_token + device_id).
 * - Only genuinely concurrent in-flight requests within the same BFF process share one
 *   upstream POST /store/account/auth/refresh carrying `{ refresh_token, device_id }`.
 * - No post-completion local success cache (`recent`) is retained; once the in-flight call
 *   finishes its slot is removed immediately in `finally`, and any late or cross-replica
 *   retry goes directly to the backend DB for authoritative parent-row binding & 15s grace
 *   adjudication.
 * - Requires a valid authoritative ISO-8601 `refresh_expires_at` (fail-closed 502).
 * - In-flight requests are bounded by MAX_IN_FLIGHT_REFRESHES (returning 503 SERVICE_BUSY).
 * - Full upstream fetch + body consumption is bounded by an 8s AbortController timeout
 *   (504 UPSTREAM_TIMEOUT) and 256 KiB response body cap (502 INVALID_UPSTREAM_RESPONSE).
 */
export async function refreshWithSingleFlight(
  refreshToken: string,
  deviceId: string | null,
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

  const state = getRefreshState()
  const hasBoundDeviceId = isValidDeviceId(deviceId)
  const key = hasBoundDeviceId
    ? sha256Hex(`${refreshToken}\0${deviceId}`)
    : sha256Hex(refreshToken)

  const inFlight = state.inFlight.get(key)
  if (inFlight) {
    return inFlight
  }

  const maxInFlight =
    typeof runtime.maxInFlightRefreshes === 'number' &&
    runtime.maxInFlightRefreshes > 0
      ? Math.floor(runtime.maxInFlightRefreshes)
      : MAX_IN_FLIGHT_REFRESHES

  if (state.inFlight.size >= maxInFlight) {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_BUSY',
      message: 'Authentication service is temporarily busy. Please try again shortly.',
      clearCookies: false,
    }
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config
  const effectiveDeviceId = hasBoundDeviceId ? deviceId : generateDeviceId()

  const executeRefresh = async (): Promise<SingleFlightRefreshResult> => {
    try {
      const upstreamRes = await fetchUpstreamJsonWithTimeout(
        fetchImpl,
        `${backendUrl}/store/account/auth/refresh`,
        {
          method: 'POST',
          headers: buildForwardedClientHeaders(request, {
            'Content-Type': 'application/json',
            'x-publishable-api-key': publishableKey,
          }),
          body: JSON.stringify({
            refresh_token: refreshToken,
            device_id: effectiveDeviceId,
          }),
          cache: 'no-store',
        },
        {
          timeoutMs: runtime.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
          maxResponseBytes:
            runtime.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
        }
      )

      const parsed = upstreamRes.body
      const retryAfter = upstreamRes.headers.get('retry-after')

      if (upstreamRes.ok) {
        const accessToken =
          typeof parsed.access_token === 'string' ? parsed.access_token.trim() : ''
        const nextRefreshToken =
          typeof parsed.refresh_token === 'string'
            ? parsed.refresh_token.trim()
            : ''
        const parsedRefreshExpiresAt = parseAuthoritativeRefreshExpiresAt(
          parsed.refresh_expires_at
        )

        if (!accessToken || !nextRefreshToken || !parsedRefreshExpiresAt) {
          return {
            ok: false,
            status: 502,
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Upstream authentication response is incomplete.',
            clearCookies: false,
          }
        }

        const expiresIn =
          typeof parsed.expires_in === 'number' &&
          Number.isFinite(parsed.expires_in) &&
          parsed.expires_in > 0
            ? Math.floor(parsed.expires_in)
            : DEFAULT_ACCESS_MAX_AGE_SECONDS

        return {
          ok: true,
          access_token: accessToken,
          refresh_token: nextRefreshToken,
          device_id: effectiveDeviceId,
          expires_in: expiresIn,
          refresh_expires_at: parsedRefreshExpiresAt.iso,
          customer: parsed.customer ?? null,
        }
      }

      if (isSessionAuth401(upstreamRes.status, parsed)) {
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
    } catch (err) {
      if (err instanceof UpstreamTimeoutError) {
        return {
          ok: false,
          status: 504,
          code: 'UPSTREAM_TIMEOUT',
          message: 'Authentication service timed out. Please try again.',
          clearCookies: false,
        }
      }
      if (err instanceof UpstreamResponseTooLargeError) {
        return {
          ok: false,
          status: 502,
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream authentication response exceeded size limit.',
          clearCookies: false,
        }
      }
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
  streamMedia?: boolean
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  upstreamPath: string
  body?: Record<string, unknown>
  buildBody?: (ctx: {
    refreshToken: string | null
    deviceId: string | null
  }) => Record<string, unknown>
  extraUpstreamHeaders?: Record<string, string>
}

export interface ProxyAuthenticatedRawResult {
  media?: Response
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

  const secure = isSecureCookieRequest(request, options.env)
  const nowFn = options.nowMs ?? Date.now
  const fetchImpl = options.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  const authContext = options.authContext ?? createRequestAuthContext(request)

  if (!authContext.accessToken && !authContext.refreshToken) {
    return {
      status: 401,
      body: {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      setCookies: [...authContext.setCookies],
      retryAfter: null,
    }
  }

  const performRefresh = async (): Promise<ProxyAuthenticatedRawResult | null> => {
    if (!authContext.refreshToken) {
      authContext.accessToken = null
      authContext.sessionCleared = true
      authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
        secure,
        env: options.env,
      })
      return {
        status: 401,
        body: {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        setCookies: [...authContext.setCookies],
        retryAfter: null,
      }
    }

    authContext.didRefresh = true
    const refreshTimeoutMs =
      typeof options.timeoutMs === 'number' &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.min(Math.floor(options.timeoutMs), UPSTREAM_FETCH_TIMEOUT_MS)
        : UPSTREAM_FETCH_TIMEOUT_MS

    const refreshed = await refreshWithSingleFlight(
      authContext.refreshToken,
      authContext.deviceId,
      request,
      {
        ...options,
        timeoutMs: refreshTimeoutMs,
        maxResponseBytes: MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    if (!refreshed.ok) {
      if (refreshed.clearCookies) {
        authContext.accessToken = null
        authContext.refreshToken = null
        authContext.sessionCleared = true
        authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
          secure,
          env: options.env,
        })
      }
      return {
        status: refreshed.status,
        body: {
          code: refreshed.code,
          message: refreshed.message,
        },
        setCookies: refreshed.clearCookies ? [...authContext.setCookies] : [...authContext.setCookies],
        retryAfter: refreshed.retryAfter ?? null,
      }
    }

    authContext.accessToken = refreshed.access_token
    authContext.refreshToken = refreshed.refresh_token
    authContext.deviceId = refreshed.device_id
    authContext.setCookies = buildAuthSetCookieHeaders(refreshed, {
      secure,
      nowMs: nowFn(),
    })
    return null
  }

  const accessTokenExpired =
    Boolean(authContext.accessToken) &&
    isJwtAccessTokenExpired(authContext.accessToken, nowFn())

  if (
    (!authContext.accessToken || accessTokenExpired) &&
    !authContext.didRefresh
  ) {
    const failure = await performRefresh()
    if (failure) return failure
  }

  const callUpstream = async () => {
    const resolvedBody = options.buildBody
      ? options.buildBody({
          refreshToken: authContext.refreshToken,
          deviceId: authContext.deviceId,
        })
      : options.body

    const headers = buildForwardedClientHeaders(request, {
      'x-publishable-api-key': publishableKey,
      Authorization: `Bearer ${authContext.accessToken}`,
      ...(options.method === 'POST' || options.method === 'PATCH'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.extraUpstreamHeaders ?? {}),
    }, options.env)

    const upstreamRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${backendUrl}${options.upstreamPath}`,
      {
        method: options.method,
        headers,
        cache: 'no-store',
        ...(options.method === 'POST' || options.method === 'PATCH'
          ? { body: JSON.stringify(resolvedBody ?? {}) }
          : {}),
      },
      {
        timeoutMs: options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        streamMedia: options.streamMedia,
        maxResponseBytes:
          options.maxResponseBytes ??
          resolveDefaultProxyResponseLimit(options.upstreamPath),
      }
    )

    return {
      status: upstreamRes.status,
      ...(upstreamRes.media ? { media: upstreamRes.media } : {}),
      body: stripTokenFields(upstreamRes.body),
      retryAfter: upstreamRes.headers.get('retry-after'),
    }
  }

  try {
    let result = await callUpstream()

    // Only treat genuine session-authentication 401s (never business 401s, empty
    // bodies, or unknown/MFA 401s) as expired access tokens.
    if (
      isSessionAuth401(result.status, result.body) &&
      !authContext.didRefresh &&
      authContext.refreshToken
    ) {
      const failure = await performRefresh()
      if (failure) return failure
      result = await callUpstream()
    }

    if (isSessionAuth401(result.status, result.body)) {
      if (!authContext.refreshToken || authContext.didRefresh) {
        authContext.accessToken = null
        authContext.refreshToken = null
        authContext.sessionCleared = true
        authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
          secure,
          env: options.env,
        })
      }
    }

    return {
      status: result.status,
      ...(result.media ? { media: result.media } : {}),
      body: result.body,
      setCookies: [...authContext.setCookies],
      retryAfter: result.retryAfter,
    }
  } catch (err) {
    if (err instanceof UpstreamTimeoutError) {
      return {
        status: 504,
        body: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Store service timed out. Please try again.',
        },
        setCookies: [...authContext.setCookies],
        retryAfter: null,
      }
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        status: 502,
        body: {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'The store service returned an invalid response. Please try again.',
        },
        setCookies: [...authContext.setCookies],
        retryAfter: null,
      }
    }
    return {
      status: 503,
      body: {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Unable to reach the store service right now.',
      },
      setCookies: [...authContext.setCookies],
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
 * Shared handler for GET /account/api/auth/session.
 * Only converts confirmed session-authentication 401s (via `isSessionAuth401`) into
 * `{ authenticated: false, customer: null }` with cookie clearing; unknown, empty,
 * malformed, or non-session 401s pass through untouched without clearing cookies.
 */
export async function handleAccountSession(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const { accessToken, refreshToken } = readAuthCookies(request)
  if (!accessToken && !refreshToken) {
    return jsonBffResponse({ authenticated: false, customer: null }, { status: 200 })
  }

  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/account/profile',
    maxResponseBytes: MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
    ...runtime,
  })

  if (result.status === 200) {
    return jsonBffResponse(
      {
        authenticated: true,
        customer: result.body,
      },
      {
        status: 200,
        setCookies: result.setCookies,
      }
    )
  }

  if (isSessionAuth401(result.status, result.body)) {
    const secure = isSecureCookieRequest(request, runtime.env)
    const clearCookies = buildClearSessionAndCommerceCookieHeaders({
      secure,
      env: runtime.env,
    })
    return jsonBffResponse(
      {
        authenticated: false,
        customer: null,
        revoked: true,
        code: 'SESSION_REVOKED',
      },
      { status: 200, setCookies: clearCookies }
    )
  }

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
 * device-bound refresh session family (`otp/verify`, `password/login`, `password/reset`, `google`).
 * Reuses a valid `d4u_cust_did` cookie or mints a fresh one, sends `device_id` upstream,
 * uses authoritative `refresh_expires_at`, and strips all tokens from response JSON.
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

  // Non-blocking optional attribution anonymous_id passthrough (P2-A11): validates
  // with the shared contract `trackingId` parser and drops malformed values cleanly
  // rather than disrupting customer login/registration.
  if ('anonymous_id' in parsedBody.body) {
    const validAnon = parseAnonymousId(parsedBody.body.anonymous_id)
    if (validAnon) {
      parsedBody.body.anonymous_id = validAnon
    } else {
      delete parsedBody.body.anonymous_id
    }
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const nowFn = runtime.nowMs ?? Date.now
  const secure = isSecureCookieRequest(request, runtime.env)
  const { backendUrl, publishableKey } = configResult.config
  const existingCookies = readAuthCookies(request)
  const deviceId = existingCookies.deviceId ?? generateDeviceId()

  try {
    const upstreamRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${backendUrl}${upstreamPath}`,
      {
        method: 'POST',
        headers: buildForwardedClientHeaders(request, {
          'Content-Type': 'application/json',
          'x-publishable-api-key': publishableKey,
        }, runtime.env),
        body: JSON.stringify({
          ...parsedBody.body,
          device_id: deviceId,
        }),
        cache: 'no-store',
      },
      {
        timeoutMs: runtime.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        maxResponseBytes:
          runtime.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    const parsed = upstreamRes.body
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
    const parsedRefreshExpiresAt = parseAuthoritativeRefreshExpiresAt(
      parsed.refresh_expires_at
    )

    if (!accessToken || !refreshToken || !parsedRefreshExpiresAt) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream authentication response is incomplete.',
        },
        { status: 502 }
      )
    }

    const rotatedGen = rotateDraftGenCookie(runtime.env)
    const setCookies = [
      ...buildAuthSetCookieHeaders(
        {
          access_token: accessToken,
          refresh_token: refreshToken,
          device_id: deviceId,
          expires_in:
            typeof parsed.expires_in === 'number' ? parsed.expires_in : undefined,
          refresh_expires_at: parsedRefreshExpiresAt.iso,
        },
        {
          secure,
          nowMs: nowFn(),
        }
      ),
      draftCookie(''),
      cartDraftCookie(''),
      ...(rotatedGen ? [rotatedGen] : []),
    ]

    return jsonBffResponse(sanitizeAuthSuccessPayload(parsed), {
      status: 200,
      setCookies,
    })
  } catch (err) {
    if (err instanceof UpstreamTimeoutError) {
      return jsonBffResponse(
        {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Authentication service timed out. Please try again.',
        },
        { status: 504 }
      )
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream authentication response exceeded size limit.',
        },
        { status: 502 }
      )
    }
    return jsonBffResponse(
      {
        code: 'ACCOUNT_UNAVAILABLE',
        message: 'Authentication service is temporarily unavailable.',
      },
      { status: 503 }
    )
  }
}

export const GOOGLE_AUTH_ALLOWED_FIELDS = [
  'id_token',
  'challenge_token',
  'code',
  'device_label',
  'anonymous_id',
] as const

/**
 * Shared handler for POST /account/api/auth/google/challenge.
 * Validates same-origin CSRF + JSON content type and requests a fresh single-use
 * `{ nonce, challenge_token, expires_in_seconds }` bundle from Medusa with `no-store`.
 */
export async function handleBffGoogleChallenge(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  return handlePublicAuthForward(
    request,
    '/store/account/auth/google/challenge',
    [],
    runtime
  )
}

/**
 * Shared handler for POST /account/api/auth/google.
 * Uses a dedicated 15s upstream timeout budget (`GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS`)
 * to accommodate cold-start Google JWKS fetches and customer/identity DB writes,
 * while preserving all token stripping, 3-cookie `Path=/account` issuance, and 504 timeout handling.
 */
export async function handleBffGoogleLogin(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  return handlePublicAuthIssue(
    request,
    '/store/account/auth/google',
    GOOGLE_AUTH_ALLOWED_FIELDS,
    {
      ...runtime,
      timeoutMs: runtime.timeoutMs ?? GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS,
    }
  )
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

  // Non-blocking optional attribution anonymous_id passthrough (P2-A11): validates
  // with the shared contract `trackingId` parser and drops malformed values cleanly
  // rather than disrupting customer login/registration.
  if ('anonymous_id' in parsedBody.body) {
    const validAnon = parseAnonymousId(parsedBody.body.anonymous_id)
    if (validAnon) {
      parsedBody.body.anonymous_id = validAnon
    } else {
      delete parsedBody.body.anonymous_id
    }
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  try {
    const upstreamRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${backendUrl}${upstreamPath}`,
      {
        method: 'POST',
        headers: buildForwardedClientHeaders(request, {
          'Content-Type': 'application/json',
          'x-publishable-api-key': publishableKey,
        }),
        body: JSON.stringify(parsedBody.body),
        cache: 'no-store',
      },
      {
        timeoutMs: runtime.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        maxResponseBytes:
          runtime.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    const parsed = upstreamRes.body
    const retryAfter = upstreamRes.headers.get('retry-after')

    return jsonBffResponse(stripTokenFields(parsed), {
      status: upstreamRes.status,
      extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
    })
  } catch (err) {
    if (err instanceof UpstreamTimeoutError) {
      return jsonBffResponse(
        {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Authentication service timed out. Please try again.',
        },
        { status: 504 }
      )
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return jsonBffResponse(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Upstream authentication response exceeded size limit.',
        },
        { status: 502 }
      )
    }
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
 * Honest logout handler supporting single-device and all-devices revocation:
 * - Never fabricates HTTP 200 `{ ok: true, remote_revoked: true }` unless backend
 *   explicitly confirms `200 { ok: true, revoked_count: number }`.
 * - `all_devices: true`: only confirmed session-auth 401s (via `isSessionAuth401`)
 *   clear local cookies and return `401 SESSION_REVOKED`; empty/unknown/MFA 401s and
 *   5xx/network errors preserve local cookies (`local_cleared: false`) so the user
 *   keeps credentials to retry revoking other devices.
 * - `all_devices !== true`: strictly distinguishes 3 cases:
 *   1. `d4u_cust_rt` present -> calls backend `{ refresh_token }`
 *   2. `d4u_cust_rt` absent, `d4u_cust_at` present -> calls backend with
 *      `Authorization: Bearer <d4u_cust_at>` and `{ current_device: true }`
 *   3. Neither `d4u_cust_rt` nor `d4u_cust_at` present -> clears local cookies and
 *      returns `200 { ok: true, already_signed_out: true, local_cleared: true, remote_revoked: false, revoked_count: 0 }`.
 */
export async function handleAccountLogout(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, ['all_devices'])
  if (!parsedBody.ok) return parsedBody.response

  const allDevices = parsedBody.body.all_devices
  if (allDevices !== undefined && typeof allDevices !== 'boolean') {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Invalid all_devices' },
      { status: 400 }
    )
  }

  const secure = isSecureCookieRequest(request, runtime.env)
  const clearCookies = buildClearSessionAndCommerceCookieHeaders({
    secure,
    env: runtime.env,
  })
  const { accessToken, refreshToken } = readAuthCookies(request)

  if (allDevices === true) {
    const result = await executeAuthenticatedMedusa(request, {
      method: 'POST',
      upstreamPath: '/store/account/auth/logout',
      body: { all_devices: true },
      maxResponseBytes: MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      ...runtime,
    })

    if (
      result.status === 200 &&
      result.body.ok === true &&
      typeof result.body.revoked_count === 'number'
    ) {
      return jsonBffResponse(
        {
          ok: true,
          local_cleared: true,
          remote_revoked: true,
          revoked_count: result.body.revoked_count,
        },
        { status: 200, setCookies: clearCookies }
      )
    }

    if (isSessionAuth401(result.status, result.body)) {
      return jsonBffResponse(
        {
          ok: false,
          local_cleared: true,
          remote_revoked: false,
          code: 'SESSION_REVOKED',
          message:
            'Your session expired before other devices could be signed out. Please sign in again and retry.',
        },
        { status: 401, setCookies: clearCookies }
      )
    }

    const errorStatus =
      result.status === 200
        ? 502
        : result.status === 502 || result.status === 503 || result.status === 504
          ? result.status
          : result.status >= 500
            ? 502
            : result.status

    const isUpstreamOrTransportFailure =
      result.status === 200 || result.status >= 500 || errorStatus === 429

    const friendlyAllDevicesErrorMessage =
      errorStatus === 429
        ? 'Too many sign-out requests right now. Please wait a moment and try again.'
        : errorStatus === 504 || result.body.code === 'UPSTREAM_TIMEOUT'
          ? 'Sign-out timed out before your other devices could be signed out. Your current session is still active—please try again.'
          : errorStatus === 503 || result.body.code === 'ACCOUNT_UNAVAILABLE'
            ? 'Our account service is temporarily unavailable. Your current session is still active—please try again in a moment.'
            : !isUpstreamOrTransportFailure &&
                typeof result.body.message === 'string' &&
                result.body.message.trim()
              ? result.body.message.trim()
              : 'We couldn’t sign out your other devices right now. Your current session is still active—please try again.'

    return jsonBffResponse(
      {
        ok: false,
        local_cleared: false,
        remote_revoked: false,
        code:
          result.status === 200 || result.status >= 500
            ? 'LOGOUT_REMOTE_FAILED'
            : typeof result.body.code === 'string' && result.body.code.trim()
              ? result.body.code.trim()
              : 'LOGOUT_REMOTE_FAILED',
        message: friendlyAllDevicesErrorMessage,
      },
      {
        status: errorStatus,
        setCookies: result.setCookies,
        extraHeaders: result.retryAfter
          ? { 'Retry-After': result.retryAfter }
          : undefined,
      }
    )
  }

  // Single-device logout Case 3: Neither RT nor AT present -> clear local cookies and honestly report already_signed_out.
  if (!refreshToken && !accessToken) {
    return jsonBffResponse(
      {
        ok: true,
        already_signed_out: true,
        local_cleared: true,
        remote_revoked: false,
        revoked_count: 0,
      },
      { status: 200, setCookies: clearCookies }
    )
  }

  const configResult = resolveBffUpstreamConfig(runtime.env)
  if (!configResult.ok) {
    return jsonBffResponse(
      {
        ok: false,
        local_cleared: true,
        remote_revoked: false,
        code: 'LOGOUT_REMOTE_FAILED',
        message:
          'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.',
      },
      { status: 503, setCookies: clearCookies }
    )
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  const isAtOnlyLogout = !refreshToken && Boolean(accessToken)
  const upstreamHeaders = buildForwardedClientHeaders(request, {
    'Content-Type': 'application/json',
    'x-publishable-api-key': configResult.config.publishableKey,
    ...(isAtOnlyLogout ? { Authorization: `Bearer ${accessToken}` } : {}),
  })
  const upstreamPayload = isAtOnlyLogout
    ? { current_device: true }
    : { refresh_token: refreshToken }

  try {
    const upstreamRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${configResult.config.backendUrl}/store/account/auth/logout`,
      {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify(upstreamPayload),
        cache: 'no-store',
      },
      {
        timeoutMs: runtime.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        maxResponseBytes:
          runtime.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    const parsed = upstreamRes.body
    if (
      upstreamRes.status === 200 &&
      parsed.ok === true &&
      typeof parsed.revoked_count === 'number'
    ) {
      return jsonBffResponse(
        {
          ok: true,
          local_cleared: true,
          remote_revoked: true,
          revoked_count: parsed.revoked_count,
        },
        { status: 200, setCookies: clearCookies }
      )
    }

    if (upstreamRes.status === 401) {
      return jsonBffResponse(
        {
          ok: false,
          local_cleared: true,
          remote_revoked: false,
          code:
            typeof parsed.code === 'string' && parsed.code.trim()
              ? parsed.code.trim()
              : 'SESSION_REVOKED',
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : 'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.',
        },
        { status: 401, setCookies: clearCookies }
      )
    }

    return jsonBffResponse(
      {
        ok: false,
        local_cleared: true,
        remote_revoked: false,
        code: 'LOGOUT_REMOTE_FAILED',
        message:
          'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.',
      },
      {
        status:
          upstreamRes.status === 503
            ? 503
            : upstreamRes.status === 504
              ? 504
              : 502,
        setCookies: clearCookies,
      }
    )
  } catch (err) {
    return jsonBffResponse(
      {
        ok: false,
        local_cleared: true,
        remote_revoked: false,
        code: 'LOGOUT_REMOTE_FAILED',
        message:
          'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.',
      },
      {
        status:
          err instanceof UpstreamTimeoutError
            ? 504
            : err instanceof UpstreamResponseTooLargeError
              ? 502
              : 503,
        setCookies: clearCookies,
      }
    )
  }
}

/**
 * Shared handler for POST /account/api/password.
 * Rejects browser-supplied keep_current_device / keep_refresh_token and always sends
 * V8 `keep_current_device: true` so the signed access JWT family is preserved atomically.
 */
export async function handlePasswordUpdate(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, [
    'current_password',
    'code',
    'new_password',
  ])
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/account/password',
    body: {
      ...parsedBody.body,
      keep_current_device: true,
    },
    ...runtime,
  })
}

/**
 * Shared handler for POST /account/api/custom-orders/[id]/payment-intents/[intentId]/capture.
 * Passes `{ order_id }` upstream so backend validates order <-> payment intent ownership consistency.
 */
export async function handleOrderPaymentIntentCapture(
  request: Request,
  params: { id?: string; intentId?: string },
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const orderIdCheck = validatePathId(params.id, 'id')
  if (!orderIdCheck.ok) return orderIdCheck.response

  const intentIdCheck = validatePathId(params.intentId, 'intentId')
  if (!intentIdCheck.ok) return intentIdCheck.response

  const parsedBody = await readAllowedJsonBody(request, [])
  if (!parsedBody.ok) return parsedBody.response

  return proxyAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: `/store/custom-orders/payment-intents/${encodeURIComponent(intentIdCheck.value)}/capture`,
    body: { order_id: orderIdCheck.value },
    ...runtime,
  })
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
