import { hasConsoleAccess } from '@/lib/permissions'
import { NextResponse } from 'next/server'
import {
  getMedusaBackendUrl,
  getPublicMedusaAdminUrl,
  getPublicStorefrontUrl,
} from '@/lib/bff/config'
import { isPaymentCardsWorkbenchEnabled } from '@/lib/feature-flags'
import { shouldSetSecureCookie } from '@/lib/bff/cookies'
import {
  appendCookiesToHeaders,
  buildUpstreamResponsesSideEffectCookies,
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '@/lib/bff/upstream-auth'
import type {
  FlowTransitionCapabilities,
  StaffApplicationEntry,
  StaffGrant,
  StaffIamProfile,
  StaffPageDefinition,
} from '@/lib/admin-types'
import { normalizeTransitionCapabilities } from '@/lib/transition-capabilities'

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
      { code: 'BACKEND_UNAVAILABLE', message: 'Backend unreachable.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    )
  }

  const upstreamResponses: Array<{ status: number; headers: Headers }> = [
    { status: meRes.status, headers: meRes.headers },
  ]

  const attachSideEffectCookies = (response: NextResponse): NextResponse => {
    const sideEffectCookies = buildUpstreamResponsesSideEffectCookies(auth, upstreamResponses, {
      secure,
    })
    appendCookiesToHeaders(response.headers, sideEffectCookies)
    return response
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
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    )
    return attachSideEffectCookies(response)
  }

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
    return attachSideEffectCookies(response)
  }

  const meJson = (await meRes.json().catch(() => null)) as {
    grant?: StaffGrant | null
    auth_provider?: string | null
    iam_profile?: StaffIamProfile | null
    applications?: StaffApplicationEntry[]
    pages?: StaffPageDefinition[]
    transition_capabilities?: FlowTransitionCapabilities | null
  } | null

  if (!meRes.ok || !meJson) {
    const response = NextResponse.json(
      { code: 'STAFF_ACCESS_ERROR', message: 'Failed to inspect staff session.' },
      { status: meRes.status || 502, headers: { 'Cache-Control': 'private, no-store' } }
    )
    return attachSideEffectCookies(response)
  }

  // Fail closed when grant is null or disabled (unassigned staff account -> Admin Access Pending)
  const pendingAccess = !hasConsoleAccess(meJson.grant)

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
      upstreamResponses.push({ status: userRes.status, headers: userRes.headers })
      if (userRes.status === 401) {
        const response = NextResponse.json(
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
        return attachSideEffectCookies(response)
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
      grant: pendingAccess ? null : meJson.grant,
      auth_provider:
        meJson.auth_provider ?? (auth.mode === 'staff_iam' ? 'staff_iam' : 'emailpass'),
      iam_profile: meJson.iam_profile ?? null,
      ...(Array.isArray(meJson.applications) ? { applications: meJson.applications } : {}),
      user: userInfo,
      pages: meJson.pages ?? [],
      transition_capabilities: normalizeTransitionCapabilities(meJson.transition_capabilities),
      public_config: {
        medusa_admin_url: getPublicMedusaAdminUrl(),
        storefront_url: getPublicStorefrontUrl(),
        enable_payment_cards_workbench: isPaymentCardsWorkbenchEnabled(),
      },
    },
    { status: pendingAccess ? 403 : 200, headers: { 'Cache-Control': 'private, no-store' } }
  )

  return attachSideEffectCookies(response)
}
