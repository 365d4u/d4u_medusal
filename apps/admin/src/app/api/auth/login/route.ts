import { hasConsoleAccess } from '@/lib/permissions'
import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import { buildPasswordLoginCookieHeaders, shouldSetSecureCookie } from '@/lib/bff/cookies'
import { createCsrfForbiddenResponse, validateCsrfSameOrigin } from '@/lib/bff/csrf'
import type {
  FlowTransitionCapabilities,
  StaffGrant,
  StaffIamProfile,
  StaffPageDefinition,
} from '@/lib/admin-types'
import { normalizeTransitionCapabilities } from '@/lib/transition-capabilities'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const csrf = validateCsrfSameOrigin(request)
  if (!csrf.ok) {
    return createCsrfForbiddenResponse(csrf.message)
  }

  let body: { email?: unknown; password?: unknown }
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown }
  } catch {
    return NextResponse.json(
      { code: 'INVALID_REQUEST', message: 'Invalid JSON body.' },
      { status: 400 }
    )
  }

  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const password = typeof body.password === 'string' ? body.password : ''
  if (!email || !password) {
    return NextResponse.json(
      { code: 'MISSING_CREDENTIALS', message: '请输入邮箱和密码 / Email and password are required.' },
      { status: 400 }
    )
  }

  const backendUrl = getMedusaBackendUrl()
  let authRes: Response
  try {
    authRes = await fetch(`${backendUrl}/auth/user/emailpass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      {
        code: 'BACKEND_UNAVAILABLE',
        message: '无法连接后端服务 / Unable to reach backend.',
      },
      { status: 503 }
    )
  }

  const authJson = (await authRes.json().catch(() => null)) as
    | { token?: string; message?: string; code?: string }
    | null

  if (!authRes.ok || !authJson?.token) {
    if (authRes.status === 403 && authJson?.code === 'PASSWORD_LOGIN_DISABLED') {
      return NextResponse.json(
        {
          code: 'PASSWORD_LOGIN_DISABLED',
          message:
            '当前环境已关闭密码登录，请使用 365D IAM（飞书）登录。/ Password login is disabled while Staff IAM is active.',
        },
        { status: 403 }
      )
    }
    return NextResponse.json(
      {
        code: authJson?.code || 'INVALID_CREDENTIALS',
        message: authJson?.message || '邮箱或密码不正确 / Invalid email or password.',
      },
      { status: authRes.status === 401 || authRes.status === 400 ? 401 : authRes.status || 401 }
    )
  }

  const token = authJson.token
  const authHeader = { Authorization: `Bearer ${token}`, Accept: 'application/json' }

  let meRes: Response
  try {
    meRes = await fetch(`${backendUrl}/admin/staff-access/me`, {
      method: 'GET',
      headers: authHeader,
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      {
        code: 'STAFF_ACCESS_UNAVAILABLE',
        message: '员工权限服务暂不可用 / Staff access service unavailable.',
      },
      { status: 503 }
    )
  }

  if (meRes.status === 401) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: '登录凭证校验失败 / Authentication token rejected.' },
      { status: 401 }
    )
  }

  if (meRes.status === 403) {
    return NextResponse.json(
      {
        code: 'ADMIN_ACCESS_PENDING',
        message:
          '您的账号尚未开通运营台权限，请联系超级管理员分配角色。/ Admin Access Pending — please ask a superadmin to grant console access.',
      },
      { status: 403 }
    )
  }

  const meJson = (await meRes.json().catch(() => null)) as {
    grant?: StaffGrant | null
    auth_provider?: string | null
    iam_profile?: StaffIamProfile | null
    pages?: StaffPageDefinition[]
    transition_capabilities?: FlowTransitionCapabilities | null
  } | null

  if (!meRes.ok || !meJson) {
    return NextResponse.json(
      { code: 'STAFF_ACCESS_ERROR', message: '无法读取员工权限信息 / Failed to load staff access.' },
      { status: meRes.status || 502 }
    )
  }

  // Explicitly require an active enabled grant (fail-closed when grant is null or disabled)
  if (!hasConsoleAccess(meJson.grant)) {
    return NextResponse.json(
      {
        code: 'ADMIN_ACCESS_PENDING',
        message:
          '您的员工权限尚未分配或未启用，请联系超级管理员开通。/ Admin Access Pending — no active staff grant.',
      },
      { status: 403 }
    )
  }

  let userInfo: {
    id?: string
    email?: string | null
    first_name?: string | null
    last_name?: string | null
  } | null = { email }
  try {
    const userRes = await fetch(`${backendUrl}/admin/users/me`, {
      method: 'GET',
      headers: authHeader,
      cache: 'no-store',
    })
    if (userRes.ok) {
      const userPayload = (await userRes.json().catch(() => null)) as {
        user?: {
          id?: string
          email?: string | null
          first_name?: string | null
          last_name?: string | null
        }
      } | null
      if (userPayload?.user) {
        userInfo = userPayload.user
      }
    }
  } catch {
    // Non-blocking fallback
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const response = NextResponse.json({
    authenticated: true,
    auth_mode: 'password_emergency',
    grant: meJson.grant,
    auth_provider: meJson.auth_provider ?? 'emailpass',
    iam_profile: meJson.iam_profile ?? null,
    user: userInfo,
    pages: meJson.pages ?? [],
    transition_capabilities: normalizeTransitionCapabilities(meJson.transition_capabilities),
    public_config: {
      medusa_admin_url: getPublicMedusaAdminUrl(),
      storefront_url: getPublicStorefrontUrl(),
    },
  })
  response.headers.set('Cache-Control', 'private, no-store')
  // Mutual exclusion: clear d4u_console_iam_sid & d4u_console_iam_tx when emergency password login succeeds
  for (const cookie of buildPasswordLoginCookieHeaders(token, { secure })) {
    response.headers.append('Set-Cookie', cookie)
  }
  return response
}
