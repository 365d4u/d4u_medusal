import {
  CATEGORY_PREVIEW_HEADERS,
  CategoryPageConfigV1,
  type CategoryEntityPatch,
} from '@d4u/contracts/category-page'
import { LANDING_SESSION_TTL_SECONDS } from '@d4u/contracts/landing'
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
  CATEGORY_PREVIEW_ROOT,
  PRODUCTION_PREVIEW_PARENT_ORIGIN,
  resolveAllowedPreviewParentOrigins,
} from './preview-orders-path.ts'
import {
  projectProductCard,
  type CatalogProductCard,
} from './storefront-api.ts'

export const CATEGORY_PREVIEW_COOKIE_NAME = 'd4u_category_preview_sid'
export const CATEGORY_PREVIEW_COOKIE_PATH = CATEGORY_PREVIEW_ROOT
export const CATEGORY_PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const CATEGORY_PREVIEW_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

const MAX_EXCHANGE_BODY_BYTES = 4 * 1024
const MAX_SNAPSHOT_RESPONSE_BYTES = 2 * 1024 * 1024
const CATEGORY_PREVIEW_TIMEOUT_MS = 15_000

export const CATEGORY_PREVIEW_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'x-d4u-preview-mode': '1',
}

export interface CategoryPreviewBffOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  nowMs?: () => number
  timeoutMs?: number
  maxResponseBytes?: number
}

export interface CategoryPreviewDraftMeta {
  draft_id: string
  category_id: string
  category_handle: string
  revision: number
  base_release_id: string | null
  expires_at: string
  updated_by: string
  updated_by_name?: string | null
}

export interface CategoryPreviewCategoryEntity {
  id: string
  handle: string
  name: string
  description: string | null
  is_active?: boolean
  parent_category_id?: string | null
}

export interface CategoryPreviewSnapshotData {
  draft: CategoryPreviewDraftMeta
  category: CategoryPreviewCategoryEntity
  config: CategoryPageConfigV1
  entity_patch: CategoryEntityPatch | null
  live_version: number | null
  featured_carousels: Record<string, CatalogProductCard[]>
}

function categoryJsonResponse(
  body: unknown,
  options: {
    status?: number
    setCookie?: string
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...CATEGORY_PREVIEW_SECURITY_HEADERS,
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

function categoryHtmlNoticeResponse(
  title: string,
  description: string,
  status: number,
  options: { setCookie?: string } = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    ...CATEGORY_PREVIEW_SECURITY_HEADERS,
  })
  if (options.setCookie) {
    headers.append('Set-Cookie', options.setCookie)
  }
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)} · 365D4U</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FFFFFF;color:#111111;font-family:-apple-system,BlinkMacSystemFont,'DM Sans',sans-serif;padding:24px;"><div style="max-width:420px;width:100%;border:1px solid #E5E5E5;border-radius:12px;padding:28px;"><div style="font-size:14px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid #E5E5E5;">365D4U</div><h1 style="margin:0 0 10px;font-size:20px;font-weight:600;color:#0B0B0B;">${escapeHtml(title)}</h1><p style="margin:0;font-size:14px;line-height:1.6;color:#444444;">${escapeHtml(description)}</p></div></body></html>`
  return new Response(html, { status, headers })
}

export function isValidCategoryPreviewId(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_PREVIEW_ID_PATTERN.test(value.trim())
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
  const configured = (env.ADMIN_CONSOLE_URL || env.NEXT_PUBLIC_ADMIN_URL || '')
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
  const devCandidate = allowedParents.find(
    (origin) =>
      origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')
  )
  return (devCandidate || PRODUCTION_PREVIEW_PARENT_ORIGIN).replace(/\/+$/, '')
}

export function buildAdminCategoryHandoffUrl(
  draftId: string,
  env: Record<string, string | undefined> = process.env
): string {
  const configured = resolveAdminConsoleBaseUrl(env)
  // The production console only proxies the Next.js app under /app.
  const base = configured === PRODUCTION_PREVIEW_PARENT_ORIGIN ? `${configured}/app` : configured
  return `${base}/preview/category/${encodeURIComponent(draftId)}`
}

