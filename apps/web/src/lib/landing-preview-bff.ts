import {
  LANDING_PREVIEW_HEADERS,
  LANDING_REFERENCE,
  LANDING_SESSION_TTL_SECONDS,
  LANDING_SORTS,
  LANDING_WATERFALL_MAX_PAGE,
  type LandingExchangeResponse,
  type LandingPreviewSnapshotResponse,
} from '../../../../packages/contracts/src/landing.ts'
import {
  isLocalDirectHttpRequest,
  isSecureCookieRequest,
  readBoundedText,
  resolveBffUpstreamConfig,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
} from './bff-auth.ts'
import {
  LANDING_PREVIEW_ROOT,
  PRODUCTION_PREVIEW_PARENT_ORIGIN,
  resolveAllowedPreviewParentOrigins,
} from './preview-orders-path.ts'

export const LANDING_PREVIEW_COOKIE_NAME = 'd4u_landing_preview_sid'
export const LANDING_PREVIEW_COOKIE_PATH = LANDING_PREVIEW_ROOT
export const LANDING_PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const LANDING_PREVIEW_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

const MAX_EXCHANGE_BODY_BYTES = 4 * 1024
const MAX_SNAPSHOT_RESPONSE_BYTES = 2 * 1024 * 1024 // 2 MiB
const LANDING_SNAPSHOT_TIMEOUT_MS = 15_000
const LANDING_SORT_SET: ReadonlySet<string> = new Set(LANDING_SORTS)
const ALLOWED_WATERFALL_QUERY_KEYS: ReadonlySet<string> = new Set([
  'waterfall_page',
  'waterfall_limit',
  'waterfall_sort',
  'waterfall_category_id',
  'waterfall_tag_id',
])

export const LANDING_PREVIEW_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
}

export interface LandingPreviewBffOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
  timeoutMs?: number
  maxResponseBytes?: number
}

function landingJsonResponse(
  body: unknown,
  options: {
    status?: number
    setCookie?: string
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...LANDING_PREVIEW_SECURITY_HEADERS,
    ...(options.extraHeaders ?? {}),
  })
  if (options.setCookie) {
    headers.append('Set-Cookie', options.setCookie)
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  })
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function landingHtmlNoticeResponse(
  title: string,
  description: string,
  status: number,
  options: { setCookie?: string; retryHref?: string } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    ...LANDING_PREVIEW_SECURITY_HEADERS,
  })
  if (options.setCookie) {
    headers.append('Set-Cookie', options.setCookie)
  }
  const actionHtml = options.retryHref
    ? `<a href="${escapeHtml(options.retryHref)}" style="display:inline-block;margin-top:20px;padding:10px 22px;border-radius:9999px;background:#111111;color:#FFFFFF;font-size:13px;font-weight:500;text-decoration:none;">重新验证</a>`
    : ''
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)} · 365D4U</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FFFFFF;color:#111111;font-family:-apple-system,BlinkMacSystemFont,'DM Sans',sans-serif;padding:24px;"><div style="max-width:420px;width:100%;border:1px solid #E5E5E5;border-radius:12px;padding:28px;"><div style="font-size:14px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid #E5E5E5;">365D4U</div><h1 style="margin:0 0 10px;font-size:20px;font-weight:600;color:#0B0B0B;">${escapeHtml(title)}</h1><p style="margin:0;font-size:14px;line-height:1.6;color:#444444;">${escapeHtml(description)}</p>${actionHtml}</div></body></html>`
  return new Response(html, { status, headers })
}

export function isValidLandingPreviewId(value: unknown): value is string {
  return typeof value === 'string' && LANDING_PREVIEW_ID_PATTERN.test(value.trim())
}

function parseExactOrigin(
  raw: string | null | undefined,
  options: { requireHttps?: boolean } = {}
): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  try {
    const parsed = new URL(trimmed)
    if (options.requireHttps) {
      if (parsed.protocol !== 'https:') return null
    } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

export function resolveAdminConsoleBaseUrl(
  env: Record<string, string | undefined> = process.env
): string {
  const configured = (
    env.ADMIN_CONSOLE_URL ||
    env.NEXT_PUBLIC_ADMIN_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')

  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
      }
    } catch {
      // Fall through to default
    }
  }

  if (env.NODE_ENV === 'production') {
    return PRODUCTION_PREVIEW_PARENT_ORIGIN
  }

  const allowedParents = resolveAllowedPreviewParentOrigins({ env })
  const devCandidate = allowedParents.find((origin) =>
    origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')
  )
  return (devCandidate || PRODUCTION_PREVIEW_PARENT_ORIGIN).replace(/\/+$/, '')
}

