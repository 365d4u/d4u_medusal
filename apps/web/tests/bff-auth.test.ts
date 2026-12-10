import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  ACCESS_COOKIE_NAME,
  AUTH_COOKIE_PATH,
  buildAuthSetCookieHeaders,
  buildClearAuthSetCookieHeaders,
  computeRefreshCookieMaxAge,
  handlePublicAuthIssue,
  isSecureCookieRequest,
  parsePaginationQuery,
  proxyAuthenticatedMedusa,
  readAuthCookies,
  REFRESH_COOKIE_NAME,
  REFRESH_EXP_COOKIE_NAME,
  REFRESH_FAMILY_TTL_SECONDS,
  refreshWithSingleFlight,
  resetBffRefreshStateForTests,
  validateMutationRequest,
  validatePathId,
} from '../src/lib/bff-auth.ts'
import {
  describeAccountError,
  isValidAccountEmail,
  normalizeOtpCode,
  sanitizeAccountNextPath,
  validateAccountPassword,
} from '../src/lib/account-api.ts'
import { StoreApiError } from '../src/lib/store-api.ts'

const TEST_ENV: Record<string, string> = {
  MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_bff_123',
  NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
}

describe('Phase 4B BFF Cookie security & 30-day family ceiling preservation', () => {
  it('scopes all 3 auth cookies strictly to Path=/account with HttpOnly, SameSite=Lax, and enforces Secure outside local HTTP', () => {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z')
    const headers = buildAuthSetCookieHeaders(
      {
        access_token: 'at_secret_123',
        refresh_token: 'rt_secret_456',
        expires_in: 900,
      },
      { secure: true, existingFamilyExpMs: null, nowMs }
    )

    assert.equal(headers.length, 3)
    for (const h of headers) {
      assert.match(h, /Path=\/account(?:;|$)/)
      assert.equal(h.includes('Path=/;'), false, 'Cookie Path must NEVER be /')
      assert.match(h, /HttpOnly/)
      assert.match(h, /SameSite=Lax/)
      assert.match(h, /Secure/)
    }

    assert.ok(headers[0].startsWith(`${ACCESS_COOKIE_NAME}=at_secret_123;`))
    assert.match(headers[0], /Max-Age=900/)
    assert.ok(headers[1].startsWith(`${REFRESH_COOKIE_NAME}=rt_secret_456;`))
    assert.match(headers[1], new RegExp(`Max-Age=${REFRESH_FAMILY_TTL_SECONDS}`))
    assert.ok(
      headers[2].startsWith(
        `${REFRESH_EXP_COOKIE_NAME}=${nowMs + REFRESH_FAMILY_TTL_SECONDS * 1000};`
      )
    )

    // Secure flag rules: false ONLY for direct http://localhost or http://127.0.0.1 without x-forwarded-proto: https
    assert.equal(
      isSecureCookieRequest(
        new Request('http://localhost:3001/account/api/auth/session')
      ),
      false
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('http://127.0.0.1:3001/account/api/auth/session')
      ),
      false
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('http://localhost:3001/account/api/auth/session', {
          headers: { 'x-forwarded-proto': 'https' },
        })
      ),
      true
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('https://www.365d4u.com/account/api/auth/session')
      ),
      true
    )
    assert.equal(
      isSecureCookieRequest(
        new Request('http://www.365d4u.com/account/api/auth/session')
      ),
      true
    )
    assert.equal(AUTH_COOKIE_PATH, '/account')
  })

  it('preserves the original 30-day family expiration ceiling across refresh rotations and clears all 3 cookies cleanly', () => {
    const initialMs = Date.parse('2026-12-01T00:00:00.000Z')
    const familyExpMs = initialMs + REFRESH_FAMILY_TTL_SECONDS * 1000
    const tenDaysLaterMs = initialMs + 10 * 24 * 60 * 60 * 1000

    const remaining = computeRefreshCookieMaxAge(familyExpMs, tenDaysLaterMs)
    assert.equal(remaining.familyExpMs, familyExpMs)
    assert.equal(remaining.maxAgeSeconds, 20 * 24 * 60 * 60)

    const rotatedCookies = buildAuthSetCookieHeaders(
      { access_token: 'at_2', refresh_token: 'rt_2', expires_in: 900 },
      { secure: true, existingFamilyExpMs: familyExpMs, nowMs: tenDaysLaterMs }
    )
    assert.match(rotatedCookies[1], new RegExp(`Max-Age=${20 * 24 * 60 * 60}`))
    assert.ok(
      rotatedCookies[2].startsWith(`${REFRESH_EXP_COOKIE_NAME}=${familyExpMs};`)
    )

    // Tampered future exp cookie cannot extend past 30 days from now
    const tamperedFarFuture = tenDaysLaterMs + 90 * 24 * 60 * 60 * 1000
    const capped = computeRefreshCookieMaxAge(tamperedFarFuture, tenDaysLaterMs)
    assert.equal(capped.maxAgeSeconds, REFRESH_FAMILY_TTL_SECONDS)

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
})