export function collectAllowedCategoryExchangeOrigins(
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

export function validateCategoryExchangeOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env
): { ok: true; origin: string } | { ok: false; response: Response } {
  const allowed = collectAllowedCategoryExchangeOrigins(request, env)
  const rawOrigin = request.headers.get('origin')
  // Strictly reject explicit `Origin: null` or malformed Origin without falling back to Referer.
  const candidate =
    rawOrigin === null
      ? parseExactOrigin(request.headers.get('referer'))
      : rawOrigin.trim().toLowerCase()

  if (!candidate || candidate === 'null' || !allowed.has(candidate)) {
    return {
      ok: false,
      response: categoryJsonResponse(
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

export function resolveCategoryPreviewBackendConfig(
  env: Record<string, string | undefined> = process.env
):
  | { ok: true; backendUrl: string; publishableKey: string; internalSecret: string }
  | { ok: false; response: Response } {
  const internalSecret =
    env.CATEGORY_PREVIEW_INTERNAL_SECRET?.trim() ||
    env.STOREFRONT_PREVIEW_INTERNAL_SECRET?.trim()

  if (!internalSecret) {
    return {
      ok: false,
      response: categoryJsonResponse(
        {
          code: 'CATEGORY_UNAVAILABLE',
          message: 'Category preview service is temporarily unavailable.',
        },
        { status: 503 }
      ),
    }
  }

  const upstream = resolveBffUpstreamConfig(env)
  if (!upstream.ok) {
    return {
      ok: false,
      response: categoryJsonResponse(
        {
          code: 'CATEGORY_UNAVAILABLE',
          message: 'Category preview service is temporarily unavailable.',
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

function computeCookieMaxAgeFromIso(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now()
): number {
  if (!expiresAtIso) return LANDING_SESSION_TTL_SECONDS
  const parsedMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(parsedMs)) return LANDING_SESSION_TTL_SECONDS
  const remainingSec = Math.floor((parsedMs - nowMs) / 1000)
  return Math.max(1, Math.min(LANDING_SESSION_TTL_SECONDS, remainingSec))
}

export function buildCategoryPreviewSessionCookie(
  previewToken: string,
  expiresAtIso: string | null | undefined,
  options: { secure: boolean; nowMs?: number }
): string {
  const maxAge = computeCookieMaxAgeFromIso(expiresAtIso, options.nowMs)
  const parts = [
    `${CATEGORY_PREVIEW_COOKIE_NAME}=${encodeURIComponent(previewToken)}`,
    `Path=${CATEGORY_PREVIEW_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearCategoryPreviewSessionCookie(options: {
  secure: boolean
}): string {
  const parts = [
    `${CATEGORY_PREVIEW_COOKIE_NAME}=`,
    `Path=${CATEGORY_PREVIEW_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function extractCategoryPreviewCookieValue(
  cookieHeader: string | null | undefined
): string | null {
  if (!cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const idx = segment.indexOf('=')
    if (idx <= 0) continue
    const name = segment.slice(0, idx).trim()
    if (name !== CATEGORY_PREVIEW_COOKIE_NAME) continue
    const rawVal = segment.slice(idx + 1).trim()
    if (!rawVal) return null
    let decoded: string
    try {
      decoded = decodeURIComponent(rawVal).trim()
    } catch {
      decoded = rawVal.trim()
    }
    if (!CATEGORY_PREVIEW_TOKEN_PATTERN.test(decoded)) {
      return null
    }
    return decoded
  }
  return null
}

export function readCategoryPreviewSessionCookie(request: Request): string | null {
  return extractCategoryPreviewCookieValue(request.headers.get('cookie'))
}

function isUnsafeCarouselKey(key: string): boolean {
  return (
    key === '__proto__' ||
    key === 'constructor' ||
    key === 'prototype' ||
    key in Object.prototype
  )
}

export function projectFeaturedCarouselsMap(
  raw: unknown
): Record<string, CatalogProductCard[]> {
  const out: Record<string, CatalogProductCard[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [sectionId, items] of Object.entries(raw as Record<string, unknown>)) {
    if (isUnsafeCarouselKey(sectionId) || !Array.isArray(items)) {
      continue
    }
    out[sectionId] = items
      .map((item) => projectProductCard(item))
      .filter((card): card is CatalogProductCard => card !== null)
  }
  return out
}

/**
 * `POST /preview/category/api/exchange`
 */
export async function handleCategoryPreviewExchangePost(
  request: Request,
  options: CategoryPreviewBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const originCheck = validateCategoryExchangeOrigin(request, env)
  if (!originCheck.ok) return originCheck.response

  const contentType = (request.headers.get('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  const isForm = contentType === 'application/x-www-form-urlencoded'
  const isJson = contentType === 'application/json'

  if (!isForm && !isJson) {
    return categoryJsonResponse(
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
      ? categoryHtmlNoticeResponse('验证参数无效', '请从原预览链接重新进入。', 400)
      : categoryJsonResponse({ code: 'INVALID_INPUT', message: 'Invalid body.' }, { status: 400 })
  }

  if (!rawBody || new TextEncoder().encode(rawBody).byteLength > MAX_EXCHANGE_BODY_BYTES) {
    return isForm
      ? categoryHtmlNoticeResponse('验证参数无效', '请从原预览链接重新进入。', 400)
      : categoryJsonResponse({ code: 'INVALID_INPUT', message: 'Invalid body size.' }, { status: 400 })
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
      return categoryJsonResponse({ code: 'INVALID_JSON', message: 'Invalid JSON.' }, { status: 400 })
    }
  }

  if (!CATEGORY_PREVIEW_TOKEN_PATTERN.test(code)) {
    return isForm
      ? categoryHtmlNoticeResponse('预览凭证无效或已过期', '一次性预览凭证已失效，请重新打开预览链接完成验证。', 401)
      : categoryJsonResponse({ code: 'CATEGORY_SESSION_EXPIRED', message: 'Invalid preview code.' }, { status: 401 })
  }

  const config = resolveCategoryPreviewBackendConfig(env)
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
      `${config.backendUrl}/store/internal/category-preview/exchange`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-publishable-api-key': config.publishableKey,
          [CATEGORY_PREVIEW_HEADERS.internal]: config.internalSecret,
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
        ? categoryHtmlNoticeResponse('连接超时', '预览服务响应较慢，请稍后重试。', 504)
        : categoryJsonResponse({ code: 'UPSTREAM_TIMEOUT', message: 'Exchange timed out.' }, { status: 504 })
    }
    return isForm
      ? categoryHtmlNoticeResponse('服务暂时不可用', '暂时无法连接预览服务，请稍后重试。', 503)
      : categoryJsonResponse({ code: 'CATEGORY_UNAVAILABLE', message: 'Preview service unavailable.' }, { status: 503 })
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
    const clearCookie = buildClearCategoryPreviewSessionCookie({ secure })
    if (isForm) {
      if (upstreamRes.status === 403) {
        return categoryHtmlNoticeResponse(
          '暂无访问权限',
          '当前账号无权查看该分类页预览，请联系管理员开通相应权限。',
          403,
          { setCookie: clearCookie }
        )
      }
      if (upstreamRes.status === 404 || upstreamRes.status === 410) {
        return categoryHtmlNoticeResponse(
          '预览链接已失效',
          '该分类页预览链接不存在、已过期或已被撤销。',
          upstreamRes.status,
          { setCookie: clearCookie }
        )
      }
      return categoryHtmlNoticeResponse(
        '验证已过期',
        '预览验证已超时，请重新打开预览链接完成登录。',
        upstreamRes.status,
        { setCookie: clearCookie }
      )
    }
    return categoryJsonResponse(
      parsedUpstream ?? { code: `HTTP_${upstreamRes.status}` },
      { status: upstreamRes.status, setCookie: clearCookie }
    )
  }

  const draftId = typeof parsedUpstream?.draft_id === 'string' ? parsedUpstream.draft_id.trim() : ''
  const previewToken =
    typeof parsedUpstream?.preview_token === 'string' ? parsedUpstream.preview_token.trim() : ''
  const expiresAt = typeof parsedUpstream?.expires_at === 'string' ? parsedUpstream.expires_at.trim() : ''

  if (
    !isValidCategoryPreviewId(draftId) ||
    !CATEGORY_PREVIEW_TOKEN_PATTERN.test(previewToken) ||
    !expiresAt
  ) {
    return isForm
      ? categoryHtmlNoticeResponse('预览服务异常', '请稍后重试。', 502)
      : categoryJsonResponse(
          { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Invalid exchange response.' },
          { status: 502 }
        )
  }

  const setCookie = buildCategoryPreviewSessionCookie(previewToken, expiresAt, {
    secure,
    nowMs: options.nowMs?.(),
  })
  const redirectPath = `${CATEGORY_PREVIEW_ROOT}/${encodeURIComponent(draftId)}`

  if (isForm) {
    const headers = new Headers({
      Location: redirectPath,
      ...CATEGORY_PREVIEW_SECURITY_HEADERS,
    })
    headers.append('Set-Cookie', setCookie)
    return new Response(null, { status: 303, headers })
  }

  return categoryJsonResponse(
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
 * `GET /preview/category/api/[id]`
 */
export async function handleCategoryPreviewSnapshotGet(
  request: Request,
  rawDraftId: string,
  options: CategoryPreviewBffOptions = {}
): Promise<Response> {
  const env = options.env ?? process.env
  const draftId = typeof rawDraftId === 'string' ? rawDraftId.trim() : ''
  if (!isValidCategoryPreviewId(draftId)) {
    return categoryJsonResponse(
      { code: 'INVALID_DRAFT_ID', message: 'Invalid draft id.' },
      { status: 400 }
    )
  }

  const secure = isSecureCookieRequest(request, env)
  const sessionToken = readCategoryPreviewSessionCookie(request)
  if (!sessionToken) {
    return categoryJsonResponse(
      { code: 'CATEGORY_SESSION_EXPIRED', message: 'Preview session required.' },
      {
        status: 401,
        setCookie: buildClearCategoryPreviewSessionCookie({ secure }),
      }
    )
  }

  const config = resolveCategoryPreviewBackendConfig(env)
  if (!config.ok) return config.response

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? CATEGORY_PREVIEW_TIMEOUT_MS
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

  try {
    const upstreamRes = await fetchImpl(
      `${config.backendUrl}/store/internal/category-preview/${encodeURIComponent(draftId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-publishable-api-key': config.publishableKey,
          [CATEGORY_PREVIEW_HEADERS.internal]: config.internalSecret,
          [CATEGORY_PREVIEW_HEADERS.session]: sessionToken,
        },
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const renewedExpiresAt = upstreamRes.headers.get(CATEGORY_PREVIEW_HEADERS.expires)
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
          // keep default
        }
      }
      return categoryJsonResponse(body, {
        status: upstreamRes.status,
        setCookie: buildClearCategoryPreviewSessionCookie({ secure }),
      })
    }

    if (upstreamRes.status === 200) {
      const headers = new Headers({
        'Content-Type': 'application/json; charset=utf-8',
        ...CATEGORY_PREVIEW_SECURITY_HEADERS,
      })
      if (renewedExpiresAt) {
        headers.set(CATEGORY_PREVIEW_HEADERS.expires, renewedExpiresAt)
        headers.append(
          'Set-Cookie',
          buildCategoryPreviewSessionCookie(sessionToken, renewedExpiresAt, {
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
    return categoryJsonResponse(errorBody, { status: upstreamRes.status })
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      return categoryJsonResponse(
        { code: 'UPSTREAM_TIMEOUT', message: 'Snapshot request timed out.' },
        { status: 504 }
      )
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return categoryJsonResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Snapshot exceeded size limit.' },
        { status: 502 }
      )
    }
    return categoryJsonResponse(
      { code: 'CATEGORY_UNAVAILABLE', message: 'Preview service unavailable.' },
      { status: 503 }
    )
  } finally {
    clearTimeout(timer)
  }
}

export type ServerCategoryPreviewResult =
  | { ok: true; data: CategoryPreviewSnapshotData }
  | { ok: false; status: number; code: string }

export async function fetchCategoryPreviewInitialSnapshot(
  draftId: string,
  sessionToken: string | null | undefined,
  options: CategoryPreviewBffOptions = {}
): Promise<ServerCategoryPreviewResult> {
  const env = options.env ?? process.env
  if (!isValidCategoryPreviewId(draftId)) {
    return { ok: false, status: 404, code: 'CATEGORY_NOT_FOUND' }
  }
  const token = typeof sessionToken === 'string' ? sessionToken.trim() : ''
  if (!token || !CATEGORY_PREVIEW_TOKEN_PATTERN.test(token)) {
    return { ok: false, status: 401, code: 'CATEGORY_SESSION_EXPIRED' }
  }

  const config = resolveCategoryPreviewBackendConfig(env)
  if (!config.ok) {
    return { ok: false, status: 503, code: 'CATEGORY_UNAVAILABLE' }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? CATEGORY_PREVIEW_TIMEOUT_MS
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
      `${config.backendUrl}/store/internal/category-preview/${encodeURIComponent(draftId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-publishable-api-key': config.publishableKey,
          [CATEGORY_PREVIEW_HEADERS.internal]: config.internalSecret,
          [CATEGORY_PREVIEW_HEADERS.session]: token,
        },
        cache: 'no-store',
        signal: controller.signal,
      }
    )

    const rawText = await readBoundedText(
      res,
      options.maxResponseBytes ?? MAX_SNAPSHOT_RESPONSE_BYTES,
      { signal: controller.signal, isTimedOut: () => timedOut }
    )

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

    const raw = JSON.parse(rawText) as Record<string, unknown>
    const validatedConfig = CategoryPageConfigV1.safeParse(raw?.config)
    const draft = raw?.draft as CategoryPreviewDraftMeta | undefined
    const category = raw?.category as CategoryPreviewCategoryEntity | undefined
    if (!validatedConfig.success || !draft?.draft_id || !category?.id) {
      return { ok: false, status: 502, code: 'INVALID_UPSTREAM_RESPONSE' }
    }

    return {
      ok: true,
      data: {
        draft,
        category,
        config: validatedConfig.data,
        entity_patch: (raw?.entity_patch as CategoryEntityPatch | null) ?? null,
        live_version:
          typeof raw?.live_version === 'number' && Number.isInteger(raw.live_version)
            ? raw.live_version
            : null,
        featured_carousels: projectFeaturedCarouselsMap(raw?.featured_carousels),
      },
    }
  } catch {
    return { ok: false, status: 503, code: 'CATEGORY_UNAVAILABLE' }
  } finally {
    clearTimeout(timer)
  }
}
