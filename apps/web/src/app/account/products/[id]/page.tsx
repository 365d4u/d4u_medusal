import { redirect } from 'next/navigation'
import { buildLegacyAccountProductDetailRedirectUrl } from '@/lib/account-products-redirect'

export const dynamic = 'force-dynamic'

export default async function AccountProductDetailRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  redirect(buildLegacyAccountProductDetailRedirectUrl(id, query))
}
