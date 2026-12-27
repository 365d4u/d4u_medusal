import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import { shouldSetSecureCookie } from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'
import {
  buildUpstreamAdminUrl,
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '@/lib/bff/proxy-guard'
import {
  appendCookiesToHeaders,
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'
import {
  derivePublishedKeyPrefix,
  extractSingleR2ContentType,
  validateAdminR2UploadUrl,
  validatePublishedAdminCdnUrl,
} from '@/lib/r2-upload-url'
import { readRequestStreamWithLimit, validateMultipartImageUpload, rebuildMultipartImageResponse } from '@/lib/upload-validation'
import {
  displayDimensions,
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
    if (!keys.includes('upload_ticket') || keys.some(k => !['upload_ticket', 'width', 'height'].includes(k))) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_INPUT',
        message: '缺少有效的上传票据字段 / Valid upload_ticket field is required.',
      }
    }
    const validated = validateDirectImageUploadComplete({ upload_ticket: parsed.upload_ticket })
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
      rebuiltJson: JSON.stringify({ upload_ticket: validated.upload_ticket, ...displayDimensions(parsed.width, parsed.height) }),
    }
  }

  if (adminPath === '/admin/r2-video-upload') {
    const allowedKeys = new Set(['action', 'bytes', 'receipt'])
    if (parsed.action === 'complete') {
      allowedKeys.add('width')
      allowedKeys.add('height')
    }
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
        rebuiltJson: JSON.stringify({ action: 'complete', receipt, ...displayDimensions(parsed.width, parsed.height) }),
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
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'too_large' | 'stream_error' }
> {
  const declaredLen = response.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: 'too_large' }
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
        return { ok: false, reason: 'too_large' }
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return { ok: false, reason: 'stream_error' }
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

