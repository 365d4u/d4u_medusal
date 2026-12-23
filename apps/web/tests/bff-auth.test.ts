import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  ACCESS_COOKIE_NAME,
  AUTH_COOKIE_PATH,
  buildAuthSetCookieHeaders,
  buildClearAuthSetCookieHeaders,
  computeRefreshMaxAgeFromAuthoritative,
  DEVICE_ID_COOKIE_NAME,
  generateDeviceId,
  getBffRefreshInFlightCountForTests,
  GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS,
  handleAccountLogout,
  handleAccountSession,
  handleBffGoogleLogin,
  handleOrderPaymentIntentCapture,
  handlePasswordUpdate,
  handlePublicAuthIssue,
  isExactJsonContentType,
  isLocalDirectHttpRequest,
  isSecureCookieRequest,
  isSessionAuth401,
  MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
  NON_SESSION_401_CODES,
  parseAuthoritativeRefreshExpiresAt,
  parsePaginationQuery,
  proxyAuthenticatedMedusa,
  readAllowedJsonBody,
  readAuthCookies,
  REFRESH_COOKIE_NAME,
  refreshWithSingleFlight,
  resetBffRefreshStateForTests,
  SYNC_OTP_UPSTREAM_TIMEOUT_MS,
  UPSTREAM_FETCH_TIMEOUT_MS,
  validateMutationRequest,
  validatePathId,
} from '../src/lib/bff-auth.ts'
import {
  buildAddressEditPayload,
  cleanAddressUpdatePayload,
  describeAccountError,
  isValidAccountEmail,
  loginWithGoogleIdToken,
  logoutAccount,
  normalizeOtpCode,
  resolveOverviewUnpaidBalances,
  sanitizeAccountNextPath,
  validateAccountPassword,
  type AccountAddress,
} from '../src/lib/account-api.ts'
import {
  clearOrderReturnResume,
  ORDER_RETURN_FALLBACK_LOGIN_PATH,
  ORDER_RETURN_LOGIN_PATH,
  ORDER_RETURN_RESUME_KEY,
  prepareOrderReturnAuthAction,
  readOrderReturnResume,
  saveOrderReturnResume,
} from '../src/lib/storage.ts'
import { StoreApiError, type StorageLike } from '../src/lib/store-api.ts'

const TEST_ENV: Record<string, string> = {
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_bff_123',
  APP_ORIGIN: 'https://www.365d4u.com',
  NODE_ENV: 'production',
}

// Item 498 also clears both checkout drafts when the account changes.
// TEST_ENV has no draft signing secret, so there is no generation cookie.
function sessionCookiesAfterDraftClear(response: Response): string[] {
  const cookies = response.headers.getSetCookie()
  for (const name of ['__Secure-d4u_checkout_draft_v1', '__Secure-d4u_cart_draft_v1']) {
    const index = cookies.findIndex(cookie => cookie.startsWith(name + '='))
    assert.notEqual(index, -1, 'missing draft reset for ' + name)
    const [reset] = cookies.splice(index, 1)
    assert.equal(reset, name + '=; Path=/pay/api/checkout-draft; Max-Age=0; HttpOnly; Secure; SameSite=Lax')
  }
  return cookies
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

describe('Phase 4B BFF V8 Device Cookies, Authoritative refresh_expires_at, and Production Secure enforcement', () => {
  it('issues 3 HttpOnly Path=/account cookies (at, rt, did — NO d4u_cust_rt_exp) using authoritative refresh_expires_at', () => {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z')
    const refreshExpiresAt = '2026-12-30T10:00:00.000Z' // exactly 20 days later
    const deviceId = generateDeviceId()
    assert.ok(deviceId.length >= 32 && deviceId.length <= 128)

    const headers = buildAuthSetCookieHeaders(
      {
        access_token: 'at_secret_123',
        refresh_token: 'rt_secret_456',
        device_id: deviceId,
        expires_in: 900,
        refresh_expires_at: refreshExpiresAt,
      },
      { secure: true, nowMs }
    )

    assert.equal(headers.length, 3)
    for (const h of headers) {
      assert.match(h, /Path=\/account(?:;|$)/)
      assert.equal(h.includes('Path=/;'), false, 'Cookie Path must NEVER be /')
      assert.equal(h.includes('d4u_cust_rt_exp'), false, 'Legacy d4u_cust_rt_exp must be removed')
      assert.match(h, /HttpOnly/)
      assert.match(h, /SameSite=Lax/)
      assert.match(h, /Secure/)
    }

    const expectedRefreshMaxAge = 20 * 24 * 60 * 60
    assert.ok(headers[0].startsWith(`${ACCESS_COOKIE_NAME}=at_secret_123;`))
    assert.match(headers[0], /Max-Age=900/)
    assert.ok(headers[1].startsWith(`${REFRESH_COOKIE_NAME}=rt_secret_456;`))
    assert.match(headers[1], new RegExp(`Max-Age=${expectedRefreshMaxAge}`))
    assert.ok(headers[2].startsWith(`${DEVICE_ID_COOKIE_NAME}=${deviceId};`))
    assert.match(headers[2], new RegExp(`Max-Age=${expectedRefreshMaxAge}`))

    // When authoritative refresh_expires_at has 0 remaining seconds, access cookie Max-Age is also forced to 0.
    const expiredHeaders = buildAuthSetCookieHeaders(
      {
        access_token: 'at_exp',
        refresh_token: 'rt_exp',
        device_id: deviceId,
        expires_in: 900,
        refresh_expires_at: '2026-12-10T09:59:59.000Z',
      },
      { secure: true, nowMs }
    )
    for (const h of expiredHeaders) {
      assert.match(h, /Max-Age=0/)
    }

    assert.equal(
      computeRefreshMaxAgeFromAuthoritative(refreshExpiresAt, nowMs).maxAgeSeconds,
      expectedRefreshMaxAge
    )
    assert.equal(AUTH_COOKIE_PATH, '/account')

    // Clearing removes all 3 cookies with Max-Age=0 and Path=/account
    const cleared = buildClearAuthSetCookieHeaders({ secure: true })
    assert.equal(cleared.length, 3)
    for (const c of cleared) {
      assert.match(c, /Max-Age=0/)
      assert.match(c, /Path=\/account/)
      assert.match(c, /HttpOnly/)
      assert.match(c, /Secure/)
    }
  })

  it('forces Secure: true in production unless ALLOW_LOCAL_HTTP_AUTH_COOKIES=1 on genuine loopback HTTP', () => {
    const loopbackReq = new Request('http://127.0.0.1:3001/account/api/auth/session')
    const prodEnv = { NODE_ENV: 'production' }
    const prodLoopbackOverrideEnv = {
      NODE_ENV: 'production',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }
    const devEnv = { NODE_ENV: 'development' }

    // Production without override ALWAYS enforces Secure even on 127.0.0.1
    assert.equal(isSecureCookieRequest(loopbackReq, prodEnv), true)

    // Production with explicit local smoke override allows non-Secure ONLY on genuine loopback HTTP
    assert.equal(isSecureCookieRequest(loopbackReq, prodLoopbackOverrideEnv), false)
    assert.equal(
      isSecureCookieRequest(
        new Request('http://127.0.0.1:3001/account/api/auth/session', {
          headers: { 'x-forwarded-proto': 'https' },
        }),
        prodLoopbackOverrideEnv
      ),
      true
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('http://127.0.0.1:3001/account/api/auth/session', {
          headers: { host: 'www.365d4u.com' },
        }),
        prodLoopbackOverrideEnv
      ),
      true
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('http://127.0.0.1:3001/account/api/auth/session', {
          headers: { 'x-forwarded-host': 'www.365d4u.com' },
        }),
        prodLoopbackOverrideEnv
      ),
      true
    )

    // Development on direct localhost HTTP allows non-Secure; HTTPS or public host requires Secure
    assert.equal(
      isSecureCookieRequest(new Request('http://localhost:3001/account/api/auth/session'), devEnv),
      false
    )
    assert.equal(
      isSecureCookieRequest(new Request('https://www.365d4u.com/account/api/auth/session'), devEnv),
      true
    )
    assert.equal(
      isSecureCookieRequest(new Request('http://www.365d4u.com/account/api/auth/session'), devEnv),
      true
    )
  })
})

