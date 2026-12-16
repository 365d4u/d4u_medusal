export const ADMIN_AUTH_COOKIE_NAME = 'd4u_admin_token'
export const ADMIN_LOCALE_COOKIE_NAME = 'd4u_admin_locale'

/** Server-only Medusa backend origin (never bundled for client). */
export function getMedusaBackendUrl(): string {
  const raw = (process.env.MEDUSA_BACKEND_URL || 'http://127.0.0.1:9000').trim()
  return raw.replace(/\/+$/, '')
}

/**
 * Direct static `process.env.NEXT_PUBLIC_*` reads so Next.js properly inlines
 * custom build-time URLs into production client bundles.
 */
export function getPublicMedusaAdminUrl(): string | null {
  const raw = (process.env.NEXT_PUBLIC_MEDUSA_ADMIN_URL || '').trim()
  return raw ? raw.replace(/\/+$/, '') : null
}

export function getPublicStorefrontUrl(): string | null {
  const raw = (process.env.NEXT_PUBLIC_STOREFRONT_URL || '').trim()
  return raw ? raw.replace(/\/+$/, '') : null
}

export function resolveMedusaOrigin(adminUrl?: string | null): string | null {
  const candidate = (adminUrl || getPublicMedusaAdminUrl() || '').trim()
  if (!candidate) return null
  try {
    return new URL(candidate).origin
  } catch {
    return null
  }
}
