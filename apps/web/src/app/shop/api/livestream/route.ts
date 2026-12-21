import { fetchLivestreamLink, type LivestreamLink } from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

// The switch must also reach already-open pages without rebuilding cached pages.
// Share only the public link across visitors and coalesce concurrent reads.
let cached: { until: number; value: Promise<LivestreamLink | null> } | undefined

export async function GET() {
  const now = Date.now()
  if (!cached || cached.until <= now) {
    cached = { until: now + 10_000, value: fetchLivestreamLink() }
  }
  return Response.json({ link: await cached.value }, { headers: { 'Cache-Control': 'no-store' } })
}
