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
import {
  extractSingleR2ContentType,
  validateAdminR2UploadUrl,
  validatePublishedAdminCdnUrl,
} from '@/lib/r2-upload-url'
import { readRequestStreamWithLimit } from '@/lib/upload-validation'
import {
  isImageUploadMimeType,
  isImageUploadSize,
  validateDirectImageUploadComplete,
  validateDirectImageUploadPrepare,
  type ImageUploadMimeType,
} from '../../../../../../../packages/contracts/src/media-upload.ts'

export const dynamic = 'force-dynamic'

const MAX_R2_CONTROL_REQUEST_BYTES = 4 * 1024 // 4 KiB
const MAX_R2_CONTROL_RESPONSE_BYTES = 64 * 1024 // 64 KiB
const MIN_ADMIN_VIDEO_BYTES = 12
const MAX_ADMIN_VIDEO_BYTES = 50 * 1024 * 1024 // 50 MiB
const VIDEO_RECEIPT_RE = /^[\w-]{1,512}\.[\w-]{43}$/
const IMAGE_TICKET_RE = /^[\w-]{1,2048}\.[\w-]{43}$/
const PUBLISHED_KEY_RE = /^(?:c365|test_c365)\/medusa\/(?!pending-(?:media|video)\/)[A-Za-z0-9._-]+\.(?:webp|jpg|png|gif)$/

function privateNoStoreHeaders(extra?: Record<string, string>): HeadersInit {
  return {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  }
}

type R2ControlValidationResult =
  | {
      ok: true
      kind: 'image_prepare'
      rebuiltJson: string
      expectedMime: ImageUploadMimeType
    }
  | {
      ok: true
      kind: 'image_complete'
      rebuiltJson: string
    }
  | {
      ok: true
      kind: 'video_prepare'
      rebuiltJson: string
    }
  | {
      ok: true
      kind: 'video_complete'
      rebuiltJson: string
    }
  | {
      ok: false
      status: number
      code: string
      message: string
    }

function validateAndRebuildR2ControlPayload(
  adminPath: string,
  parsed: Record<string, unknown>
): R2ControlValidationResult {
  if (adminPath === '/admin/r2-media-upload/prepare') {
    const validated = validateDirectImageUploadPrepare(parsed)
    if (!validated) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_MEDIA_FILE',
        message: '请提供合法图片参数（WebP/JPG/PNG/GIF，最大 10 MiB）/ Invalid image upload prepare payload.',
      }
    }
    return {
      ok: true,
      kind: 'image_prepare',
      expectedMime: validated.content_type,
      rebuiltJson: JSON.stringify({
        filename: validated.filename,
        content_type: validated.content_type,
        content_length: validated.content_length,
      }),
    }
  }

  if (adminPath === '/admin/r2-media-upload/complete') {
    const keys = Object.keys(parsed)
    if (keys.length !== 1 || keys[0] !== 'upload_ticket') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_INPUT',
        message: '缺少有效的上传票据字段 / Valid upload_ticket field is required.',
      }
    }
    const validated = validateDirectImageUploadComplete(parsed)
    if (!validated) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_UPLOAD_TICKET',
        message: '上传凭证格式无效 / Upload ticket is invalid.',
      }
    }
    return {
      ok: true,
      kind: 'image_complete',
      rebuiltJson: JSON.stringify({ upload_ticket: validated.upload_ticket }),
    }
  }

  if (adminPath === '/admin/r2-video-upload') {
    const allowedKeys = new Set(['action', 'bytes', 'receipt'])
    if (Object.keys(parsed).some(k => !allowedKeys.has(k))) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_INPUT',
        message: '请求包含未允许字段 / Request contains unexpected fields.',
      }
    }
    if (parsed.action === 'prepare') {
      if (parsed.receipt !== undefined) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_INPUT',
          message: 'prepare 请求不允许携带 receipt / Unexpected receipt field for prepare.',
        }
      }
      const bytes = parsed.bytes
      if (
        typeof bytes !== 'number' ||
        !Number.isSafeInteger(bytes) ||
        bytes < MIN_ADMIN_VIDEO_BYTES ||
        bytes > MAX_ADMIN_VIDEO_BYTES
      ) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_INPUT',
          message: '视频大小必须在 12 B 至 50 MiB 之间 / Video size must be 12 B..50 MiB.',
        }
      }
      return {
        ok: true,
        kind: 'video_prepare',
        rebuiltJson: JSON.stringify({ action: 'prepare', bytes }),
      }
    }
    if (parsed.action === 'complete') {
      if (parsed.bytes !== undefined) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_INPUT',
          message: 'complete 请求不允许携带 bytes / Unexpected bytes field for complete.',
        }
      }
      const receipt = typeof parsed.receipt === 'string' ? parsed.receipt.trim() : ''
      if (!VIDEO_RECEIPT_RE.test(receipt)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_INPUT',
          message: '缺少合法视频上传回执 / Valid video upload receipt is required.',
        }
      }
      return {
        ok: true,
        kind: 'video_complete',
        rebuiltJson: JSON.stringify({ action: 'complete', receipt }),
      }
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_INPUT',
      message: 'action 必须为 prepare 或 complete / Action must be prepare or complete.',
    }
  }

    return {
      ok: false,
      status: 403,
      code: 'PROXY_PREFIX_FORBIDDEN',
      message: 'Unsupported upload route.',
    }
}

