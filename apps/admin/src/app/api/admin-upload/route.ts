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
        '服务端图片中转已停用，请通过 /api/admin/r2-media-upload/prepare 直传 R2 / Direct R2 image upload is required.',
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
