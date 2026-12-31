import {
  fetchHomepageBannersRaw,
  type StorefrontFetchOptions,
} from './storefront-api.ts'

const NO_STORE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
} as const

export async function handleHomepageBannersGet(
  options: StorefrontFetchOptions = {}
): Promise<Response> {
  const payload = await fetchHomepageBannersRaw({
    timeoutMs: 8000,
    ...options,
  })
  if (!payload) {
    return new Response(
      JSON.stringify({
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Homepage banners unavailable',
      }),
      {
        status: 503,
        headers: NO_STORE_HEADERS,
      }
    )
  }
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: NO_STORE_HEADERS,
  })
}
