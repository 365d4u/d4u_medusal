import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { guestFavoriteTokenHeader } from '../../../packages/contracts/src/account.ts'
import {
  describeAccountError,
  ensureFavoritesHydrated,
  executePdpWishlistClick,
  fetchAccountSession,
  invalidateWishlistSessionState,
  loginWithAccountPassword,
  loginWithGoogleIdToken,
  logoutAccount,
  mergeGuestFavoritesAfterAuth,
  readWishlistProductState,
  resetAccountAuthEpochForTests,
  resetFavoritesClientStateForTests,
  resetAccountPassword,
  subscribeWishlistProductState,
  updateStorefrontFavorite,
  verifyAccountOtp,
} from '../src/lib/account-api.ts'
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  GUEST_FAVORITE_COOKIE_NAME_INSECURE,
  GUEST_FAVORITE_COOKIE_NAME_SECURE,
  handleGuestFavoritesGet,
  handleGuestFavoritesPost,
  handleStorefrontFavoritesGet,
  handleStorefrontFavoritesPost,
  handleWishlistMergeGuestPost,
} from '../src/lib/guest-favorites-bff.ts'
import { StoreApiError } from '../src/lib/store-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const PROD_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'https://medusa.internal.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item583',
}

const DEV_ENV: Record<string, string> = {
  NODE_ENV: 'development',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_dev_item583',
}

const TOKEN_A = 'a'.repeat(64)
const TOKEN_B = 'b'.repeat(64)
const NOW_MS = Date.parse('2026-12-24T02:00:00.000Z')
const EXPIRES_30D_ISO = '2027-01-23T02:00:00.000Z'
const EXPIRES_30D_SECONDS = 30 * 24 * 60 * 60

function jsonResp(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  })
}

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof hdrs.getSetCookie === 'function') {
    return hdrs.getSetCookie()
  }
  const single = res.headers.get('set-cookie')
  return single ? [single] : []
}

