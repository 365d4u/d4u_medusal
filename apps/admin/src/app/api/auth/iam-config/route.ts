import { NextResponse } from 'next/server'
import { getPublicMedusaAdminUrl, getPublicStorefrontUrl } from '@/lib/bff/config'
import { getPublicIamConfig } from '@/lib/bff/iam-config'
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
  const config = await getPublicIamConfig()
  if (!config) return buildUnavailableResponse()
  return NextResponse.json(config, {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
