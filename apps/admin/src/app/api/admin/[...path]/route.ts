import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { readAuthTokenFromHeaders } from '@/lib/bff/cookies'
import { buildUpstreamAdminUrl, validateAdminProxySegments } from '@/lib/bff/proxy-guard'

export const dynamic = 'force-dynamic'

async function proxyRequest(
  request: Request,
  context: { params: Promise<{ path?: string[] }> }
) {
  const token = readAuthTokenFromHeaders(request.headers)
  if (!token) {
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
  if (validation.prefix === 'invoices' && request.method !== 'GET') {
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

  const forwardHeaders = new Headers()
  forwardHeaders.set('Authorization', `Bearer ${token}`)
  const accept = request.headers.get('accept')
  if (accept) forwardHeaders.set('Accept', accept)
  const contentType = request.headers.get('content-type')
  if (contentType) forwardHeaders.set('Content-Type', contentType)
  const idempotencyKey = request.headers.get('idempotency-key')
  if (idempotencyKey) forwardHeaders.set('Idempotency-Key', idempotencyKey)

  const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase())
  const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: hasBody && bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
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