describe('Phase 4B BFF CSRF / Origin & input boundary validation', () => {
  it('rejects cross-origin, null, missing Origin/Referer, and non-JSON Content-Type on mutating requests', () => {
    const evilOriginReq = new Request(
      'https://www.365d4u.com/account/api/auth/logout',
      {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
        },
      }
    )
    const evilRes = validateMutationRequest(evilOriginReq, { env: TEST_ENV })
    assert.ok(evilRes)
    assert.equal(evilRes.status, 403)
    assert.equal(evilRes.headers.get('Cache-Control'), 'no-store')

    const nullOriginReq = new Request(
      'http://localhost:3001/account/api/auth/logout',
      {
        method: 'POST',
        headers: { Origin: 'null', 'Content-Type': 'application/json' },
      }
    )
    assert.equal(validateMutationRequest(nullOriginReq)?.status, 403)

    const missingHeadersReq = new Request(
      'http://localhost:3001/account/api/auth/logout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }
    )
    assert.equal(validateMutationRequest(missingHeadersReq)?.status, 403)

    const formContentTypeReq = new Request(
      'http://localhost:3001/account/api/auth/logout',
      {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3001',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    )
    assert.equal(validateMutationRequest(formContentTypeReq)?.status, 415)

    // Same-origin Origin passes
    const validOriginReq = new Request(
      'http://localhost:3001/account/api/auth/logout',
      {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3001',
          'Content-Type': 'application/json; charset=utf-8',
        },
      }
    )
    assert.equal(validateMutationRequest(validOriginReq), null)

    // Reverse-proxy forwarded host + proto passes
    const proxiedReq = new Request(
      'http://127.0.0.1:3001/account/api/profile',
      {
        method: 'PATCH',
        headers: {
          host: '127.0.0.1:3001',
          'x-forwarded-host': 'www.365d4u.com',
          'x-forwarded-proto': 'https',
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
      }
    )
    assert.equal(validateMutationRequest(proxiedReq, { env: TEST_ENV }), null)

    // Referer fallback when Origin is omitted passes for same-origin DELETE without JSON body
    const deleteRefererReq = new Request(
      'http://localhost:3001/account/api/addresses/addr_1',
      {
        method: 'DELETE',
        headers: {
          Referer: 'http://localhost:3001/account/addresses',
        },
      }
    )
    assert.equal(
      validateMutationRequest(deleteRefererReq, { requireJson: false }),
      null
    )
  })

  it('validates path IDs against traversal and bounds pagination query params', () => {
    assert.equal(validatePathId('addr_01ABC-xyz', 'addressId').ok, true)
    assert.equal(validatePathId('../admin', 'addressId').ok, false)
    assert.equal(validatePathId('id/with/slash', 'id').ok, false)
    assert.equal(validatePathId('id%2f..', 'id').ok, false)
    assert.equal(validatePathId('', 'id').ok, false)

    assert.equal(
      parsePaginationQuery(new URLSearchParams('limit=20&offset=40')).ok,
      true
    )
    assert.equal(
      parsePaginationQuery(new URLSearchParams('limit=51')).ok,
      false
    )
    assert.equal(
      parsePaginationQuery(new URLSearchParams('limit=0')).ok,
      false
    )
    assert.equal(
      parsePaginationQuery(new URLSearchParams('offset=-1')).ok,
      false
    )
    assert.equal(
      parsePaginationQuery(new URLSearchParams('limit=10&evil=1')).ok,
      false
    )
  })
})

describe('Phase 4B Single-Flight Refresh, zero token leakage, and transparent keep_refresh_token rotation', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
  })

  it('deduplicates concurrent refreshes for the same refresh_token into 1 upstream call and shares the rotated pair', async () => {
    let refreshCalls = 0
    let resolveUpstream!: (res: Response) => void
    const deferredFetch: typeof fetch = (input) => {
      assert.ok(String(input).endsWith('/store/account/auth/refresh'))
      refreshCalls += 1
      return new Promise<Response>((resolve) => {
        resolveUpstream = resolve
      })
    }

    const req = new Request('http://localhost:3001/account/api/profile')
    const nowMs = Date.parse('2026-12-10T12:00:00.000Z')
    const initialExp = nowMs + 15 * 24 * 60 * 60 * 1000

    const p1 = refreshWithSingleFlight('rt_concurrent_1', initialExp, req, {
      fetchImpl: deferredFetch,
      env: TEST_ENV,
      nowMs: () => nowMs,
    })
    const p2 = refreshWithSingleFlight('rt_concurrent_1', initialExp, req, {
      fetchImpl: deferredFetch,
      env: TEST_ENV,
      nowMs: () => nowMs,
    })

    assert.equal(
      refreshCalls,
      1,
      'Concurrent requests must trigger strictly 1 upstream refresh'
    )

    resolveUpstream(
      new Response(
        JSON.stringify({
          access_token: 'at_rotated_1',
          refresh_token: 'rt_rotated_1',
          token_type: 'Bearer',
          expires_in: 900,
          customer: { id: 'cus_1', email: 'vip@365d4u.com' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    if (r1.ok && r2.ok) {
      assert.equal(r1.access_token, 'at_rotated_1')
      assert.equal(r2.access_token, 'at_rotated_1')
      assert.equal(r1.refresh_token, 'rt_rotated_1')
      assert.equal(r2.refresh_token, 'rt_rotated_1')
      assert.equal(r1.familyExpMs, initialExp)
    }

    // Subsequent call within 8s window reuses cached success without replaying old rt_concurrent_1
    const r3 = await refreshWithSingleFlight('rt_concurrent_1', initialExp, req, {
      fetchImpl: deferredFetch,
      env: TEST_ENV,
      nowMs: () => nowMs + 3_000,
    })
    assert.equal(refreshCalls, 1)
    assert.equal(r3.ok, true)
  })

  it('never caches failed refreshes, never retries old refresh_token on 5xx, and clears cookies on 401 SESSION_REVOKED', async () => {
    let calls = 0
    const mockFetch: typeof fetch = async () => {
      calls += 1
      if (calls === 1) {
        return new Response(JSON.stringify({ code: 'ACCOUNT_UNAVAILABLE' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ code: 'SESSION_REVOKED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const req = new Request('http://localhost:3001/account/api/profile', {
      headers: {
        Cookie: `${REFRESH_COOKIE_NAME}=rt_failing_1`,
      },
    })

    // First call hits 503: must NOT auto-retry, must NOT clear cookies, must NOT cache failure
    const res503 = await proxyAuthenticatedMedusa(req, {
      method: 'GET',
      upstreamPath: '/store/account/profile',
      fetchImpl: mockFetch,
      env: TEST_ENV,
    })
    assert.equal(calls, 1)
    assert.equal(res503.status, 503)
    assert.equal(res503.headers.getSetCookie().length, 0)

    // Second call hits 401 SESSION_REVOKED: must immediately clear all 3 cookies
    const res401 = await proxyAuthenticatedMedusa(req, {
      method: 'GET',
      upstreamPath: '/store/account/profile',
      fetchImpl: mockFetch,
      env: TEST_ENV,
    })
    assert.equal(calls, 2)
    assert.equal(res401.status, 401)
    const body = (await res401.json()) as Record<string, unknown>
    assert.equal(body.code, 'SESSION_REVOKED')
    const setCookies = res401.headers.getSetCookie()
    assert.equal(setCookies.length, 3)
    for (const c of setCookies) {
      assert.match(c, /Max-Age=0/)
      assert.match(c, /Path=\/account/)
    }
  })

  it('handlePublicAuthIssue sets 3 HttpOnly cookies and NEVER leaks access_token or refresh_token in response JSON', async () => {
    const req = new Request('https://www.365d4u.com/account/api/auth/otp/verify', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'vip@365d4u.com',
        code: '123456',
      }),
    })

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: 'super_secret_access_jwt',
          refresh_token: 'super_secret_refresh_tok',
          token_type: 'Bearer',
          expires_in: 900,
          customer: {
            id: 'cus_99',
            email: 'vip@365d4u.com',
            first_name: 'Aria',
            last_name: null,
            phone: null,
            has_password: false,
            linked_providers: [],
            active_session_count: 1,
            custom_orders_summary: {
              active_count: 0,
              pending_review_count: 0,
              unpaid_balance_cents: 0,
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    const res = await handlePublicAuthIssue(
      req,
      '/store/account/auth/otp/verify',
      ['email', 'code', 'first_name', 'last_name', 'device_label'],
      { fetchImpl: mockFetch, env: TEST_ENV }
    )

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Cache-Control'), 'no-store')
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer')
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff')

    const rawText = await res.text()
    assert.equal(rawText.includes('super_secret_access_jwt'), false)
    assert.equal(rawText.includes('super_secret_refresh_tok'), false)
    assert.equal(rawText.includes('access_token'), false)
    assert.equal(rawText.includes('refresh_token'), false)

    const json = JSON.parse(rawText) as Record<string, unknown>
    assert.equal(json.authenticated, true)
    assert.equal((json.customer as Record<string, unknown>).id, 'cus_99')

    const cookies = res.headers.getSetCookie()
    assert.equal(cookies.length, 3)
    assert.ok(cookies.some((c) => c.includes(`${ACCESS_COOKIE_NAME}=super_secret_access_jwt`)))
    assert.ok(cookies.some((c) => c.includes(`${REFRESH_COOKIE_NAME}=super_secret_refresh_tok`)))
    for (const c of cookies) {
      assert.match(c, /HttpOnly/)
      assert.match(c, /SameSite=Lax/)
      assert.match(c, /Path=\/account/)
      assert.match(c, /Secure/)
    }
  })

  it('refreshes on 401 and updates keep_refresh_token to the newly rotated refresh token for POST /account/api/password', async () => {
    const sentBodies: Record<string, unknown>[] = []
    const sentAuthHeaders: string[] = []
    let passwordAttempts = 0

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const headers = (init?.headers ?? {}) as Record<string, string>

      if (url.endsWith('/store/account/auth/refresh')) {
        assert.equal(body.refresh_token, 'rt_old_1')
        return new Response(
          JSON.stringify({
            access_token: 'at_fresh_2',
            refresh_token: 'rt_fresh_2',
            token_type: 'Bearer',
            expires_in: 900,
            customer: { id: 'cus_1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.endsWith('/store/account/password')) {
        passwordAttempts += 1
        sentBodies.push(body)
        sentAuthHeaders.push(headers.Authorization)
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

      throw new Error(`Unexpected upstream URL: ${url}`)
    }

    const req = new Request('http://localhost:3001/account/api/password', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:3001',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_expired_1; ${REFRESH_COOKIE_NAME}=rt_old_1`,
      },
    })

    const res = await proxyAuthenticatedMedusa(req, {
      method: 'POST',
      upstreamPath: '/store/account/password',
      buildBody: ({ refreshToken }) => ({
        current_password: 'OldPassword1',
        new_password: 'NewPassword2',
        ...(refreshToken ? { keep_refresh_token: refreshToken } : {}),
      }),
      fetchImpl: mockFetch,
      env: TEST_ENV,
    })

    assert.equal(res.status, 200)
    assert.equal(passwordAttempts, 2)
    assert.equal(sentAuthHeaders[0], 'Bearer at_expired_1')
    assert.equal(sentAuthHeaders[1], 'Bearer at_fresh_2')
    assert.equal(sentBodies[0].keep_refresh_token, 'rt_old_1')
    assert.equal(
      sentBodies[1].keep_refresh_token,
      'rt_fresh_2',
      'keep_refresh_token MUST be updated to the rotated refresh token after 401 refresh'
    )
    const setCookies = res.headers.getSetCookie()
    assert.equal(setCookies.length, 3)
    assert.ok(setCookies.some((c) => c.includes(`${REFRESH_COOKIE_NAME}=rt_fresh_2`)))

    // Cookie reader parses both tokens and family exp safely
    const parsedCookies = readAuthCookies(
      new Request('http://localhost:3001/account/api/profile', {
        headers: {
          Cookie: `${ACCESS_COOKIE_NAME}=a%2Bb; ${REFRESH_COOKIE_NAME}=rt_xyz; ${REFRESH_EXP_COOKIE_NAME}=1799000000000`,
        },
      })
    )
    assert.equal(parsedCookies.accessToken, 'a+b')
    assert.equal(parsedCookies.refreshToken, 'rt_xyz')
    assert.equal(parsedCookies.refreshExpMs, 1799000000000)
  })
})

describe('Phase 4B client validators, open-redirect defenses, and /pay/[token] isolation', () => {
  it('enforces password policy (8-128 Unicode code points, letter + digit, no NUL)', () => {
    assert.equal(validateAccountPassword('Abcdef12').valid, true)
    assert.equal(validateAccountPassword('Jewelry2026!').valid, true)
    assert.equal(validateAccountPassword('short1A').valid, false)
    assert.equal(validateAccountPassword('lettersonly').valid, false)
    assert.equal(validateAccountPassword('12345678').valid, false)
    assert.equal(validateAccountPassword('A'.repeat(128) + '1').valid, false)
    assert.equal(validateAccountPassword('Valid123\0').valid, false)
  })

  it('sanitizeAccountNextPath allows only /account/* (non-login/non-api) and /pay/return, blocking all open redirects', () => {
    assert.equal(sanitizeAccountNextPath('/account'), '/account')
    assert.equal(
      sanitizeAccountNextPath('/account/custom-orders/co_123'),
      '/account/custom-orders/co_123'
    )
    assert.equal(
      sanitizeAccountNextPath('/pay/return?ref=rt_1&target=order&order_id=co_1'),
      '/pay/return?ref=rt_1&target=order&order_id=co_1'
    )

    // Blocked targets fall back safely to /account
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
  })

  it('normalizes OTP codes, validates emails, and maps neutral account errors', () => {
    assert.equal(normalizeOtpCode(' 12-34 5678 '), '123456')
    assert.equal(isValidAccountEmail('Client@365d4u.com'), true)
    assert.equal(isValidAccountEmail('Name <a@b.com>'), false)
    assert.equal(isValidAccountEmail('a@b.com, c@d.com'), false)

    const credErr = describeAccountError(
      new StoreApiError(401, 'INVALID_CREDENTIALS', 'Bad')
    )
    assert.match(credErr, /Invalid email or password/i)
    assert.equal(/wordpress|legacy/i.test(credErr), false)

    const rateErr = describeAccountError(
      new StoreApiError(429, 'RATE_LIMITED', 'Slow down', undefined, 45)
    )
    assert.match(rateErr, /45 seconds/)
  })

  it('guarantees /pay/[token], CardCheckoutClient, and SiteHeader have zero session probes or auth cookie dependencies', () => {
    const webRoot = path.resolve(import.meta.dirname, '..')
    const isolatedFiles = [
      'src/components/layout/SiteHeader.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/app/pay/[token]/page.tsx',
      'src/app/pay/page.tsx',
      'src/app/pay/callback/route.ts',
    ]

    for (const relPath of isolatedFiles) {
      const content = readFileSync(path.join(webRoot, relPath), 'utf8')
      assert.equal(
        content.includes('fetchAccountSession'),
        false,
        `${relPath} must NEVER call fetchAccountSession`
      )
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
        content.includes('customer-emailpass'),
        false,
        `${relPath} must NEVER reference legacy emailpass`
      )
    }
  })
})