async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const declaredLen = response.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false }
    }
  }
  if (!response.body) {
    return { ok: true, bytes: new Uint8Array(0) }
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return { ok: false }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: out }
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
  const isR2ControlPlane = isR2MediaUpload || isR2VideoUpload

  if (isR2ControlPlane && method !== 'POST') {
    return NextResponse.json(
      {
        code: 'METHOD_NOT_ALLOWED',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      },
      { status: 405, headers: privateNoStoreHeaders({ Allow: 'POST' }) }
    )
  }

  const reqUrl = new URL(request.url)
  const upstreamUrl = buildUpstreamAdminUrl(
    getMedusaBackendUrl(),
    validation.adminPath,
    isR2ControlPlane ? '' : reqUrl.search
  )

  if (!upstreamUrl) {
    return NextResponse.json(
      { code: 'INVALID_UPSTREAM_URL', message: 'Invalid upstream URL.' },
      { status: 400, headers: privateNoStoreHeaders() }
    )
  }

  let bodyToForward: ArrayBuffer | string | undefined
  let controlPlan: Extract<R2ControlValidationResult, { ok: true }> | null = null

  if (isR2ControlPlane) {
    const rawContentType = (request.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    if (rawContentType !== 'application/json') {
      return NextResponse.json(
        {
          code: 'INVALID_CONTENT_TYPE',
          message: '上传请求仅接受 application/json / JSON content-type is required.',
        },
        { status: 415, headers: privateNoStoreHeaders() }
      )
    }

    const declaredLengthRaw = request.headers.get('content-length')
    if (declaredLengthRaw !== null) {
      const declaredLength = Number.parseInt(declaredLengthRaw, 10)
      if (Number.isFinite(declaredLength) && declaredLength > MAX_R2_CONTROL_REQUEST_BYTES) {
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
      MAX_R2_CONTROL_REQUEST_BYTES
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

    let parsedObj: Record<string, unknown>
    try {
      const parsed = JSON.parse(new TextDecoder().decode(streamed.bytes))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json(
          { code: 'INVALID_INPUT', message: '请求体必须是 JSON 对象 / JSON object required.' },
          { status: 400, headers: privateNoStoreHeaders() }
        )
      }
      parsedObj = parsed as Record<string, unknown>
    } catch {
      return NextResponse.json(
        { code: 'INVALID_JSON', message: '请求体不是合法 JSON / Invalid JSON payload.' },
        { status: 400, headers: privateNoStoreHeaders() }
      )
    }

    const validated = validateAndRebuildR2ControlPayload(validation.adminPath, parsedObj)
    if (!validated.ok) {
      return NextResponse.json(
        { code: validated.code, message: validated.message },
        { status: validated.status, headers: privateNoStoreHeaders() }
      )
    }
    controlPlan = validated
    bodyToForward = validated.rebuiltJson
  } else if (isStateChanging) {
    bodyToForward = await request.arrayBuffer()
  }

  const forwardHeaders = buildUpstreamStaffHeaders(auth, {
    Accept: isR2ControlPlane ? 'application/json' : request.headers.get('accept'),
    'Content-Type': isR2ControlPlane ? 'application/json' : request.headers.get('content-type'),
    'Idempotency-Key': isR2ControlPlane ? null : request.headers.get('idempotency-key'),
  })

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      body:
        isStateChanging &&
        bodyToForward !== undefined &&
        (typeof bodyToForward === 'string'
          ? bodyToForward.length > 0
          : bodyToForward.byteLength > 0)
          ? bodyToForward
          : undefined,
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
  if (contentDisposition && !isR2ControlPlane) {
    responseHeaders.set('Content-Disposition', contentDisposition)
  }
  const retryAfter = upstreamRes.headers.get('retry-after')
  if (retryAfter) responseHeaders.set('Retry-After', retryAfter)

  const secure = shouldSetSecureCookie(request.headers, request.url)
  appendCookiesToHeaders(
    responseHeaders,
    buildUpstreamAuthSideEffectCookies(auth, upstreamRes.status, upstreamRes.headers, { secure })
  )

  if (isR2ControlPlane && controlPlan) {
    const bounded = await readBoundedResponseBytes(upstreamRes, MAX_R2_CONTROL_RESPONSE_BYTES)
    if (!bounded.ok) {
      responseHeaders.set('Content-Type', 'application/json')
      return NextResponse.json(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: '上传服务响应异常，请重试 / Upload service response exceeded size limit.',
        },
        { status: 502, headers: responseHeaders }
      )
    }

    if (!upstreamRes.ok) {
      const bodyBuffer = bounded.bytes.buffer.slice(
        bounded.bytes.byteOffset,
        bounded.bytes.byteOffset + bounded.bytes.byteLength
      ) as ArrayBuffer
      return new NextResponse(bodyBuffer, {
        status: upstreamRes.status,
        headers: responseHeaders,
      })
    }

    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(new TextDecoder().decode(bounded.bytes))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Not a JSON object')
      }
      parsed = raw as Record<string, unknown>
    } catch {
      responseHeaders.set('Content-Type', 'application/json')
      return NextResponse.json(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: '上传服务响应异常，请重试 / Invalid response from upload service.',
        },
        { status: 502, headers: responseHeaders }
      )
    }

    const isProd = process.env.NODE_ENV === 'production'
    const pinOrigin = process.env.R2_UPLOAD_ORIGIN
    const pinPrefix = process.env.R2_UPLOAD_PATH_PREFIX
    const pinBucket = process.env.R2_BUCKET
    const publicOrigin = process.env.R2_PUBLIC_URL || process.env.NEXT_PUBLIC_R2_PUBLIC_URL

    responseHeaders.set('Content-Type', 'application/json')

    if (controlPlan.kind === 'image_prepare') {
      const verifiedUrl = validateAdminR2UploadUrl(parsed.upload_url, {
        kind: 'image',
        production: isProd,
        origin: pinOrigin,
        prefix: pinPrefix,
        bucket: pinBucket,
      })
      const contentTypeHeader = extractSingleR2ContentType(
        parsed.headers,
        controlPlan.expectedMime
      )
      const ticket = typeof parsed.upload_ticket === 'string' ? parsed.upload_ticket.trim() : ''
      const expiresIn =
        typeof parsed.expires_in_seconds === 'number' &&
        Number.isSafeInteger(parsed.expires_in_seconds) &&
        parsed.expires_in_seconds > 0
          ? parsed.expires_in_seconds
          : null
      if (
        parsed.method !== 'PUT' ||
        !verifiedUrl ||
        !contentTypeHeader ||
        !IMAGE_TICKET_RE.test(ticket) ||
        expiresIn === null
      ) {
        return NextResponse.json(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: '图片上传初始化失败，请重试 / Unable to start image upload, please try again.',
          },
          { status: 502, headers: responseHeaders }
        )
      }
      return NextResponse.json(
        {
          upload_url: verifiedUrl,
          method: 'PUT',
          headers: { 'Content-Type': contentTypeHeader },
          upload_ticket: ticket,
          expires_in_seconds: expiresIn,
        },
        { status: upstreamRes.status, headers: responseHeaders }
      )
    }

    if (controlPlan.kind === 'image_complete') {
      const verifiedCdnUrl = validatePublishedAdminCdnUrl(parsed.url, 'image', { publicOrigin })
      const key = typeof parsed.key === 'string' ? parsed.key.trim() : ''
      const contentType = parsed.content_type
      const sizeBytes = parsed.size_bytes
      if (
        !verifiedCdnUrl ||
        !PUBLISHED_KEY_RE.test(key) ||
        !isImageUploadMimeType(contentType) ||
        !isImageUploadSize(sizeBytes)
      ) {
        return NextResponse.json(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: '图片上传结果校验失败，请重试 / Could not verify uploaded image, please try again.',
          },
          { status: 502, headers: responseHeaders }
        )
      }
      return NextResponse.json(
        {
          url: verifiedCdnUrl,
          key,
          content_type: contentType,
          size_bytes: sizeBytes,
        },
        { status: upstreamRes.status, headers: responseHeaders }
      )
    }

    if (controlPlan.kind === 'video_prepare') {
      const verifiedUrl = validateAdminR2UploadUrl(parsed.url, {
        kind: 'video',
        production: isProd,
        origin: pinOrigin,
        prefix: pinPrefix,
        bucket: pinBucket,
      })
      const contentTypeHeader = extractSingleR2ContentType(parsed.headers, 'video/mp4')
      const receipt = typeof parsed.receipt === 'string' ? parsed.receipt.trim() : ''
      if (!verifiedUrl || !contentTypeHeader || !VIDEO_RECEIPT_RE.test(receipt)) {
        return NextResponse.json(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: '视频上传初始化失败，请重试 / Unable to start video upload, please try again.',
          },
          { status: 502, headers: responseHeaders }
        )
      }
      return NextResponse.json(
        {
          url: verifiedUrl,
          headers: { 'content-type': 'video/mp4' },
          receipt,
        },
        { status: upstreamRes.status, headers: responseHeaders }
      )
    }

    // video_complete
    const verifiedVideoUrl = validatePublishedAdminCdnUrl(parsed.url, 'video', { publicOrigin })
    if (!verifiedVideoUrl || parsed.type !== 'video') {
      return NextResponse.json(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: '视频上传结果校验失败，请重试 / Could not verify uploaded video, please try again.',
        },
        { status: 502, headers: responseHeaders }
      )
    }
    return NextResponse.json(
      {
        url: verifiedVideoUrl,
        type: 'video',
      },
      { status: upstreamRes.status, headers: responseHeaders }
    )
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