describe('Phase 4B BFF Strict Origin Whitelist, Exact JSON MIME, and Streaming 32 KiB Body Cap', () => {
  it('strictly limits Origin to configured APP_ORIGIN/NEXT_PUBLIC_SITE_URL and rejects forged Host/X-Forwarded-Host', () => {
    const cfgEnv = { APP_ORIGIN: 'https://testmedusa.365d4u.com' }

    // Forged X-Forwarded-Host must NEVER expand allowlist
    const forgedXfh = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-proto': 'https',
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(validateMutationRequest(forgedXfh, { env: cfgEnv })?.status, 403)

    // Forged Host must NEVER expand allowlist when APP_ORIGIN is set
    const forgedHost = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'evil.example',
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(validateMutationRequest(forgedHost, { env: cfgEnv })?.status, 403)

    // Even http://127.0.0.1:3001 is rejected when canonical APP_ORIGIN is configured
    const localOriginWhenConfigured = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        Origin: 'http://127.0.0.1:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(
      validateMutationRequest(localOriginWhenConfigured, { env: cfgEnv })?.status,
      403
    )

    // Exact canonical APP_ORIGIN succeeds
    const validCanonical = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        'x-forwarded-host': 'evil.example',
        Origin: 'https://testmedusa.365d4u.com',
        'Content-Type': 'application/json; charset=utf-8',
      },
    })
    assert.equal(validateMutationRequest(validCanonical, { env: cfgEnv }), null)

    // Even WITHOUT APP_ORIGIN/NEXT_PUBLIC_SITE_URL, X-Forwarded-Host is NEVER trusted
    const noCfgForgedXfh = new Request('http://localhost:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'localhost:3001',
        'x-forwarded-host': 'evil.example',
        Origin: 'http://evil.example',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(validateMutationRequest(noCfgForgedXfh, { env: {} })?.status, 403)

    // Without config in non-production, single exact Host + single scheme passes
    const noCfgSameHost = new Request('http://localhost:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'localhost:3001',
        Origin: 'http://localhost:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(validateMutationRequest(noCfgSameHost, { env: {} }), null)
  })

  it('fails closed in production when HTTPS APP_ORIGIN/NEXT_PUBLIC_SITE_URL is missing or uses HTTP', () => {
    // 1. Production with neither APP_ORIGIN nor NEXT_PUBLIC_SITE_URL -> MUST fail closed (403), NEVER fall back to Host
    const prodNoOriginReq = new Request('https://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'www.365d4u.com',
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(
      validateMutationRequest(prodNoOriginReq, { env: { NODE_ENV: 'production' } })?.status,
      403
    )

    // 2. Production with http: APP_ORIGIN -> ignored/rejected with 403
    const prodHttpOriginReq = new Request('http://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'www.365d4u.com',
        Origin: 'http://www.365d4u.com',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(
      validateMutationRequest(prodHttpOriginReq, {
        env: { NODE_ENV: 'production', APP_ORIGIN: 'http://www.365d4u.com' },
      })?.status,
      403
    )

    // 3. Production with mixed http APP_ORIGIN and https NEXT_PUBLIC_SITE_URL -> ONLY https origin allowed
    const mixedEnv = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'http://legacy.365d4u.com',
      NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
    }
    assert.equal(
      validateMutationRequest(
        new Request('https://www.365d4u.com/account/api/profile', {
          method: 'PATCH',
          headers: {
            Origin: 'http://legacy.365d4u.com',
            'Content-Type': 'application/json',
          },
        }),
        { env: mixedEnv }
      )?.status,
      403
    )
    assert.equal(
      validateMutationRequest(
        new Request('https://www.365d4u.com/account/api/profile', {
          method: 'PATCH',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
          },
        }),
        { env: mixedEnv }
      ),
      null
    )

    // 4. Local loopback smoke override ALLOW_LOCAL_HTTP_AUTH_COOKIES=1 permits ONLY genuine loopback HTTP requests
    const smokeReq = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        Origin: 'http://127.0.0.1:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(smokeReq), true)
    assert.equal(
      validateMutationRequest(smokeReq, {
        env: { NODE_ENV: 'production', ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1' },
      }),
      null
    )

    // 5. P2-b: Even with ALLOW_LOCAL_HTTP_AUTH_COOKIES=1 in production, non-loopback or x-forwarded-proto: https
    //    requests MUST remain in strict production HTTPS Origin mode (fail-closed 403 if no https: origin configured).
    const prodOverrideNoOriginEnv = {
      NODE_ENV: 'production',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }
    const prodOverrideHttpOriginEnv = {
      NODE_ENV: 'production',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      APP_ORIGIN: 'http://www.365d4u.com',
    }
    const prodOverrideHttpsOriginEnv = {
      NODE_ENV: 'production',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      APP_ORIGIN: 'https://www.365d4u.com',
    }

    // 5a. Public HTTPS request without configured https: APP_ORIGIN -> 403 FORBIDDEN_ORIGIN
    const publicHttpsReq = new Request('https://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'www.365d4u.com',
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(publicHttpsReq), false)
    assert.equal(
      validateMutationRequest(publicHttpsReq, { env: prodOverrideNoOriginEnv })?.status,
      403
    )

    // 5b. Public HTTP request with http: APP_ORIGIN -> 403 FORBIDDEN_ORIGIN (strict mode ignores http: APP_ORIGIN)
    const publicHttpReq = new Request('http://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'www.365d4u.com',
        Origin: 'http://www.365d4u.com',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(publicHttpReq), false)
    assert.equal(
      validateMutationRequest(publicHttpReq, { env: prodOverrideHttpOriginEnv })?.status,
      403
    )

    // 5c. Loopback URL carrying x-forwarded-proto: https (behind reverse proxy) -> strict mode (403 without https: APP_ORIGIN)
    const proxiedHttpsReq = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        'x-forwarded-proto': 'https',
        Origin: 'https://127.0.0.1:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(proxiedHttpsReq), false)
    assert.equal(
      validateMutationRequest(proxiedHttpsReq, { env: prodOverrideNoOriginEnv })?.status,
      403
    )

    // 5d. Loopback URL with non-loopback Host or X-Forwarded-Host -> strict mode (403 without https: APP_ORIGIN)
    const proxiedPublicHostReq = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: 'www.365d4u.com',
        Origin: 'http://www.365d4u.com',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(proxiedPublicHostReq), false)
    assert.equal(
      validateMutationRequest(proxiedPublicHostReq, { env: prodOverrideHttpOriginEnv })?.status,
      403
    )

    const proxiedXfhReq = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        'x-forwarded-host': 'www.365d4u.com',
        Origin: 'http://127.0.0.1:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(proxiedXfhReq), false)
    assert.equal(
      validateMutationRequest(proxiedXfhReq, { env: prodOverrideNoOriginEnv })?.status,
      403
    )

    // 5e. Multi-value x-forwarded-proto smuggling ('http, https') -> NOT local direct HTTP -> 403
    const multiXfpReq = new Request('http://127.0.0.1:3001/account/api/profile', {
      method: 'PATCH',
      headers: {
        host: '127.0.0.1:3001',
        'x-forwarded-proto': 'http, https',
        Origin: 'http://127.0.0.1:3001',
        'Content-Type': 'application/json',
      },
    })
    assert.equal(isLocalDirectHttpRequest(multiXfpReq), false)
    assert.equal(
      validateMutationRequest(multiXfpReq, { env: prodOverrideNoOriginEnv })?.status,
      403
    )

    // 5f. Public HTTPS request WITH configured https: APP_ORIGIN still passes strict mode
    assert.equal(
      validateMutationRequest(publicHttpsReq, { env: prodOverrideHttpsOriginEnv }),
      null
    )
  })

  it('enforces exact application/json media type before semicolon (rejecting text/plain; x=application/json)', () => {
    assert.equal(isExactJsonContentType('application/json'), true)
    assert.equal(isExactJsonContentType('application/json; charset=utf-8'), true)
    assert.equal(isExactJsonContentType('APPLICATION/JSON ; charset=utf-8'), true)
    assert.equal(isExactJsonContentType('text/plain; x=application/json'), false)
    assert.equal(isExactJsonContentType('application/json+evil'), false)
    assert.equal(isExactJsonContentType('application/x-www-form-urlencoded'), false)

    const spoofedMimeReq = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'text/plain; x=application/json',
      },
    })
    assert.equal(validateMutationRequest(spoofedMimeReq, { env: TEST_ENV })?.status, 415)
  })

  it('rejects oversized bodies (>32 KiB) via streaming reader cancellation and Content-Length pre-check with 413 PAYLOAD_TOO_LARGE', async () => {
    // 1. Pre-check Content-Length
    const clReq = new Request('https://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(40 * 1024),
      },
      body: '{}',
    })
    const clRes = await readAllowedJsonBody(clReq, ['first_name'])
    assert.equal(clRes.ok, false)
    if (!clRes.ok) {
      assert.equal(clRes.response.status, 413)
      const json = (await clRes.response.json()) as Record<string, unknown>
      assert.equal(json.code, 'PAYLOAD_TOO_LARGE')
    }

    // 2. Streaming chunked body without Content-Length cancels stream early
    let chunksPulled = 0
    let streamCancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        // 10 KiB per chunk; 4th chunk pushes total to 40 KiB (>32 KiB)
        if (chunksPulled <= 20) {
          controller.enqueue(new Uint8Array(10 * 1024).fill(65))
        } else {
          controller.close()
        }
      },
      cancel() {
        streamCancelled = true
      },
    })

    const streamReq = new Request('https://www.365d4u.com/account/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      // @ts-expect-error Node fetch Request duplex option for ReadableStream body
      duplex: 'half',
    })
    const streamRes = await readAllowedJsonBody(streamReq, ['first_name'])
    assert.equal(streamRes.ok, false)
    if (!streamRes.ok) {
      assert.equal(streamRes.response.status, 413)
      const json = (await streamRes.response.json()) as Record<string, unknown>
      assert.equal(json.code, 'PAYLOAD_TOO_LARGE')
    }
    assert.equal(streamCancelled, true, 'ReadableStream MUST be cancelled once >32 KiB')
    assert.ok(chunksPulled <= 5, `Expected early stream stop, pulled ${chunksPulled} chunks`)
  })

  it('validates path IDs and pagination bounds', () => {
    assert.equal(validatePathId('addr_01ABC-xyz', 'addressId').ok, true)
    assert.equal(validatePathId('../admin', 'addressId').ok, false)
    assert.equal(validatePathId('id/with/slash', 'id').ok, false)
    assert.equal(parsePaginationQuery(new URLSearchParams('limit=20&offset=40')).ok, true)
    assert.equal(parsePaginationQuery(new URLSearchParams('limit=51')).ok, false)
    assert.equal(parsePaginationQuery(new URLSearchParams('limit=10&evil=1')).ok, false)
  })
})

