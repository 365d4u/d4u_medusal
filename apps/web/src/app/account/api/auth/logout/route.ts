import {
  buildClearAuthSetCookieHeaders,
  executeAuthenticatedMedusa,
  isSecureCookieRequest,
  jsonBffResponse,
  readAllowedJsonBody,
  readAuthCookies,
  resolveBffUpstreamConfig,
  validateMutationRequest,
} from '@/lib/bff-auth'

export const dynamic = 'force-dynamic'

const ALLOWED_FIELDS = ['all_devices'] as const

export async function POST(request: Request): Promise<Response> {
  const csrfError = validateMutationRequest(request, { requireJson: true })
  if (csrfError) return csrfError

  const parsedBody = await readAllowedJsonBody(request, ALLOWED_FIELDS)
  if (!parsedBody.ok) return parsedBody.response

  const allDevices = parsedBody.body.all_devices
  if (allDevices !== undefined && typeof allDevices !== 'boolean') {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Invalid all_devices' },
      { status: 400 }
    )
  }

  const secure = isSecureCookieRequest(request)
  const clearCookies = buildClearAuthSetCookieHeaders({ secure })

  if (allDevices === true) {
    const result = await executeAuthenticatedMedusa(request, {
      method: 'POST',
      upstreamPath: '/store/account/auth/logout',
      body: { all_devices: true },
    })

    if (result.status === 200) {
      return jsonBffResponse(
        {
          ok: true,
          revoked_count:
            typeof result.body.revoked_count === 'number'
              ? result.body.revoked_count
              : 0,
        },
        { status: 200, setCookies: clearCookies }
      )
    }

    if (result.status === 401) {
      return jsonBffResponse(
        { ok: true, revoked_count: 0 },
        { status: 200, setCookies: clearCookies }
      )
    }

    return jsonBffResponse(result.body, {
      status: result.status,
      setCookies: clearCookies,
    })
  }

  // Single-device logout: best-effort revoke refresh token on upstream, ALWAYS clear local cookies.
  const { refreshToken } = readAuthCookies(request)
  let revokedCount = 0

  if (refreshToken) {
    const configResult = resolveBffUpstreamConfig()
    if (configResult.ok) {
      try {
        const upstreamRes = await fetch(
          `${configResult.config.backendUrl}/store/account/auth/logout`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'x-publishable-api-key': configResult.config.publishableKey,
            },
            body: JSON.stringify({ refresh_token: refreshToken }),
            cache: 'no-store',
          }
        )
        if (upstreamRes.ok) {
          const text = await upstreamRes.text()
          if (text) {
            const parsed = JSON.parse(text) as Record<string, unknown>
            if (typeof parsed.revoked_count === 'number') {
              revokedCount = parsed.revoked_count
            }
          }
        }
      } catch {
        // Always complete local cookie cleanup even if upstream is unreachable.
      }
    }
  }

  return jsonBffResponse(
    { ok: true, revoked_count: revokedCount },
    { status: 200, setCookies: clearCookies }
  )
}
