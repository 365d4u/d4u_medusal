import { createHash, randomBytes } from 'node:crypto'

export const ACCESS_COOKIE_NAME = 'd4u_cust_at'
export const REFRESH_COOKIE_NAME = 'd4u_cust_rt'
export const DEVICE_ID_COOKIE_NAME = 'd4u_cust_did'
export const AUTH_COOKIE_PATH = '/account'

export const DEFAULT_ACCESS_MAX_AGE_SECONDS = 900
export const REFRESH_FAMILY_TTL_SECONDS = 30 * 24 * 60 * 60 // 2,592,000s (30 days)
export const RECENT_REFRESH_TTL_MS = 8_000
export const MAX_REFRESH_CACHE_SIZE = 4_096
export const MAX_IN_FLIGHT_REFRESHES = 1_024
export const MAX_BFF_JSON_BODY_BYTES = 32 * 1024
export const UPSTREAM_FETCH_TIMEOUT_MS = 10_000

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
])

export const BFF_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

export interface BffRuntimeOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
  timeoutMs?: number
  maxInFlightRefreshes?: number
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
  refresh_expires_at?: string | null
  customer?: unknown
  migrated_legacy_password?: boolean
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
      refresh_expires_at: string | null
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

interface CachedRefreshEntry {
  sourceTokenHash: string
  result: Extract<SingleFlightRefreshResult, { ok: true }>
  expiresAtMs: number
  timer: ReturnType<typeof setTimeout> | null
}

interface RefreshSingleFlightState {
  inFlight: Map<string, Promise<SingleFlightRefreshResult>>
  recent: Map<string, CachedRefreshEntry>
  evictedInFlightHashes: Set<string>
}

const REFRESH_STATE_SYMBOL = Symbol.for('d4u.bff.refresh.state')

function getRefreshState(): RefreshSingleFlightState {
  const g = globalThis as Record<symbol, RefreshSingleFlightState | undefined>
  if (!g[REFRESH_STATE_SYMBOL]) {
    g[REFRESH_STATE_SYMBOL] = {
      inFlight: new Map(),
      recent: new Map(),
      evictedInFlightHashes: new Set(),
    }
  }
  return g[REFRESH_STATE_SYMBOL]!
}