export function buildAdminLandingHandoffUrl(
  draftId: string,
  env: Record<string, string | undefined> = process.env
): string {
  const base = resolveAdminConsoleBaseUrl(env)
  return `${base}/preview/landing/${encodeURIComponent(draftId)}`
}

export function collectAllowedLandingExchangeOrigins(
  request: Request,
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>()
  const allowLoopbackOverride =
    env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' && isLocalDirectHttpRequest(request)
  const strictProduction = env.NODE_ENV === 'production' && !allowLoopbackOverride

  const candidates = [
    env.ADMIN_CONSOLE_URL,
    env.NEXT_PUBLIC_ADMIN_URL,
    PRODUCTION_PREVIEW_PARENT_ORIGIN,
    ...resolveAllowedPreviewParentOrigins({ env, allowLoopbackOverride }),
  ]

  for (const raw of candidates) {
    const parsed = parseExactOrigin(raw, { requireHttps: strictProduction })
    if (parsed) allowed.add(parsed)
  }

  return allowed
}

export function validateLandingExchangeOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env
): { ok: true; origin: string } | { ok: false; response: Response } {
  const allowed = collectAllowedLandingExchangeOrigins(request, env)
  const rawOrigin = request.headers.get('origin')
  // Only a missing Origin may use Referer. An explicit null or malformed
  // Origin must fail closed, even alongside a trusted Referer.
  const candidate = rawOrigin === null
    ? parseExactOrigin(request.headers.get('referer'))
    : rawOrigin.trim().toLowerCase()

  if (!candidate || !allowed.has(candidate)) {
    return {
      ok: false,
      response: landingJsonResponse(
        {
          code: 'FORBIDDEN_ORIGIN',
          message: 'Untrusted preview exchange origin.',
        },
        { status: 403 }
      ),
    }
  }
  return { ok: true, origin: candidate }
}

export function resolveLandingPreviewBackendConfig(
  env: Record<string, string | undefined> = process.env
):
  | { ok: true; backendUrl: string; publishableKey: string; internalSecret: string }
  | { ok: false; response: Response } {
  const internalSecret =
    env.LANDING_PREVIEW_INTERNAL_SECRET?.trim() ||
    env.STOREFRONT_PREVIEW_INTERNAL_SECRET?.trim()

  if (!internalSecret) {
    return {
      ok: false,
      response: landingJsonResponse(
        {
          code: 'LANDING_UNAVAILABLE',
          message: 'Landing preview service is temporarily unavailable.',
        },
        { status: 503 }
      ),
    }
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return {
      ok: false,
      response: landingJsonResponse(
        {
          code: 'LANDING_UNAVAILABLE',
          message: 'Landing preview service is temporarily unavailable.',
        },
        { status: 503 }
      ),
    }
  }

  return {
    ok: true,
    backendUrl: upstream.config.backendUrl,
    publishableKey: upstream.config.publishableKey,
    internalSecret,
  }
}

export function computeCookieMaxAgeFromIso(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now()
): number {
  if (!expiresAtIso) return LANDING_SESSION_TTL_SECONDS
  const parsedMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(parsedMs)) return LANDING_SESSION_TTL_SECONDS
  const remainingSec = Math.floor((parsedMs - nowMs) / 1000)
  return Math.max(1, Math.min(LANDING_SESSION_TTL_SECONDS, remainingSec))
}

