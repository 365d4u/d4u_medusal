/** Browser-facing 365D Staff IAM session cookie scoped to this console (isolated from Medusa native `/app`'s `d4u_staff_iam_sid`). */
export const CONSOLE_IAM_SID_COOKIE_NAME = 'd4u_console_iam_sid'
/** Upstream Medusa backend Staff IAM session cookie name forwarded exclusively in server-to-server BFF calls. */
export const STAFF_IAM_SID_COOKIE_NAME = 'd4u_staff_iam_sid'
export const CONSOLE_IAM_TX_COOKIE_NAME = 'd4u_console_iam_tx'
export const ADMIN_AUTH_COOKIE_NAME = 'd4u_admin_token'
export const ADMIN_LOCALE_COOKIE_NAME = 'd4u_admin_locale'

export const CONSOLE_BFF_SECRET_HEADER = 'x-d4u-console-bff-secret'
export const STAFF_IAM_MAX_AGE_HEADER = 'x-d4u-staff-iam-max-age-ms'

export const DEFAULT_STAFF_CONSOLE_ORIGIN = 'http://localhost:3002'

/** Server-only Medusa backend origin (never bundled for client). */
export function getMedusaBackendUrl(): string {
  const raw = (process.env.MEDUSA_BACKEND_URL || 'http://127.0.0.1:9000').trim()
  return raw.replace(/\/+$/, '')
}

/**
 * Browser-facing Medusa backend origin used for `/auth/staff/iam/start` redirects.
 * Reads runtime env first on the server (so production containers / E2E can inject it
 * without rebuilding), then falls back to build-time inlined NEXT_PUBLIC_* and local default.
 */
export function getPublicMedusaBackendUrl(): string {
  // Construct key dynamically so Next.js DefinePlugin does not inline build-time value over runtime env.
  const runtimeKey = ['NEXT_PUBLIC', 'MEDUSA_BACKEND_URL'].join('_')
  const runtimeRaw =
    typeof process !== 'undefined' && process.env ? process.env[runtimeKey] : undefined
  const buildRaw = process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
  const raw = (runtimeRaw || buildRaw || 'http://localhost:9000').trim()
  return raw.replace(/\/+$/, '')
}

/** Server-only shared secret between apps/admin BFF and Medusa backend. Never expose to client. */
export function getStaffConsoleBffSecret(): string {
  const raw = (process.env.STAFF_CONSOLE_BFF_SECRET || '').trim()
  return raw
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Resolves the canonical origin of this standalone admin console.
 * Prefers explicit `STAFF_CONSOLE_ORIGIN`, then derives from request headers / URL,
 * and finally falls back to `http://localhost:3002`.
 */
export function getStaffConsoleOrigin(request?: { headers: Headers; url?: string }): string {
  const configured = normalizeOrigin(
    typeof process !== 'undefined' && process.env ? process.env['STAFF_CONSOLE_ORIGIN'] : undefined
  )
  if (configured) return configured

  if (request) {
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    const host = forwardedHost || request.headers.get('host')?.trim()
    const forwardedProto = request.headers
      .get('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase()

    let proto: 'http' | 'https' | null =
      forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : null

    if (!proto && request.url) {
      try {
        const u = new URL(request.url)
        if (u.protocol === 'https:') proto = 'https'
        else if (u.protocol === 'http:') proto = 'http'
      } catch {
        // ignore invalid request.url
      }
    }

    if (host && !/[\s\r\n/\\@]/.test(host)) {
      const derived = normalizeOrigin(`${proto || 'http'}://${host}`)
      if (derived) return derived
    }

    const fromUrl = normalizeOrigin(request.url)
    if (fromUrl) return fromUrl
  }

  return DEFAULT_STAFF_CONSOLE_ORIGIN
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
  const runtimeKey = ['NEXT_PUBLIC', 'STOREFRONT_URL'].join('_')
  const runtimeRaw =
    typeof process !== 'undefined' && process.env
      ? process.env['STOREFRONT_URL'] || process.env[runtimeKey]
      : undefined
  const raw = (runtimeRaw || process.env.NEXT_PUBLIC_STOREFRONT_URL || '').trim()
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
