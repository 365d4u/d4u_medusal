import { NextResponse } from 'next/server'
import { getMedusaBackendUrl } from '@/lib/bff/config'
import type { StaffIamPublicConfig } from '@/lib/admin-types'

export const dynamic = 'force-dynamic'

const FALLBACK_CONFIG: StaffIamPublicConfig = {
  enabled: false,
  password_login_enabled: true,
  legacy_feishu_enabled: false,
  start_path: '/auth/staff/iam/start',
  logout_path: '/auth/staff/iam/logout',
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
      return NextResponse.json(FALLBACK_CONFIG, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!raw || typeof raw.enabled !== 'boolean') {
      return NextResponse.json(FALLBACK_CONFIG, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }
    const safePath = (val: unknown, fallback: string) =>
      typeof val === 'string' && val.startsWith('/') && !val.startsWith('//') ? val : fallback

    const config: StaffIamPublicConfig = {
      enabled: raw.enabled === true,
      password_login_enabled: raw.password_login_enabled !== false,
      legacy_feishu_enabled: raw.legacy_feishu_enabled === true,
      start_path: safePath(raw.start_path, FALLBACK_CONFIG.start_path),
      logout_path: safePath(raw.logout_path, FALLBACK_CONFIG.logout_path),
    }
    return NextResponse.json(config, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch {
    return NextResponse.json(FALLBACK_CONFIG, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
}