function installMinimalBrowserWindow(t: { after: (fn: () => void) => void }) {
  const storageMap = new Map<string, string>()
  const prevWindow = (globalThis as { window?: unknown }).window
  const fakeWindow = {
    location: { origin: 'https://www.365d4u.com', pathname: '/product/test', href: 'https://www.365d4u.com/product/test' },
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  ;(globalThis as { window?: unknown }).window = fakeWindow
  t.after(() => {
    ;(globalThis as { window?: unknown }).window = prevWindow
  })
  return fakeWindow
}

describe('Item 583 Stage 2: Guest favorites BFF security boundary & cookie contract', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()
  })

  it('enforces same-origin CSRF, application/json Content-Type, strict input validation, and private no-store headers', async () => {
    // 1. Cross-origin rejected with 403 across all mutating endpoints
    for (const [handler, url, body] of [
      [handleGuestFavoritesPost, 'https://www.365d4u.com/account/api/guest-favorites', { product_id: 'prod_1', action: 'save' }],
      [handleStorefrontFavoritesPost, 'https://www.365d4u.com/account/api/favorites', { product_id: 'prod_1', action: 'save' }],
      [handleWishlistMergeGuestPost, 'https://www.365d4u.com/account/api/wishlist/merge-guest', {}],
    ] as const) {
      const res = await handler(
        new Request(url, {
          method: 'POST',
          headers: {
            Origin: 'https://evil.attacker.test',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
        { env: PROD_ENV }
      )
      assert.equal(res.status, 403)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(((await res.json()) as { code?: string }).code, 'FORBIDDEN_ORIGIN')
    }

    // 2. Non-JSON Content-Type rejected with 415
    const nonJson = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: PROD_ENV }
    )
    assert.equal(nonJson.status, 415)
    assert.equal(nonJson.headers.get('cache-control'), 'private, no-store')

    // 3. Invalid inputs rejected with 400 (bad product_id, extra fields, toggle without expected_saved, save with expected_saved)
    for (const badBody of [
      { product_id: '../evil', action: 'save' },
      { product_id: 'prod_1', action: 'toggle' },
      { product_id: 'prod_1', action: 'save', expected_saved: false },
      { product_id: 'prod_1', action: 'save', extra_field: true },
      { product_id: 'prod_1', action: 'share' },
    ]) {
      const res = await handleGuestFavoritesPost(
        new Request('https://www.365d4u.com/account/api/guest-favorites', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(badBody),
        }),
        { env: PROD_ENV }
      )
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badBody)}`)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
      assert.equal(((await res.json()) as { code?: string }).code, 'INVALID_INPUT')
    }

    // 4. merge-guest strictly rejects non-empty payloads (forbids client customer_id or product_ids)
    for (const badMergeBody of [
      { customer_id: 'cus_attacker' },
      { product_ids: ['prod_1'] },
    ]) {
      const res = await handleWishlistMergeGuestPost(
        new Request('https://www.365d4u.com/account/api/wishlist/merge-guest', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: `${ACCESS_COOKIE_NAME}=at_1; ${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
          },
          body: JSON.stringify(badMergeBody),
        }),
        { env: PROD_ENV }
      )
      assert.equal(res.status, 400)
      assert.equal(((await res.json()) as { code?: string }).code, 'INVALID_INPUT')
    }
  })

  it('never forwards browser Origin, Cookie, Referer, or arbitrary headers to Store and forwards trusted client IP', async () => {
    const capturedHeaders: Array<{ url: string; headers: Headers }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      capturedHeaders.push({ url, headers: new Headers(init?.headers) })
      if (url.endsWith('/store/guest-favorites/session')) {
        return jsonResp({ token: TOKEN_A, expires_at: EXPIRES_30D_ISO }, 201)
      }
      if (url.endsWith('/store/guest-favorites') && init?.method === 'POST') {
        return jsonResp({ saved: true, favorites_count: 15, expires_at: EXPIRES_30D_ISO }, 200)
      }
      if (url.endsWith('/store/guest-favorites') && init?.method === 'GET') {
        return jsonResp({ product_ids: ['prod_1'], expires_at: EXPIRES_30D_ISO }, 200)
      }
      if (url.endsWith('/store/customers/me/wishlist/merge-guest')) {
        return jsonResp(
          {
            merged_count: 1,
            product_ids: ['prod_1'],
            counts: [{ product_id: 'prod_1', favorites_count: 15 }],
          },
          200
        )
      }
      return jsonResp({ message: 'Not found' }, 404)
    }

    const commonIncomingHeaders = {
      Origin: 'https://www.365d4u.com',
      Referer: 'https://www.365d4u.com/product/cuban-chain',
      'X-Forwarded-For': '203.0.113.42',
      'X-Real-IP': '203.0.113.42',
      'X-Evil-Header': 'must-not-forward',
      Forwarded: 'for=198.51.100.7',
    }

    // 1. Issue + save
    const postRes = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          ...commonIncomingHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(postRes.status, 200)

    // 2. GET with cookie
    const getRes = await handleGuestFavoritesGet(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'GET',
        headers: {
          ...commonIncomingHeaders,
          Cookie: `${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(getRes.status, 200)

    // 3. Merge with member + guest cookies
    const mergeRes = await handleWishlistMergeGuestPost(
      new Request('https://www.365d4u.com/account/api/wishlist/merge-guest', {
        method: 'POST',
        headers: {
          ...commonIncomingHeaders,
          'Content-Type': 'application/json',
          Cookie: `${ACCESS_COOKIE_NAME}=at_member_1; ${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
        body: JSON.stringify({}),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(mergeRes.status, 200)

    assert.equal(capturedHeaders.length, 4)
    for (const entry of capturedHeaders) {
      assert.equal(entry.headers.get('origin'), null, `${entry.url} must NEVER receive Origin`)
      assert.equal(entry.headers.get('cookie'), null, `${entry.url} must NEVER receive browser Cookie`)
      assert.equal(entry.headers.get('referer'), null, `${entry.url} must NEVER receive Referer`)
      assert.equal(entry.headers.get('x-evil-header'), null, `${entry.url} must NEVER receive arbitrary headers`)
      assert.equal(entry.headers.get('forwarded'), null, `${entry.url} must NEVER receive raw Forwarded header`)
      assert.equal(entry.headers.get('x-publishable-api-key'), 'pk_test_item583')
      assert.equal(entry.headers.get('x-forwarded-for'), '203.0.113.42')
      assert.equal(entry.headers.get('x-real-ip'), '203.0.113.42')
    }
    assert.equal(capturedHeaders[1].headers.get(guestFavoriteTokenHeader), TOKEN_A)
    assert.equal(capturedHeaders[2].headers.get(guestFavoriteTokenHeader), TOKEN_A)
    assert.equal(capturedHeaders[3].headers.get(guestFavoriteTokenHeader), TOKEN_A)
    assert.equal(capturedHeaders[3].headers.get('authorization'), 'Bearer at_member_1')
  })

  it('sets __Host-guest-favorite with Secure/HttpOnly/SameSite=Lax/Path=/ and no Domain on HTTPS, degrades cleanly on local HTTP, rolls expires_at, and never leaks token in JSON', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/store/guest-favorites/session')) {
        return jsonResp({ token: TOKEN_A, expires_at: EXPIRES_30D_ISO }, 201)
      }
      if (url.endsWith('/store/guest-favorites') && init?.method === 'POST') {
        return jsonResp({ saved: true, favorites_count: 88, expires_at: EXPIRES_30D_ISO }, 200)
      }
      return jsonResp({ message: 'Not found' }, 404)
    }

    // HTTPS / Production
    const prodRes = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(prodRes.status, 200)
    assert.equal(prodRes.headers.get('cache-control'), 'private, no-store')
    const prodText = await prodRes.text()
    assert.equal(prodText.includes(TOKEN_A), false, 'response JSON must NEVER contain raw guest token')
    const prodBody = JSON.parse(prodText) as Record<string, unknown>
    assert.equal('token' in prodBody, false)
    assert.equal(prodBody.saved, true)
    assert.equal(prodBody.favorites_count, 88)

    const prodCookies = getSetCookies(prodRes)
    assert.equal(prodCookies.length, 1)
    const prodCookie = prodCookies[0]
    assert.ok(prodCookie.startsWith(`${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A};`))
    assert.match(prodCookie, /Path=\//)
    assert.match(prodCookie, /HttpOnly/)
    assert.match(prodCookie, /SameSite=Lax/)
    assert.match(prodCookie, /Secure/)
    assert.match(prodCookie, new RegExp(`Max-Age=${EXPIRES_30D_SECONDS}`))
    assert.doesNotMatch(prodCookie, /Domain=/i, '__Host- cookie MUST omit Domain')

    // Local HTTP dev fallback
    const devRes = await handleGuestFavoritesPost(
      new Request('http://localhost:3001/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Host: 'localhost:3001',
          Origin: 'http://localhost:3001',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: DEV_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(devRes.status, 200)
    const devCookies = getSetCookies(devRes)
    assert.equal(devCookies.length, 1)
    assert.ok(devCookies[0].startsWith(`${GUEST_FAVORITE_COOKIE_NAME_INSECURE}=${TOKEN_A};`))
    assert.match(devCookies[0], /HttpOnly/)
    assert.match(devCookies[0], /SameSite=Lax/)
    assert.doesNotMatch(devCookies[0], /;\s*Secure\b/)

    // HTTPS must NOT accept non-prefixed fallback cookie (prevents cookie tossing)
    let upstreamCalled = false
    const tossedRes = await handleGuestFavoritesGet(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'GET',
        headers: {
          Cookie: `${GUEST_FAVORITE_COOKIE_NAME_INSECURE}=${TOKEN_A}`,
        },
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () => {
          upstreamCalled = true
          return jsonResp({}, 500)
        },
      }
    )
    assert.equal(tossedRes.status, 200)
    assert.equal(upstreamCalled, false)
    assert.deepEqual(await tossedRes.json(), { product_ids: [] })
  })

  it('never issues a guest token on cookieless GET or cookieless remove', async () => {
    let upstreamCalls = 0
    const mockFetch: typeof fetch = async () => {
      upstreamCalls += 1
      return jsonResp({}, 500)
    }

    const guestGet = await handleGuestFavoritesGet(
      new Request('https://www.365d4u.com/account/api/guest-favorites'),
      { env: PROD_ENV, fetchImpl: mockFetch }
    )
    assert.equal(guestGet.status, 200)
    assert.equal(guestGet.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(await guestGet.json(), { product_ids: [] })
    assert.deepEqual(getSetCookies(guestGet), [])

    const unifiedGet = await handleStorefrontFavoritesGet(
      new Request('https://www.365d4u.com/account/api/favorites'),
      { env: PROD_ENV, fetchImpl: mockFetch }
    )
    assert.equal(unifiedGet.status, 200)
    assert.equal(unifiedGet.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(await unifiedGet.json(), {
      mode: 'guest',
      product_ids: [],
      has_guest_session: false,
    })
    assert.deepEqual(getSetCookies(unifiedGet), [])

    const removeNoCookie = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'remove' }),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch }
    )
    assert.equal(removeNoCookie.status, 401)
    assert.equal(((await removeNoCookie.json()) as { code?: string }).code, 'INVALID_GUEST_TOKEN')
    assert.equal(upstreamCalls, 0, 'cookieless GET and remove must make ZERO upstream calls')
  })

  it('never rotates or clears the guest cookie on 429 RATE_LIMITED, and clears only on 401 INVALID_GUEST_TOKEN without silent re-issue', async () => {
    let sessionIssueCalls = 0
    let mode: '429' | '401' = '429'

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/store/guest-favorites/session')) {
        sessionIssueCalls += 1
        return jsonResp({ token: TOKEN_B, expires_at: EXPIRES_30D_ISO }, 201)
      }
      if (mode === '429') {
        return jsonResp(
          { code: 'RATE_LIMITED', retry_after_seconds: 25 },
          429,
          { 'Retry-After': '25' }
        )
      }
      return jsonResp({ code: 'INVALID_GUEST_TOKEN' }, 401)
    }

    // 1. 429 RATE_LIMITED preserves cookie & forwards Retry-After
    const res429 = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(res429.status, 429)
    assert.equal(res429.headers.get('retry-after'), '25')
    assert.deepEqual(getSetCookies(res429), [], '429 MUST NOT clear or rotate the guest cookie')
    assert.equal(sessionIssueCalls, 0, '429 MUST NEVER trigger session re-issuance')
    assert.equal(((await res429.json()) as { retry_after_seconds?: number }).retry_after_seconds, 25)

    // 2. 401 INVALID_GUEST_TOKEN clears cookie & does NOT auto-reissue in same request
    mode = '401'
    const res401 = await handleGuestFavoritesPost(
      new Request('https://www.365d4u.com/account/api/guest-favorites', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
        body: JSON.stringify({ product_id: 'prod_1', action: 'save' }),
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(res401.status, 401)
    assert.equal(((await res401.json()) as { code?: string }).code, 'INVALID_GUEST_TOKEN')
    assert.equal(sessionIssueCalls, 0, '401 INVALID_GUEST_TOKEN MUST NOT auto-reissue on same request')
    const clearCookies = getSetCookies(res401)
    assert.equal(clearCookies.length, 1)
    assert.match(clearCookies[0], /^__Host-guest-favorite=;/)
    assert.match(clearCookies[0], /Max-Age=0/)

    // 3. Passive GET /account/api/favorites clears expired guest cookie cleanly with 200 (zero console 401)
    const passiveGet = await handleStorefrontFavoritesGet(
      new Request('https://www.365d4u.com/account/api/favorites', {
        method: 'GET',
        headers: {
          Cookie: `${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
      }),
      { env: PROD_ENV, fetchImpl: mockFetch, nowMs: () => NOW_MS }
    )
    assert.equal(passiveGet.status, 200)
    assert.deepEqual(await passiveGet.json(), {
      mode: 'guest',
      product_ids: [],
      has_guest_session: false,
      cleared_invalid_token: true,
    })
    assert.match(getSetCookies(passiveGet)[0], /Max-Age=0/)
  })
})

describe('Item 583 Stage 2: Client concurrency coalescing, sequential queue, cross-page echo & silent login merge', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()
  })

  it('coalesces concurrent first-click guest likes across different products so only ONE guest session is issued and both items are preserved', async (t) => {
    installMinimalBrowserWindow(t)

    // Simulated browser cookie jar + real BFF + simulated Medusa Store
    const cookieJar = new Map<string, string>()
    let sessionIssueCount = 0
    const storeSessions = new Map<string, Set<string>>()
    const baseCounts = new Map<string, number>([
      ['prod_A', 10],
      ['prod_B', 20],
    ])

    const applySetCookies = (res: Response) => {
      for (const raw of getSetCookies(res)) {
        const [pair, ...attrs] = raw.split(';').map((s) => s.trim())
        const eq = pair.indexOf('=')
        const name = pair.slice(0, eq)
        const val = pair.slice(eq + 1)
        const maxAgeAttr = attrs.find((a) => /^max-age=/i.test(a))
        const maxAge = maxAgeAttr ? Number(maxAgeAttr.split('=')[1]) : 3600
        if (maxAge <= 0 || !val) {
          cookieJar.delete(name)
        } else {
          cookieJar.set(name, val)
        }
      }
    }

    const cookieHeader = () =>
      [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')

    const storeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const hdrs = new Headers(init?.headers)
      assert.equal(hdrs.get('origin'), null)

      if (url.endsWith('/store/guest-favorites/session')) {
        sessionIssueCount += 1
        // Simulate slight network delay to expose concurrency races if uncoalesced
        await new Promise((r) => setTimeout(r, 25))
        const tok = sessionIssueCount === 1 ? TOKEN_A : TOKEN_B
        storeSessions.set(tok, new Set())
        return jsonResp({ token: tok, expires_at: EXPIRES_30D_ISO }, 201)
      }
      if (url.endsWith('/store/guest-favorites') && init?.method === 'POST') {
        const tok = hdrs.get(guestFavoriteTokenHeader) ?? ''
        const set = storeSessions.get(tok)
        if (!set) return jsonResp({ code: 'INVALID_GUEST_TOKEN' }, 401)
        const body = JSON.parse(String(init.body ?? '{}')) as {
          product_id: string
          action: 'save' | 'remove'
        }
        if (body.action === 'save') set.add(body.product_id)
        else set.delete(body.product_id)
        const count = (baseCounts.get(body.product_id) ?? 0) + (set.has(body.product_id) ? 1 : 0)
        return jsonResp(
          { saved: set.has(body.product_id), favorites_count: count, expires_at: EXPIRES_30D_ISO },
          200
        )
      }
      if (url.endsWith('/store/guest-favorites') && init?.method === 'GET') {
        const tok = hdrs.get(guestFavoriteTokenHeader) ?? ''
        const set = storeSessions.get(tok)
        if (!set) return jsonResp({ code: 'INVALID_GUEST_TOKEN' }, 401)
        return jsonResp({ product_ids: [...set].sort(), expires_at: EXPIRES_30D_ISO }, 200)
      }
      return jsonResp({ message: 'Not found' }, 404)
    }

    const browserFetch: typeof fetch = async (input, init) => {
      const pathStr = String(input)
      const req = new Request(`https://www.365d4u.com${pathStr}`, {
        method: init?.method ?? 'GET',
        headers: {
          ...(init?.headers as Record<string, string>),
          ...(init?.method === 'POST' ? { Origin: 'https://www.365d4u.com' } : {}),
          ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
        },
        ...(init?.body ? { body: init.body } : {}),
      })
      const res =
        init?.method === 'POST'
          ? await handleStorefrontFavoritesPost(req, { env: PROD_ENV, fetchImpl: storeFetch, nowMs: () => NOW_MS })
          : await handleStorefrontFavoritesGet(req, { env: PROD_ENV, fetchImpl: storeFetch, nowMs: () => NOW_MS })
      applySetCookies(res)
      return res
    }

    // Fire two concurrent likes on different products with NO initial cookie
    const [resA, resB] = await Promise.all([
      updateStorefrontFavorite({ productId: 'prod_A', action: 'save', fetchImpl: browserFetch }),
      updateStorefrontFavorite({ productId: 'prod_B', action: 'save', fetchImpl: browserFetch }),
    ])

    assert.equal(sessionIssueCount, 1, 'concurrent first clicks MUST issue only ONE guest token')
    assert.equal(resA.saved, true)
    assert.equal(resA.favorites_count, 11)
    assert.equal(resB.saved, true)
    assert.equal(resB.favorites_count, 21)
    assert.equal(cookieJar.get(GUEST_FAVORITE_COOKIE_NAME_SECURE), TOKEN_A)

    // Simulate full page reload: clear in-memory client state while browser keeps HttpOnly cookie
    resetFavoritesClientStateForTests()
    let notifiedA = 0
    const unsub = subscribeWishlistProductState('prod_A', () => {
      notifiedA += 1
    })
    await ensureFavoritesHydrated({ fetchImpl: browserFetch })
    unsub()

    assert.ok(notifiedA >= 1)
    assert.equal(readWishlistProductState('prod_A').hydratedSaved, true)
    assert.equal(readWishlistProductState('prod_B').hydratedSaved, true)
    assert.equal(readWishlistProductState('prod_A').confirmed, null, 'hydration echoes saved heart without double-adding to SSR count')
  })

  it('queues same-product mutations sequentially (save then remove) and aligns authoritative count without double counting', async (t) => {
    installMinimalBrowserWindow(t)

    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    let firstArrived!: () => void
    const firstArrivedPromise = new Promise<void>((r) => {
      firstArrived = r
    })

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        product_id: string
        action: string
      }
      order.push(`start:${body.action}`)
      if (body.action === 'save') {
        firstArrived()
        await firstGate
      }
      order.push(`end:${body.action}`)
      return jsonResp({
        mode: 'guest',
        saved: body.action === 'save',
        favorites_count: body.action === 'save' ? 88 : 87,
        session_established: true,
      })
    }

    const p1 = updateStorefrontFavorite({ productId: 'prod_seq', action: 'save', fetchImpl: mockFetch })
    await firstArrivedPromise
    const p2 = updateStorefrontFavorite({ productId: 'prod_seq', action: 'remove', fetchImpl: mockFetch })

    // Second request must NOT have started yet while first is still in flight
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(order, ['start:save'])

    releaseFirst()
    const [r1, r2] = await Promise.all([p1, p2])
    assert.deepEqual(order, ['start:save', 'end:save', 'start:remove', 'end:remove'])
    assert.equal(r1.saved, true)
    assert.equal(r1.favorites_count, 88)
    assert.equal(r2.saved, false)
    assert.equal(r2.favorites_count, 87)
    assert.equal(readWishlistProductState('prod_seq').hydratedSaved, false)
  })

  it('waits for in-flight guest clicks before calling merge-guest, clears guest cookie on 200, and updates member wishlist set & deduplicated counts', async (t) => {
    installMinimalBrowserWindow(t)

    const events: string[] = []
    let releaseClick!: () => void
    const clickGate = new Promise<void>((r) => {
      releaseClick = r
    })
    let clickArrived!: () => void
    const clickArrivedPromise = new Promise<void>((r) => {
      clickArrived = r
    })

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === '/account/api/favorites') {
        events.push('click:start')
        clickArrived()
        await clickGate
        events.push('click:end')
        return jsonResp({ mode: 'guest', saved: true, favorites_count: 1, session_established: true })
      }
      if (url === '/account/api/wishlist/merge-guest') {
        events.push('merge:start')
        return jsonResp({
          merged: true,
          merged_count: 1,
          product_ids: ['prod_dup', 'prod_new'],
          counts: [
            { product_id: 'prod_dup', favorites_count: 12 },
            { product_id: 'prod_new', favorites_count: 1 },
          ],
        })
      }
      return jsonResp({}, 404)
    }

    const clickPromise = executePdpWishlistClick({
      productId: 'prod_new',
      savedInWishlist: false,
      fetchImpl: mockFetch,
    })
    await clickArrivedPromise

    // Trigger merge while click is still in flight
    const mergePromise = mergeGuestFavoritesAfterAuth({
      customerId: 'cus_member_1',
      fetchImpl: mockFetch,
    })

    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(events, ['click:start'], 'merge-guest MUST wait for in-flight click to complete')

    releaseClick()
    await clickPromise
    const mergeResult = await mergePromise

    assert.deepEqual(events, ['click:start', 'click:end', 'merge:start'])
    assert.equal(mergeResult.status, 'merged')
    assert.equal(mergeResult.mergedCount, 1)
    assert.deepEqual(mergeResult.productIds, ['prod_dup', 'prod_new'])

    // Verify deduplicated count (13 -> 12) and new item count (1) synced into shared store
    const dupSnap = readWishlistProductState('prod_dup')
    assert.equal(dupSnap.confirmed?.saved, true)
    assert.equal(dupSnap.confirmed?.favoritesCount, 12)
    const newSnap = readWishlistProductState('prod_new')
    assert.equal(newSnap.confirmed?.saved, true)
    assert.equal(newSnap.confirmed?.favoritesCount, 1)
  })

  it('handles merge-guest 401 INVALID_GUEST_TOKEN by clearing only guest cookie and re-hydrating member wishlist, and preserves guest cookie on 429/503/member-401 without blocking login', async (t) => {
    installMinimalBrowserWindow(t)

    // 1. BFF merge-guest 401 INVALID_GUEST_TOKEN clears ONLY guest cookie, keeps member session intact
    const bffInvalidRes = await handleWishlistMergeGuestPost(
      new Request('https://www.365d4u.com/account/api/wishlist/merge-guest', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${ACCESS_COOKIE_NAME}=at_1; ${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
        },
        body: JSON.stringify({}),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () => jsonResp({ code: 'INVALID_GUEST_TOKEN' }, 401),
      }
    )
    assert.equal(bffInvalidRes.status, 401)
    const invalidCookies = getSetCookies(bffInvalidRes)
    assert.equal(invalidCookies.length, 1)
    assert.match(invalidCookies[0], /^__Host-guest-favorite=;.*Max-Age=0/)

    // 2. BFF merge-guest 429 & 503 preserve guest cookie (ZERO guest clear-cookie)
    for (const [status, body, extraHeaders] of [
      [429, { code: 'RATE_LIMITED', retry_after_seconds: 15 }, { 'Retry-After': '15' }],
      [503, { code: 'FAVORITES_UNAVAILABLE' }, {}],
    ] as const) {
      const res = await handleWishlistMergeGuestPost(
        new Request('https://www.365d4u.com/account/api/wishlist/merge-guest', {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: `${ACCESS_COOKIE_NAME}=at_1; ${GUEST_FAVORITE_COOKIE_NAME_SECURE}=${TOKEN_A}`,
          },
          body: JSON.stringify({}),
        }),
        {
          env: PROD_ENV,
          fetchImpl: async () => jsonResp(body, status, extraHeaders),
        }
      )
      assert.equal(res.status, status)
      assert.deepEqual(
        getSetCookies(res).filter((c) => c.includes(GUEST_FAVORITE_COOKIE_NAME_SECURE)),
        [],
        `merge-guest ${status} MUST preserve guest cookie for retry`
      )
    }

    // 3. BFF merge-guest without guest cookie no-ops immediately with 0 upstream calls
    let noopUpstreamCalls = 0
    const noopRes = await handleWishlistMergeGuestPost(
      new Request('https://www.365d4u.com/account/api/wishlist/merge-guest', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `${ACCESS_COOKIE_NAME}=at_1`,
        },
        body: JSON.stringify({}),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () => {
          noopUpstreamCalls += 1
          return jsonResp({}, 500)
        },
      }
    )
    assert.equal(noopRes.status, 200)
    assert.equal(noopUpstreamCalls, 0)
    assert.deepEqual(await noopRes.json(), {
      merged: false,
      merged_count: 0,
      product_ids: null,
      counts: [],
    })

    // 4. Client retry hitting 401 INVALID_GUEST_TOKEN re-reads member wishlist cleanly
    let rehydratedMember = false
    const retryRes = await mergeGuestFavoritesAfterAuth({
      customerId: 'cus_retry',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url === '/account/api/wishlist/merge-guest') {
          return jsonResp({ code: 'INVALID_GUEST_TOKEN' }, 401)
        }
        if (url === '/account/api/favorites') {
          rehydratedMember = true
          return jsonResp({ mode: 'member', product_ids: ['prod_member_existing'], has_guest_cookie: false }, 200)
        }
        return jsonResp({}, 404)
      },
    })
    assert.equal(retryRes.status, 'invalid_guest_token')
    assert.equal(rehydratedMember, true)
    assert.equal(readWishlistProductState('prod_member_existing').hydratedSaved, true)

    // 5. Login flows (OTP, Password, Reset, Google, Session Init) NEVER fail when merge-guest hits 503 or network error
    const mergeAttempts: string[] = []
    const makeResilientLoginFetch = (failMerge: '503' | 'network' | 'ok'): typeof fetch =>
      async (input) => {
        const url = String(input)
        if (url === '/account/api/wishlist/merge-guest') {
          mergeAttempts.push(`${url}:${failMerge}`)
          if (failMerge === 'network') throw new TypeError('Failed to fetch')
          if (failMerge === '503') return jsonResp({ code: 'FAVORITES_UNAVAILABLE' }, 503)
          return jsonResp({ merged: true, merged_count: 1, product_ids: ['prod_m1'], counts: [{ product_id: 'prod_m1', favorites_count: 5 }] }, 200)
        }
        if (url === '/account/api/auth/session') {
          return jsonResp({ authenticated: true, customer: { id: 'cus_sess_1', email: 's@test.com' } }, 200)
        }
        return jsonResp({ authenticated: true, customer: { id: 'cus_login_1', email: 'u@test.com' } }, 200)
      }

    resetFavoritesClientStateForTests()
    const otpRes = await verifyAccountOtp({ email: 'u@test.com', code: '123456' }, makeResilientLoginFetch('503'))
    assert.equal(otpRes.authenticated, true)

    resetFavoritesClientStateForTests()
    const pwRes = await loginWithAccountPassword({ email: 'u@test.com', password: 'Password1' }, makeResilientLoginFetch('network'))
    assert.equal(pwRes.authenticated, true)

    resetFavoritesClientStateForTests()
    const resetRes = await resetAccountPassword({ email: 'u@test.com', code: '123456', new_password: 'Password2' }, makeResilientLoginFetch('503'))
    assert.equal(resetRes.authenticated, true)

    resetFavoritesClientStateForTests()
    const googleRes = await loginWithGoogleIdToken({ id_token: 'tok_google_1' }, makeResilientLoginFetch('network'))
    assert.equal(googleRes.authenticated, true)

    resetFavoritesClientStateForTests()
    const sessRes = await fetchAccountSession(makeResilientLoginFetch('ok'))
    assert.equal(sessRes.authenticated, true)
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(mergeAttempts.length >= 5, 'all auth and session init flows must trigger silent merge')
    assert.equal(readWishlistProductState('prod_m1').confirmed?.favoritesCount, 5)
  })

  it('produces friendly UI error messages and preserves zero backdrop-blur across all touched UI files', () => {
    assert.match(
      describeAccountError(new StoreApiError(429, 'RATE_LIMITED', 'Slow down', undefined, 30)),
      /30 seconds/
    )
    assert.match(
      describeAccountError(new StoreApiError(409, 'GUEST_FAVORITE_LIMIT', 'Limit')),
      /200-item/
    )
    assert.match(
      describeAccountError(new StoreApiError(401, 'INVALID_GUEST_TOKEN', 'Expired')),
      /tap the heart again/i
    )
    assert.match(
      describeAccountError(new StoreApiError(404, 'PRODUCT_NOT_FOUND', 'Missing')),
      /unavailable/i
    )

    const touchedUiFiles = [
      'src/components/pdp/CustomProductDetailClient.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/pdp/ProductStickyActionBar.tsx',
      'src/components/hot/HighCustomProductCard.tsx',
      'src/components/account/AccountLoginClient.tsx',
      'src/components/account/AccountWishlistClient.tsx',
    ]
    for (const relPath of touchedUiFiles) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      assert.equal(
        /backdrop-blur|backdropFilter/.test(stripped),
        false,
        `${relPath} must contain zero backdrop-blur`
      )
    }

    // Verify HighCustomProductCard & PDPs hydrate favorites and do not redirect on INVALID_GUEST_TOKEN
    for (const relPath of [
      'src/components/pdp/CustomProductDetailClient.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/hot/HighCustomProductCard.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      assert.match(src, /ensureFavoritesHydrated/)
      assert.match(src, /INVALID_GUEST_TOKEN/)
    }
  })
})

