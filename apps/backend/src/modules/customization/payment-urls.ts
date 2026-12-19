export function httpOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) return null
  return new URL(trimmed).origin
}

export function resolveCustomStorefrontUrl(override?: string): string | null {
  return httpOrigin(override ?? (process.env.CUSTOM_STOREFRONT_URL?.trim() || process.env.STOREFRONT_URL))
}

export function cardSharePath(token: string) { return '/pay/' + encodeURIComponent(token) }
