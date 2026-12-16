import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import type { StaffIamPublicConfig } from '@/lib/admin-types'

export const dynamic = 'force-dynamic'

function buildUnavailableResponse() {
  const body: StaffIamPublicConfig & { code: string; message: string } = {
    code: 'IAM_CONFIG_UNAVAILABLE',
    message:
      '认证配置服务暂不可用，请稍后重试。/ Authentication configuration service is temporarily unavailable.',
    config_unavailable: true,
    enabled: false,
    console_iam_enabled: false,
    password_login_enabled: false,
    legacy_feishu_enabled: false,
    start_path: '/auth/staff/iam/start',
    logout_path: '/auth/staff/iam/logout',
    medusa_admin_url: getPublicMedusaAdminUrl(),
    storefront_url: getPublicStorefrontUrl(),
  }
  return NextResponse.json(body, {
    status: 503,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}

export async function GET() {
  const backendUrl = getMedusaBackendUrl()
  try {
    const res = await fetch(`${backendUrl}/auth/staff/iam/config`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) {
      return buildUnavailableResponse()
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (
      !raw ||
      typeof raw.enabled !== 'boolean' ||
      typeof raw.console_iam_enabled !== 'boolean' ||
      typeof raw.password_login_enabled !== 'boolean'
    ) {
      return buildUnavailableResponse()
    }
    const safePath = (val: unknown, def: string) =>
      typeof val === 'string' && val.startsWith('/') && !val.startsWith('//') ? val : def

    const config: StaffIamPublicConfig = {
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
    return NextResponse.json(config, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch {
    return buildUnavailableResponse()
  }
}