describe('Phase 4B Business 401 Protection, Device-Bound Single-Flight Refresh, Bounds & Timeout', () => {
  let socketLifetime: ReturnType<typeof setTimeout>
  beforeEach(() => {
    resetBffRefreshStateForTests()
    // Mock fetch has no live socket to keep Node running for the server's unref'ed deadlines.
    socketLifetime = setTimeout(() => {}, 30_000)
  })
  afterEach(() => clearTimeout(socketLifetime))

  it('NEVER refreshes, replays, or clears cookies on business 401 (INVALID_OR_EXPIRED_CODE / INVALID_CREDENTIALS)', async () => {
    assert.equal(NON_SESSION_401_CODES.has('INVALID_OR_EXPIRED_CODE'), true)
    assert.equal(NON_SESSION_401_CODES.has('INVALID_CREDENTIALS'), true)
    assert.equal(isSessionAuth401(401, { code: 'INVALID_OR_EXPIRED_CODE' }), false)
    assert.equal(isSessionAuth401(401, { code: 'INVALID_CREDENTIALS' }), false)
    assert.equal(isSessionAuth401(401, { code: 'INVALID_CREDENTIALS', message: 'Unauthorized' }), false)
    assert.equal(isSessionAuth401(401, { code: 'MFA_REQUIRED' }), false)
    assert.equal(isSessionAuth401(401, { message: 'MFA required' }), false)
    assert.equal(isSessionAuth401(401, {}), false)
    assert.equal(isSessionAuth401(401, { message: 'Some unknown 401' }), false)
    assert.equal(isSessionAuth401(401, { message: 'Unauthorized' }), true)
    assert.equal(isSessionAuth401(401, { code: 'UNAUTHORIZED' }), true)
    assert.equal(isSessionAuth401(401, { code: 'AUTH_REQUIRED' }), true)
    assert.equal(isSessionAuth401(401, { code: 'SESSION_REVOKED' }), true)
    assert.equal(isSessionAuth401(401, { code: 'TOKEN_EXPIRED' }), true)

    let passwordCalls = 0
    let refreshCalls = 0

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/store/account/auth/refresh')) {
        refreshCalls += 1
        throw new Error('Refresh MUST NOT be called on business 401')
      }
      if (url.endsWith('/store/account/password')) {
        passwordCalls += 1
        return new Response(
          JSON.stringify({
            code: 'INVALID_OR_EXPIRED_CODE',
            message: 'Invalid verification code.',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    // Case 1: valid AT + RT + DID
    const reqWithRt = new Request('https://www.365d4u.com/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_valid; ${REFRESH_COOKIE_NAME}=rt_valid; ${DEVICE_ID_COOKIE_NAME}=did_valid_1234567890`,
      },
    })
    const res1 = await proxyAuthenticatedMedusa(reqWithRt, {
      method: 'POST',
      upstreamPath: '/store/account/password',
      body: { code: '000000', new_password: 'Password123', keep_current_device: true },
      fetchImpl: mockFetch,
      env: TEST_ENV,
    })
    assert.equal(res1.status, 401)
    assert.equal(((await res1.json()) as Record<string, unknown>).code, 'INVALID_OR_EXPIRED_CODE')
    assert.equal(passwordCalls, 1)
    assert.equal(refreshCalls, 0)
    assert.equal(res1.headers.getSetCookie().length, 0)

    // Case 2: valid AT WITHOUT RT receiving 401 INVALID_CREDENTIALS must NOT clear cookies!
    let credCalls = 0
    const credFetch: typeof fetch = async () => {
      credCalls += 1
      return new Response(
        JSON.stringify({ code: 'INVALID_CREDENTIALS', message: 'Wrong current password.' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    }
    const reqWithoutRt = new Request('https://www.365d4u.com/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_valid_only`,
      },
    })
    const res2 = await proxyAuthenticatedMedusa(reqWithoutRt, {
      method: 'POST',
      upstreamPath: '/store/account/password',
      body: {
        current_password: 'WrongPassword1',
        new_password: 'NewPassword2',
        keep_current_device: true,
      },
      fetchImpl: credFetch,
      env: TEST_ENV,
    })
    assert.equal(res2.status, 401)
    assert.equal(credCalls, 1)
    assert.equal(res2.headers.getSetCookie().length, 0, 'Must NOT clear cookies on INVALID_CREDENTIALS')

    // Case 3: Empty-body 401 and MFA 401 pass through untouched without refreshing or clearing cookies (proxy + /auth/session)
    let emptyRefreshCalls = 0
    const empty401Fetch: typeof fetch = async (input) => {
      if (String(input).endsWith('/store/account/auth/refresh')) {
        emptyRefreshCalls += 1
        throw new Error('Must NOT refresh on empty-body 401')
      }
      return new Response('', { status: 401 })
    }
    const emptySessionReq = new Request('https://www.365d4u.com/account/api/auth/session', {
      method: 'GET',
      headers: {
        Cookie: `${ACCESS_COOKIE_NAME}=at_ok; ${REFRESH_COOKIE_NAME}=rt_ok; ${DEVICE_ID_COOKIE_NAME}=did_ok_123456789012`,
      },
    })
    const emptySessionRes = await handleAccountSession(emptySessionReq, {
      fetchImpl: empty401Fetch,
      env: TEST_ENV,
    })
    assert.equal(emptySessionRes.status, 401)
    assert.equal(emptyRefreshCalls, 0)
    assert.equal(emptySessionRes.headers.getSetCookie().length, 0)

    let mfaRefreshCalls = 0
    const mfa401Fetch: typeof fetch = async (input) => {
      if (String(input).endsWith('/store/account/auth/refresh')) {
        mfaRefreshCalls += 1
        throw new Error('Must NOT refresh on MFA 401')
      }
      return new Response(JSON.stringify({ message: 'MFA verification required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const mfaSessionRes = await handleAccountSession(emptySessionReq, {
      fetchImpl: mfa401Fetch,
      env: TEST_ENV,
    })
    assert.equal(mfaSessionRes.status, 401)
    assert.equal(mfaRefreshCalls, 0)
    assert.equal(mfaSessionRes.headers.getSetCookie().length, 0)
    assert.equal(
      ((await mfaSessionRes.json()) as Record<string, unknown>).message,
      'MFA verification required'
    )
  })

  it('validates real Gregorian calendar dates in parseAuthoritativeRefreshExpiresAt and fails closed (502, 0 cookies) on invalid/missing timestamps', async () => {
    assert.equal(UPSTREAM_FETCH_TIMEOUT_MS, 8_000)
    assert.equal(SYNC_OTP_UPSTREAM_TIMEOUT_MS, 12_000)
    assert.equal(GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS, 15_000)
    assert.equal(MAX_UPSTREAM_AUTH_RESPONSE_BYTES, 256 * 1024)

    // Reject missing, non-ISO, impossible Gregorian calendar dates, and out-of-range times/offsets
    const rejectedTimestamps: unknown[] = [
      undefined,
      null,
      '',
      'not-a-date',
      '2026-12-30',
      '2026/12/30',
      '2027-02-30T12:00:00Z',
      '2025-02-29T00:00:00Z',
      '2100-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-06-31T23:59:59Z',
      '2026-02-29T12:00:00+08:00',
      '2026-13-01T00:00:00Z',
      '2026-00-10T00:00:00Z',
      '2026-01-32T00:00:00Z',
      '2026-05-10T24:00:00Z',
      '2026-05-10T12:60:00Z',
      '2026-05-10T12:00:60Z',
      '2026-05-10T12:00:00+25:00',
    ]
    for (const badTs of rejectedTimestamps) {
      assert.equal(
        parseAuthoritativeRefreshExpiresAt(badTs),
        null,
        `Expected ${String(badTs)} to be rejected`
      )
    }
    assert.throws(() => computeRefreshMaxAgeFromAuthoritative(undefined))
    assert.throws(() => computeRefreshMaxAgeFromAuthoritative('invalid-ts'))
    assert.throws(() => computeRefreshMaxAgeFromAuthoritative('2027-02-30T12:00:00Z'))

    // Accept valid leap days, normal month-ends, fractional seconds, and timezone offsets
    const acceptedTimestamps = [
      '2028-02-29T12:00:00Z',
      '2028-02-29T01:30:00+08:00',
      '2028-02-29T23:30:00-05:00',
      '2000-02-29T00:00:00Z',
      '2026-01-31T23:59:59Z',
      '2026-04-30T23:59:59.123456Z',
      '2026-12-31T23:59:59.999999Z',
    ]
    for (const goodTs of acceptedTimestamps) {
      const parsed = parseAuthoritativeRefreshExpiresAt(goodTs)
      assert.ok(parsed, `Expected ${goodTs} to be accepted`)
      assert.equal(parsed.iso, goodTs)
      assert.equal(parsed.expiresAtMs, Date.parse(goodTs))
    }

    const req = new Request('https://www.365d4u.com/account/api/profile')
    const nowMs = Date.parse('2026-12-10T12:00:00.000Z')

    // 1. Missing or invalid calendar refresh_expires_at on refresh returns 502 INVALID_UPSTREAM_RESPONSE
    for (const badExpiry of [
      undefined,
      null,
      '',
      'not-iso',
      '2026/12/30',
      '2027-02-30T12:00:00Z',
      '2025-02-29T00:00:00Z',
      '2026-04-31T10:00:00Z',
    ]) {
      const badRefreshRes = await refreshWithSingleFlight(
        `rt_bad_exp_${String(badExpiry)}`,
        'did_valid_device_1234567890',
        req,
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                access_token: 'at_ok',
                refresh_token: 'rt_ok',
                expires_in: 900,
                ...(badExpiry !== undefined ? { refresh_expires_at: badExpiry } : {}),
                customer: { id: 'cus_1' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
          env: TEST_ENV,
          nowMs: () => nowMs,
        }
      )
      assert.equal(badRefreshRes.ok, false)
      if (!badRefreshRes.ok) {
        assert.equal(badRefreshRes.status, 502)
        assert.equal(badRefreshRes.code, 'INVALID_UPSTREAM_RESPONSE')
      }
    }

    // 2. Missing or impossible calendar date on public auth issue returns 502 INVALID_UPSTREAM_RESPONSE with 0 cookies
    for (const badIssueExpiry of [undefined, '2027-02-30T12:00:00Z', '2025-02-29T00:00:00Z']) {
      const issueReq = new Request('https://www.365d4u.com/account/api/auth/password/login', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'vip@365d4u.com', password: 'Password123' }),
      })
      const badIssueRes = await handlePublicAuthIssue(
        issueReq,
        '/store/account/auth/password/login',
        ['email', 'password'],
        {
          env: TEST_ENV,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                access_token: 'at_bad_cal',
                refresh_token: 'rt_bad_cal',
                expires_in: 900,
                ...(badIssueExpiry !== undefined
                  ? { refresh_expires_at: badIssueExpiry }
                  : {}),
                customer: { id: 'cus_1' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        }
      )
      assert.equal(badIssueRes.status, 502)
      assert.equal(badIssueRes.headers.getSetCookie().length, 0)
      assert.deepEqual(await badIssueRes.json(), {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Upstream authentication response is incomplete.',
      })
    }

    // 3. Valid leap day 2028-02-29T12:00:00Z succeeds and issues 3 cookies
    const leapReq = new Request('https://www.365d4u.com/account/api/auth/password/login', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'vip@365d4u.com', password: 'Password123' }),
    })
    const leapRes = await handlePublicAuthIssue(
      leapReq,
      '/store/account/auth/password/login',
      ['email', 'password'],
      {
        env: TEST_ENV,
        nowMs: () => Date.parse('2028-02-01T12:00:00Z'),
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              access_token: 'at_leap_ok',
              refresh_token: 'rt_leap_ok',
              expires_in: 900,
              refresh_expires_at: '2028-02-29T12:00:00Z',
              customer: { id: 'cus_leap' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(leapRes.status, 200)
    assert.equal(sessionCookiesAfterDraftClear(leapRes).length, 3)
  })

  it('P1-C: deduplicates only genuinely in-flight concurrent refreshes and delegates all post-completion retries directly to backend DB', async () => {
    let refreshCalls = 0
    let sentRefreshBody: Record<string, unknown> | null = null
    let resolveUpstream!: (res: Response) => void

    const deferredFetch: typeof fetch = (input, init) => {
      assert.ok(String(input).endsWith('/store/account/auth/refresh'))
      sentRefreshBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      refreshCalls += 1
      return new Promise<Response>((resolve) => {
        resolveUpstream = resolve
      })
    }

    const req = new Request('https://www.365d4u.com/account/api/profile')
    const deviceId = 'did_stable_device_1234567890'
    const authExpIso = '2026-12-25T12:00:00.000Z'

    // 1. Two genuinely concurrent requests in the same BFF process coalesce into 1 upstream /refresh call
    const p1 = refreshWithSingleFlight('rt_concurrent_1', deviceId, req, {
      fetchImpl: deferredFetch,
      env: TEST_ENV,
    })
    const p2 = refreshWithSingleFlight('rt_concurrent_1', deviceId, req, {
      fetchImpl: deferredFetch,
      env: TEST_ENV,
    })

    assert.equal(refreshCalls, 1)
    assert.equal(getBffRefreshInFlightCountForTests(), 1)
    assert.deepEqual(sentRefreshBody, {
      refresh_token: 'rt_concurrent_1',
      device_id: deviceId,
    })

    resolveUpstream(
      new Response(
        JSON.stringify({
          access_token: 'at_rotated_1',
          refresh_token: 'rt_rotated_1',
          token_type: 'Bearer',
          expires_in: 900,
          refresh_expires_at: authExpIso,
          customer: { id: 'cus_1', email: 'vip@365d4u.com' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    assert.equal(getBffRefreshInFlightCountForTests(), 0, 'inFlight slot must clear immediately after completion')
    if (r1.ok && r2.ok) {
      assert.equal(r1.access_token, 'at_rotated_1')
      assert.equal(r1.refresh_token, 'rt_rotated_1')
      assert.equal(r1.device_id, deviceId)
      assert.equal(r1.refresh_expires_at, authExpIso)
    }

    // 2. Immediately after the first refresh finishes (even 1ms later), a late retry MUST hit backend DB
    //    (ZERO local recent cache — backend DB is the single authority for parent-row binding & 15s grace).
    let lateCallCount = 0
    const backendAuthorityFetch: typeof fetch = async () => {
      lateCallCount += 1
      if (lateCallCount === 1) {
        // Backend DB grants replay within original 15s bound grace window
        return new Response(
          JSON.stringify({
            access_token: 'at_rotated_1',
            refresh_token: 'rt_rotated_1',
            expires_in: 900,
            refresh_expires_at: authExpIso,
            customer: { id: 'cus_1', email: 'vip@365d4u.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      // Backend DB revokes after original 15s grace deadline or on logout / unbound parent row
      return new Response(
        JSON.stringify({ code: 'SESSION_REVOKED', message: 'Revoked' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const rLateWithinGrace = await refreshWithSingleFlight('rt_concurrent_1', deviceId, req, {
      fetchImpl: backendAuthorityFetch,
      env: TEST_ENV,
    })
    assert.equal(lateCallCount, 1, 'Post-completion retry MUST bypass local cache and call backend DB')
    assert.equal(rLateWithinGrace.ok, true)
    assert.equal(getBffRefreshInFlightCountForTests(), 0)

    const rLateAfterGrace = await refreshWithSingleFlight('rt_concurrent_1', deviceId, req, {
      fetchImpl: backendAuthorityFetch,
      env: TEST_ENV,
    })
    assert.equal(lateCallCount, 2, 'Every post-completion retry MUST reach backend DB authority')
    assert.equal(rLateAfterGrace.ok, false)
    if (!rLateAfterGrace.ok) {
      assert.equal(rLateAfterGrace.status, 401)
      assert.equal(rLateAfterGrace.code, 'SESSION_REVOKED')
      assert.equal(rLateAfterGrace.clearCookies, true)
    }
    assert.equal(getBffRefreshInFlightCountForTests(), 0)
  })

  it('bounds inFlight refresh concurrency (503 SERVICE_BUSY) and enforces upstream fetch timeout (504 UPSTREAM_TIMEOUT)', async () => {
    const req = new Request('https://www.365d4u.com/account/api/profile')
    let releaseFirst!: () => void
    const blockingFetch: typeof fetch = () =>
      new Promise<Response>((resolve) => {
        releaseFirst = () =>
          resolve(
            new Response(
              JSON.stringify({
                access_token: 'at_1',
                refresh_token: 'rt_2',
                expires_in: 900,
                refresh_expires_at: '2026-12-30T00:00:00.000Z',
                customer: { id: 'cus_1' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
      })

    const p1 = refreshWithSingleFlight('rt_in_flight_a', 'did_device_aaaaaaaaaaaaaaaa', req, {
      fetchImpl: blockingFetch,
      env: TEST_ENV,
      maxInFlightRefreshes: 1,
    })

    // Second distinct token exceeds maxInFlightRefreshes=1 -> immediate 503 SERVICE_BUSY
    const pBusy = await refreshWithSingleFlight('rt_in_flight_b', 'did_device_bbbbbbbbbbbbbbbb', req, {
      fetchImpl: blockingFetch,
      env: TEST_ENV,
      maxInFlightRefreshes: 1,
    })
    assert.equal(pBusy.ok, false)
    if (!pBusy.ok) {
      assert.equal(pBusy.status, 503)
      assert.equal(pBusy.code, 'SERVICE_BUSY')
    }

    releaseFirst()
    await p1

    // Upstream timeout aborts and returns 504 UPSTREAM_TIMEOUT
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    const timedOut = await refreshWithSingleFlight('rt_timeout_1', 'did_device_cccccccccccccccc', req, {
      fetchImpl: slowFetch,
      env: TEST_ENV,
      timeoutMs: 25,
    })
    assert.equal(timedOut.ok, false)
    if (!timedOut.ok) {
      assert.equal(timedOut.status, 504)
      assert.equal(timedOut.code, 'UPSTREAM_TIMEOUT')
    }
    assert.equal(getBffRefreshInFlightCountForTests(), 0)
  })

  it('aborts slow upstream response body after 200 headers with 504 UPSTREAM_TIMEOUT, cancels stream, releases inFlight slot, and caps response bytes at 256 KiB', async () => {
    const req = new Request('https://www.365d4u.com/account/api/profile')
    let slowBodyCancelled = false
    const slowBodyFetch: typeof fetch = async () => {
      const stalledStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"access_token":"partial'))
          // Deliberately never close the body stream.
        },
        cancel() {
          slowBodyCancelled = true
        },
      })
      return new Response(stalledStream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const startedAt = Date.now()
    const slowRes = await refreshWithSingleFlight(
      'rt_slow_body_1',
      'did_slow_body_123456789012',
      req,
      {
        fetchImpl: slowBodyFetch,
        env: TEST_ENV,
        timeoutMs: 40,
        maxInFlightRefreshes: 1,
      }
    )
    const elapsedMs = Date.now() - startedAt
    assert.equal(slowRes.ok, false)
    if (!slowRes.ok) {
      assert.equal(slowRes.status, 504)
      assert.equal(slowRes.code, 'UPSTREAM_TIMEOUT')
    }
    assert.equal(slowBodyCancelled, true, 'Stalled response body stream MUST be cancelled on timeout')
    assert.ok(elapsedMs < 1_000, `Expected prompt abort near 40ms, took ${elapsedMs}ms`)
    assert.equal(
      getBffRefreshInFlightCountForTests(),
      0,
      'inFlight refresh slot MUST be released after slow body timeout'
    )

    // Verify a subsequent refresh with maxInFlightRefreshes: 1 succeeds immediately (slot not leaked)
    const followup = await refreshWithSingleFlight(
      'rt_after_slow_body',
      'did_slow_body_123456789012',
      req,
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              access_token: 'at_recovered',
              refresh_token: 'rt_recovered',
              expires_in: 900,
              refresh_expires_at: '2026-12-30T00:00:00.000Z',
              customer: { id: 'cus_1' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
        env: TEST_ENV,
        maxInFlightRefreshes: 1,
      }
    )
    assert.equal(followup.ok, true)
    assert.equal(getBffRefreshInFlightCountForTests(), 0)

    // Oversized upstream auth response (>256 KiB) cancels stream and returns 502 INVALID_UPSTREAM_RESPONSE
    let oversizedCancelled = false
    let chunksSent = 0
    const oversizedFetch: typeof fetch = async () => {
      const bigStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksSent += 1
          if (chunksSent <= 20) {
            controller.enqueue(new Uint8Array(64 * 1024).fill(65))
          } else {
            controller.close()
          }
        },
        cancel() {
          oversizedCancelled = true
        },
      })
      return new Response(bigStream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const oversizedRes = await refreshWithSingleFlight(
      'rt_oversized_resp',
      'did_oversized_123456789012',
      req,
      {
        fetchImpl: oversizedFetch,
        env: TEST_ENV,
      }
    )
    assert.equal(oversizedRes.ok, false)
    if (!oversizedRes.ok) {
      assert.equal(oversizedRes.status, 502)
      assert.equal(oversizedRes.code, 'INVALID_UPSTREAM_RESPONSE')
    }
    assert.equal(oversizedCancelled, true, 'Oversized upstream stream MUST be cancelled')
    assert.ok(chunksSent <= 6, `Expected early cancel after 256 KiB, sent ${chunksSent} chunks`)
    assert.equal(getBffRefreshInFlightCountForTests(), 0)
  })

  it('P2-d: immediately returns 502 INVALID_UPSTREAM_RESPONSE and releases inFlight slot even when oversized stream cancel() never resolves', async () => {
    const req = new Request('https://www.365d4u.com/account/api/profile')

    // 1. Streaming oversized body whose cancel() returns a Promise that NEVER resolves
    let streamingCancelCalled = false
    let streamingChunks = 0
    const hungStreamingCancelFetch: typeof fetch = async () => {
      const hungStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          streamingChunks += 1
          controller.enqueue(new Uint8Array(128 * 1024).fill(66))
        },
        cancel() {
          streamingCancelCalled = true
          return new Promise<void>(() => {
            // Deliberately never resolves!
          })
        },
      })
      return new Response(hungStream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const t0 = Date.now()
    const streamRes = await refreshWithSingleFlight(
      'rt_hung_cancel_stream',
      'did_hung_cancel_123456789012',
      req,
      {
        fetchImpl: hungStreamingCancelFetch,
        env: TEST_ENV,
        timeoutMs: 2_000,
        maxInFlightRefreshes: 1,
      }
    )
    const streamElapsed = Date.now() - t0
    assert.equal(streamRes.ok, false)
    if (!streamRes.ok) {
      assert.equal(streamRes.status, 502)
      assert.equal(streamRes.code, 'INVALID_UPSTREAM_RESPONSE')
    }
    assert.equal(streamingCancelCalled, true, 'Hung cancel() must still be invoked')
    assert.ok(streamingChunks <= 4, `Expected early cancel, pulled ${streamingChunks} chunks`)
    assert.ok(
      streamElapsed < 500,
      `Hung stream cancel() must NOT delay 502 error return (took ${streamElapsed}ms)`
    )
    assert.equal(
      getBffRefreshInFlightCountForTests(),
      0,
      'inFlight slot MUST be released immediately when stream cancel() hangs'
    )

    // 2. Declared Content-Length > maxBytes whose response.body.cancel() NEVER resolves
    let clCancelCalled = false
    const hungClCancelFetch: typeof fetch = async () => {
      const hungStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1024).fill(67))
        },
        cancel() {
          clCancelCalled = true
          return new Promise<void>(() => {
            // Deliberately never resolves!
          })
        },
      })
      return new Response(hungStream, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_UPSTREAM_AUTH_RESPONSE_BYTES + 1024),
        },
      })
    }

    const t1 = Date.now()
    const clRes = await refreshWithSingleFlight(
      'rt_hung_cancel_cl',
      'did_hung_cancel_123456789012',
      req,
      {
        fetchImpl: hungClCancelFetch,
        env: TEST_ENV,
        timeoutMs: 2_000,
        maxInFlightRefreshes: 1,
      }
    )
    const clElapsed = Date.now() - t1
    assert.equal(clRes.ok, false)
    if (!clRes.ok) {
      assert.equal(clRes.status, 502)
      assert.equal(clRes.code, 'INVALID_UPSTREAM_RESPONSE')
    }
    assert.equal(clCancelCalled, true, 'Hung Content-Length cancel() must still be invoked')
    assert.ok(
      clElapsed < 500,
      `Hung Content-Length cancel() must NOT delay 502 error return (took ${clElapsed}ms)`
    )
    assert.equal(
      getBffRefreshInFlightCountForTests(),
      0,
      'inFlight slot MUST be released immediately on Content-Length oversized hung cancel()'
    )
  })

  it('handlePublicAuthIssue sends device_id, reuses existing d4u_cust_did, forwards Google OTP code, and strips tokens', async () => {
    const existingDid = 'did_existing_browser_1234567890'
    let capturedBody: Record<string, unknown> | null = null

    const req = new Request('https://www.365d4u.com/account/api/auth/google', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${DEVICE_ID_COOKIE_NAME}=${existingDid}`,
      },
      body: JSON.stringify({
        id_token: 'google_jwt_payload_xyz',
        code: '654321',
        device_label: 'Safari (Desktop)',
      }),
    })

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          access_token: 'super_secret_access_jwt',
          refresh_token: 'super_secret_refresh_tok',
          token_type: 'Bearer',
          expires_in: 900,
          refresh_expires_at: '2027-01-09T12:00:00.000Z',
          customer: { id: 'cus_99', email: 'vip@customdomain.com' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const res = await handlePublicAuthIssue(
      req,
      '/store/account/auth/google',
      ['id_token', 'code', 'device_label'],
      { fetchImpl: mockFetch, env: TEST_ENV }
    )

    assert.equal(res.status, 200)
    assert.deepEqual(capturedBody, {
      id_token: 'google_jwt_payload_xyz',
      code: '654321',
      device_label: 'Safari (Desktop)',
      device_id: existingDid,
    })

    const rawText = await res.text()
    assert.equal(rawText.includes('super_secret_access_jwt'), false)
    assert.equal(rawText.includes('super_secret_refresh_tok'), false)
    assert.equal(rawText.includes('access_token'), false)
    assert.equal(rawText.includes('refresh_token'), false)

    const cookies = sessionCookiesAfterDraftClear(res)
    assert.equal(cookies.length, 3)
    assert.ok(cookies.some((c) => c.includes(`${ACCESS_COOKIE_NAME}=super_secret_access_jwt`)))
    assert.ok(cookies.some((c) => c.includes(`${REFRESH_COOKIE_NAME}=super_secret_refresh_tok`)))
    assert.ok(cookies.some((c) => c.includes(`${DEVICE_ID_COOKIE_NAME}=${existingDid}`)))
    assert.equal(
      cookies.some((c) => c.includes('d4u_cust_rt_exp')),
      false
    )

    // Cookie reader parses accessToken, refreshToken, and valid deviceId
    const parsedCookies = readAuthCookies(
      new Request('https://www.365d4u.com/account/api/profile', {
        headers: {
          Cookie: `${ACCESS_COOKIE_NAME}=a%2Bb; ${REFRESH_COOKIE_NAME}=rt_xyz; ${DEVICE_ID_COOKIE_NAME}=${existingDid}`,
        },
      })
    )
    assert.equal(parsedCookies.accessToken, 'a+b')
    assert.equal(parsedCookies.refreshToken, 'rt_xyz')
    assert.equal(parsedCookies.deviceId, existingDid)
  })

  it('handleBffGoogleLogin uses dedicated 15s timeout budget while keeping default public auth at 8s and returning 504 on timeout', async () => {
    assert.equal(GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS, 15_000)
    assert.equal(UPSTREAM_FETCH_TIMEOUT_MS, 8_000)

    const scheduledDelays: number[] = []
    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number') {
        scheduledDelays.push(delay)
      }
      return originalSetTimeout(handler, delay, ...args)
    }) as typeof setTimeout

    try {
      let googleUpstreamUrl = ''
      const okAuthFetch: typeof fetch = async (input) => {
        googleUpstreamUrl = String(input)
        return new Response(
          JSON.stringify({
            access_token: 'at_google_15s',
            refresh_token: 'rt_google_15s',
            expires_in: 900,
            refresh_expires_at: '2027-01-15T12:00:00.000Z',
            customer: { id: 'cus_google_1', email: 'buyer@gmail.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      const googleReq = new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id_token: 'google_id_tok_cold_start' }),
      })

      const googleRes = await handleBffGoogleLogin(googleReq, {
        fetchImpl: okAuthFetch,
        env: TEST_ENV,
      })

      assert.equal(googleRes.status, 200)
      assert.equal(googleUpstreamUrl, 'http://medusa.internal:9000/store/account/auth/google')
      assert.deepEqual(scheduledDelays, [15_000])
      const googleCookies = sessionCookiesAfterDraftClear(googleRes)
      assert.equal(googleCookies.length, 3)
      for (const c of googleCookies) {
        assert.match(c, /Path=\/account(?:;|$)/)
        assert.match(c, /HttpOnly/)
      }
      const googleBody = (await googleRes.json()) as Record<string, unknown>
      assert.equal(googleBody.authenticated, true)
      assert.equal('access_token' in googleBody, false)
      assert.equal('refresh_token' in googleBody, false)

      // Other public auth routes remain on the crisp 8s default timeout.
      scheduledDelays.length = 0
      const pwReq = new Request('https://www.365d4u.com/account/api/auth/password/login', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'buyer@gmail.com', password: 'Password123' }),
      })
      const pwRes = await handlePublicAuthIssue(
        pwReq,
        '/store/account/auth/password/login',
        ['email', 'password', 'device_label'],
        { fetchImpl: okAuthFetch, env: TEST_ENV }
      )
      assert.equal(pwRes.status, 200)
      assert.deepEqual(scheduledDelays, [8_000])
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }

    // Exceeding the Google auth timeout budget cleanly returns 504 UPSTREAM_TIMEOUT with 0 cookies.
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })

    const timeoutReq = new Request('https://www.365d4u.com/account/api/auth/google', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id_token: 'google_id_tok_slow' }),
    })

    const timeoutRes = await handleBffGoogleLogin(timeoutReq, {
      fetchImpl: slowFetch,
      env: TEST_ENV,
      timeoutMs: 25,
    })

    assert.equal(timeoutRes.status, 504)
    assert.equal(timeoutRes.headers.getSetCookie().length, 0)
    const timeoutBody = (await timeoutRes.json()) as Record<string, unknown>
    assert.equal(timeoutBody.code, 'UPSTREAM_TIMEOUT')
  })
})

describe('Phase 4B Honest Logout Reporting & Cache Eviction', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
  })

  it('never fabricates 200 on all_devices=true failure (401 clears local, 503 preserves local for retry) or single-device upstream 503', async () => {
    // 1. all_devices: true when upstream returns 401 -> 401 + local_cleared: true + clears 3 cookies
    const reqAll401 = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_dead`,
      },
      body: JSON.stringify({ all_devices: true }),
    })
    const resAll401 = await handleAccountLogout(reqAll401, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resAll401.status, 401)
    const bodyAll401 = (await resAll401.json()) as Record<string, unknown>
    assert.equal(bodyAll401.ok, false)
    assert.equal(bodyAll401.local_cleared, true)
    assert.equal(bodyAll401.remote_revoked, false)
    assert.equal(bodyAll401.code, 'SESSION_REVOKED')
    const all401Cookies = sessionCookiesAfterDraftClear(resAll401)
    assert.equal(all401Cookies.length, 6)
    assert.ok(all401Cookies.some((c) => c.startsWith('d4u_web_cart_v1=') && c.includes('Max-Age=0')))
    assert.ok(all401Cookies.some((c) => c.startsWith('d4u_web_chk_v1=') && c.includes('Max-Age=0')))
    assert.ok(all401Cookies.some((c) => c.startsWith('d4u_web_rcpt_v1=') && c.includes('Max-Age=0')))

    // 1b. P2-c: all_devices: true uses strict isSessionAuth401() — MFA 401, unknown 401, and empty-body 401
    //     MUST preserve local cookies (0 Set-Cookie headers, local_cleared: false) and original status/error code!
    const nonSession401Cases: Array<{
      label: string
      responseFactory: () => Response
      expectedCode: string
      expectedMessage?: string
    }> = [
      {
        label: 'MFA 401 with code',
        responseFactory: () =>
          new Response(
            JSON.stringify({ code: 'MFA_REQUIRED', message: 'MFA verification required.' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          ),
        expectedCode: 'MFA_REQUIRED',
        expectedMessage: 'MFA verification required.',
      },
      {
        label: 'Unknown 401 with custom code',
        responseFactory: () =>
          new Response(
            JSON.stringify({ code: 'STEP_UP_REQUIRED', message: 'Step-up auth needed.' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          ),
        expectedCode: 'STEP_UP_REQUIRED',
        expectedMessage: 'Step-up auth needed.',
      },
      {
        label: 'Empty-body 401',
        responseFactory: () => new Response('', { status: 401 }),
        expectedCode: 'LOGOUT_REMOTE_FAILED',
      },
    ]

    for (const tc of nonSession401Cases) {
      let refreshCalled = false
      const reqAllNonSession401 = new Request('https://www.365d4u.com/account/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${ACCESS_COOKIE_NAME}=at_active; ${REFRESH_COOKIE_NAME}=rt_active; ${DEVICE_ID_COOKIE_NAME}=did_active_1234567890`,
        },
        body: JSON.stringify({ all_devices: true }),
      })
      const resNonSession = await handleAccountLogout(reqAllNonSession401, {
        env: TEST_ENV,
        fetchImpl: async (input) => {
          if (String(input).endsWith('/store/account/auth/refresh')) {
            refreshCalled = true
            throw new Error(`Must NOT refresh on ${tc.label}`)
          }
          return tc.responseFactory()
        },
      })
      assert.equal(resNonSession.status, 401, `${tc.label}: status must remain 401`)
      assert.equal(refreshCalled, false, `${tc.label}: must not trigger refresh`)
      assert.equal(
        resNonSession.headers.getSetCookie().length,
        0,
        `${tc.label}: must preserve local cookies`
      )
      const bodyNonSession = (await resNonSession.json()) as Record<string, unknown>
      assert.equal(bodyNonSession.ok, false)
      assert.equal(bodyNonSession.local_cleared, false, `${tc.label}: local_cleared must be false`)
      assert.equal(bodyNonSession.remote_revoked, false)
      assert.equal(bodyNonSession.code, tc.expectedCode, `${tc.label}: code mismatch`)
      if (tc.expectedMessage) {
        assert.equal(bodyNonSession.message, tc.expectedMessage)
      }
    }

    // 2. all_devices: true when upstream returns 503 -> 503 + local_cleared: false + does NOT clear cookies
    const reqAll503 = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_ok; ${REFRESH_COOKIE_NAME}=rt_ok; ${DEVICE_ID_COOKIE_NAME}=did_ok_123456789012`,
      },
      body: JSON.stringify({ all_devices: true }),
    })
    const resAll503 = await handleAccountLogout(reqAll503, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Upstream down' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resAll503.status, 503)
    const bodyAll503 = (await resAll503.json()) as Record<string, unknown>
    assert.equal(bodyAll503.ok, false)
    assert.equal(bodyAll503.local_cleared, false)
    assert.equal(bodyAll503.remote_revoked, false)
    assert.equal(bodyAll503.code, 'LOGOUT_REMOTE_FAILED')
    assert.equal(resAll503.headers.getSetCookie().length, 0)

    // 3. Single-device logout when upstream fails -> clears 3 local cookies AND reports 503 LOGOUT_REMOTE_FAILED
    const reqSingle503 = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${REFRESH_COOKIE_NAME}=rt_single_1`,
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resSingle503 = await handleAccountLogout(reqSingle503, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Down' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resSingle503.status, 503)
    const bodySingle503 = (await resSingle503.json()) as Record<string, unknown>
    assert.equal(bodySingle503.ok, false)
    assert.equal(bodySingle503.local_cleared, true)
    assert.equal(bodySingle503.remote_revoked, false)
    assert.equal(bodySingle503.code, 'LOGOUT_REMOTE_FAILED')
    assert.equal(sessionCookiesAfterDraftClear(resSingle503).length, 6)

    // 4. Single-device logout when upstream succeeds -> 200 { ok: true, local_cleared: true, remote_revoked: true }
    const reqSingleOk = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${REFRESH_COOKIE_NAME}=rt_single_2`,
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resSingleOk = await handleAccountLogout(reqSingleOk, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, revoked_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resSingleOk.status, 200)
    const bodySingleOk = (await resSingleOk.json()) as Record<string, unknown>
    assert.deepEqual(bodySingleOk, {
      ok: true,
      local_cleared: true,
      remote_revoked: true,
      revoked_count: 1,
    })
    assert.equal(sessionCookiesAfterDraftClear(resSingleOk).length, 6)
  })

  it('uses { current_device: true } Bearer revocation for AT-only single-device logout and returns already_signed_out when no auth cookies exist', async () => {
    // 1. AT-only single-device logout -> sends Authorization: Bearer <at> + { current_device: true }
    let capturedAuth = ''
    let capturedBody: Record<string, unknown> | null = null
    const reqAtOnlyOk = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_only_valid_jwt`,
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resAtOnlyOk = await handleAccountLogout(reqAtOnlyOk, {
      env: TEST_ENV,
      fetchImpl: async (_input, init) => {
        const headers = new Headers(init?.headers)
        capturedAuth = headers.get('authorization') || ''
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response(JSON.stringify({ ok: true, revoked_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    assert.equal(capturedAuth, 'Bearer at_only_valid_jwt')
    assert.deepEqual(capturedBody, { current_device: true })
    assert.equal(resAtOnlyOk.status, 200)
    assert.deepEqual(await resAtOnlyOk.json(), {
      ok: true,
      local_cleared: true,
      remote_revoked: true,
      revoked_count: 1,
    })
    assert.equal(sessionCookiesAfterDraftClear(resAtOnlyOk).length, 6)

    // 2. AT-only single-device logout when backend returns 401 -> clears local cookies but reports remote_revoked: false
    const reqAtOnly401 = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_only_expired`,
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resAtOnly401 = await handleAccountLogout(reqAtOnly401, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resAtOnly401.status, 401)
    const bodyAtOnly401 = (await resAtOnly401.json()) as Record<string, unknown>
    assert.equal(bodyAtOnly401.ok, false)
    assert.equal(bodyAtOnly401.local_cleared, true)
    assert.equal(bodyAtOnly401.remote_revoked, false)
    assert.equal(sessionCookiesAfterDraftClear(resAtOnly401).length, 6)

    // 3. AT-only single-device logout when backend returns 503 -> clears local cookies and returns 503 remote_revoked: false
    const reqAtOnly503 = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_only_valid_2`,
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resAtOnly503 = await handleAccountLogout(reqAtOnly503, {
      env: TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Service down' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resAtOnly503.status, 503)
    const bodyAtOnly503 = (await resAtOnly503.json()) as Record<string, unknown>
    assert.equal(bodyAtOnly503.ok, false)
    assert.equal(bodyAtOnly503.local_cleared, true)
    assert.equal(bodyAtOnly503.remote_revoked, false)
    assert.equal(sessionCookiesAfterDraftClear(resAtOnly503).length, 6)

    // 4. Neither RT nor AT present -> does NOT call upstream, clears local cookies, returns already_signed_out: true & remote_revoked: false
    let upstreamCalled = false
    const reqNoCookies = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ all_devices: false }),
    })
    const resNoCookies = await handleAccountLogout(reqNoCookies, {
      env: TEST_ENV,
      fetchImpl: async () => {
        upstreamCalled = true
        throw new Error('Upstream MUST NOT be called when neither RT nor AT is present')
      },
    })
    assert.equal(upstreamCalled, false)
    assert.equal(resNoCookies.status, 200)
    const bodyNoCookies = (await resNoCookies.json()) as Record<string, unknown>
    assert.deepEqual(bodyNoCookies, {
      ok: true,
      already_signed_out: true,
      local_cleared: true,
      remote_revoked: false,
      revoked_count: 0,
    })
    assert.equal(sessionCookiesAfterDraftClear(resNoCookies).length, 6)

    // 5. Client logoutAccount() preserves remote_revoked: false & already_signed_out: true faithfully
    const clientRes = await logoutAccount({ all_devices: false }, async () =>
      new Response(JSON.stringify(bodyNoCookies), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    assert.equal(clientRes.ok, true)
    assert.equal(clientRes.already_signed_out, true)
    assert.equal(clientRes.local_cleared, true)
    assert.equal(clientRes.remote_revoked, false)
    assert.equal(clientRes.revoked_count, 0)
  })
})

describe('Phase 4B Client Helpers: Payment Return Resume, Multi-Currency Overview, Address Null Clear, Google 409 & Capture order_id', () => {
  it('enforces zero payment query params in /account/login?next=... and manages d4u_order_return_resume cleanly', () => {
    assert.equal(ORDER_RETURN_LOGIN_PATH, '/account/login?next=%2Fpay%2Freturn%3Fresume%3D1')
    assert.equal(sanitizeAccountNextPath('/account'), '/account')
    assert.equal(
      sanitizeAccountNextPath('/account/custom-orders/co_123'),
      '/account/custom-orders/co_123'
    )
    assert.equal(sanitizeAccountNextPath('/pay/return'), '/pay/return')
    assert.equal(sanitizeAccountNextPath('/pay/return?resume=1'), '/pay/return?resume=1')

    // Any payment parameter on /pay/return MUST be rejected so gateway tokens never leak into /account/login URL
    const rejected = [
      null,
      undefined,
      '',
      '//evil.example.com/phish',
      'https://evil.example.com/account',
      'http://evil.example.com/account',
      'javascript:alert(1)',
      '/account/login',
      '/account/login?next=/account',
      '/account/api/profile',
      '/account/../pay/tok_secret',
      '/pay/secret_card_token',
      '/pay/return?ref=rt_1&target=order&order_id=co_1',
      '/pay/return?token=EC-SECRET&PayerID=PAYER123',
      '/pay/return?resume=1&token=EC-SECRET',
      '/\\evil.example.com',
      '/account\r\nSet-Cookie: evil=1',
    ]
    for (const candidate of rejected) {
      assert.equal(
        sanitizeAccountNextPath(candidate),
        '/account',
        `Expected ${String(candidate)} to fall back to /account`
      )
    }

    // Resume sessionStorage roundtrip + expiration + cleanup
    const storage = createMemoryStorage()
    const t0 = Date.parse('2026-12-10T10:00:00.000Z')
    assert.equal(
      saveOrderReturnResume(
        { intent_id: 'pi_1', ref: 'ref_1', order_id: 'co_1' },
        storage,
        t0
      ),
      true
    )
    assert.ok(storage.getItem(ORDER_RETURN_RESUME_KEY))
    assert.deepEqual(readOrderReturnResume(storage, t0 + 5_000), {
      intent_id: 'pi_1',
      ref: 'ref_1',
      order_id: 'co_1',
      saved_at: t0,
    })
    // Expired after 31 minutes
    assert.equal(readOrderReturnResume(storage, t0 + 31 * 60 * 1000), null)
    // Explicit unconditional clear
    saveOrderReturnResume({ intent_id: 'pi_2', order_id: 'co_2' }, storage, t0)
    clearOrderReturnResume(undefined, storage)
    assert.equal(readOrderReturnResume(storage, t0), null)

    // Transaction-matched clear: unrelated card/order completion MUST NOT wipe another pending resume
    saveOrderReturnResume(
      { intent_id: 'pi_order_A', ref: 'ref_order_A', order_id: 'co_order_A' },
      storage,
      t0
    )
    // Different card payment completes
    assert.equal(
      clearOrderReturnResume({ intentId: 'pi_card_B', ref: 'ref_card_B' }, storage),
      false
    )
    assert.equal(readOrderReturnResume(storage, t0)?.intent_id, 'pi_order_A')
    // Second intent on same order completes
    assert.equal(
      clearOrderReturnResume(
        { intentId: 'pi_order_A_second', ref: 'ref_order_A_second', orderId: 'co_order_A' },
        storage
      ),
      false
    )
    assert.equal(readOrderReturnResume(storage, t0)?.intent_id, 'pi_order_A')
    // Matching transaction completes -> cleared
    assert.equal(
      clearOrderReturnResume({ intentId: 'pi_order_A', ref: 'ref_order_A', orderId: 'co_order_A' }, storage),
      true
    )
    assert.equal(readOrderReturnResume(storage, t0), null)

    // Write-failure degradation: quota/private mode error clears stale key and degrades to /account/custom-orders (NEVER ?resume=1)
    const staleMap = new Map<string, string>()
    staleMap.set(
      ORDER_RETURN_RESUME_KEY,
      JSON.stringify({
        intent_id: 'pi_stale_previous',
        ref: 'ref_stale',
        order_id: 'co_stale',
        saved_at: t0,
      })
    )
    const quotaFailingStorage: StorageLike = {
      getItem: (k) => (staleMap.has(k) ? staleMap.get(k)! : null),
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: (k) => {
        staleMap.delete(k)
      },
    }
    const fallbackAction = prepareOrderReturnAuthAction(
      { intent_id: 'pi_new_tx', ref: 'ref_new_tx', order_id: 'co_new_tx' },
      quotaFailingStorage,
      t0
    )
    assert.equal(fallbackAction.saved, false)
    assert.equal(fallbackAction.loginHref, ORDER_RETURN_FALLBACK_LOGIN_PATH)
    assert.equal(fallbackAction.loginHref.includes('resume=1'), false)
    assert.equal(staleMap.has(ORDER_RETURN_RESUME_KEY), false, 'Stale resume key MUST be removed on write failure')

    // Normal storage write returns ?resume=1 login link
    const okAction = prepareOrderReturnAuthAction(
      { intent_id: 'pi_ok_tx', ref: 'ref_ok_tx', order_id: 'co_ok_tx' },
      storage,
      t0
    )
    assert.equal(okAction.saved, true)
    assert.equal(okAction.loginHref, ORDER_RETURN_LOGIN_PATH)
    assert.equal(readOrderReturnResume(storage, t0)?.intent_id, 'pi_ok_tx')
  })

  it('groups multi-currency overview balances without mixing currencies or mislabeling EUR as USD', () => {
    const multi = resolveOverviewUnpaidBalances({
      active_count: 2,
      pending_review_count: 1,
      unpaid_balances_by_currency: [
        { currency_code: 'eur', amount_cents: 50000 },
        { currency_code: 'USD', amount_cents: 120000 },
        { currency_code: 'GBP', amount_cents: 0 },
      ],
    })
    assert.deepEqual(multi, [
      { currency_code: 'EUR', amount_cents: 50000 },
      { currency_code: 'USD', amount_cents: 120000 },
    ])

    const empty = resolveOverviewUnpaidBalances({
      active_count: 1,
      pending_review_count: 0,
      unpaid_balance_cents: 0,
      unpaid_balances_by_currency: [],
    })
    assert.deepEqual(empty, [])
  })

  it('sends explicit null for cleared optional address fields while omitting untouched blanks', () => {
    const original: AccountAddress = {
      id: 'addr_1',
      address_name: 'Office',
      first_name: 'Aria',
      last_name: 'Chen',
      company: '365D4U Studio',
      address_1: '725 Fifth Ave',
      address_2: 'Suite 1400',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+1 212 555 0194',
      is_default_shipping: true,
      is_default_billing: false,
    }

    const patch = buildAddressEditPayload(original, {
      address_name: '', // cleared -> null
      first_name: 'Aria',
      last_name: '', // cleared -> null
      company: '', // cleared -> null
      address_1: '725 Fifth Ave',
      address_2: '   ', // cleared -> null
      city: 'New York',
      province: 'NY',
      postal_code: '', // cleared -> null
      country_code: 'US',
      phone: '', // cleared -> null
      is_default_shipping: true,
      is_default_billing: false,
    })

    const cleaned = cleanAddressUpdatePayload(patch)
    assert.equal(cleaned.address_name, null)
    assert.equal(cleaned.last_name, null)
    assert.equal(cleaned.company, null)
    assert.equal(cleaned.address_2, null)
    assert.equal(cleaned.postal_code, null)
    assert.equal(cleaned.phone, null)
    assert.equal(cleaned.first_name, 'Aria')
    assert.equal(cleaned.province, 'NY')

    // Previously empty field left blank is NOT sent as null
    const originalWithBlanks: AccountAddress = {
      ...original,
      company: null,
      address_2: null,
    }
    const patch2 = buildAddressEditPayload(originalWithBlanks, {
      address_name: 'Office',
      first_name: 'Aria',
      last_name: 'Chen',
      company: '',
      address_1: '725 Fifth Ave',
      address_2: '',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+1 212 555 0194',
      is_default_shipping: true,
      is_default_billing: false,
    })
    assert.equal('company' in patch2, false)
    assert.equal('address_2' in patch2, false)
  })

  it('forwards optional 6-digit OTP code in loginWithGoogleIdToken for 409 second-step verification', async () => {
    let sentBody: Record<string, unknown> | null = null
    const mockFetch: typeof fetch = async (input, init) => {
      assert.equal(String(input), '/account/api/auth/google')
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          authenticated: true,
          customer: { id: 'cus_g1', email: 'owner@custom-domain.com' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    await loginWithGoogleIdToken(
      { id_token: 'google_id_tok', code: '12 34-56', device_label: 'Chrome (Desktop)' },
      mockFetch
    )
    assert.deepEqual(sentBody, {
      id_token: 'google_id_tok',
      code: '123456',
      device_label: 'Chrome (Desktop)',
    })
  })

  it('handlePasswordUpdate rejects client keep_current_device/keep_refresh_token and always injects keep_current_device: true', async () => {
    // Reject browser-supplied keep_current_device
    const badKeepReq = new Request('https://www.365d4u.com/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_1`,
      },
      body: JSON.stringify({
        current_password: 'OldPassword1',
        new_password: 'NewPassword2',
        keep_current_device: false,
      }),
    })
    const badRes = await handlePasswordUpdate(badKeepReq, { env: TEST_ENV })
    assert.equal(badRes.status, 400)

    // Reject browser-supplied keep_refresh_token
    const badRtReq = new Request('https://www.365d4u.com/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_1`,
      },
      body: JSON.stringify({
        current_password: 'OldPassword1',
        new_password: 'NewPassword2',
        keep_refresh_token: 'rt_spoofed',
      }),
    })
    assert.equal((await handlePasswordUpdate(badRtReq, { env: TEST_ENV })).status, 400)

    // Valid request injects keep_current_device: true and refreshes once on expired AT (401 Unauthorized)
    const sentBodies: Record<string, unknown>[] = []
    let passwordAttempts = 0
    let refreshAttempts = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      if (url.endsWith('/store/account/auth/refresh')) {
        refreshAttempts += 1
        assert.equal(body.refresh_token, 'rt_old_pw_1')
        assert.equal(body.device_id, 'did_pw_device_1234567890')
        return new Response(
          JSON.stringify({
            access_token: 'at_fresh_pw_2',
            refresh_token: 'rt_fresh_pw_2',
            expires_in: 900,
            refresh_expires_at: '2027-01-01T00:00:00.000Z',
            customer: { id: 'cus_1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/store/account/password')) {
        passwordAttempts += 1
        sentBodies.push(body)
        if (passwordAttempts === 1) {
          return new Response(JSON.stringify({ message: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, revoked_count: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const okReq = new Request('https://www.365d4u.com/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_expired; ${REFRESH_COOKIE_NAME}=rt_old_pw_1; ${DEVICE_ID_COOKIE_NAME}=did_pw_device_1234567890`,
      },
      body: JSON.stringify({
        current_password: 'OldPassword1',
        new_password: 'NewPassword2',
      }),
    })
    const okRes = await handlePasswordUpdate(okReq, {
      env: TEST_ENV,
      fetchImpl: mockFetch,
    })
    assert.equal(okRes.status, 200)
    assert.equal(refreshAttempts, 1)
    assert.equal(passwordAttempts, 2)
    assert.deepEqual(sentBodies[0], {
      current_password: 'OldPassword1',
      new_password: 'NewPassword2',
      keep_current_device: true,
    })
    assert.deepEqual(sentBodies[1], {
      current_password: 'OldPassword1',
      new_password: 'NewPassword2',
      keep_current_device: true,
    })
  })

  it('nested single-order capture handler passes { order_id } to upstream Medusa for ownership consistency', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> | null = null

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          tranche_id: 'tr_bff_1',
          order: { id: 'co_order_1', order_no: 'CO-1' },
          remaining_balance_cents: 0,
          is_fully_paid: true,
          highest_threshold_met_stage_no: 4,
          tracking_purchases: [
            {
              event_id: 'cst_pay_tr_bff_1',
              value_cents: 25000,
              currency: 'USD',
              content_ids: ['CUSTOM-1'],
              captured_at: '2026-12-21T12:00:00.000Z',
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    const req = new Request(
      'https://www.365d4u.com/account/api/custom-orders/co_order_1/payment-intents/pi_intent_9/capture',
      {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${ACCESS_COOKIE_NAME}=at_ok_1`,
        },
        body: '{}',
      }
    )

    const res = await handleOrderPaymentIntentCapture(
      req,
      { id: 'co_order_1', intentId: 'pi_intent_9' },
      { env: TEST_ENV, fetchImpl: mockFetch }
    )
    assert.equal(res.status, 200)
    assert.equal(
      capturedUrl,
      'http://medusa.internal:9000/store/custom-orders/payment-intents/pi_intent_9/capture'
    )
    assert.deepEqual(capturedBody, { order_id: 'co_order_1' })
    const captureJson = (await res.json()) as { tracking_purchases?: unknown[] }
    assert.deepEqual(captureJson.tracking_purchases, [
      {
        event_id: 'cst_pay_tr_bff_1',
        value_cents: 25000,
        currency: 'USD',
        content_ids: ['CUSTOM-1'],
        captured_at: '2026-12-21T12:00:00.000Z',
      },
    ])
  })

  it('enforces password policy, normalizes OTP codes, maps errors, and preserves /pay/[token] isolation', () => {
    assert.equal(validateAccountPassword('Abcdef12').valid, true)
    assert.equal(validateAccountPassword('Jewelry2026!').valid, true)
    assert.equal(validateAccountPassword('short1A').valid, false)
    assert.equal(validateAccountPassword('lettersonly').valid, false)
    assert.equal(validateAccountPassword('12345678').valid, false)
    assert.equal(validateAccountPassword('A'.repeat(128) + '1').valid, false)
    assert.equal(validateAccountPassword('Valid123\0').valid, false)

    assert.equal(normalizeOtpCode(' 12-34 5678 '), '123456')
    assert.equal(isValidAccountEmail('Client@365d4u.com'), true)
    assert.equal(isValidAccountEmail('Name <a@b.com>'), false)

    const credErr = describeAccountError(
      new StoreApiError(401, 'INVALID_CREDENTIALS', 'Bad')
    )
    assert.match(credErr, /Invalid email or password/i)
    assert.equal(/wordpress|legacy/i.test(credErr), false)

    const pwVerifyErr = describeAccountError(
      new StoreApiError(403, 'PASSWORD_EMAIL_VERIFICATION_REQUIRED', 'Verify first')
    )
    assert.match(pwVerifyErr, /Forgot password/i)

    const rateErr = describeAccountError(
      new StoreApiError(429, 'RATE_LIMITED', 'Slow down', undefined, 45)
    )
    assert.match(rateErr, /45 seconds/)

    const webRoot = path.resolve(import.meta.dirname, '..')
    const isolatedFiles = [
      'src/components/layout/SiteHeader.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/app/pay/[token]/page.tsx',
      'src/app/pay/page.tsx',
      'src/app/pay/callback/route.ts',
    ]
    // CardCheckoutClient performs a read-only same-origin session check solely to
    // prefill a signed-in shopper's own email input; it still NEVER touches auth
    // cookies or sends customer credentials to /store/payment-cards/*.
    const zeroSessionProbeFiles = isolatedFiles.filter(
      (f) => f !== 'src/components/CardCheckoutClient.tsx'
    )

    for (const relPath of isolatedFiles) {
      const content = readFileSync(path.join(webRoot, relPath), 'utf8')
      if (zeroSessionProbeFiles.includes(relPath)) {
        assert.equal(
          content.includes('fetchAccountSession'),
          false,
          `${relPath} must NEVER call fetchAccountSession`
        )
      }
      assert.equal(
        content.includes('d4u_cust_at'),
        false,
        `${relPath} must NEVER touch auth cookies`
      )
      assert.equal(
        content.includes('d4u_cust_rt'),
        false,
        `${relPath} must NEVER touch refresh cookies`
      )
      assert.equal(
        content.includes('d4u_cust_did'),
        false,
        `${relPath} must NEVER touch device cookies`
      )
      assert.equal(
        content.includes('customer-emailpass'),
        false,
        `${relPath} must NEVER reference legacy emailpass`
      )
    }
  })
})
