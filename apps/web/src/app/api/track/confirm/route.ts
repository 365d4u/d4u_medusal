import { NextResponse } from 'next/server'
import {
  ORDER_TRACK_CONFIRM_MAX_REQUEST_BYTES,
  confirmOrderProgressTrack,
  sanitizeConfirmRequest,
} from '@/lib/order-progress-track'

export const dynamic = 'force-dynamic'

function buildTrackConfirmHeaders(retryAfter?: string): HeadersInit {
  const headers: Record<string, string> = {
    'Cache-Control': 'private, no-store, max-age=0',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  }
  if (retryAfter) {
    headers['Retry-After'] = retryAfter
  }
  return headers
}

async function readBoundedBodyText(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413 }> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsed = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await request.body?.cancel().catch(() => {})
      return { ok: false, status: 413 }
    }
  }
  if (!request.body) {
    return { ok: false, status: 400 }
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, status: 413 }
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => {})
    return { ok: false, status: 400 }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) {
    return { ok: false, status: 400 }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(merged) }
}

export async function POST(request: Request) {
  const contentType = (request.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (contentType !== 'application/json') {
    return NextResponse.json(
      { code: 'INVALID_REQUEST' },
      { status: 400, headers: buildTrackConfirmHeaders() }
    )
  }

  const rawBody = await readBoundedBodyText(
    request,
    ORDER_TRACK_CONFIRM_MAX_REQUEST_BYTES
  )
  if (!rawBody.ok) {
    return NextResponse.json(
      { code: rawBody.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST' },
      { status: rawBody.status, headers: buildTrackConfirmHeaders() }
    )
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody.text)
  } catch {
    return NextResponse.json(
      { code: 'INVALID_REQUEST' },
      { status: 400, headers: buildTrackConfirmHeaders() }
    )
  }

  const sanitizedPayload = sanitizeConfirmRequest(parsedJson)
  if (!sanitizedPayload) {
    return NextResponse.json(
      { code: 'INVALID_REQUEST' },
      { status: 400, headers: buildTrackConfirmHeaders() }
    )
  }

  const result = await confirmOrderProgressTrack(sanitizedPayload)
  return NextResponse.json(result.body, {
    status: result.status,
    headers: buildTrackConfirmHeaders(
      'retryAfter' in result ? result.retryAfter : undefined
    ),
  })
}
