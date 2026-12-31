import { handleLegacyHealthCheck } from '@/lib/legacy-storefront-compat'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return handleLegacyHealthCheck()
}

export async function HEAD(): Promise<Response> {
  return handleLegacyHealthCheck({ headOnly: true })
}
