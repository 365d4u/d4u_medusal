import { handleLegacyPaymentReturn } from '@/lib/legacy-storefront-compat'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleLegacyPaymentReturn(request)
}

export async function POST(request: Request): Promise<Response> {
  // Explicitly discard any cross-site POST form body from legacy payment gateways;
  // settlement verification happens strictly server-side on the destination return route.
  return handleLegacyPaymentReturn(request)
}
