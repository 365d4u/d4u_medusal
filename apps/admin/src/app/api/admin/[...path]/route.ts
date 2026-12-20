import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { shouldSetSecureCookie } from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'
import { buildUpstreamAdminUrl, validateAdminProxySegments } from '@/lib/bff/proxy-guard'
import {
  appendCookiesToHeaders,
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'
import { extractSingleR2ContentType, validateAdminR2UploadUrl } from '@/lib/r2-upload-url'
import { readRequestStreamWithLimit } from '@/lib/upload-validation'

export const dynamic = 'force-dynamic'

const MAX_R2_IMAGE_CONTROL_BYTES = 4 * 1024 // 4 KiB

function privateNoStoreHeaders(extra?: Record<string, string>): HeadersInit {
  return {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  }
}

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
      { status: 401, headers: privateNoStoreHeaders() }
    )
  }

  const { path } = await context.params
  const validation = validateAdminProxySegments(path)
  if (!validation.ok) {
    return NextResponse.json(
      { code: validation.code, message: validation.message },
      { status: validation.status, headers: privateNoStoreHeaders() }
    )
  }

  const isR2MediaUpload = validation.prefix === 'r2-media-upload'
  const isR2VideoUpload = validation.prefix === 'r2-video-upload'

  if (isR2MediaUpload && method !== 'POST') {
    return NextResponse.json(
      {
        code: 'METHOD_NOT_ALLOWED',
        message: '仅支持 POST 请求 / Only POST is allowed for r2-media-upload.',
      },
      { status: 405, headers: privateNoStoreHeaders({ Allow: 'POST' }) }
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
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }

  let bodyToForward: ArrayBuffer | undefined

  if (isR2MediaUpload) {
    const rawContentType = (request.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    if (rawContentType !== 'application/json') {
      return NextResponse.json(
        {
          code: 'INVALID_CONTENT_TYPE',
          message: '图片直传控制接口仅接受 application/json / JSON content-type is required.',
        },
        { status: 415, headers: privateNoStoreHeaders() }
      )
    }

    const declaredLengthRaw = request.headers.get('content-length')
    if (declaredLengthRaw !== null) {
      const declaredLength = Number.parseInt(declaredLengthRaw, 10)
      if (Number.isFinite(declaredLength) && declaredLength > MAX_R2_IMAGE_CONTROL_BYTES) {
        return NextResponse.json(
          {
            code: 'PAYLOAD_TOO_LARGE',
            message: '请求体超过 4 KiB 上限 / Request payload exceeds 4 KiB limit.',
          },
          { status: 413, headers: privateNoStoreHeaders() }
        )
      }
    }

    const streamed = await readRequestStreamWithLimit(
      request.body,
      MAX_R2_IMAGE_CONTROL_BYTES
    )
    if (!streamed.ok) {
      const isTooLarge = streamed.status === 413
      return NextResponse.json(
        {
          code: isTooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_INPUT',
          message: isTooLarge
            ? '请求体超过 4 KiB 上限 / Request payload exceeds 4 KiB limit.'
            : '请求体不能为空 / Request body is required.',
        },
        { status: streamed.status, headers: privateNoStoreHeaders() }
      )
    }

    try {
      const parsed = JSON.parse(new TextDecoder().decode(streamed.bytes))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json(
          { code: 'INVALID_INPUT', message: '请求体必须是 JSON 对象 / JSON object required.' },
          { status: 400, headers: privateNoStoreHeaders() }
        )
      }
    } catch {
      return NextResponse.json(
        { code: 'INVALID_JSON', message: '请求体不是合法 JSON / Invalid JSON payload.' },
        { status: 400, headers: privateNoStoreHeaders() }
      )
    }

    bodyToForward = streamed.bytes.buffer.slice(
      streamed.bytes.byteOffset,
      streamed.bytes.byteOffset + streamed.bytes.byteLength
    ) as ArrayBuffer
  } else if (isStateChanging) {
    bodyToForward = await request.arrayBuffer()
  }

  const forwardHeaders = buildUpstreamStaffHeaders(auth, {
    Accept: request.headers.get('accept'),
    'Content-Type': isR2MediaUpload ? 'application/json' : request.headers.get('content-type'),
    'Idempotency-Key': request.headers.get('idempotency-key'),
  })

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      body: isStateChanging && bodyToForward && bodyToForward.byteLength > 0 ? bodyToForward : undefined,
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      { code: 'UPSTREAM_UNAVAILABLE', message: '后端服务不可达 / Backend unreachable.' },
      { status: 503, headers: privateNoStoreHeaders() }
    )
  }

  const responseHeaders = new Headers()
  responseHeaders.set('Cache-Control', 'private, no-store')
  responseHeaders.set('Referrer-Policy', 'no-referrer')
  const upstreamContentType = upstreamRes.headers.get('content-type')
  if (upstreamContentType) responseHeaders.set('Content-Type', upstreamContentType)
  const contentDisposition = upstreamRes.headers.get('content-disposition')
  if (contentDisposition) responseHeaders.set('Content-Disposition', contentDisposition)
  const retryAfter = upstreamRes.headers.get('retry-after')
  if (retryAfter) responseHeaders.set('Retry-After', retryAfter)

  const secure = shouldSetSecureCookie(request.headers, request.url)
  appendCookiesToHeaders(
    responseHeaders,
    buildUpstreamAuthSideEffectCookies(auth, upstreamRes.status, upstreamRes.headers, { secure })
  )

  const responseBody = await upstreamRes.arrayBuffer()

  // Defense-in-depth: verify presigned R2 URLs & single Content-Type header on successful prepare responses
  if (
    upstreamRes.ok &&
    (validation.adminPath === '/admin/r2-media-upload/prepare' || isR2VideoUpload)
  ) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(responseBody)) as Record<string, unknown>
      if (validation.adminPath === '/admin/r2-media-upload/prepare') {
        const verifiedUrl = validateAdminR2UploadUrl(parsed.upload_url, {
          kind: 'image',
          origin: process.env.R2_UPLOAD_ORIGIN,
          prefix: process.env.R2_UPLOAD_PATH_PREFIX,
          bucket: process.env.R2_BUCKET,
        })
        const contentTypeHeader = extractSingleR2ContentType(parsed.headers)
        if (!verifiedUrl || !contentTypeHeader || typeof parsed.upload_ticket !== 'string' || !parsed.upload_ticket.trim()) {
          return NextResponse.json(
            {
              code: 'INVALID_UPSTREAM_RESPONSE',
              message: '图片直传准备响应校验失败 / Invalid R2 upload preparation response.',
            },
            { status: 502, headers: responseHeaders }
          )
        }
        responseHeaders.set('Content-Type', 'application/json')
        return NextResponse.json(
          {
            upload_url: verifiedUrl,
            method: 'PUT',
            headers: { 'Content-Type': contentTypeHeader },
            upload_ticket: parsed.upload_ticket,
            expires_in_seconds: parsed.expires_in_seconds,
          },
          { status: upstreamRes.status, headers: responseHeaders }
        )
      }

      if (isR2VideoUpload && typeof parsed.url === 'string' && typeof parsed.receipt === 'string') {
        const verifiedUrl = validateAdminR2UploadUrl(parsed.url, {
          kind: 'video',
          origin: process.env.R2_UPLOAD_ORIGIN,
          prefix: process.env.R2_UPLOAD_PATH_PREFIX,
          bucket: process.env.R2_BUCKET,
        })
        const contentTypeHeader = extractSingleR2ContentType(parsed.headers, 'video/mp4')
        if (!verifiedUrl || !contentTypeHeader) {
          return NextResponse.json(
            {
              code: 'INVALID_UPSTREAM_RESPONSE',
              message: '视频直传准备响应校验失败 / Invalid R2 video upload preparation response.',
            },
            { status: 502, headers: responseHeaders }
          )
        }
        responseHeaders.set('Content-Type', 'application/json')
        return NextResponse.json(
          {
            url: verifiedUrl,
            headers: { 'content-type': 'video/mp4' },
            receipt: parsed.receipt,
          },
          { status: upstreamRes.status, headers: responseHeaders }
        )
      }
    } catch {
      return NextResponse.json(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: '直传准备响应解析失败 / Invalid JSON from R2 upload preparation.',
        },
        { status: 502, headers: responseHeaders }
      )
    }
  }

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
