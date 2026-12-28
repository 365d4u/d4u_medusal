import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export const REVALIDATE_INTERNAL_HEADERS = {
  secret: 'X-D4U-Revalidate-Internal-Secret',
  timestamp: 'X-D4U-Revalidate-Timestamp',
  signature: 'X-D4U-Revalidate-Signature',
} as const

const MAX_REVALIDATE_BODY_BYTES = 16 * 1024
const MAX_REVALIDATE_ITEMS = 50
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const ALLOWED_EXACT_TAGS = new Set<string>([
  'catalog-feeds',
  'high-custom-pins',
  'stories:high-custom',
  'stories:homepage',
  'tracking-config',
])
const ALLOWED_TAG_PATTERN = /^(?:category-index|category-page:[A-Za-z0-9_-]{1,128})$/
const ALLOWED_EXACT_PATHS = new Set<string>(['/'])
const ALLOWED_PATH_PATTERN = /^\/product-category\/[a-z0-9][a-z0-9_-]{0,120}(?:\/[a-z0-9][a-z0-9_-]{0,120}){0,5}$/i
const HEX_SHA256_PATTERN = /^[a-f0-9]{64}$/i

const NO_STORE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_STORE_HEADERS,
  })
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256Buffer(a), sha256Buffer(b))
}

export function isAllowedRevalidateTag(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (ALLOWED_EXACT_TAGS.has(value) || ALLOWED_TAG_PATTERN.test(value))
  )
}

export function isAllowedRevalidatePath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (
    value.length > 260 ||
    value.includes('..') ||
    value.includes('//') ||
    value.includes('\\') ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('%') ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    return false
  }
  return ALLOWED_EXACT_PATHS.has(value) || ALLOWED_PATH_PATTERN.test(value)
}

export interface InternalRevalidateOptions {
  env?: Record<string, string | undefined>
  nowMs?: () => number
  revalidateTagFn: (tag: string) => void
  revalidatePathFn: (path: string) => void
}

export async function handleInternalRevalidatePost(
  request: Request,
  options: InternalRevalidateOptions
): Promise<Response> {
  const env = options.env ?? process.env
  const secret = env.STOREFRONT_REVALIDATE_INTERNAL_SECRET?.trim()
  if (!secret) {
    return jsonResponse(
      { code: 'REVALIDATE_UNAVAILABLE', message: 'Revalidation secret is not configured.' },
      503
    )
  }

  const suppliedSecret = request.headers.get(REVALIDATE_INTERNAL_HEADERS.secret)?.trim() ?? ''
  if (!suppliedSecret || !constantTimeStringEqual(suppliedSecret, secret)) {
    return jsonResponse(
      { code: 'REVALIDATE_FORBIDDEN', message: 'Invalid revalidation secret.' },
      403
    )
  }

  const contentType = (request.headers.get('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (contentType !== 'application/json') {
    return jsonResponse(
      { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' },
      415
    )
  }

  let rawBody: string
  try {
    rawBody = await request.text()
  } catch {
    return jsonResponse({ code: 'INVALID_BODY', message: 'Unable to read request body.' }, 400)
  }

  if (!rawBody || new TextEncoder().encode(rawBody).byteLength > MAX_REVALIDATE_BODY_BYTES) {
    return jsonResponse({ code: 'INVALID_BODY', message: 'Invalid request body size.' }, 400)
  }

  const rawTimestamp = request.headers.get(REVALIDATE_INTERNAL_HEADERS.timestamp)?.trim() ?? ''
  const rawSignature = request.headers.get(REVALIDATE_INTERNAL_HEADERS.signature)?.trim() ?? ''
  if (rawTimestamp || rawSignature) {
    if (!/^\d{10,16}$/.test(rawTimestamp) || !HEX_SHA256_PATTERN.test(rawSignature)) {
      return jsonResponse(
        { code: 'REVALIDATE_FORBIDDEN', message: 'Invalid revalidation signature headers.' },
        403
      )
    }
    const ts = Number(rawTimestamp)
    const now = options.nowMs ? options.nowMs() : Date.now()
    if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > MAX_CLOCK_SKEW_MS) {
      return jsonResponse(
        { code: 'REVALIDATE_EXPIRED', message: 'Revalidation timestamp outside allowed window.' },
        403
      )
    }
    const expectedSig = createHmac('sha256', secret)
      .update(`${rawTimestamp}.${rawBody}`)
      .digest('hex')
    if (
      !timingSafeEqual(
        Buffer.from(rawSignature.toLowerCase(), 'hex'),
        Buffer.from(expectedSig, 'hex')
      )
    ) {
      return jsonResponse(
        { code: 'REVALIDATE_FORBIDDEN', message: 'Invalid revalidation signature.' },
        403
      )
    }
  } else {
    return jsonResponse(
      { code: 'REVALIDATE_FORBIDDEN', message: 'Missing revalidation signature.' },
      403
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return jsonResponse({ code: 'INVALID_JSON', message: 'Invalid JSON payload.' }, 400)
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return jsonResponse({ code: 'INVALID_PAYLOAD', message: 'Expected JSON object.' }, 400)
  }

  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'tags' && key !== 'paths') {
      return jsonResponse(
        { code: 'INVALID_PAYLOAD', message: `Unexpected field: ${key}` },
        400
      )
    }
  }

  const rawTags = record.tags === undefined ? [] : record.tags
  const rawPaths = record.paths === undefined ? [] : record.paths

  if (
    !Array.isArray(rawTags) ||
    !Array.isArray(rawPaths) ||
    rawTags.length > MAX_REVALIDATE_ITEMS ||
    rawPaths.length > MAX_REVALIDATE_ITEMS
  ) {
    return jsonResponse(
      { code: 'INVALID_PAYLOAD', message: 'tags and paths must be bounded string arrays.' },
      400
    )
  }

  const tags: string[] = []
  const seenTags = new Set<string>()
  for (const tag of rawTags) {
    if (!isAllowedRevalidateTag(tag)) {
      return jsonResponse(
        { code: 'DISALLOWED_TAG', message: `Unsupported tag: ${String(tag)}` },
        400
      )
    }
    if (!seenTags.has(tag)) {
      seenTags.add(tag)
      tags.push(tag)
    }
  }

  const paths: string[] = []
  const seenPaths = new Set<string>()
  for (const p of rawPaths) {
    if (!isAllowedRevalidatePath(p)) {
      return jsonResponse(
        { code: 'DISALLOWED_PATH', message: `Unsupported path: ${String(p)}` },
        400
      )
    }
    if (!seenPaths.has(p)) {
      seenPaths.add(p)
      paths.push(p)
    }
  }

  if (tags.length === 0 && paths.length === 0) {
    return jsonResponse(
      { code: 'EMPTY_REVALIDATE_TARGET', message: 'Provide at least one allowed tag or path.' },
      400
    )
  }

  for (const tag of tags) {
    options.revalidateTagFn(tag)
  }
  for (const p of paths) {
    options.revalidatePathFn(p)
  }

  return jsonResponse({ ok: true, revalidated: { tags, paths } }, 200)
}