export function buildLandingPreviewSessionCookie(
  previewToken: string,
  expiresAtIso: string | null | undefined,
  options: { secure: boolean; nowMs?: number }
): string {
  const maxAge = computeCookieMaxAgeFromIso(expiresAtIso, options.nowMs)
  const parts = [
    `${LANDING_PREVIEW_COOKIE_NAME}=${encodeURIComponent(previewToken)}`,
    `Path=${LANDING_PREVIEW_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearLandingPreviewSessionCookie(options: {
  secure: boolean
}): string {
  const parts = [
    `${LANDING_PREVIEW_COOKIE_NAME}=`,
    `Path=${LANDING_PREVIEW_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function extractLandingPreviewCookieValue(
  cookieHeader: string | null | undefined
): string | null {
  if (!cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=')
    if (idx <= 0) continue
    const name = segment.slice(0, idx).trim()
    if (name !== LANDING_PREVIEW_COOKIE_NAME) continue
    const rawVal = segment.slice(idx + 1).trim()
    if (!rawVal) return null
    let decoded: string
    try {
      decoded = decodeURIComponent(rawVal).trim()
    } catch {
      decoded = rawVal.trim()
    }
    if (!LANDING_PREVIEW_TOKEN_PATTERN.test(decoded)) {
      return null
    }
    return decoded
  }
  return null
}

export function readLandingPreviewSessionCookie(request: Request): string | null {
  return extractLandingPreviewCookieValue(request.headers.get('cookie'))
}

export function parseLandingWaterfallQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const out = new URLSearchParams()
  const seen = new Set<string>()

  for (const [key, raw] of searchParams.entries()) {
    if (!ALLOWED_WATERFALL_QUERY_KEYS.has(key) || seen.has(key)) {
      return {
        ok: false,
        response: landingJsonResponse(
          { code: 'INVALID_QUERY', message: `Unsupported query parameter: ${key}` },
          { status: 400 }
        ),
      }
    }
    seen.add(key)
    const trimmed = raw.trim()
    if (!trimmed) continue

    if (key === 'waterfall_page') {
      if (!/^\d+$/.test(trimmed)) {
        return {
          ok: false,
          response: landingJsonResponse(
            { code: 'INVALID_QUERY', message: 'Invalid waterfall_page' },
            { status: 400 }
          ),
        }
      }
      const num = Number(trimmed)
      if (!Number.isSafeInteger(num) || num < 1 || num > LANDING_WATERFALL_MAX_PAGE) {
        return {
          ok: false,
          response: landingJsonResponse(
            { code: 'INVALID_QUERY', message: 'Invalid waterfall_page' },
            { status: 400 }
          ),
        }
      }
      out.set(key, String(num))
      continue
    }

    if (key === 'waterfall_limit') {
      if (!/^\d+$/.test(trimmed)) {
        return {
          ok: false,
          response: landingJsonResponse(
            { code: 'INVALID_QUERY', message: 'Invalid waterfall_limit' },
            { status: 400 }
          ),
        }
      }
      const num = Number(trimmed)
      if (!Number.isSafeInteger(num) || num < 4 || num > 48) {
        return {
          ok: false,
          response: landingJsonResponse(
            { code: 'INVALID_QUERY', message: 'Invalid waterfall_limit' },
            { status: 400 }
          ),
        }
      }
      out.set(key, String(num))
      continue
    }

    if (key === 'waterfall_sort') {
      if (!LANDING_SORT_SET.has(trimmed)) {
        return {
          ok: false,
          response: landingJsonResponse(
            { code: 'INVALID_QUERY', message: 'Invalid waterfall_sort' },
            { status: 400 }
          ),
        }
      }
      out.set(key, trimmed)
      continue
    }

    if (!LANDING_REFERENCE.test(trimmed)) {
      return {
        ok: false,
        response: landingJsonResponse(
          { code: 'INVALID_QUERY', message: `Invalid ${key}` },
          { status: 400 }
        ),
      }
    }
    out.set(key, trimmed)
  }

  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}

/**
 * `POST /preview/landing/api/exchange`
 * Exchanges a one-time 60s code from the trusted admin console for an HttpOnly
 * `d4u_landing_preview_sid` cookie scoped to `/preview/landing`, then redirects
 * (303) form submissions back to the clean `/preview/landing/<draft_id>` URL.
 */
export async function handleLandingPreviewExchangePost(
  request: Request,
  options: LandingPreviewBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const originCheck = validateLandingExchangeOrigin(request, env)
  if (!originCheck.ok) return originCheck.response

  const contentType = (request.headers.get('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  const isForm = contentType === 'application/x-www-form-urlencoded'
  const isJson = contentType === 'application/json'

  if (!isForm && !isJson) {
    return landingJsonResponse(
      {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/x-www-form-urlencoded or application/json.',
      },
      { status: 415 }
    )
  }

  let rawBody: string
  try {
    rawBody = await request.text()
  } catch {
    return isForm
      ? landingHtmlNoticeResponse('验证参数无效', '请从原预览链接重新进入。', 400)
      : landingJsonResponse({ code: 'INVALID_INPUT', message: 'Invalid body.' }, { status: 400 })
  }

  if (!rawBody || new TextEncoder().encode(rawBody).byteLength > MAX_EXCHANGE_BODY_BYTES) {
    return isForm
      ? landingHtmlNoticeResponse('验证参数无效', '请从原预览链接重新进入。', 400)
      : landingJsonResponse({ code: 'INVALID_INPUT', message: 'Invalid body size.' }, { status: 400 })
  }

  let code = ''
  if (isForm) {
    const params = new URLSearchParams(rawBody)
    code = (params.get('code') || '').trim()
  } else {
    try {
      const parsed = JSON.parse(rawBody) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.code === 'string') {
        code = parsed.code.trim()
      }
    } catch {
      return landingJsonResponse({ code: 'INVALID_JSON', message: 'Invalid JSON.' }, { status: 400 })
    }
  }

  if (!LANDING_PREVIEW_TOKEN_PATTERN.test(code)) {
    return isForm
      ? landingHtmlNoticeResponse('预览凭证无效或已过期', '一次性预览凭证已失效，请重新打开预览链接完成验证。', 401)
      : landingJsonResponse({ code: 'LANDING_SESSION_EXPIRED', message: 'Invalid preview code.' }, { status: 401 })
  }

  const config = resolveLandingPreviewBackendConfig(env)
  if (!config.ok) return config.response

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  let upstreamRes: Response
  let rawUpstreamText: string
  try {
    upstreamRes = await fetchImpl(
      `${config.backendUrl}/store/internal/landing-preview/exchange`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-publishable-api-key': config.publishableKey,
          [LANDING_PREVIEW_HEADERS.internal]: config.internalSecret,
        },
        body: JSON.stringify({ code }),
        cache: 'no-store',
        signal: controller.signal,
      }
    )
    rawUpstreamText = await readBoundedText(upstreamRes, 32 * 1024, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return isForm
        ? landingHtmlNoticeResponse('连接超时', '预览服务响应较慢，请稍后重试。', 504)
        : landingJsonResponse({ code: 'UPSTREAM_TIMEOUT', message: 'Exchange timed out.' }, { status: 504 })
    }
    return isForm
      ? landingHtmlNoticeResponse('服务暂时不可用', '暂时无法连接预览服务，请稍后重试。', 503)
      : landingJsonResponse({ code: 'LANDING_UNAVAILABLE', message: 'Preview service unavailable.' }, { status: 503 })
  } finally {
    clearTimeout(timer)
  }

  let parsedUpstream: Record<string, unknown> | null = null
  if (rawUpstreamText) {
    try {
      const parsed = JSON.parse(rawUpstreamText)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedUpstream = parsed as Record<string, unknown>
      }
    } catch {
      parsedUpstream = null
    }
  }

  const secure = isSecureCookieRequest(request, env)

  if (!upstreamRes.ok) {
    const clearCookie = buildClearLandingPreviewSessionCookie({ secure })
    if (isForm) {
      if (upstreamRes.status === 403) {
        return landingHtmlNoticeResponse(
          '暂无访问权限',
          '当前账号无权查看该落地页预览，请联系管理员开通相应权限。',
          403,
          { setCookie: clearCookie }
        )
      }
      if (upstreamRes.status === 404 || upstreamRes.status === 410) {
        return landingHtmlNoticeResponse(
          '预览链接已失效',
          '该落地页预览链接不存在、已过期或已被撤销。',
          upstreamRes.status,
          { setCookie: clearCookie }
        )
      }
      return landingHtmlNoticeResponse(
        '验证已过期',
        '预览验证已超时，请重新打开预览链接完成登录。',
        upstreamRes.status,
        { setCookie: clearCookie }
      )
    }
    return landingJsonResponse(
      parsedUpstream ?? { code: `HTTP_${upstreamRes.status}` },
      { status: upstreamRes.status, setCookie: clearCookie }
    )
  }

  const exchange = parsedUpstream as Partial<LandingExchangeResponse> | null
  const draftId = typeof exchange?.draft_id === 'string' ? exchange.draft_id.trim() : ''
  const previewToken =
    typeof exchange?.preview_token === 'string' ? exchange.preview_token.trim() : ''
  const expiresAt = typeof exchange?.expires_at === 'string' ? exchange.expires_at.trim() : ''

  if (
    !isValidLandingPreviewId(draftId) ||
    !LANDING_PREVIEW_TOKEN_PATTERN.test(previewToken) ||
    !expiresAt
  ) {
    return isForm
      ? landingHtmlNoticeResponse('预览服务异常', '请稍后重试。', 502)
      : landingJsonResponse(
          { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Invalid exchange response.' },
          { status: 502 }
        )
  }

  const setCookie = buildLandingPreviewSessionCookie(previewToken, expiresAt, {
    secure,
    nowMs: options.nowMs?.(),
  })
  const redirectPath = `${LANDING_PREVIEW_ROOT}/${encodeURIComponent(draftId)}`

  if (isForm) {
    const headers = new Headers({
      Location: redirectPath,
      ...LANDING_PREVIEW_SECURITY_HEADERS,
    })
    headers.append('Set-Cookie', setCookie)
    return new Response(null, { status: 303, headers })
  }

  return landingJsonResponse(
    {
      ok: true,
      draft_id: draftId,
      expires_at: expiresAt,
      redirect_to: redirectPath,
    },
    { status: 200, setCookie }
  )
}

/**
 * `GET /preview/landing/api/[id]`
 * Proxies authenticated snapshot reads with `If-None-Match` and waterfall query params,
 * renewing `d4u_landing_preview_sid` on 200/304 and clearing it on 401/403/410.
 */
export async function handleLandingPreviewSnapshotGet(
  request: Request,
  rawDraftId: string,
  options: LandingPreviewBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const draftId = typeof rawDraftId === 'string' ? rawDraftId.trim() : ''
  if (!isValidLandingPreviewId(draftId)) {
    return landingJsonResponse(
      { code: 'INVALID_DRAFT_ID', message: 'Invalid draft id.' },
      { status: 400 }
    )
  }

  const secure = isSecureCookieRequest(request, env)
  const sessionToken = readLandingPreviewSessionCookie(request)
  if (!sessionToken) {
    return landingJsonResponse(
      { code: 'LANDING_SESSION_EXPIRED', message: 'Preview session required.' },
      {
        status: 401,
        setCookie: buildClearLandingPreviewSessionCookie({ secure }),
      }
    )
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(request.url)
  } catch {
    return landingJsonResponse(
      { code: 'INVALID_REQUEST', message: 'Invalid request URL.' },
      { status: 400 }
    )
  }

  const query = parseLandingWaterfallQuery(parsedUrl.searchParams)
  if (!query.ok) return query.response

  const config = resolveLandingPreviewBackendConfig(env)
  if (!config.ok) return config.response

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? LANDING_SNAPSHOT_TIMEOUT_MS
  const maxBytes = options.maxResponseBytes ?? MAX_SNAPSHOT_RESPONSE_BYTES
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: 'application/json',
    'x-publishable-api-key': config.publishableKey,
    [LANDING_PREVIEW_HEADERS.internal]: config.internalSecret,
    [LANDING_PREVIEW_HEADERS.session]: sessionToken,
  }
  const ifNoneMatch = request.headers.get('if-none-match')?.trim()
  if (ifNoneMatch) {
    upstreamHeaders['If-None-Match'] = ifNoneMatch
  }

  try {
    const upstreamRes = await fetchImpl(
      `${config.backendUrl}/store/internal/landing-preview/${encodeURIComponent(draftId)}${query.queryString}`,
      {
        method: 'GET',
        headers: upstreamHeaders,
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const etag = upstreamRes.headers.get('etag')
    const renewedExpiresAt = upstreamRes.headers.get(LANDING_PREVIEW_HEADERS.expires)

    if (upstreamRes.status === 304) {
      const headers = new Headers(LANDING_PREVIEW_SECURITY_HEADERS)
      if (etag) headers.set('ETag', etag)
      if (renewedExpiresAt) {
        headers.set(LANDING_PREVIEW_HEADERS.expires, renewedExpiresAt)
        headers.append(
          'Set-Cookie',
          buildLandingPreviewSessionCookie(sessionToken, renewedExpiresAt, {
            secure,
            nowMs: options.nowMs?.(),
          })
        )
      }
      return new Response(null, { status: 304, headers })
    }

    const rawText = await readBoundedText(upstreamRes, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    if (
      upstreamRes.status === 401 ||
      upstreamRes.status === 403 ||
      upstreamRes.status === 410
    ) {
      let body: unknown = { code: `HTTP_${upstreamRes.status}` }
      if (rawText) {
        try {
          body = JSON.parse(rawText)
        } catch {
          // keep default code body
        }
      }
      return landingJsonResponse(body, {
        status: upstreamRes.status,
        setCookie: buildClearLandingPreviewSessionCookie({ secure }),
      })
    }

    if (upstreamRes.status === 200) {
      const headers = new Headers({
        'Content-Type': 'application/json; charset=utf-8',
        ...LANDING_PREVIEW_SECURITY_HEADERS,
      })
      if (etag) headers.set('ETag', etag)
      if (renewedExpiresAt) {
        headers.set(LANDING_PREVIEW_HEADERS.expires, renewedExpiresAt)
        headers.append(
          'Set-Cookie',
          buildLandingPreviewSessionCookie(sessionToken, renewedExpiresAt, {
            secure,
            nowMs: options.nowMs?.(),
          })
        )
      }
      return new Response(rawText, { status: 200, headers })
    }

    let errorBody: unknown = { code: `HTTP_${upstreamRes.status}` }
    if (rawText) {
      try {
        errorBody = JSON.parse(rawText)
      } catch {
        // keep default
      }
    }
    return landingJsonResponse(errorBody, { status: upstreamRes.status })
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return landingJsonResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Snapshot request timed out.' },
        { status: 504 }
      )
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return landingJsonResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Snapshot exceeded size limit.' },
        { status: 502 }
      )
    }
    return landingJsonResponse(
      { code: 'LANDING_UNAVAILABLE', message: 'Preview service unavailable.' },
      { status: 503 }
    )
  } finally {
    clearTimeout(timer)
  }
}

