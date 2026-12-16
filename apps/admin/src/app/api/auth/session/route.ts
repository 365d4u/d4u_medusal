import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import { buildStaffIamSidCookieHeader, shouldSetSecureCookie } from '@/lib/bff/cookies'
import {
  buildUpstreamAuthSideEffectCookies,
  buildUpstreamStaffHeaders,
  parseRefreshedStaffIamMaxAgeSeconds,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'
import type {
  StaffApplicationEntry,
  StaffGrant,
  StaffIamProfile,
  StaffPageDefinition,
} from '@/lib/admin-types'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const auth = resolveUpstreamStaffAuth(request)
  if (!auth) {
    return NextResponse.json(
      {
        authenticated: false,
        auth_mode: null,
        grant: null,
        auth_provider: null,
        iam_profile: null,
        pages: [],
      },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const secure = shouldSetSecureCookie(request.headers, request.url)
  const backendUrl = getMedusaBackendUrl()
  const upstreamHeaders = buildUpstreamStaffHeaders(auth, { Accept: 'application/json' })

  let meRes: Response
  try {
    meRes = await fetch(`${backendUrl}/admin/staff-access/me`, {
      method: 'GET',
      headers: upstreamHeaders,
      cache: 'no-store',
    })
  } catch {
    return NextResponse.json(
      { code: 'BACKEND_UNAVAILABLE', message: 'Medusa backend unreachable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  if (meRes.status === 401) {
    const response = NextResponse.json(
      {
        authenticated: false,
        auth_mode: null,
        grant: null,
        auth_provider: null,
        iam_profile: null,
        pages: [],
      },
      { status: 401 }
    )
    response.headers.set('Cache-Control', 'private, no-store')
    for (const cookie of buildUpstreamAuthSideEffectCookies(auth, 401, meRes.headers, { secure })) {
      response.headers.append('Set-Cookie', cookie)
    }
    return response
  }

  let refreshedMaxAgeSeconds =
    auth.mode === 'staff_iam' ? parseRefreshedStaffIamMaxAgeSeconds(meRes.headers) : null

  if (meRes.status === 403) {
    const response = NextResponse.json(
      {
        authenticated: false,
        pending_access: true,
        code: 'ADMIN_ACCESS_PENDING',
        auth_mode: auth.mode,
        grant: null,
        auth_provider: null,
        iam_profile: null,
        pages: [],
      },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    )
    if (auth.mode === 'staff_iam' && refreshedMaxAgeSeconds !== null) {
      response.headers.append(
        'Set-Cookie',
        buildStaffIamSidCookieHeader(auth.sid, {
          secure,
          maxAgeSeconds: refreshedMaxAgeSeconds,
        })
      )
    }
    return response
  }

  const meJson = (await meRes.json().catch(() => null)) as {
    grant?: StaffGrant | null
    auth_provider?: string | null
    iam_profile?: StaffIamProfile | null
    applications?: StaffApplicationEntry[]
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
        headers: upstreamHeaders,
        cache: 'no-store',
      })
      if (auth.mode === 'staff_iam' && userRes.status !== 401) {
        const userRefreshed = parseRefreshedStaffIamMaxAgeSeconds(userRes.headers)
        if (userRefreshed !== null) {
          refreshedMaxAgeSeconds = userRefreshed
        }
      }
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

  const response = NextResponse.json(
    {
      authenticated: !pendingAccess,
      pending_access: pendingAccess,
      ...(pendingAccess ? { code: 'ADMIN_ACCESS_PENDING' } : {}),
      auth_mode: auth.mode,
      grant: meJson.grant ?? null,
      auth_provider:
        meJson.auth_provider ?? (auth.mode === 'staff_iam' ? 'staff_iam' : 'emailpass'),
      iam_profile: meJson.iam_profile ?? null,
      ...(Array.isArray(meJson.applications) ? { applications: meJson.applications } : {}),
      user: userInfo,
      pages: meJson.pages ?? [],
      public_config: {
        medusa_admin_url: getPublicMedusaAdminUrl(),
        storefront_url: getPublicStorefrontUrl(),
      },
    },
    { status: pendingAccess ? 403 : 200, headers: { 'Cache-Control': 'private, no-store' } }
  )

  if (auth.mode === 'staff_iam' && refreshedMaxAgeSeconds !== null) {
    response.headers.append(
      'Set-Cookie',
      buildStaffIamSidCookieHeader(auth.sid, {
        secure,
        maxAgeSeconds: refreshedMaxAgeSeconds,
      })
    )
  }

  return response
}
