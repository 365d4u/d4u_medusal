import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { readAuthTokenFromHeaders } from '@/lib/bff/cookies'
import { buildUpstreamAdminUrl } from '@/lib/bff/proxy-guard'

export const dynamic = 'force-dynamic'

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024 // 25 MiB cap for admin image multipart uploads

/**
 * Dedicated multipart/form-data proxy to `${MEDUSA_BACKEND_URL}/admin/uploads`.
 * Kept separate from `/api/admin/[...path]` to preserve zero-conflict isolation.
 */
export async function POST(request: Request) {
  const token = readAuthTokenFromHeaders(request.headers)
  if (!token) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: '未登录或会话已过期 / Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const contentType = request.headers.get('content-type') || ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    return NextResponse.json(
      {
        code: 'INVALID_CONTENT_TYPE',
        message: '图片上传必须使用 multipart/form-data / Multipart form-data is required.',
      },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const upstreamUrl = buildUpstreamAdminUrl(getMedusaBackendUrl(), '/admin/uploads', '')
  if (!upstreamUrl) {
    return NextResponse.json(
      { code: 'INVALID_UPSTREAM_URL', message: 'Invalid upstream upload URL.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const bodyBuffer = await request.arrayBuffer()
  if (bodyBuffer.byteLength === 0) {
    return NextResponse.json(
      { code: 'EMPTY_UPLOAD', message: '请选择要上传的文件 / Upload body is empty.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }
  if (bodyBuffer.byteLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { code: 'UPLOAD_TOO_LARGE', message: '上传文件不能超过 25MB / File exceeds 25MB limit.' },
      { status: 413, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const forwardHeaders = new Headers()
  forwardHeaders.set('Authorization', `Bearer ${token}`)
  forwardHeaders.set('Content-Type', contentType)
  const accept = request.headers.get('accept')
  if (accept) forwardHeaders.set('Accept', accept)

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: forwardHeaders,
      body: bodyBuffer,
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      { code: 'UPSTREAM_UNAVAILABLE', message: 'Medusa 上传服务暂不可达 / Upload backend unreachable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const responseHeaders = new Headers()
  responseHeaders.set('Cache-Control', 'private, no-store')
  const upstreamContentType = upstreamRes.headers.get('content-type')
  if (upstreamContentType) responseHeaders.set('Content-Type', upstreamContentType)

  const responseBody = await upstreamRes.arrayBuffer()
  return new NextResponse(responseBody, {
    status: upstreamRes.status,
    headers: responseHeaders,
  })
}