function sanitizeControlPlaneUpstreamError(
  kind: Extract<R2ControlValidationResult, { ok: true }>['kind'],
  status: number,
  rawBodyBytes: Uint8Array,
  retryAfter: string | null
): { code: string; message: string } {
  let upstreamCode: string | undefined
  try {
    const parsed = JSON.parse(new TextDecoder().decode(rawBodyBytes)) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && typeof parsed.code === 'string' && parsed.code.trim()) {
      upstreamCode = parsed.code.trim()
    }
  } catch {
    // ignore non-JSON upstream error body
  }

  const isVideo = kind === 'video_prepare' || kind === 'video_complete'
  const isComplete = kind === 'image_complete' || kind === 'video_complete'
  const mediaZh = isVideo ? '视频' : '图片'
  const mediaEn = isVideo ? 'Video' : 'Image'

  if (status === 401) {
    return {
      code: upstreamCode || 'UNAUTHORIZED',
      message: '登录会话已过期，请重新登录 / Session expired, please sign in again.',
    }
  }
  if (status === 403) {
    if (upstreamCode === 'INVALID_UPLOAD_TICKET') {
      return {
        code: 'INVALID_UPLOAD_TICKET',
        message: '上传已过期，请重新上传 / Upload expired, please try again.',
      }
    }
    return {
      code: upstreamCode || 'FORBIDDEN',
      message: `当前账号无权上传${mediaZh} / You do not have permission to upload ${mediaEn.toLowerCase()}s.`,
    }
  }
  if (status === 400 || status === 422) {
    return {
      code: upstreamCode || (isVideo ? 'INVALID_INPUT' : 'INVALID_MEDIA_FILE'),
      message: isVideo
        ? '视频格式或大小不符合要求（仅支持 MP4，最大 50MB）/ Invalid MP4 video file.'
        : '图片格式或文件大小不符合要求（仅支持 WebP/JPG/PNG/GIF，最大 10MB）/ Invalid image file.',
    }
  }
  if (status === 409) {
    return {
      code: upstreamCode || 'UPLOAD_CONFLICT',
      message: `${mediaZh}上传未完成或已变更，请重新上传 / ${mediaEn} upload incomplete or changed, please try again.`,
    }
  }
  if (status === 410) {
    return {
      code: upstreamCode || 'DIRECT_UPLOAD_REQUIRED',
      message: '上传服务已更新，请刷新页面后重试 / Upload service updated, please refresh and try again.',
    }
  }
  if (status === 429) {
    const secs = retryAfter ? Number.parseInt(retryAfter, 10) : NaN
    const suffixZh = Number.isFinite(secs) && secs > 0 ? `（请 ${secs} 秒后重试）` : ''
    const suffixEn = Number.isFinite(secs) && secs > 0 ? ` Please wait ${secs}s and try again.` : ' Please try again shortly.'
    return {
      code: upstreamCode || 'RATE_LIMITED',
      message: `上传过于频繁${suffixZh} / Too many upload requests.${suffixEn}`,
    }
  }
  if (status === 503) {
    return {
      code: upstreamCode || 'UPSTREAM_UNAVAILABLE',
      message: `${mediaZh}上传服务暂时不可用，请稍后重试 / ${mediaEn} upload service is temporarily unavailable, please try again shortly.`,
    }
  }
  return {
    code: upstreamCode || 'UPLOAD_FAILED',
    message: isComplete
      ? `${mediaZh}上传确认失败，请重试 / Could not confirm ${mediaEn.toLowerCase()} upload, please try again.`
      : `${mediaZh}上传失败，请重试 / ${mediaEn} upload failed, please try again.`,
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
  const validation = validateAdminProxySegments(path, method)
  if (!validation.ok) {
    return NextResponse.json(
      { code: validation.code, message: validation.message },
      {
        status: validation.status,
        headers: privateNoStoreHeaders(validation.allow ? { Allow: validation.allow } : undefined),
      }
    )
  }

  // Native uploads remain subject to the prefix/method guard above. Never use
  // the multipart codec as a fallback for a failed direct upload.
  const nativeUpload = validation.adminPath === '/admin/uploads' && method === 'POST'
  let fileCount = 0
  let contentType = request.headers.get('content-type')
  const isR2MediaUpload = validation.prefix === 'r2-media-upload'
  const isR2VideoUpload = validation.prefix === 'r2-video-upload'
  const isR2ControlPlane = isR2MediaUpload || isR2VideoUpload

  const methodCheck = validateAdminProxyMethod(validation.prefix, validation.adminPath, method)
  if (!methodCheck.ok) {
    return NextResponse.json(
      {
        code: methodCheck.code,
        message: methodCheck.message,
      },
      { status: methodCheck.status, headers: privateNoStoreHeaders({ Allow: methodCheck.allow }) }
    )
  }

  const reqUrl = new URL(request.url)
  const upstreamUrl = buildUpstreamAdminUrl(
    getMedusaBackendUrl(),
    validation.adminPath,
    isR2ControlPlane || nativeUpload ? '' : reqUrl.search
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
  } else if (nativeUpload) {
    const read = await readRequestStreamWithLimit(request.body)
    const validated = read.ok ? await validateMultipartImageUpload(read.bytes, contentType ?? '') : read
    if (!validated.ok) {
      return NextResponse.json({ code: validated.code, message: validated.message },
        { status: validated.status, headers: privateNoStoreHeaders() })
    }
    fileCount = validated.fileCount
    const rebuilt = new Response(validated.form)
    contentType = rebuilt.headers.get('content-type')
    bodyToForward = await rebuilt.arrayBuffer()
  } else if (isStateChanging) {
    bodyToForward = await request.arrayBuffer()
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const forwardHeaders = buildUpstreamStaffHeaders(auth, {
    Accept: isR2ControlPlane ? 'application/json' : request.headers.get('accept'),
    'Content-Type': isR2ControlPlane ? 'application/json' : contentType,
    'Idempotency-Key': isR2ControlPlane ? null : request.headers.get('idempotency-key'),
    'X-Forwarded-Proto': secure ? 'https' : null,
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

  appendCookiesToHeaders(
    responseHeaders,
    buildUpstreamAuthSideEffectCookies(auth, upstreamRes.status, upstreamRes.headers, { secure })
  )

  if (nativeUpload) {
    const bounded = await readBoundedResponseBytes(upstreamRes, MAX_R2_CONTROL_RESPONSE_BYTES)
    responseHeaders.set('Content-Type', 'application/json')
    if (bounded.ok && upstreamRes.ok) {
      try {
        const body = JSON.parse(new TextDecoder().decode(bounded.bytes))
        const result = rebuildMultipartImageResponse(body?.files, fileCount)
        if (result) return NextResponse.json(result, { status: upstreamRes.status, headers: responseHeaders })
      } catch {
        // Reject malformed upstream responses.
      }
    }
    return NextResponse.json({ code: 'UPLOAD_FAILED', message: '图片上传失败 / Image upload failed.' },
      { status: upstreamRes.ok ? 502 : upstreamRes.status, headers: responseHeaders })
  }

  if (isR2ControlPlane && controlPlan) {
    const bounded = await readBoundedResponseBytes(upstreamRes, MAX_R2_CONTROL_RESPONSE_BYTES)
    if (!bounded.ok) {
      responseHeaders.set('Content-Type', 'application/json')
      return NextResponse.json(
        {
          code:
            bounded.reason === 'stream_error'
              ? 'UPSTREAM_STREAM_INTERRUPTED'
              : 'INVALID_UPSTREAM_RESPONSE',
          message:
            bounded.reason === 'stream_error'
              ? '上传服务连接中断，请重试 / Upload service connection was interrupted, please try again.'
              : '上传服务响应异常，请重试 / Upload service response exceeded size limit.',
        },
        { status: 502, headers: responseHeaders }
      )
    }

    if (!upstreamRes.ok) {
      const sanitized = sanitizeControlPlaneUpstreamError(
        controlPlan.kind,
        upstreamRes.status,
        bounded.bytes,
        retryAfter
      )
      responseHeaders.set('Content-Type', 'application/json')
      return NextResponse.json(sanitized, {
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
      const key = typeof parsed.key === 'string' ? parsed.key.trim() : ''
      const contentType = parsed.content_type
      const sizeBytes = parsed.size_bytes
      const envKeyPrefix = pinPrefix ? derivePublishedKeyPrefix(pinPrefix) : null
      if (isProd && !envKeyPrefix) {
        return NextResponse.json(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: '图片上传结果校验失败，请重试 / Could not verify uploaded image, please try again.',
          },
          { status: 502, headers: responseHeaders }
        )
      }
      const keyMatchesEnv = envKeyPrefix
        ? key.startsWith(envKeyPrefix) && !key.slice(envKeyPrefix.length).includes('/')
        : PUBLISHED_KEY_RE.test(key)
      const verifiedCdnUrl =
        keyMatchesEnv && isImageUploadMimeType(contentType) && isImageUploadSize(sizeBytes)
          ? validatePublishedAdminCdnUrl(parsed.url, 'image', {
              publicOrigin,
              stagingPrefix: pinPrefix,
              expectedKey: key,
              expectedContentType: contentType,
            })
          : null
      if (!verifiedCdnUrl || !isImageUploadMimeType(contentType) || !isImageUploadSize(sizeBytes)) {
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
          ...displayDimensions(parsed.width, parsed.height),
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
    if (isProd && (!pinPrefix || !derivePublishedKeyPrefix(pinPrefix))) {
      return NextResponse.json(
        {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: '视频上传结果校验失败，请重试 / Could not verify uploaded video, please try again.',
        },
        { status: 502, headers: responseHeaders }
      )
    }
    const verifiedVideoUrl = validatePublishedAdminCdnUrl(parsed.url, 'video', {
      publicOrigin,
      stagingPrefix: pinPrefix,
      expectedContentType: 'video/mp4',
    })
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
        ...displayDimensions(parsed.width, parsed.height),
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
