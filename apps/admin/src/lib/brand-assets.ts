export const ALLOWED_ADMIN_BRAND_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  'img.3654u.top',
  'img.365d4u.com',
])

const DEFAULT_ADMIN_BRAND_ORIGIN = 'https://img.3654u.top'

export function resolveAdminBrandOrigin(configuredOrigin?: string): string {
  const normalized = configuredOrigin?.trim().replace(/\/+$/, '')
  if (
    normalized &&
    [...ALLOWED_ADMIN_BRAND_MEDIA_HOSTS].some(host => normalized === `https://${host}`)
  ) {
    return normalized
  }
  return DEFAULT_ADMIN_BRAND_ORIGIN
}

export function buildAdminBrandAssets(configuredOrigin?: string) {
  const brand = `${resolveAdminBrandOrigin(configuredOrigin)}/c365/brand`
  return {
    logoDark: `${brand}/logo-365d4u-dark.png`,
    logoLight: `${brand}/logo-365d4u-light.png`,
  } as const
}

export const ADMIN_BRAND_ASSETS = buildAdminBrandAssets(process.env.NEXT_PUBLIC_R2_PUBLIC_URL)

export const ADMIN_BRAND_LOGO_INTRINSIC_SIZE = {
  width: 512,
  height: 467,
} as const
