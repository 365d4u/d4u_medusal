import { redirect } from 'next/navigation'
import { buildLegacyAccountProductsRedirectUrl } from '@/lib/account-products-redirect'

export const dynamic = 'force-dynamic'

export default async function AccountProductsRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  redirect(buildLegacyAccountProductsRedirectUrl(params))
}
