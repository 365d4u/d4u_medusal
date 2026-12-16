import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { shouldSetSecureCookie } from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'
import { buildUpstreamAdminUrl, validateAdminProxySegments } from '@/lib/bff/proxy-guard'
import {
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'

export const dynamic = 'force-dynamic'

async function proxyRequest(
  request: Request,
  context: { params: Promise<{ path?: string[] }> }
) {
  const method = request.method.toUpperCase()
  const isStateChanging = !['GET', 'HEAD'].includes(method)

  if (isStateChanging) {
    const csrf = validateCsrfSameOrigin(request)
    if (!csrf.ok) {
      return createCsrfForbiddenResponse(csrf.message)
    }
  }

  const auth = resolveUpstreamStaffAuth(request)
  if (!auth) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: '未登录或会话已过期 / Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const { path } = await context.params
  const validation = validateAdminProxySegments(path)
  if (!validation.ok) {
    return NextResponse.json(
      { code: validation.code, message: validation.message },
      { status: validation.status, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  // Enforce Phase 1 read-only policy on legacy invoices (no creating legacy invoices from admin console)
  if (validation.prefix === 'invoices' && method !== 'GET') {
    return NextResponse.json(
      {
        code: 'LEGACY_INVOICE_READ_ONLY',
        message: '老账单仅限只读核对，请使用结构化收款卡片。/ Legacy invoices are read-only.',
      },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const reqUrl = new URL(request.url)
  const upstreamUrl = buildUpstreamAdminUrl(
    getMedusaBackendUrl(),
    validation.adminPath,
    reqUrl.search
  )

  if (!upstreamUrl) {
    return NextResponse.json(
      { code: 'INVALID_UPSTREAM_URL', message: 'Invalid upstream URL.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const forwardHeaders = buildUpstreamStaffHeaders(auth, {
    Accept: request.headers.get('accept'),
    'Content-Type': request.headers.get('content-type'),
    'Idempotency-Key': request.headers.get('idempotency-key'),
  })

  const bodyBuffer = isStateChanging ? await request.arrayBuffer() : undefined

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      body: isStateChanging && bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      { code: 'UPSTREAM_UNAVAILABLE', message: 'Medusa 后端服务不可达 / Backend unreachable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const responseHeaders = new Headers()
  responseHeaders.set('Cache-Control', 'private, no-store')
  const upstreamContentType = upstreamRes.headers.get('content-type')
  if (upstreamContentType) responseHeaders.set('Content-Type', upstreamContentType)
  const contentDisposition = upstreamRes.headers.get('content-disposition')
  if (contentDisposition) responseHeaders.set('Content-Disposition', contentDisposition)

  const secure = shouldSetSecureCookie(request.headers, request.url)
  for (const cookie of buildUpstreamAuthSideEffectCookies(
    auth,
    upstreamRes.status,
    upstreamRes.headers,
    { secure }
  )) {
    responseHeaders.append('Set-Cookie', cookie)
  }

  const responseBody = await upstreamRes.arrayBuffer()
  return new NextResponse(responseBody, {
    status: upstreamRes.status,
    headers: responseHeaders,
  })
}

export const GET = proxyRequest
export const POST = proxyRequest
export const PUT = proxyRequest
export const PATCH = proxyRequest
export const DELETE = proxyRequest
