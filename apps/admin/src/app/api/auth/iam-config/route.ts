import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import type { StaffIamPublicConfig } from '@/lib/admin-types'

export const dynamic = 'force-dynamic'

function buildFallback(): StaffIamPublicConfig {
  return {
    enabled: false,
    console_iam_enabled: false,
    password_login_enabled: true,
    legacy_feishu_enabled: false,
    start_path: '/auth/staff/iam/start',
    logout_path: '/auth/staff/iam/logout',
    medusa_admin_url: getPublicMedusaAdminUrl(),
    storefront_url: getPublicStorefrontUrl(),
  }
}

export async function GET() {
  const backendUrl = getMedusaBackendUrl()
  const fallback = buildFallback()
  try {
    const res = await fetch(`${backendUrl}/auth/staff/iam/config`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) {
      return NextResponse.json(fallback, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!raw || typeof raw.enabled !== 'boolean') {
      return NextResponse.json(fallback, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }
    const safePath = (val: unknown, def: string) =>
      typeof val === 'string' && val.startsWith('/') && !val.startsWith('//') ? val : def

    const config: StaffIamPublicConfig = {
      enabled: raw.enabled === true,
      console_iam_enabled:
        typeof raw.console_iam_enabled === 'boolean'
          ? raw.console_iam_enabled
          : raw.enabled === true,
      password_login_enabled: raw.password_login_enabled === true,
      legacy_feishu_enabled: raw.legacy_feishu_enabled === true,
      start_path: safePath(raw.start_path, fallback.start_path),
      logout_path: safePath(raw.logout_path, fallback.logout_path),
      medusa_admin_url: fallback.medusa_admin_url,
      storefront_url: fallback.storefront_url,
    }
    return NextResponse.json(config, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch {
    return NextResponse.json(fallback, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
}
