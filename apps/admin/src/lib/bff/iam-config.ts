import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import type { StaffIamPublicConfig } from '@/lib/admin-types'

export async function getPublicIamConfig(): Promise<StaffIamPublicConfig | null> {
  const backendUrl = getMedusaBackendUrl()
  try {
    const res = await fetch(`${backendUrl}/auth/staff/iam/config`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
      cache: 'no-store',
    })
    if (!res.ok) {
      return null
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (
      !raw ||
      raw.config_unavailable === true ||
      typeof raw.enabled !== 'boolean' ||
      typeof raw.console_iam_enabled !== 'boolean' ||
      typeof raw.password_login_enabled !== 'boolean'
    ) {
      return null
    }
    const safePath = (val: unknown, def: string) =>
      typeof val === 'string' && val.startsWith('/') && !val.startsWith('//') ? val : def

    return {
      enabled: raw.enabled === true,
      console_iam_enabled: raw.console_iam_enabled === true,
      password_login_enabled: raw.password_login_enabled === true,
      legacy_feishu_enabled: raw.legacy_feishu_enabled === true,
      config_unavailable: false,
      start_path: safePath(raw.start_path, '/auth/staff/iam/start'),
      logout_path: safePath(raw.logout_path, '/auth/staff/iam/logout'),
      medusa_admin_url: getPublicMedusaAdminUrl(),
      storefront_url: getPublicStorefrontUrl(),
    }
  } catch {
    return null
  }
}
