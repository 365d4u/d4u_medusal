import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { shouldSetSecureCookie } from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'
import { buildUpstreamAdminUrl } from '@/lib/bff/proxy-guard'
import {
  appendCookiesToHeaders,
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'
import {
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_REQUEST_BYTES,
  readRequestStreamWithLimit,
  validateMultipartImageUpload,
} from '@/lib/upload-validation'

export const dynamic = 'force-dynamic'

/**
 * Hardened multipart/form-data image upload BFF proxy to `${MEDUSA_BACKEND_URL}/admin/uploads`.
 * - Enforces same-origin CSRF protection
 * - Integrates unified 365D Staff IAM (browser `d4u_console_iam_sid` -> upstream `d4u_staff_iam_sid` + `x-d4u-console-bff-secret`) & emergency JWT
 * - Streams request body with strict byte-limit cancellation (no unbounded memory buffering)
 * - Validates per-file size, MIME allowlist, and real image Magic Bytes before forwarding
 * - Propagates IAM session renewal & 401 cookie cleanup on response
 */
export async function POST(request: Request) {
  const csrf = validateCsrfSameOrigin(request)
  if (!csrf.ok) {
    return createCsrfForbiddenResponse(csrf.message)
  }

  const auth = resolveUpstreamStaffAuth(request)
  if (!auth) {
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

  const declaredLength = Number(request.headers.get('content-length') || '')
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_REQUEST_BYTES) {
    return NextResponse.json(
      {
        code: 'UPLOAD_TOO_LARGE',
        message: '上传请求体超过 25MB 上限 / Upload payload exceeds 25MB limit.',
      },
      { status: 413, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const upstreamUrl = buildUpstreamAdminUrl(getMedusaBackendUrl(), '/admin/uploads', '')
  if (!upstreamUrl) {
    return NextResponse.json(
      { code: 'INVALID_UPSTREAM_URL', message: 'Invalid upstream upload URL.' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const streamed = await readRequestStreamWithLimit(request.body, MAX_UPLOAD_REQUEST_BYTES)
  if (!streamed.ok) {
    return NextResponse.json(
      { code: streamed.code, message: streamed.message },
      { status: streamed.status, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const validated = await validateMultipartImageUpload(streamed.bytes, contentType, {
    maxFileBytes: MAX_UPLOAD_FILE_BYTES,
  })
  if (!validated.ok) {
    return NextResponse.json(
      { code: validated.code, message: validated.message },
      { status: validated.status, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const forwardHeaders = buildUpstreamStaffHeaders(auth, {
    'Content-Type': contentType,
    Accept: request.headers.get('accept'),
  })

  const bodyCopy = streamed.bytes.buffer.slice(
    streamed.bytes.byteOffset,
    streamed.bytes.byteOffset + streamed.bytes.byteLength
  ) as ArrayBuffer

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: forwardHeaders,
      body: bodyCopy,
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

  const secure = shouldSetSecureCookie(request.headers, request.url)
  appendCookiesToHeaders(
    responseHeaders,
    buildUpstreamAuthSideEffectCookies(auth, upstreamRes.status, upstreamRes.headers, { secure })
  )

  const responseBody = await upstreamRes.arrayBuffer()
  return new NextResponse(responseBody, {
    status: upstreamRes.status,
    headers: responseHeaders,
  })
}
