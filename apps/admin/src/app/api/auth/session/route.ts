import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import {
  buildClearAuthCookieHeader,
  readAuthTokenFromHeaders,
  shouldSetSecureCookie,
} from '@/lib/bff/cookies'
import type { StaffGrant, StaffIamProfile, StaffPageDefinition } from '@/lib/admin-types'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const token = readAuthTokenFromHeaders(request.headers)
  if (!token) {
    return NextResponse.json(
      { authenticated: false, grant: null, auth_provider: null, iam_profile: null, pages: [] },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const backendUrl = getMedusaBackendUrl()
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
      { code: 'BACKEND_UNAVAILABLE', message: 'Medusa backend unreachable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  if (meRes.status === 401) {
    const secure = shouldSetSecureCookie(request.headers, request.url)
    const response = NextResponse.json(
      { authenticated: false, grant: null, auth_provider: null, iam_profile: null, pages: [] },
      { status: 401 }
    )
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.append('Set-Cookie', buildClearAuthCookieHeader({ secure }))
    return response
  }

  if (meRes.status === 403) {
    return NextResponse.json(
      {
        authenticated: false,
        pending_access: true,
        code: 'ADMIN_ACCESS_PENDING',
        grant: null,
        auth_provider: null,
        iam_profile: null,
        pages: [],
      },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const meJson = (await meRes.json().catch(() => null)) as {
    grant?: StaffGrant | null
    auth_provider?: string | null
    iam_profile?: StaffIamProfile | null
    pages?: StaffPageDefinition[]
  } | null

  if (!meRes.ok || !meJson) {
    return NextResponse.json(
      { code: 'STAFF_ACCESS_ERROR', message: 'Failed to inspect staff session.' },
      { status: meRes.status || 502, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  // Fail closed when grant is null or disabled (unassigned staff account -> Admin Access Pending)
  const pendingAccess = !meJson.grant || meJson.grant.enabled !== true

  let userInfo: {
    id?: string
    email?: string | null
    first_name?: string | null
    last_name?: string | null
  } | null = null

  if (!pendingAccess) {
    try {
      const userRes = await fetch(`${backendUrl}/admin/users/me`, {
        method: 'GET',
        headers: authHeader,
        cache: 'no-store',
      })
      if (userRes.ok) {
        const userJson = (await userRes.json().catch(() => null)) as {
          user?: {
            id?: string
            email?: string | null
            first_name?: string | null
            last_name?: string | null
          }
        } | null
        userInfo = userJson?.user ?? null
      }
    } catch {
      // Non-blocking fallback
    }
  }

  return NextResponse.json(
    {
      authenticated: !pendingAccess,
      pending_access: pendingAccess,
      ...(pendingAccess ? { code: 'ADMIN_ACCESS_PENDING' } : {}),
      grant: meJson.grant ?? null,
      auth_provider: meJson.auth_provider ?? null,
      iam_profile: meJson.iam_profile ?? null,
      user: userInfo,
      pages: meJson.pages ?? [],
      public_config: {
        medusa_admin_url: getPublicMedusaAdminUrl(),
        storefront_url: getPublicStorefrontUrl(),
      },
    },
    { status: pendingAccess ? 403 : 200, headers: { 'Cache-Control': 'private, no-store' } }
  )
}