export type ServerLandingSnapshotResult =
  | { ok: true; snapshot: LandingPreviewSnapshotResponse }
  | { ok: false; status: number; code: string }

/**
 * Server Component helper for `/preview/landing/[id]/page.tsx`.
 * Reads the initial snapshot directly from the backend internal preview route.
 */
export async function fetchLandingPreviewInitialSnapshot(
  draftId: string,
  sessionToken: string | null | undefined,
  options: LandingPreviewBffOptions = {}
): Promise<ServerLandingSnapshotResult> {
  const env = options.env ?? process.env
  if (!isValidLandingPreviewId(draftId)) {
    return { ok: false, status: 404, code: 'LANDING_NOT_FOUND' }
  }
  const token = typeof sessionToken === 'string' ? sessionToken.trim() : ''
  if (!token || !LANDING_PREVIEW_TOKEN_PATTERN.test(token)) {
    return { ok: false, status: 401, code: 'LANDING_SESSION_EXPIRED' }
  }

  const config = resolveLandingPreviewBackendConfig(env)
  if (!config.ok) {
    return { ok: false, status: 503, code: 'LANDING_UNAVAILABLE' }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? LANDING_SNAPSHOT_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  try {
    const res = await fetchImpl(
      `${config.backendUrl}/store/internal/landing-preview/${encodeURIComponent(draftId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-publishable-api-key': config.publishableKey,
          [LANDING_PREVIEW_HEADERS.internal]: config.internalSecret,
          [LANDING_PREVIEW_HEADERS.session]: token,
        },
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const rawText = await readBoundedText(res, options.maxResponseBytes ?? MAX_SNAPSHOT_RESPONSE_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    if (!res.ok) {
      let code = `HTTP_${res.status}`
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText) as { code?: unknown }
          if (typeof parsed?.code === 'string' && parsed.code.trim()) {
            code = parsed.code.trim()
          }
        } catch {
          // ignore
        }
      }
      return { ok: false, status: res.status, code }
    }

    const parsed = JSON.parse(rawText) as LandingPreviewSnapshotResponse
    if (!parsed || typeof parsed !== 'object' || !parsed.draft || !Array.isArray(parsed.blocks)) {
      return { ok: false, status: 502, code: 'INVALID_UPSTREAM_RESPONSE' }
    }
    return { ok: true, snapshot: parsed }
  } catch {
    return { ok: false, status: 503, code: 'LANDING_UNAVAILABLE' }
  } finally {
    clearTimeout(timer)
  }
}
