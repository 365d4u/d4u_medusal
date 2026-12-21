import {
  DEFAULT_FALLBACK_SMS_ROTATION_CONFIG,
  type PublicSmsRotationConfig,
} from '@/lib/sms-rotation'
import { fetchSmsRotationConfig } from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

const CACHE_TTL_MS = 15_000
const FAILURE_CACHE_TTL_MS = 2_000
const RESPONSE_HEADERS = {
  'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=180',
  'X-Content-Type-Options': 'nosniff',
} as const

// Share only sanitized public SMS rotation numbers across visitors and coalesce concurrent reads.
let cached: { until: number; value: Promise<PublicSmsRotationConfig | null> } | undefined

export async function GET() {
  const now = Date.now()
  if (!cached || cached.until <= now) {
    const pending = fetchSmsRotationConfig().catch(() => null)
    cached = { until: now + CACHE_TTL_MS, value: pending }
    void pending.then((val) => {
      if (!val && cached?.value === pending) {
        cached = { until: Date.now() + FAILURE_CACHE_TTL_MS, value: pending }
      }
    })
  }
  const resolved = await cached.value
  const body: PublicSmsRotationConfig = resolved
    ? {
        enabled: resolved.enabled,
        cookie_days: resolved.cookie_days,
        numbers: resolved.numbers.map(({ id, phone, display }) => ({
          id,
          phone,
          display,
        })),
      }
    : {
        enabled: DEFAULT_FALLBACK_SMS_ROTATION_CONFIG.enabled,
        cookie_days: DEFAULT_FALLBACK_SMS_ROTATION_CONFIG.cookie_days,
        numbers: DEFAULT_FALLBACK_SMS_ROTATION_CONFIG.numbers.map((entry) => ({
          ...entry,
        })),
      }

  return Response.json(body, { status: 200, headers: RESPONSE_HEADERS })
}
