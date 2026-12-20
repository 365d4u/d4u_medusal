import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * Retired multipart image relay endpoint.
 * Rejects immediately with HTTP 410 before reading any request body so image
 * binaries never traverse Next.js BFF or Medusa backend bandwidth.
 */
export async function POST() {
  return NextResponse.json(
    {
      code: 'DIRECT_UPLOAD_REQUIRED',
      message:
        '旧上传通道已停用，请刷新页面后重试 / Legacy upload endpoint retired, please refresh and try again.',
    },
    {
      status: 410,
      headers: {
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
      },
    }
  )
}
