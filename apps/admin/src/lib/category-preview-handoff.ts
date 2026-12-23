import { getMedusaBackendUrl, getPublicStorefrontUrl } from './bff/config'
import { shouldSetSecureCookie } from './bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from './bff/csrf'
import {
  appendCookiesToHeaders,
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from './bff/upstream-auth'
import {
  DEFAULT_PRODUCTION_STOREFRONT_ORIGIN,
  resolveStorefrontPreviewTarget,
} from './storefront-preview-handshake'

export const CATEGORY_PREVIEW_EXCHANGE_PATH = '/preview/category/api/exchange'
export const CATEGORY_DRAFT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const MAX_HANDOFF_BODY_BYTES = 2 * 1024
const HANDOFF_UPSTREAM_TIMEOUT_MS = 10_000

export interface CategoryHandoffRuntimeOptions {
  fetchImpl?: typeof fetch
  backendUrl?: string
  storefrontUrl?: string | null
  allowedOrigin?: string
  timeoutMs?: number
}

function privateNoStoreHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  })
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v)
    }
  }
  return headers
}

export function isValidCategoryDraftId(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_DRAFT_ID_PATTERN.test(value.trim())
}

export function resolveCategoryPreviewExchangeUrl(
  configuredStorefrontUrl?: string | null
): string {
  const raw =
    configuredStorefrontUrl ??
    getPublicStorefrontUrl() ??
    DEFAULT_PRODUCTION_STOREFRONT_ORIGIN
  const target = resolveStorefrontPreviewTarget(raw)
  // Post directly to www. A cross-origin redirect can strip the form's Origin.
  const origin = [
    'https://365d4u.com',
    'http://365d4u.com',
    'http://www.365d4u.com',
  ].includes(target.origin)
    ? DEFAULT_PRODUCTION_STOREFRONT_ORIGIN
    : target.origin
  return `${origin}${CATEGORY_PREVIEW_EXCHANGE_PATH}`
}

function mapHandoffErrorMessage(status: number, code: string): string {
  if (status === 401) {
    return '登录状态已过期，请重新登录。'
  }
  if (status === 403) {
    return '当前账号暂无查看该分类页预览的权限，请联系管理员开通「分类页预览」、「分类页编辑」或「分类页发布」权限。'
  }
  if (status === 404) {
    return '未找到对应的分类页草稿，请确认预览链接是否完整。'
  }
  if (status === 410 || code === 'DRAFT_GONE') {
    return '该分类页预览链接已过期、已发布或已被撤销，请重新生成预览链接。'
  }
  return '预览服务暂时繁忙，请稍后重试。'
}

export async function handleCategoryPreviewHandoffPost(
  request: Request,
  options: CategoryHandoffRuntimeOptions = {}
): Promise<Response> {
  const csrf = validateCsrfSameOrigin(request, {
    allowedOrigin: options.allowedOrigin,
  })
  if (!csrf.ok) {
    return createCsrfForbiddenResponse(csrf.message)
  }

  const contentType = (request.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (contentType !== 'application/json') {
    return Response.json(
      { code: 'INVALID_CONTENT_TYPE', message: '请求格式不正确。' },
      { status: 415, headers: privateNoStoreHeaders() }
    )
  }

  const auth = resolveUpstreamStaffAuth(request)
  if (!auth || auth.mode !== 'staff_iam') {
    return Response.json(
      { code: 'UNAUTHORIZED', message: '请先使用员工账号登录后查看预览。' },
      { status: 401, headers: privateNoStoreHeaders() }
    )
  }

  let rawText: string
  try {
    rawText = await request.text()
  } catch {
    return Response.json(
      { code: 'INVALID_INPUT', message: '无法读取请求内容。' },
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }
  if (!rawText || new TextEncoder().encode(rawText).byteLength > MAX_HANDOFF_BODY_BYTES) {
    return Response.json(
      { code: 'INVALID_INPUT', message: '请求参数无效。' },
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }

  let parsedBody: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object')
    }
    parsedBody = parsed as Record<string, unknown>
  } catch {
    return Response.json(
      { code: 'INVALID_JSON', message: '请求参数格式有误。' },
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }

  const draftId = typeof parsedBody.draft_id === 'string' ? parsedBody.draft_id.trim() : ''
  if (!isValidCategoryDraftId(draftId)) {
    return Response.json(
      { code: 'INVALID_DRAFT_ID', message: '预览标识无效。' },
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }

  const backendUrl = (options.backendUrl || getMedusaBackendUrl()).trim().replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? HANDOFF_UPSTREAM_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  let upstreamRes: Response
  try {
    upstreamRes = await fetchImpl(`${backendUrl}/admin/category-preview/handoff`, {
      method: 'POST',
      headers: buildUpstreamStaffHeaders(auth, {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ draft_id: draftId }),
      cache: 'no-store',
      signal: controller.signal,
    })
  } catch {
    return Response.json(
      { code: 'UPSTREAM_UNAVAILABLE', message: '预览服务暂时无法连接，请稍后重试。' },
      { status: 503, headers: privateNoStoreHeaders() }
    )
  } finally {
    clearTimeout(timer)
  }

  const responseHeaders = privateNoStoreHeaders()
  const secure = shouldSetSecureCookie(request.headers, request.url)
  appendCookiesToHeaders(
    responseHeaders,
    buildUpstreamAuthSideEffectCookies(auth, upstreamRes.status, upstreamRes.headers, { secure })
  )

  let upstreamPayload: Record<string, unknown> | null = null
  try {
    const parsed = await upstreamRes.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      upstreamPayload = parsed as Record<string, unknown>
    }
  } catch {
    upstreamPayload = null
  }

  if (!upstreamRes.ok) {
    const code =
      typeof upstreamPayload?.code === 'string' && upstreamPayload.code.trim()
        ? upstreamPayload.code.trim()
        : `HTTP_${upstreamRes.status}`
    return Response.json(
      {
        code,
        message: mapHandoffErrorMessage(upstreamRes.status, code),
      },
      { status: upstreamRes.status, headers: responseHeaders }
    )
  }

  const code = typeof upstreamPayload?.code === 'string' ? upstreamPayload.code.trim() : ''
  const expiresInSeconds =
    typeof upstreamPayload?.expires_in_seconds === 'number' &&
    Number.isFinite(upstreamPayload.expires_in_seconds) &&
    upstreamPayload.expires_in_seconds > 0
      ? Math.floor(upstreamPayload.expires_in_seconds)
      : 60

  if (!code) {
    return Response.json(
      { code: 'INVALID_UPSTREAM_RESPONSE', message: '无法完成预览验证，请重试。' },
      { status: 502, headers: responseHeaders }
    )
  }

  return Response.json(
    {
      code,
      expires_in_seconds: expiresInSeconds,
      exchange_url: resolveCategoryPreviewExchangeUrl(options.storefrontUrl),
    },
    { status: 200, headers: responseHeaders }
  )
}