describe('Item 583 Stage 2 P0 regressions: non-blocking login, Promise cache cleanup/isolation, and pre-enqueue session guard', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()
  })

  it('P0-1: hanging /account/api/wishlist/merge-guest never blocks login completion or AccountLoginClient redirect', async (t) => {
    installMinimalBrowserWindow(t)

    // 1. Static guard on AccountLoginClient: must NEVER await mergeGuestFavoritesAfterAuth
    const loginClientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountLoginClient.tsx'),
      'utf8'
    )
    assert.equal(
      /await\s+mergeGuestFavoritesAfterAuth/.test(loginClientSrc),
      false,
      'AccountLoginClient must NEVER await mergeGuestFavoritesAfterAuth'
    )
    assert.equal(
      /Promise\.all\([\s\S]*mergeGuestFavoritesAfterAuth/.test(loginClientSrc),
      false,
      'AccountLoginClient must NEVER include mergeGuestFavoritesAfterAuth in awaited Promise.all'
    )
    assert.match(
      loginClientSrc,
      /void\s+mergeGuestFavoritesAfterAuth\(/,
      'AccountLoginClient must retain fire-and-forget background merge trigger'
    )

    // 2. Runtime guard: login APIs resolve immediately even when merge-guest hangs indefinitely
    const hangingReleasers: Array<() => void> = []
    let mergeStartedCount = 0
    const hangingFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === '/account/api/wishlist/merge-guest') {
        mergeStartedCount += 1
        await new Promise<void>((resolve) => {
          hangingReleasers.push(resolve)
        })
        return jsonResp({ merged: false, merged_count: 0, product_ids: null, counts: [] }, 200)
      }
      if (url === '/account/api/auth/session') {
        return jsonResp({ authenticated: true, customer: { id: 'cus_hang_sess', email: 's@test.com' } }, 200)
      }
      return jsonResp({ authenticated: true, customer: { id: 'cus_hang_1', email: 'u@test.com' } }, 200)
    }

    const withTimeout = async <T>(p: Promise<T>, label: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          p,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${label} was blocked by hanging merge-guest`)),
              200
            )
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    const otpRes = await withTimeout(
      verifyAccountOtp({ email: 'u@test.com', code: '123456' }, hangingFetch),
      'verifyAccountOtp'
    )
    assert.equal(otpRes.authenticated, true)

    const pwRes = await withTimeout(
      loginWithAccountPassword({ email: 'u@test.com', password: 'Password1' }, hangingFetch),
      'loginWithAccountPassword'
    )
    assert.equal(pwRes.authenticated, true)

    const googleRes = await withTimeout(
      loginWithGoogleIdToken({ id_token: 'tok_hang_1' }, hangingFetch),
      'loginWithGoogleIdToken'
    )
    assert.equal(googleRes.authenticated, true)

    const sessRes = await withTimeout(
      fetchAccountSession(hangingFetch),
      'fetchAccountSession'
    )
    assert.equal(sessRes.authenticated, true)

    assert.ok(mergeStartedCount >= 1, 'background merge should have been triggered')
    for (const release of hangingReleasers) {
      release()
    }
    await new Promise((r) => setTimeout(r, 10))
  })

  it('P0-2: cleans up settled merge Promise references for retries and isolates in-flight merges across customer switches', async (t) => {
    installMinimalBrowserWindow(t)

    // Part A: Retry after transient 503 MUST invoke a fresh merge POST (not reuse the old settled Promise)
    let retryMergeCalls = 0
    const retryFetch: typeof fetch = async (input) => {
      if (String(input) === '/account/api/wishlist/merge-guest') {
        retryMergeCalls += 1
        if (retryMergeCalls === 1) {
          return jsonResp({ code: 'FAVORITES_UNAVAILABLE' }, 503)
        }
        return jsonResp({
          merged: true,
          merged_count: 1,
          product_ids: ['prod_retried'],
          counts: [{ product_id: 'prod_retried', favorites_count: 9 }],
        })
      }
      return jsonResp({}, 404)
    }

    const firstAttempt = await mergeGuestFavoritesAfterAuth({
      customerId: 'cus_retry_p02',
      fetchImpl: retryFetch,
    })
    assert.equal(firstAttempt.status, 'deferred')
    assert.equal(retryMergeCalls, 1)

    const secondAttempt = await mergeGuestFavoritesAfterAuth({
      customerId: 'cus_retry_p02',
      fetchImpl: retryFetch,
    })
    assert.equal(secondAttempt.status, 'merged', 'second attempt must NOT reuse stale settled Promise')
    assert.equal(retryMergeCalls, 2)
    assert.equal(readWishlistProductState('prod_retried').confirmed?.favoritesCount, 9)

    // Part B: Account switch while cus_A merge is still in flight MUST NOT reuse cus_A Promise for cus_B,
    // and releasing cus_A late MUST NOT pollute cus_B state
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()

    let releaseMergeA!: () => void
    const mergeAGate = new Promise<void>((r) => {
      releaseMergeA = r
    })
    let mergeAArrived!: () => void
    const mergeAArrivedPromise = new Promise<void>((r) => {
      mergeAArrived = r
    })
    let mergeCalls = 0

    const switchFetchA: typeof fetch = async (input) => {
      if (String(input) === '/account/api/wishlist/merge-guest') {
        mergeCalls += 1
        mergeAArrived()
        await mergeAGate
        return jsonResp({
          merged: true,
          merged_count: 1,
          product_ids: ['prod_only_A'],
          counts: [{ product_id: 'prod_only_A', favorites_count: 55 }],
        })
      }
      return jsonResp({ authenticated: true, customer: { id: 'cus_A', email: 'a@test.com' } }, 200)
    }

    const switchFetchB: typeof fetch = async (input) => {
      if (String(input) === '/account/api/wishlist/merge-guest') {
        mergeCalls += 1
        return jsonResp({
          merged: true,
          merged_count: 1,
          product_ids: ['prod_only_B'],
          counts: [{ product_id: 'prod_only_B', favorites_count: 77 }],
        })
      }
      return jsonResp({ authenticated: true, customer: { id: 'cus_B', email: 'b@test.com' } }, 200)
    }

    const mergeAPromise = mergeGuestFavoritesAfterAuth({
      customerId: 'cus_A',
      fetchImpl: switchFetchA,
    })
    await mergeAArrivedPromise

    // Switch session to cus_B while cus_A merge is still in flight
    invalidateWishlistSessionState()
    const mergeBResult = await mergeGuestFavoritesAfterAuth({
      customerId: 'cus_B',
      fetchImpl: switchFetchB,
    })
    assert.equal(mergeCalls, 2, 'cus_B merge must launch its own request instead of reusing cus_A in-flight Promise')
    assert.equal(mergeBResult.status, 'merged')
    assert.deepEqual(mergeBResult.productIds, ['prod_only_B'])

    // Now release cus_A late -> must be dropped as skipped and never pollute cus_B
    releaseMergeA()
    const mergeAResult = await mergeAPromise
    assert.equal(mergeAResult.status, 'skipped')
    assert.equal(readWishlistProductState('prod_only_A').confirmed, null)
    assert.equal(readWishlistProductState('prod_only_A').hydratedSaved, false)
    assert.equal(readWishlistProductState('prod_only_B').confirmed?.favoritesCount, 77)
    assert.equal(readWishlistProductState('prod_only_B').hydratedSaved, true)

    // Part C: ensureFavoritesHydrated also cleans up its Promise reference after completion
    let hydrateCalls = 0
    const hydrateFetch: typeof fetch = async () => {
      hydrateCalls += 1
      return jsonResp({ mode: 'guest', product_ids: [`prod_h_${hydrateCalls}`], has_guest_session: true })
    }
    resetFavoritesClientStateForTests()
    await ensureFavoritesHydrated({ fetchImpl: hydrateFetch })
    assert.equal(hydrateCalls, 1)
    assert.equal(readWishlistProductState('prod_h_1').hydratedSaved, true)
    invalidateWishlistSessionState()
    await ensureFavoritesHydrated({ fetchImpl: hydrateFetch })
    assert.equal(hydrateCalls, 2, 'hydration after epoch bump must NOT reuse settled Promise')
    assert.equal(readWishlistProductState('prod_h_2').hydratedSaved, true)
  })

  it('P0-3: drops queued favorite POSTs and pending merge POSTs when session logs out or switches before dequeue', async (t) => {
    installMinimalBrowserWindow(t)

    // Part A: Same-product queue drops queued remove after logout/account switch (zero cross-account POST)
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    let firstArrived!: () => void
    const firstArrivedPromise = new Promise<void>((r) => {
      firstArrived = r
    })
    const sentPayloads: Array<{ product_id: string; action: string }> = []

    const queueFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === '/account/api/auth/logout') {
        return jsonResp({ ok: true, local_cleared: true, remote_revoked: true, revoked_count: 1 })
      }
      if (url === '/account/api/favorites') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { product_id: string; action: string }
        sentPayloads.push(body)
        if (body.action === 'save') {
          firstArrived()
          await firstGate
        }
        return jsonResp({ mode: 'member', saved: body.action === 'save', favorites_count: 10 })
      }
      return jsonResp({}, 404)
    }

    const firstOp = updateStorefrontFavorite({
      productId: 'prod_cross_acct',
      action: 'save',
      fetchImpl: queueFetch,
    })
    await firstArrivedPromise

    // Enqueue a second write for the same product while the first is still in flight
    const secondOp = updateStorefrontFavorite({
      productId: 'prod_cross_acct',
      action: 'remove',
      expectedSaved: true,
      fetchImpl: queueFetch,
    })

    // User logs out before the first request completes
    await logoutAccount({}, queueFetch)

    // Release the first request -> queued secondOp MUST be skipped and NEVER fire POST
    releaseFirst()
    await firstOp
    const secondResult = await secondOp

    assert.equal(secondResult.skipped, true)
    assert.deepEqual(
      sentPayloads,
      [{ product_id: 'prod_cross_acct', action: 'save' }],
      'queued write from previous session MUST NEVER be sent after logout/account switch'
    )

    // Part B: Concurrent first-click guest bootstrap waiter drops POST if user logs in before bootstrap finishes
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()

    let releaseBootstrap!: () => void
    const bootstrapGate = new Promise<void>((r) => {
      releaseBootstrap = r
    })
    let bootstrapArrived!: () => void
    const bootstrapArrivedPromise = new Promise<void>((r) => {
      bootstrapArrived = r
    })
    const bootstrapPayloads: Array<{ product_id: string; action: string }> = []

    const bootstrapFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === '/account/api/favorites') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { product_id: string; action: string }
        bootstrapPayloads.push(body)
        if (body.product_id === 'prod_boot_1') {
          bootstrapArrived()
          await bootstrapGate
        }
        return jsonResp({ mode: 'guest', saved: true, favorites_count: 1, session_established: true })
      }
      if (url === '/account/api/wishlist/merge-guest') {
        return jsonResp({ merged: false, merged_count: 0, product_ids: null, counts: [] })
      }
      return jsonResp({ authenticated: true, customer: { id: 'cus_switched', email: 'sw@test.com' } })
    }

    const boot1 = updateStorefrontFavorite({
      productId: 'prod_boot_1',
      action: 'save',
      fetchImpl: bootstrapFetch,
    })
    await bootstrapArrivedPromise

    // Second product waits on guestSessionBootstrapInFlight
    const boot2 = updateStorefrontFavorite({
      productId: 'prod_boot_2',
      action: 'save',
      fetchImpl: bootstrapFetch,
    })

    // User switches session by logging in before bootstrap finishes
    await loginWithAccountPassword(
      { email: 'sw@test.com', password: 'Password1' },
      bootstrapFetch
    )

    releaseBootstrap()
    await boot1
    const boot2Result = await boot2

    assert.equal(boot2Result.skipped, true)
    assert.deepEqual(
      bootstrapPayloads,
      [{ product_id: 'prod_boot_1', action: 'save' }],
      'guest bootstrap waiter MUST NOT post into the newly authenticated account'
    )

    // Part C: mergeGuestFavoritesAfterAuth waiting on in-flight click drops merge POST if session changes during wait
    resetAccountAuthEpochForTests()
    resetFavoritesClientStateForTests()

    let releaseHold!: () => void
    const holdGate = new Promise<void>((r) => {
      releaseHold = r
    })
    let holdArrived!: () => void
    const holdArrivedPromise = new Promise<void>((r) => {
      holdArrived = r
    })
    let mergePostFired = false

    const mergeGuardFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === '/account/api/favorites') {
        holdArrived()
        await holdGate
        return jsonResp({ mode: 'guest', saved: true, favorites_count: 1, session_established: true })
      }
      if (url === '/account/api/wishlist/merge-guest') {
        mergePostFired = true
        return jsonResp({ merged: true, merged_count: 1, product_ids: ['prod_hold'], counts: [] })
      }
      return jsonResp({}, 404)
    }

    const heldClick = updateStorefrontFavorite({
      productId: 'prod_hold',
      action: 'save',
      fetchImpl: mergeGuardFetch,
    })
    await holdArrivedPromise

    const pendingMerge = mergeGuestFavoritesAfterAuth({
      customerId: 'cus_old',
      fetchImpl: mergeGuardFetch,
    })

    // Session invalidates while merge is waiting for heldClick to drain
    invalidateWishlistSessionState()
    releaseHold()
    await heldClick
    const pendingMergeRes = await pendingMerge

    assert.equal(pendingMergeRes.status, 'skipped')
    assert.equal(mergePostFired, false, 'stale queued merge MUST NOT fire POST after session change')
  })
})
