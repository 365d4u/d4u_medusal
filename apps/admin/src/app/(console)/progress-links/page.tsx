import { redirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

export default async function ProgressLinksRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const resolved = await searchParams
  const params = new URLSearchParams()

  for (const [key, value] of Object.entries(resolved)) {
    if (typeof value === 'string' && value.trim()) {
      params.set(key, value)
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && entry.trim()) {
          params.append(key, entry)
        }
      }
    }
  }

  const query = params.toString()
  redirect(query ? `/order-progress?${query}` : '/order-progress')
}