function clearCachedEntryTimer(entry: CachedRefreshEntry | undefined): void {
  if (entry?.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
}

/**
 * Clears in-memory single-flight refresh state. Intended strictly for unit tests.
 */
export function resetBffRefreshStateForTests(): void {
  const state = getRefreshState()
  for (const entry of state.recent.values()) {
    clearCachedEntryTimer(entry)
  }
  state.inFlight.clear()
  state.recent.clear()
  state.evictedInFlightHashes.clear()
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
 * Evicts any cached single-flight refresh result associated with `token`
 * (either as the input refresh token or as the rotated output refresh token).
 * Called on logout and on SESSION_REVOKED so stale tabs cannot revive a revoked session.
 */
export function evictRefreshCacheByToken(token: string | null | undefined): void {
  if (typeof token !== 'string' || !token.trim()) return
  const cleanToken = token.trim()
  const targetHash = sha256Hex(cleanToken)
  const state = getRefreshState()

  for (const [key, entry] of state.recent.entries()) {
    if (
      key === targetHash ||
      entry.sourceTokenHash === targetHash ||
      entry.result.refresh_token === cleanToken
    ) {
      clearCachedEntryTimer(entry)
      state.recent.delete(key)
    }
  }

  if (state.inFlight.size > 0) {
    state.evictedInFlightHashes.add(targetHash)
    if (state.evictedInFlightHashes.size > MAX_IN_FLIGHT_REFRESHES * 2) {
      const oldest = state.evictedInFlightHashes.values().next().value
      if (oldest !== undefined) {
        state.evictedInFlightHashes.delete(oldest)
      }
    }
  }
}

class UpstreamTimeoutError extends Error {
  constructor() {
    super('Upstream request timed out.')
    this.name = 'UpstreamTimeoutError'
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = UPSTREAM_FETCH_TIMEOUT_MS
): Promise<Response> {
  const effectiveTimeout =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.floor(timeoutMs)
      : UPSTREAM_FETCH_TIMEOUT_MS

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
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    })
  } catch (err) {
    if (timedOut) {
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

function isLoopbackHost(hostValue: string): boolean {
  const hostname = extractHostname(hostValue)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

export function isLocalDirectHttpRequest(request: Request): boolean {
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()

  if (forwardedProto && forwardedProto !== 'http') {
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

  if (!isLoopbackHost(urlHost)) {
    return false
  }

  const hostHeader = request.headers.get('host')?.trim()
  if (hostHeader && !isLoopbackHost(hostHeader)) {
    return false
  }

  const forwardedHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim()
  if (forwardedHost && !isLoopbackHost(forwardedHost)) {
    return false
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
 * Computes refresh & device cookie `Max-Age` from backend's authoritative
 * ISO-8601 `refresh_expires_at` timestamp.
 */
export function computeRefreshMaxAgeFromAuthoritative(
  refreshExpiresAt: string | null | undefined,
  nowMs = Date.now()
): { maxAgeSeconds: number; expiresAtMs: number } {
  if (typeof refreshExpiresAt === 'string' && refreshExpiresAt.trim()) {
    const parsedMs = Date.parse(refreshExpiresAt)
    if (Number.isFinite(parsedMs)) {
      const remainingSeconds = Math.max(0, Math.floor((parsedMs - nowMs) / 1000))
      return {
        maxAgeSeconds: remainingSeconds,
        expiresAtMs: parsedMs,
      }
    }
  }
  return {
    maxAgeSeconds: REFRESH_FAMILY_TTL_SECONDS,
    expiresAtMs: nowMs + REFRESH_FAMILY_TTL_SECONDS * 1000,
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
    refresh_expires_at?: string | null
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

function parseExactHttpOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

function collectAllowedOrigins(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>()
  const appOriginRaw = env.APP_ORIGIN?.trim() || ''
  const siteUrlRaw = env.NEXT_PUBLIC_SITE_URL?.trim() || ''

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
export async function readAllowedJsonBody(
  request: Request,
  allowedKeys: readonly string[]
): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }
> {
  const rawContentLength = request.headers.get('content-length')?.trim()
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength)
    if (Number.isFinite(parsedLength) && parsedLength > MAX_BFF_JSON_BODY_BYTES) {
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
        if (totalBytes > MAX_BFF_JSON_BODY_BYTES) {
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

export function isSessionAuth401(
  status: number,
  body: Record<string, unknown>
): boolean {
  if (status !== 401) return false
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (code && NON_SESSION_401_CODES.has(code)) {
    return false
  }
  return !code || SESSION_401_CODES.has(code)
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
      clearCachedEntryTimer(entry)
      recent.delete(k)
    }
  }
  while (recent.size >= MAX_REFRESH_CACHE_SIZE) {
    const oldestKey = recent.keys().next().value
    if (oldestKey === undefined) break
    clearCachedEntryTimer(recent.get(oldestKey))
    recent.delete(oldestKey)
  }
}

/**
 * Single-flight refresh deduplication keyed by sha256(refresh_token + device_id).
 * - Concurrent requests sharing the same refresh_token and device_id await a single
 *   upstream POST /store/account/auth/refresh carrying `{ refresh_token, device_id }`.
 * - Successful rotations are cached for 8 seconds (bounded to 4,096 entries with
 *   active unref'd expiry cleanup) and evicted immediately on logout or SESSION_REVOKED.
 * - In-flight requests are bounded by MAX_IN_FLIGHT_REFRESHES (returning 503 SERVICE_BUSY).
 * - Upstream fetch is bounded by an AbortController timeout (504 UPSTREAM_TIMEOUT).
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

  const nowFn = runtime.nowMs ?? Date.now
  const nowMs = nowFn()
  const state = getRefreshState()
  const sourceTokenHash = sha256Hex(refreshToken)
  const key = deviceId
    ? sha256Hex(`${refreshToken}\0${deviceId}`)
    : sourceTokenHash

  const cached = state.recent.get(key)
  if (cached) {
    if (cached.expiresAtMs > nowMs) {
      return cached.result
    }
    clearCachedEntryTimer(cached)
    state.recent.delete(key)
  }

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
  const effectiveDeviceId = isValidDeviceId(deviceId) ? deviceId : generateDeviceId()

  state.evictedInFlightHashes.delete(sourceTokenHash)

  const executeRefresh = async (): Promise<SingleFlightRefreshResult> => {
    try {
      const upstreamRes = await fetchWithTimeout(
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
        runtime.timeoutMs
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
        const expiresIn =
          typeof parsed.expires_in === 'number' &&
          Number.isFinite(parsed.expires_in) &&
          parsed.expires_in > 0
            ? Math.floor(parsed.expires_in)
            : DEFAULT_ACCESS_MAX_AGE_SECONDS

        const refreshExpiresAt =
          typeof parsed.refresh_expires_at === 'string' &&
          parsed.refresh_expires_at.trim()
            ? parsed.refresh_expires_at.trim()
            : null

        const successResult: Extract<SingleFlightRefreshResult, { ok: true }> = {
          ok: true,
          access_token: accessToken,
          refresh_token: nextRefreshToken,
          device_id: effectiveDeviceId,
          expires_in: expiresIn,
          refresh_expires_at: refreshExpiresAt,
          customer: parsed.customer ?? null,
        }

        if (!state.evictedInFlightHashes.has(sourceTokenHash)) {
          pruneRecentRefreshCache(state.recent, completeNow)
          const existing = state.recent.get(key)
          clearCachedEntryTimer(existing)

          const expiresAtMs = completeNow + RECENT_REFRESH_TTL_MS
          const timer = setTimeout(() => {
            const cur = state.recent.get(key)
            if (cur && cur.expiresAtMs <= nowFn()) {
              clearCachedEntryTimer(cur)
              state.recent.delete(key)
            }
          }, RECENT_REFRESH_TTL_MS)
          if (typeof timer.unref === 'function') {
            timer.unref()
          }

          state.recent.set(key, {
            sourceTokenHash,
            result: successResult,
            expiresAtMs,
            timer,
          })
        }

        return successResult
      }

      if (upstreamRes.status === 401) {
        evictRefreshCacheByToken(refreshToken)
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
    state.evictedInFlightHashes.delete(sourceTokenHash)
  })

  state.inFlight.set(key, promise)
  return promise
}

export interface ProxyAuthenticatedOptions extends BffRuntimeOptions {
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

  const cookies = readAuthCookies(request)
  let currentAccessToken = cookies.accessToken
  let currentRefreshToken = cookies.refreshToken
  let currentDeviceId = cookies.deviceId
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
      currentDeviceId,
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
    currentDeviceId = refreshed.device_id
    setCookies = buildAuthSetCookieHeaders(refreshed, {
      secure,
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
      ? options.buildBody({
          refreshToken: currentRefreshToken,
          deviceId: currentDeviceId,
        })
      : options.body

    const headers = buildForwardedClientHeaders(request, {
      'x-publishable-api-key': publishableKey,
      Authorization: `Bearer ${currentAccessToken}`,
      ...(options.method === 'POST' || options.method === 'PATCH'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.extraUpstreamHeaders ?? {}),
    })

    const upstreamRes = await fetchWithTimeout(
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
      options.timeoutMs
    )

    const parsed = await parseJsonSafe(upstreamRes)
    return {
      status: upstreamRes.status,
      body: stripTokenFields(parsed),
      retryAfter: upstreamRes.headers.get('retry-after'),
    }
  }

  try {
    let result = await callUpstream()

    // Only treat genuine session-authentication 401s (never business 401s like
    // INVALID_CREDENTIALS or INVALID_OR_EXPIRED_CODE) as expired access tokens.
    if (
      isSessionAuth401(result.status, result.body) &&
      !didRefresh &&
      currentRefreshToken
    ) {
      if (result.body.code === 'SESSION_REVOKED') {
        evictRefreshCacheByToken(currentRefreshToken)
      }
      const failure = await performRefresh()
      if (failure) return failure
      result = await callUpstream()
    }

    if (isSessionAuth401(result.status, result.body)) {
      if (result.body.code === 'SESSION_REVOKED') {
        evictRefreshCacheByToken(currentRefreshToken)
      }
      if (!currentRefreshToken || didRefresh) {
        setCookies = buildClearAuthSetCookieHeaders({ secure })
      }
    }

    return {
      status: result.status,
      body: result.body,
      setCookies,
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
        setCookies,
        retryAfter: null,
      }
    }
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

  const fetchImpl = runtime.fetchImpl ?? fetch
  const nowFn = runtime.nowMs ?? Date.now
  const secure = isSecureCookieRequest(request, runtime.env)
  const { backendUrl, publishableKey } = configResult.config
  const existingCookies = readAuthCookies(request)
  const deviceId = existingCookies.deviceId ?? generateDeviceId()

  try {
    const upstreamRes = await fetchWithTimeout(
      fetchImpl,
      `${backendUrl}${upstreamPath}`,
      {
        method: 'POST',
        headers: buildForwardedClientHeaders(request, {
          'Content-Type': 'application/json',
          'x-publishable-api-key': publishableKey,
        }),
        body: JSON.stringify({
          ...parsedBody.body,
          device_id: deviceId,
        }),
        cache: 'no-store',
      },
      runtime.timeoutMs
    )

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

    const refreshExpiresAt =
      typeof parsed.refresh_expires_at === 'string' &&
      parsed.refresh_expires_at.trim()
        ? parsed.refresh_expires_at.trim()
        : null

    const setCookies = buildAuthSetCookieHeaders(
      {
        access_token: accessToken,
        refresh_token: refreshToken,
        device_id: deviceId,
        expires_in:
          typeof parsed.expires_in === 'number' ? parsed.expires_in : undefined,
        refresh_expires_at: refreshExpiresAt,
      },
      {
        secure,
        nowMs: nowFn(),
      }
    )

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
    const upstreamRes = await fetchWithTimeout(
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
      runtime.timeoutMs
    )

    const parsed = await parseJsonSafe(upstreamRes)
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
 * - Immediately evicts the local single-flight refresh cache for the refresh token.
 * - Never fabricates HTTP 200 `{ ok: true }` when upstream revocation fails.
 * - `all_devices: true`: on 401 clears local cookies and returns 401; on 5xx/network
 *   keeps local cookies intact (`local_cleared: false`) and returns 502/503/504 so
 *   the user can retry revoking other devices.
 * - `all_devices: false`: always clears local 3 cookies, returning 200 only when
 *   remote revocation succeeds (or no refresh cookie existed); otherwise returns
 *   502/503/504 with `local_cleared: true, remote_revoked: false`.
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
  const clearCookies = buildClearAuthSetCookieHeaders({ secure })
  const { refreshToken } = readAuthCookies(request)

  // Evict local single-flight refresh cache immediately so concurrent tabs cannot
  // replay cached tokens after logout starts.
  evictRefreshCacheByToken(refreshToken)

  if (allDevices === true) {
    const result = await executeAuthenticatedMedusa(request, {
      method: 'POST',
      upstreamPath: '/store/account/auth/logout',
      body: { all_devices: true },
      ...runtime,
    })

    evictRefreshCacheByToken(refreshToken)

    if (result.status === 200) {
      return jsonBffResponse(
        {
          ok: true,
          local_cleared: true,
          remote_revoked: true,
          revoked_count:
            typeof result.body.revoked_count === 'number'
              ? result.body.revoked_count
              : 0,
        },
        { status: 200, setCookies: clearCookies }
      )
    }

    if (result.status === 401) {
      return jsonBffResponse(
        {
          ok: false,
          local_cleared: true,
          remote_revoked: false,
          code: 'SESSION_REVOKED',
          message:
            typeof result.body.message === 'string' && result.body.message.trim()
              ? result.body.message
              : 'Your session expired before other devices could be signed out. Please sign in again and retry.',
        },
        { status: 401, setCookies: clearCookies }
      )
    }

    const errorStatus =
      result.status === 502 || result.status === 503 || result.status === 504
        ? result.status
        : result.status >= 500
          ? 502
          : result.status

    return jsonBffResponse(
      {
        ok: false,
        local_cleared: false,
        remote_revoked: false,
        code:
          result.status >= 500
            ? 'LOGOUT_REMOTE_FAILED'
            : typeof result.body.code === 'string' && result.body.code.trim()
              ? result.body.code
              : 'LOGOUT_REMOTE_FAILED',
        message:
          typeof result.body.message === 'string' && result.body.message.trim()
            ? result.body.message
            : 'Unable to revoke your other signed-in devices right now. Please try again.',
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

  // Single-device logout: ALWAYS clear local 3 cookies, and honestly report remote revocation.
  if (!refreshToken) {
    return jsonBffResponse(
      {
        ok: true,
        local_cleared: true,
        remote_revoked: true,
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
          'Signed out on this browser, but remote session revocation could not be confirmed.',
      },
      { status: 503, setCookies: clearCookies }
    )
  }

  const fetchImpl = runtime.fetchImpl ?? fetch
  try {
    const upstreamRes = await fetchWithTimeout(
      fetchImpl,
      `${configResult.config.backendUrl}/store/account/auth/logout`,
      {
        method: 'POST',
        headers: buildForwardedClientHeaders(request, {
          'Content-Type': 'application/json',
          'x-publishable-api-key': configResult.config.publishableKey,
        }),
        body: JSON.stringify({ refresh_token: refreshToken }),
        cache: 'no-store',
      },
      runtime.timeoutMs
    )

    const parsed = await parseJsonSafe(upstreamRes)
    if (upstreamRes.ok) {
      return jsonBffResponse(
        {
          ok: true,
          local_cleared: true,
          remote_revoked: true,
          revoked_count:
            typeof parsed.revoked_count === 'number' ? parsed.revoked_count : 0,
        },
        { status: 200, setCookies: clearCookies }
      )
    }

    return jsonBffResponse(
      {
        ok: false,
        local_cleared: true,
        remote_revoked: false,
        code: 'LOGOUT_REMOTE_FAILED',
        message:
          'Signed out on this browser, but remote session revocation could not be confirmed.',
      },
      {
        status: upstreamRes.status === 503 ? 503 : 502,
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
          'Signed out on this browser, but remote session revocation could not be confirmed.',
      },
      {
        status: err instanceof UpstreamTimeoutError ? 504 : 503,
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
