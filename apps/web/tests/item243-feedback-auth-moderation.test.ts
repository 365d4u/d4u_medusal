import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  isJwtAccessTokenExpired,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  invalidateFeedbackSessionCache,
  probeFeedbackSession,
  readFeedbackSessionSnapshot,
  resetFeedbackSessionCacheForTests,
} from '../src/lib/feedback-auth-session.ts'
import { handleNewsletterSubscribe } from '../src/lib/newsletter-bff.ts'
import {
  buildFeedbackLoginHref,
  clearSavedFeedbackDraft,
  findDiscussionCommentById,
  parseFeedbackReturnIntent,
  readFeedbackDraftForAccount,
  resolveFeedbackSubmissionReceipt,
  resolveSessionAccountKey,
  saveFeedbackDraft,
  stripFeedbackIntentParamsFromUrl,
} from '../src/lib/pdp-reviews-qa.ts'
import {
  handleDiscussionSubmit,
  handleReviewMediaUpload,
  handleReviewMediaUploadComplete,
  handleReviewMediaUploadPrepare,
  handleReviewVideoUpload,
  handleStoreReviewSubmit,
} from '../src/lib/shop-feedback-bff.ts'
import { SESSION_CHANGE_EVENT } from '../src/lib/store-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item243',
  APP_ORIGIN: 'https://www.365d4u.com',
  NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
  R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
  R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
}

const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig_test`
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, String(v))
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

describe('Item 243 Wave 2: BFF Mandatory Customer Auth, Strict 2xx, Pre-Flight Expired JWT, Rate-Limit & Newsletter IP Unit Tests', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
  })

  it('rejects anonymous calls to all 4 feedback/media BFF endpoints with 401 AUTH_REQUIRED and zero upstream writes', async () => {
    let upstreamCalls = 0
    const countingFetch: typeof fetch = async () => {
      upstreamCalls += 1
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }

    const resReview = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ rating: 5, content: 'Great ring!' }),
      }),
      { env: TEST_ENV, fetchImpl: countingFetch }
    )
    assert.equal(resReview.status, 401)
    assert.deepEqual(await resReview.json(), {
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })

    const resDiscussion = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ product_id: 'prod_1', content: 'Does it fit 22 in?' }),
      }),
      { env: TEST_ENV, fetchImpl: countingFetch }
    )
    assert.equal(resDiscussion.status, 401)
    assert.deepEqual(await resDiscussion.json(), {
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })

    const resMedia = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          filename: 'photo.webp',
          content_type: 'image/webp',
          content_length: 1024,
        }),
      }),
      { env: TEST_ENV, fetchImpl: countingFetch }
    )
    assert.equal(resMedia.status, 401)
    assert.deepEqual(await resMedia.json(), {
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })

    const resRetiredMedia = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/shop/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
        },
        body: PNG_HEADER,
      }),
      { env: TEST_ENV, fetchImpl: countingFetch }
    )
    assert.equal(resRetiredMedia.status, 410)
    assert.equal(((await resRetiredMedia.json()) as { code?: string }).code, 'DIRECT_UPLOAD_REQUIRED')

    const resVideo = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'prepare', bytes: 2048 }),
      }),
      { env: TEST_ENV, fetchImpl: countingFetch }
    )
    assert.equal(resVideo.status, 401)
    assert.deepEqual(await resVideo.json(), {
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })

    assert.equal(upstreamCalls, 0, 'Anonymous feedback/media requests must NEVER hit upstream')
  })

  it('P1-4: proactively refreshes locally expired JWT before business POST, emitting 0 business POSTs when session cannot refresh and 1 POST when refreshed', async () => {
    const nowMs = Date.now()
    const expiredJwt = makeUnsignedJwt({ exp: Math.floor(nowMs / 1000) - 120 })
    const validJwt = makeUnsignedJwt({ exp: Math.floor(nowMs / 1000) + 900 })
    const futureIso = new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString()

    assert.equal(isJwtAccessTokenExpired(expiredJwt, nowMs), true)
    assert.equal(isJwtAccessTokenExpired(validJwt, nowMs), false)
    assert.equal(isJwtAccessTokenExpired('opaque_token', nowMs), false)

    // 1. Expired JWT + revoked refresh token -> 401, cookies cleared, ZERO business POSTs across all 4 endpoints
    let businessPostCount = 0
    let refreshPostCount = 0
    const failingRefreshFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.endsWith('/store/account/auth/refresh')) {
        refreshPostCount += 1
        return new Response(
          JSON.stringify({ code: 'SESSION_REVOKED', message: 'Session revoked.' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )
      }
      businessPostCount += 1
      return new Response(JSON.stringify({ success: true, review_id: 'should_not_run' }), {
        status: 200,
      })
    }

    const expiredCookieWithRt = `d4u_cust_at=${expiredJwt}; d4u_cust_rt=revoked_rt_123; d4u_cust_did=valid_device_id_1234567890`

    for (const run of [
      () =>
        handleStoreReviewSubmit(
          new Request('https://www.365d4u.com/account/api/reviews', {
            method: 'POST',
            headers: {
              Origin: 'https://www.365d4u.com',
              'Content-Type': 'application/json',
              Cookie: expiredCookieWithRt,
            },
            body: JSON.stringify({ rating: 5, content: 'Should never hit /store/feedback' }),
          }),
          { env: TEST_ENV, nowMs: () => nowMs, fetchImpl: failingRefreshFetch }
        ),
      () =>
        handleDiscussionSubmit(
          new Request('https://www.365d4u.com/account/api/discussion', {
            method: 'POST',
            headers: {
              Origin: 'https://www.365d4u.com',
              'Content-Type': 'application/json',
              Cookie: expiredCookieWithRt,
            },
            body: JSON.stringify({
              product_id: 'prod_1',
              content: 'Should never hit /store/feedback',
            }),
          }),
          { env: TEST_ENV, nowMs: () => nowMs, fetchImpl: failingRefreshFetch }
        ),
      () =>
        handleReviewMediaUploadPrepare(
          new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
            method: 'POST',
            headers: {
              Origin: 'https://www.365d4u.com',
              'Content-Type': 'application/json',
              Cookie: expiredCookieWithRt,
            },
            body: JSON.stringify({
              filename: 'photo.webp',
              content_type: 'image/webp',
              content_length: 1024,
            }),
          }),
          { env: TEST_ENV, nowMs: () => nowMs, fetchImpl: failingRefreshFetch }
        ),
      () =>
        handleReviewVideoUpload(
          new Request('https://www.365d4u.com/account/api/review-video-upload', {
            method: 'POST',
            headers: {
              Origin: 'https://www.365d4u.com',
              'Content-Type': 'application/json',
              Cookie: expiredCookieWithRt,
            },
            body: JSON.stringify({ action: 'prepare', bytes: 2048 }),
          }),
          { env: TEST_ENV, nowMs: () => nowMs, fetchImpl: failingRefreshFetch }
        ),
    ]) {
      const r = await run()
      assert.equal(r.status, 401)
      assert.ok(
        r.headers.getSetCookie().some((c) => c.startsWith('d4u_cust_at=;') && c.includes('Max-Age=0')),
        'Failed pre-flight refresh must clear expired session cookies'
      )
    }
    assert.equal(refreshPostCount, 4, 'Each endpoint must attempt refresh before business write')
    assert.equal(
      businessPostCount,
      0,
      'Expired session with failed refresh MUST emit 0 upstream business POSTs'
    )

    // 2. Expired JWT with NO refresh token -> 401, cookies cleared, 0 upstream calls at all
    let anyUpstreamCalls = 0
    const noRtRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `d4u_cust_at=${expiredJwt}`,
        },
        body: JSON.stringify({ rating: 5, content: 'Expired AT without RT' }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async () => {
          anyUpstreamCalls += 1
          return new Response('{}', { status: 200 })
        },
      }
    )
    assert.equal(noRtRes.status, 401)
    assert.equal(anyUpstreamCalls, 0)

    // 3. Expired JWT + valid refresh token -> refreshes FIRST, then sends ONLY 1 business POST with fresh Bearer token
    const seenAuthHeaders: string[] = []
    const seenBodies: Record<string, unknown>[] = []
    const refreshedRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: `d4u_cust_at=${expiredJwt}; d4u_cust_rt=valid_rt_123; d4u_cust_did=valid_device_id_1234567890`,
        },
        body: JSON.stringify({
          rating: 5,
          content: 'Craftsmanship is unreal and arrived ahead of schedule.',
        }),
      }),
      {
        env: TEST_ENV,
        nowMs: () => nowMs,
        fetchImpl: async (url, init) => {
          const u = String(url)
          if (u.endsWith('/store/account/auth/refresh')) {
            return new Response(
              JSON.stringify({
                access_token: validJwt,
                refresh_token: 'fresh_rt_456',
                expires_in: 900,
                refresh_expires_at: futureIso,
                customer: { id: 'cust_1', email: 'marcus@example.com' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          if (u.endsWith('/store/feedback')) {
            seenAuthHeaders.push(new Headers(init?.headers).get('authorization') ?? '')
            seenBodies.push(JSON.parse(String(init?.body ?? '{}')))
            return new Response(
              JSON.stringify({
                success: true,
                review_id: 'rev_pending_42',
                status: 'pending',
                requires_approval: true,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          throw new Error(`Unexpected upstream URL: ${u}`)
        },
      }
    )

    assert.equal(refreshedRes.status, 200)
    assert.deepEqual(
      seenAuthHeaders,
      [`Bearer ${validJwt}`],
      'Must send exactly 1 business POST with fresh Bearer token (0 rejected business POSTs)'
    )
    assert.equal('email' in seenBodies[0], false)
    assert.equal('name' in seenBodies[0], false)
    assert.equal(seenBodies[0].type, 'review')
    assert.equal(seenBodies[0].rating, 5)
    assert.ok(
      refreshedRes.headers
        .getSetCookie()
        .some((c) => c.startsWith(`d4u_cust_at=${validJwt};`) && c.includes('Path=/account'))
    )
    const json = (await refreshedRes.json()) as {
      success: boolean
      review_id: string
      status: string
      requires_approval: boolean
    }
    assert.equal(json.success, true)
    assert.equal(json.review_id, 'rev_pending_42')
    assert.equal(json.status, 'pending')
    assert.equal(json.requires_approval, true)
  })

  it('P1-3: strictly validates upstream 2xx payloads (rejecting {success:false}, {}, missing review_id with 502) and requires both status=approved & requires_approval=false to publish', async () => {
    const authCookie = 'd4u_cust_at=live_at_token'

    for (const [label, handler, bodyPayload] of [
      [
        'reviews',
        handleStoreReviewSubmit,
        { rating: 5, content: 'Testing strict 2xx review response validation.' },
      ],
      [
        'discussion',
        handleDiscussionSubmit,
        { product_id: 'prod_1', content: 'Testing strict 2xx Q&A response validation.' },
      ],
    ] as const) {
      // Malformed / non-success HTTP 200 payloads MUST return 502 INVALID_UPSTREAM_RESPONSE
      for (const badUpstream of [
        { success: false, review_id: 'r1' },
        {},
        { success: true },
        { success: true, review_id: '   ' },
      ]) {
        const res = await handler(
          new Request(`https://www.365d4u.com/account/api/${label}`, {
            method: 'POST',
            headers: {
              Origin: 'https://www.365d4u.com',
              'Content-Type': 'application/json',
              Cookie: authCookie,
            },
            body: JSON.stringify(bodyPayload),
          }),
          {
            env: TEST_ENV,
            fetchImpl: async () =>
              new Response(JSON.stringify(badUpstream), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
          }
        )
        assert.equal(
          res.status,
          502,
          `${label}: upstream 200 ${JSON.stringify(badUpstream)} must fail closed with 502`
        )
        const json = (await res.json()) as { code?: string; success?: boolean }
        assert.equal(json.code, 'INVALID_UPSTREAM_RESPONSE')
        assert.notEqual(json.success, true)
      }

      // `status: "approved"` WITHOUT `requires_approval: false` MUST stay pending
      const missingFlagRes = await handler(
        new Request(`https://www.365d4u.com/account/api/${label}`, {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: authCookie,
          },
          body: JSON.stringify(bodyPayload),
        }),
        {
          env: TEST_ENV,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ success: true, review_id: 'rev_ok_1', status: 'approved' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        }
      )
      assert.equal(missingFlagRes.status, 200)
      const missingFlagJson = (await missingFlagRes.json()) as {
        status?: string
        requires_approval?: boolean
      }
      assert.equal(missingFlagJson.status, 'pending')
      assert.equal(missingFlagJson.requires_approval, true)

      // ONLY explicit `status: "approved"` + `requires_approval: false` returns approved
      const explicitApprovedRes = await handler(
        new Request(`https://www.365d4u.com/account/api/${label}`, {
          method: 'POST',
          headers: {
            Origin: 'https://www.365d4u.com',
            'Content-Type': 'application/json',
            Cookie: authCookie,
          },
          body: JSON.stringify(bodyPayload),
        }),
        {
          env: TEST_ENV,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                success: true,
                review_id: 'rev_ok_2',
                status: 'approved',
                requires_approval: false,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        }
      )
      assert.equal(explicitApprovedRes.status, 200)
      const explicitApprovedJson = (await explicitApprovedRes.json()) as {
        status?: string
        requires_approval?: boolean
      }
      assert.equal(explicitApprovedJson.status, 'approved')
      assert.equal(explicitApprovedJson.requires_approval, false)
    }
  })

  it('forwards 429 + Retry-After and upstream 401 across feedback, review-media, and review-video-upload', async () => {
    const authCookie = 'd4u_cust_at=live_at_token'

    const disc429 = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/account/api/discussion', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({
          product_id: 'prod_chain',
          content: 'Can I customize the bail width?',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many submissions.' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '120' } }
          ),
      }
    )
    assert.equal(disc429.status, 429)
    assert.equal(disc429.headers.get('retry-after'), '120')

    const media429 = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({
          filename: 'photo.webp',
          content_type: 'image/webp',
          content_length: 1024,
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down.' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '65' } }
          ),
      }
    )
    assert.equal(media429.status, 429)
    assert.equal(media429.headers.get('retry-after'), '65')

    const media401 = await handleReviewMediaUploadComplete(
      new Request('https://www.365d4u.com/account/api/review-media-upload/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({
          upload_ticket: `eyJzY29wZSI6InN0b3JlLXJldmlldyJ9.${'E'.repeat(43)}`,
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ message: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }),
      }
    )
    assert.equal(media401.status, 401)
    assert.ok(media401.headers.getSetCookie().some((c) => c.startsWith('d4u_cust_at=;') && c.includes('Max-Age=0')))

    const video429 = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/account/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: authCookie,
        },
        body: JSON.stringify({ action: 'prepare', bytes: 4096 }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many uploads.' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }
          ),
      }
    )
    assert.equal(video429.status, 429)
    assert.equal(video429.headers.get('retry-after'), '30')
  })

  it('keeps guest newsletter open without login, forwards real visitor IP via x-forwarded-for, and preserves 429 Retry-After', async () => {
    let capturedHeaders = new Headers()
    const okRes = await handleNewsletterSubscribe(
      new Request('https://www.365d4u.com/shop/api/newsletter', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-real-ip': '198.51.100.77',
        },
        body: JSON.stringify({ email: 'guest@example.com' }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          capturedHeaders = new Headers(init?.headers)
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        },
      }
    )
    assert.equal(okRes.status, 200)
    assert.equal(capturedHeaders.get('authorization'), null)
    assert.equal(capturedHeaders.get('x-forwarded-for'), '198.51.100.77')

    let xffHeaders = new Headers()
    const rateLimitedRes = await handleNewsletterSubscribe(
      new Request('https://www.365d4u.com/shop/api/newsletter', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.19, 10.0.0.2',
        },
        body: JSON.stringify({ email: 'guest2@example.com' }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (_url, init) => {
          xffHeaders = new Headers(init?.headers)
          return new Response(JSON.stringify({ code: 'RATE_LIMITED' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '300' },
          })
        },
      }
    )
    assert.equal(xffHeaders.get('x-forwarded-for'), '203.0.113.19, 10.0.0.2')
    assert.equal(rateLimitedRes.status, 429)
    assert.equal(rateLimitedRes.headers.get('retry-after'), '300')
  })

  it('P2-1 + P1-1 helpers: enforces <=256 length cap & unique query keys in sanitizeAccountNextPath, scopes sessionStorage drafts by account, and enforces zero backdrop-blur', () => {
    assert.equal(sanitizeAccountNextPath('/customer-says'), '/customer-says')
    assert.equal(
      sanitizeAccountNextPath('/customer-says?rating=5&sort=rating_desc&page=2'),
      '/customer-says?rating=5&sort=rating_desc&page=2'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?discussion_page=2'),
      '/product/cuban-chain?discussion_page=2'
    )
    // Item 247: valid feedback auto-open intents pass sanitizeAccountNextPath
    assert.equal(
      sanitizeAccountNextPath('/customer-says?open=review'),
      '/customer-says?open=review'
    )
    assert.equal(
      sanitizeAccountNextPath('/customer-says?rating=5&sort=rating_desc&page=2&open=review'),
      '/customer-says?rating=5&sort=rating_desc&page=2&open=review'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?open=review'),
      '/product/cuban-chain?open=review'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?open=question'),
      '/product/cuban-chain?open=question'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?open=reply&replyTo=qa_existing_1'),
      '/product/cuban-chain?open=reply&replyTo=qa_existing_1'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?discussion_page=2&open=reply&replyTo=qa_201'),
      '/product/cuban-chain?discussion_page=2&open=reply&replyTo=qa_201'
    )
    // Duplicate / malformed / mismatched intent keys rejected
    assert.equal(sanitizeAccountNextPath('/customer-says?rating=5&rating=4'), '/account')
    assert.equal(sanitizeAccountNextPath('/customer-says?page=1&page=2'), '/account')
    assert.equal(sanitizeAccountNextPath('/customer-says?sort=date_desc&sort=rating_desc'), '/account')
    assert.equal(sanitizeAccountNextPath('/customer-says?open=review&open=review'), '/account')
    assert.equal(sanitizeAccountNextPath('/customer-says?open=question'), '/account')
    assert.equal(sanitizeAccountNextPath('/customer-says?open=reply&replyTo=qa_1'), '/account')
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?discussion_page=1&discussion_page=2'),
      '/account'
    )
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?open=reply'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?replyTo=qa_1'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?open=review&replyTo=qa_1'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?open=reply&replyTo=../bad'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?open=reply&replyTo=a&replyTo=b'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?wishlist=pending&open=review'), '/account')
    // Unknown keys and >256 total length rejected
    assert.equal(sanitizeAccountNextPath('/customer-says?evil=1'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?evil=1'), '/account')
    assert.equal(sanitizeAccountNextPath(`/product/${'a'.repeat(250)}`), '/account')

    assert.equal(
      buildFeedbackLoginHref('/customer-says?rating=5'),
      '/account/login?next=%2Fcustomer-says%3Frating%3D5'
    )
    assert.equal(
      buildFeedbackLoginHref(
        '/customer-says?rating=5',
        { type: 'review' },
        '/customer-says?rating=5&utm_source=ig'
      ),
      '/account/login?next=%2Fcustomer-says%3Frating%3D5%26open%3Dreview'
    )
    assert.equal(
      buildFeedbackLoginHref(
        '/product/cuban-chain',
        { type: 'question' },
        '/product/cuban-chain?utm_campaign=fall'
      ),
      '/account/login?next=%2Fproduct%2Fcuban-chain%3Fopen%3Dquestion'
    )
    assert.equal(
      buildFeedbackLoginHref(
        '/product/cuban-chain?discussion_page=2',
        { type: 'reply', replyTo: 'qa_existing_1' },
        '/product/cuban-chain?discussion_page=2'
      ),
      '/account/login?next=%2Fproduct%2Fcuban-chain%3Fdiscussion_page%3D2%26open%3Dreply%26replyTo%3Dqa_existing_1'
    )
    // Ultra-long product handle + long replyTo degrades gracefully within 256-char cap
    const longHandle = 'a'.repeat(160)
    const longReplyHref = buildFeedbackLoginHref(
      `/product/${longHandle}`,
      { type: 'reply', replyTo: 'b'.repeat(110) },
      `/product/${longHandle}`
    )
    const decodedLongNext = new URL(longReplyHref, 'https://www.365d4u.com').searchParams.get('next')
    assert.ok(decodedLongNext && decodedLongNext.length <= 256)
    assert.equal(sanitizeAccountNextPath(decodedLongNext, ''), decodedLongNext)

    // Intent parsing, URL stripping, and nested comment lookup
    assert.deepEqual(parseFeedbackReturnIntent('?rating=5&open=review', 'customer-says'), {
      hasIntentParams: true,
      intent: { type: 'review' },
    })
    assert.deepEqual(parseFeedbackReturnIntent('?open=question', 'customer-says'), {
      hasIntentParams: true,
      intent: null,
    })
    assert.deepEqual(parseFeedbackReturnIntent('?open=reply&replyTo=qa_child_2', 'pdp'), {
      hasIntentParams: true,
      intent: { type: 'reply', replyTo: 'qa_child_2' },
    })
    assert.equal(
      stripFeedbackIntentParamsFromUrl('https://www.365d4u.com/customer-says?rating=5&open=review'),
      '/customer-says?rating=5'
    )
    assert.equal(
      stripFeedbackIntentParamsFromUrl(
        'https://www.365d4u.com/product/cuban-chain?discussion_page=2&open=reply&replyTo=qa_1'
      ),
      '/product/cuban-chain?discussion_page=2'
    )
    assert.equal(
      stripFeedbackIntentParamsFromUrl('https://www.365d4u.com/product/cuban-chain'),
      null
    )
    assert.deepEqual(
      findDiscussionCommentById(
        [
          {
            id: 'qa_root',
            productId: 'p1',
            parentId: null,
            reviewerName: 'Chris M.',
            content: 'Root question',
            reviewDate: null,
            media: [],
            children: [
              {
                id: 'qa_child',
                productId: 'p1',
                parentId: 'qa_root',
                reviewerName: 'Atelier Team',
                content: 'Nested answer',
                reviewDate: null,
                media: [],
                children: [],
              },
            ],
          },
        ],
        'qa_child'
      ),
      { id: 'qa_child', name: 'Atelier Team' }
    )
    assert.equal(findDiscussionCommentById([], 'missing'), null)

    assert.equal(
      resolveFeedbackSubmissionReceipt({ status: 'pending', requires_approval: true }, 'review').status,
      'pending'
    )
    assert.equal(
      resolveFeedbackSubmissionReceipt({ status: 'approved', requires_approval: false }, 'question').status,
      'approved'
    )
    assert.equal(
      resolveFeedbackSubmissionReceipt({ status: 'approved' }, 'question').status,
      'pending'
    )

    // Account-scoped sessionStorage draft save / restore / cross-account purge
    const store = makeMemoryStorage()
    const keyA = resolveSessionAccountKey({
      authenticated: true,
      customer: { id: 'cust_A', email: 'a@example.com' },
    })
    const keyB = resolveSessionAccountKey({
      authenticated: true,
      customer: { id: 'cust_B', email: 'b@example.com' },
    })
    assert.equal(keyA, 'id:cust_A')
    assert.equal(
      saveFeedbackDraft(
        {
          kind: 'review',
          accountKey: keyA!,
          rating: 4,
          name: 'Marcus',
          content: 'Draft saved before 401',
          attachments: [
            { type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/ok.png' },
            { type: 'image', url: 'https://evil.example.com/bad.png' },
          ],
        },
        store
      ),
      true
    )

    const restoredA = readFeedbackDraftForAccount(
      { kind: 'review', accountKey: keyA },
      store
    )
    assert.ok(restoredA)
    assert.equal(restoredA.rating, 4)
    assert.equal(restoredA.content, 'Draft saved before 401')
    assert.deepEqual(restoredA.attachments, [
      { type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/ok.png' },
    ])

    // Different account reading the draft purges it immediately
    assert.equal(
      readFeedbackDraftForAccount({ kind: 'review', accountKey: keyB }, store),
      null
    )
    assert.equal(
      readFeedbackDraftForAccount({ kind: 'review', accountKey: keyA }, store),
      null
    )
    clearSavedFeedbackDraft('review', undefined, store)

    for (const relPath of [
      'src/components/pdp/ProductReviewsQaModals.tsx',
      'src/components/pdp/ProductDiscussionClient.tsx',
      'src/components/reviews/CustomerReviewsClient.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8').replace(
        /\/\*[\s\S]*?\*\//g,
        ''
      )
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${relPath} must use solid monochrome surfaces with zero backdrop-blur`
      )
    }
  })

  it('Item 247: shared feedback auth cache deduplicates probes, caches guest/auth states, skips caching 503 errors, and invalidates on 401', async () => {
    resetFeedbackSessionCacheForTests()
    assert.equal(readFeedbackSessionSnapshot().status, 'idle')

    // 1. Transient 503 error is NOT cached
    let calls = 0
    const errRes = await probeFeedbackSession({
      fetchImpl: async () => {
        calls += 1
        return new Response(JSON.stringify({ message: 'Unavailable' }), { status: 503 })
      },
    })
    assert.equal(errRes.status, 'error')
    assert.equal(readFeedbackSessionSnapshot().status, 'idle')

    // 2. Concurrent probes share a single in-flight request & cache unauthenticated
    let releaseGuest!: () => void
    const guestGate = new Promise<void>((resolve) => {
      releaseGuest = resolve
    })
    const guestFetch: typeof fetch = async () => {
      calls += 1
      await guestGate
      return new Response(JSON.stringify({ authenticated: false, customer: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const p1 = probeFeedbackSession({ fetchImpl: guestFetch })
    const p2 = probeFeedbackSession({ fetchImpl: guestFetch })
    releaseGuest()
    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(r1.status, 'unauthenticated')
    assert.equal(r2.status, 'unauthenticated')
    assert.equal(calls, 2, 'Concurrent probes must share one single-flight fetch')

    // 3. Cached unauthenticated returns synchronously without extra fetch
    const r3 = await probeFeedbackSession({ fetchImpl: guestFetch })
    assert.equal(r3.status, 'unauthenticated')
    assert.equal(calls, 2)

    // 4. Invalidation forces a fresh probe and caches authenticated customer
    invalidateFeedbackSessionCache()
    assert.equal(readFeedbackSessionSnapshot().status, 'idle')
    const r4 = await probeFeedbackSession({
      fetchImpl: async () => {
        calls += 1
        return new Response(
          JSON.stringify({
            authenticated: true,
            customer: { id: 'cust_247', email: 'v@example.com', first_name: 'Vera', last_name: 'Lin' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })
    assert.equal(r4.status, 'authenticated')
    assert.equal(r4.accountKey, 'id:cust_247')
    assert.deepEqual(r4.prefill, { name: 'Vera Lin', email: 'v@example.com' })
    assert.equal(calls, 3)

    // 5. P1-2: Overall AbortController timeout aborts fetch, releases slot, allows immediate retry, and ignores late old responses
    resetFeedbackSessionCacheForTests()
    let capturedSignal: AbortSignal | undefined
    let releaseLateResponse!: () => void
    const lateGate = new Promise<void>((resolve) => {
      releaseLateResponse = resolve
    })
    let timeoutCalls = 0
    const hungIgnoringAbortFetch: typeof fetch = async (_url, init) => {
      timeoutCalls += 1
      capturedSignal = init?.signal ?? undefined
      await lateGate
      return new Response(
        JSON.stringify({
          authenticated: true,
          customer: { id: 'cust_stale', email: 'stale@example.com', first_name: 'Stale' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const timedOut = await probeFeedbackSession({
      fetchImpl: hungIgnoringAbortFetch,
      timeoutMs: 35,
    })
    assert.equal(timedOut.status, 'error')
    assert.equal(capturedSignal?.aborted, true, 'Timeout must abort underlying AbortController')
    assert.equal(readFeedbackSessionSnapshot().status, 'idle')

    // Slot is released -> next probe immediately launches a fresh request
    const retried = await probeFeedbackSession({
      timeoutMs: 1000,
      fetchImpl: async () => {
        timeoutCalls += 1
        return new Response(JSON.stringify({ authenticated: false, customer: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    assert.equal(retried.status, 'unauthenticated')
    assert.equal(timeoutCalls, 2)

    // Late resolution from the timed-out request must NEVER overwrite the newer cache snapshot
    releaseLateResponse()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(readFeedbackSessionSnapshot().status, 'unauthenticated')
    assert.equal(readFeedbackSessionSnapshot().accountKey, null)

    resetFeedbackSessionCacheForTests()
  })
})

describe('Item 243 Wave 2: Real Next.js + Playwright Chromium Auth Gate, Pending Moderation, 401 Roundtrip & 3-Tab Logout E2E', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let tempScreenshotDir: string | null = null
  let origin = ''

  const PRODUCT_HANDLE = 'item243-cuban-chain'
  const PRODUCT_ID = 'prod_item243_chain'
  const LIVE_ACCESS_TOKEN = 'item243_live_customer_at'
  const LIVE_REFRESH_TOKEN = 'item243_live_customer_rt'
  const OTHER_ACCESS_TOKEN = 'item243_other_customer_at'
  const OTHER_REFRESH_TOKEN = 'item243_other_customer_rt'

  let feedbackMode: 'pending' | 'approved' | 'rate_limit_429' | 'expired_401' = 'pending'
  let activeTokens = new Set<string>([LIVE_ACCESS_TOKEN, OTHER_ACCESS_TOKEN])
  let profileProbeCount = 0
  let recordedFeedbackCalls: Array<{ auth: string | null; body: Record<string, unknown> }> = []
  let recordedMediaCalls: Array<{ auth: string | null }> = []

  const BASE_STORE_REVIEWS = {
    total: 2,
    current_page: 1,
    max_pages: 1,
    reviews: [
      {
        id: 'rev_existing_1',
        reviewer_name: 'Elena Ross',
        rating: 5,
        title: 'Flawless VVS Shine',
        content: 'The custom Cuban link clasp feels super substantial and shines under every light.',
        review_date: '2026-10-12 10:00:00',
        media: [],
      },
      {
        id: 'rev_existing_2',
        reviewer_name: 'Devon Brooks',
        rating: 5,
        title: 'Fast Custom Craftsmanship',
        content: 'Communication during CAD review was clear and the final pendant matched the render.',
        review_date: '2026-10-08 10:00:00',
        media: [],
      },
    ],
  }

  const BASE_DISCUSSION = {
    total: 2,
    current_page: 1,
    max_pages: 1,
    reviews: [
      {
        id: 'qa_existing_1',
        product_id: PRODUCT_ID,
        parent_id: '',
        reviewer_name: 'Chris M.',
        content: 'Does the 12mm chain come with a double-lock box clasp?',
        review_date: '2026-10-10 10:00:00',
        media: [],
        children: [
          {
            id: 'qa_nested',
            product_id: PRODUCT_ID,
            parent_id: 'qa_existing_1',
            reviewer_name: 'Taylor',
            content: 'Yes, it ships with our custom double-lock box clasp and side safeties.',
            review_date: '2026-10-11 10:00:00',
            media: [],
            children: [],
          },
        ],
      },
    ],
  }

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      const chunks: Buffer[] = []
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8')

        if (url.pathname === `/store/catalog/products/${PRODUCT_HANDLE}`) {
          res.end(
            JSON.stringify({
              region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
              product: {
                id: PRODUCT_ID,
                handle: PRODUCT_HANDLE,
                title: '12mm Iced Cuban Chain',
                subtitle: '925 Silver & VVS Moissanite',
                description: '<p>Hand-set stones with box clasp.</p>',
                thumbnail: 'https://img.365d4u.com/wp-content/uploads/chain-243.jpg',
                media: [{ type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/chain-243.jpg' }],
                from_price: '320.00',
                requires_quote: false,
                is_ready_to_ship: true,
                sales_channel_id: 'sc_default',
                region_id: 'reg_usd',
                currency_code: 'usd',
                options: [],
                variants: [
                  {
                    id: 'var_243_1',
                    title: '20 inch',
                    sku: 'SKU-243',
                    price: '320.00',
                    compare_at_price: '420.00',
                    in_stock: true,
                    options: [],
                  },
                ],
                categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
                tags: [],
              },
            })
          )
          return
        }

        if (url.pathname === '/store/catalog/context') {
          res.end(
            JSON.stringify({
              region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
              sales_channel_ids: ['sc_default'],
              default_sales_channel_id: 'sc_default',
            })
          )
          return
        }

        if (url.pathname === '/store/legacy') {
          const action = url.searchParams.get('action')
          if (action === 'reviews') {
            res.end(JSON.stringify(BASE_STORE_REVIEWS))
            return
          }
          if (action === 'product_reviews') {
            res.end(JSON.stringify(BASE_DISCUSSION))
            return
          }
          res.end(JSON.stringify({}))
          return
        }

        if (url.pathname === '/store/account/auth/password/login' && req.method === 'POST') {
          const parsed = JSON.parse(rawBody || '{}') as { email?: string }
          const isOther = parsed.email?.trim().toLowerCase() === 'other@example.com'
          const accessToken = isOther ? OTHER_ACCESS_TOKEN : LIVE_ACCESS_TOKEN
          const refreshToken = isOther ? OTHER_REFRESH_TOKEN : LIVE_REFRESH_TOKEN
          activeTokens.add(accessToken)
          res.end(
            JSON.stringify({
              access_token: accessToken,
              refresh_token: refreshToken,
              expires_in: 900,
              refresh_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
              customer: isOther
                ? {
                    id: 'cust_other',
                    email: 'other@example.com',
                    first_name: 'Sora',
                    last_name: 'Kim',
                  }
                : {
                    id: 'cust_243',
                    email: 'marcus@example.com',
                    first_name: 'Marcus',
                    last_name: 'Cole',
                  },
            })
          )
          return
        }

        if (url.pathname === '/store/account/auth/logout' && req.method === 'POST') {
          activeTokens.clear()
          res.end(JSON.stringify({ ok: true, revoked_count: 1 }))
          return
        }

        if (url.pathname === '/store/account/profile' && req.method === 'GET') {
          profileProbeCount += 1
          const auth = req.headers.authorization ?? ''
          if (auth === `Bearer ${LIVE_ACCESS_TOKEN}` && activeTokens.has(LIVE_ACCESS_TOKEN)) {
            res.end(
              JSON.stringify({
                id: 'cust_243',
                email: 'marcus@example.com',
                first_name: 'Marcus',
                last_name: 'Cole',
                phone: null,
                email_verified: true,
                has_password: true,
                linked_providers: ['emailpass'],
                active_session_count: 1,
              })
            )
            return
          }
          if (auth === `Bearer ${OTHER_ACCESS_TOKEN}` && activeTokens.has(OTHER_ACCESS_TOKEN)) {
            res.end(
              JSON.stringify({
                id: 'cust_other',
                email: 'other@example.com',
                first_name: 'Sora',
                last_name: 'Kim',
                phone: null,
                email_verified: true,
                has_password: true,
                linked_providers: ['emailpass'],
                active_session_count: 1,
              })
            )
            return
          }
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }

        if (url.pathname === '/store/account/auth/refresh' && req.method === 'POST') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Session revoked.' }))
          return
        }

        if (url.pathname === '/store/review-media-upload/prepare' && req.method === 'POST') {
          recordedMediaCalls.push({ auth: req.headers.authorization ?? null })
          const auth = req.headers.authorization ?? ''
          const token = auth.replace(/^Bearer\s+/i, '')
          if (!token || !activeTokens.has(token)) {
            res.statusCode = 401
            res.end(JSON.stringify({ message: 'Please sign in to submit a review or question.' }))
            return
          }
          const parsed = JSON.parse(rawBody || '{}') as { content_type?: string }
          const mime = parsed.content_type || 'image/webp'
          const extMap: Record<string, string> = {
            'image/webp': 'webp',
            'image/jpeg': 'jpg',
            'image/png': 'png',
            'image/gif': 'gif',
          }
          const ext = extMap[mime] || 'webp'
          res.end(
            JSON.stringify({
              upload_url: `https://acct123.r2.cloudflarestorage.com/d4u-media/c365/medusa/pending-media/store-review-11111111-2222-4333-8444-555555555555.${ext}?X-Amz-Signature=item243`,
              method: 'PUT',
              headers: { 'Content-Type': mime },
              upload_ticket: `eyJzY29wZSI6InN0b3JlLXJldmlldyJ9.${'F'.repeat(43)}`,
              expires_in_seconds: 300,
            })
          )
          return
        }

        if (url.pathname === '/store/review-media-upload/complete' && req.method === 'POST') {
          const auth = req.headers.authorization ?? ''
          const token = auth.replace(/^Bearer\s+/i, '')
          if (!token || !activeTokens.has(token)) {
            res.statusCode = 401
            res.end(JSON.stringify({ message: 'Please sign in to submit a review or question.' }))
            return
          }
          res.end(
            JSON.stringify({
              url: 'https://img.365d4u.com/c365/medusa/review-243-01J00000000000000000000000.webp',
              key: 'c365/medusa/review-243-01J00000000000000000000000.webp',
              content_type: 'image/webp',
              size_bytes: 16,
            })
          )
          return
        }

        if (url.pathname === '/store/review-media' && req.method === 'POST') {
          res.statusCode = 410
          res.end(
            JSON.stringify({
              code: 'DIRECT_UPLOAD_REQUIRED',
              message: 'Direct R2 upload required.',
            })
          )
          return
        }

        if (url.pathname === '/store/feedback' && req.method === 'POST') {
          const parsed = JSON.parse(rawBody || '{}') as Record<string, unknown>
          recordedFeedbackCalls.push({
            auth: req.headers.authorization ?? null,
            body: parsed,
          })

          if (parsed.type === 'newsletter') {
            res.end(JSON.stringify({ success: true }))
            return
          }

          if (feedbackMode === 'rate_limit_429') {
            res.statusCode = 429
            res.setHeader('Retry-After', '45')
            res.end(
              JSON.stringify({
                code: 'RATE_LIMITED',
                message: 'Too many submissions. Please wait and try again.',
              })
            )
            return
          }

          const auth = req.headers.authorization ?? ''
          const token = auth.replace(/^Bearer\s+/i, '')
          if (feedbackMode === 'expired_401' || !token || !activeTokens.has(token)) {
            activeTokens.delete(token)
            res.statusCode = 401
            res.end(
              JSON.stringify({
                code: 'UNAUTHORIZED',
                message: 'Unauthorized',
              })
            )
            return
          }

          if (feedbackMode === 'approved') {
            res.end(
              JSON.stringify({
                success: true,
                review_id: 'rev_live_approved',
                status: 'approved',
                requires_approval: false,
              })
            )
            return
          }

          res.end(
            JSON.stringify({
              success: true,
              review_id: 'rev_live_pending',
              status: 'pending',
              requires_approval: true,
            })
          )
          return
        }

        if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
          res.statusCode = 202
          res.end(JSON.stringify({ event_id: 'evt_243', queued: false }))
          return
        }

        res.statusCode = 404
        res.end(JSON.stringify({ message: 'Not found' }))
      })
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item243',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item243',
      STOREFRONT_COOKIE_SECRET: 'item243_test_secret_at_least_32_characters_long',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: 'https://acct123.r2.cloudflarestorage.com',
      R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: '/d4u-media/c365/medusa/pending-video/',
    }
    delete env.APP_ORIGIN
    delete env.NEXT_PUBLIC_SITE_URL

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    workspace = await mkdtemp(path.join(WEB_ROOT, '.item243-'))
    const cwd = path.join(workspace, 'apps/web')
    await mkdir(cwd, { recursive: true })
    await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
    for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
      await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
    }
    await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })

    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], { cwd, env })
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 20000)
      server.once('exit', () => {
        clearTimeout(timeout)
        reject(new Error(output))
      })
      server.once('error', reject)
      server.stderr.on('data', (chunk) => { output += chunk })
      server.stdout.on('data', (chunk) => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close().catch(() => {})
    if (nextProc?.pid && nextProc.exitCode == null && nextProc.signalCode == null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
    if (tempScreenshotDir) {
      await rm(tempScreenshotDir, { recursive: true, force: true })
    }
  })

  beforeEach(() => {
    feedbackMode = 'pending'
    activeTokens = new Set<string>([LIVE_ACCESS_TOKEN, OTHER_ACCESS_TOKEN])
    profileProbeCount = 0
    recordedFeedbackCalls = []
    recordedMediaCalls = []
  })

  async function installExternalRouteStub(target: BrowserContext | Page) {
    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    )
    await target.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) {
        if (req.resourceType() === 'image') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
        }
        return route.fulfill({ status: 204, body: '' })
      }
      return route.continue()
    })
  }

  async function createIsolatedPage(viewport: { width: number; height: number }): Promise<{
    context: BrowserContext
    page: Page
    pageErrors: string[]
    consoleErrors: string[]
    close: () => Promise<void>
  }> {
    const context = await browser!.newContext({ baseURL: origin, viewport })
    await installExternalRouteStub(context)
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    return { context, page, pageErrors, consoleErrors, close: () => context.close() }
  }

  async function assertCleanVisualInvariants(page: Page, label: string) {
    const metrics = await page.evaluate(() => {
      const overflow =
        document.documentElement.scrollWidth > document.documentElement.clientWidth
      const blurredNodes: string[] = []
      for (const el of Array.from(document.querySelectorAll('[role="dialog"], [data-pdp-modal-overlay]'))) {
        const style = window.getComputedStyle(el)
        if (
          (style.backdropFilter && style.backdropFilter !== 'none') ||
          ((style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
            (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
        ) {
          blurredNodes.push(el.tagName)
        }
      }
      return { overflow, blurredNodes }
    })
    assert.equal(metrics.overflow, false, `${label}: expected zero horizontal overflow`)
    assert.deepEqual(metrics.blurredNodes, [], `${label}: expected zero backdrop-blur on feedback modal/overlay`)
  }

  it('Item 247: unauthenticated clicks across /customer-says & PDP (Write a Review, Ask a Question, Reply) show button loading with 0 modals, redirect directly to /account/login?next=..., and direct ?open=... visits clean URL without loop', async () => {
    for (const [label, viewport] of [
      ['desktop', { width: 1440, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
    ] as const) {
      const session = await createIsolatedPage(viewport)
      try {
        const { page } = session

        // 1. /customer-says?rating=5 -> delayed first session probe -> button shows loading/disabled with ZERO modal -> direct redirect
        const firstProbeBarrier = { release: null as (() => void) | null }
        let firstProbeIntercepted = false
        await page.route('**/account/api/auth/session', async (route) => {
          if (!firstProbeIntercepted) {
            firstProbeIntercepted = true
            await new Promise<void>((resolve) => {
              firstProbeBarrier.release = resolve
            })
          }
          await route.continue()
        })

        await page.goto('/customer-says?rating=5', { waitUntil: 'load' })
        const writeBtn = page.locator('[data-customer-says-write-review-trigger="true"]')
        await writeBtn.waitFor({ state: 'visible' })
        await writeBtn.click()

        // While first probe is in flight: button itself shows lightweight loading/disabled state, ZERO modal opened!
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-customer-says-write-review-trigger="true"]')
              ?.getAttribute('aria-busy') === 'true'
        )
        assert.equal(await writeBtn.isDisabled(), true)
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
        assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)

        firstProbeBarrier.release?.()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === '/customer-says?rating=5&open=review'
        )
        assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)
        await assertCleanVisualInvariants(page, `${label} /account/login after /customer-says click`)

        if (label === 'desktop') {
          await page.waitForTimeout(260)
          const envPath = process.env.ITEM243_SCREENSHOT_PATH?.trim()
          let targetPath: string
          if (envPath) {
            targetPath = envPath
            await mkdir(path.dirname(targetPath), { recursive: true })
          } else {
            tempScreenshotDir = await mkdtemp(path.join(os.tmpdir(), 'item243-shot-'))
            targetPath = path.join(tempScreenshotDir, 'item243-w2-feedback-auth-ui.png')
          }
          await page.screenshot({
            path: targetPath,
            fullPage: false,
            animations: 'disabled',
          })
          const info = await stat(targetPath)
          assert.ok(info.size > 1000, 'Screenshot PNG should be non-empty')
        }

        // 2. PDP Write a Review -> 0 modal -> direct redirect with ?open=review
        await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })

        await section.locator('[data-pdp-write-review-trigger="true"]').click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=review`
        )
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)
        assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)

        // 3. Go back to PDP (in-memory auth cache already knows guest) -> Ask a Question -> instant 0-modal redirect with 0 PDP session probes
        await page.goBack()
        await section.waitFor({ state: 'visible' })
        let pdpSessionRequestsOnCachedClick = 0
        await page.unroute('**/account/api/auth/session')
        await page.route('**/account/api/auth/session', async (route) => {
          const referer = route.request().headers()['referer'] ?? ''
          try {
            if (new URL(referer).pathname === `/product/${PRODUCT_HANDLE}`) {
              pdpSessionRequestsOnCachedClick += 1
            }
          } catch {
            // Ignore malformed/absent referer
          }
          await route.continue()
        })

        await section.locator('[data-pdp-tab="qa"]').click()
        await section.locator('[data-pdp-ask-question-trigger="true"]').click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=question`
        )
        assert.equal(await page.locator('[data-pdp-qa-modal="true"]').count(), 0)
        assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)
        assert.equal(
          pdpSessionRequestsOnCachedClick,
          0,
          'Cached guest click on PDP Ask a Question must emit 0 session probes from PDP'
        )

        // 4. Go back to PDP -> Reply on Chris M.'s question -> 0 modal -> direct redirect with ?open=reply&replyTo=qa_existing_1 (still 0 PDP probes)
        await page.goBack()
        await section.waitFor({ state: 'visible' })
        await section.locator('[data-pdp-tab="qa"]').click()
        await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') ===
              `/product/${PRODUCT_HANDLE}?open=reply&replyTo=qa_existing_1`
        )
        assert.equal(await page.locator('[data-pdp-qa-modal="true"]').count(), 0)
        assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)
        assert.equal(
          pdpSessionRequestsOnCachedClick,
          0,
          'Cached guest click on PDP Reply must emit 0 session probes from PDP'
        )

        // 5. Direct unauthenticated visit to URLs carrying ?open=... silently strips params with 0 modal and 0 redirect loop
        await page.goto('/customer-says?rating=5&open=review', { waitUntil: 'load' })
        await page.waitForFunction(
          () =>
            window.location.pathname === '/customer-says' &&
            window.location.search === '?rating=5'
        )
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)

        await page.goto(`/product/${PRODUCT_HANDLE}?open=reply&replyTo=qa_existing_1`, {
          waitUntil: 'load',
        })
        await section.waitFor({ state: 'visible' })
        await page.waitForFunction(
          (handle) =>
            window.location.pathname === `/product/${handle}` &&
            window.location.search === '',
          PRODUCT_HANDLE
        )
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
        assert.equal(await page.locator('[data-pdp-qa-modal="true"]').count(), 0)

        assert.equal(recordedFeedbackCalls.length, 0, 'Zero anonymous feedback writes allowed')
        assert.equal(recordedMediaCalls.length, 0, 'Zero anonymous media uploads allowed')
        assert.deepEqual(session.pageErrors, [])
        assert.deepEqual(session.consoleErrors, [])
      } finally {
        await session.close()
      }
    }
  })

  it('Item 247: signing in from direct-login redirects smoothly auto-opens the intended writable modal (/customer-says review, PDP review, PDP question, PDP reply target) and strips temporary URL params', async () => {
    // Flow A: /customer-says?rating=5 Write a Review -> real login -> auto-opens WriteStoreReviewModal + cleans URL + reload stays closed
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      try {
        const { page } = session
        await page.goto('/customer-says?rating=5', { waitUntil: 'load' })
        await page.locator('[data-customer-says-write-review-trigger="true"]').click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === '/customer-says?rating=5&open=review'
        )

        await page.locator('#account-email').waitFor({ state: 'visible' })
        await page.locator('#account-email').fill('marcus@example.com')
        await page.locator('button', { hasText: 'Sign in with password' }).click()
        await page.locator('input[type="password"]').waitFor({ state: 'visible' })
        await page.locator('input[type="password"]').fill('Password123')
        await page.locator('form button[type="submit"]').click()

        // Returns to /customer-says?rating=5, strips open=review, and auto-opens writable modal
        await page.locator('#pdp-review-content').waitFor({ state: 'visible' })
        await page.waitForFunction(
          () =>
            window.location.pathname === '/customer-says' &&
            window.location.search === '?rating=5'
        )
        assert.equal(await page.locator('#pdp-review-name').inputValue(), 'Marcus Cole')
        await assertCleanVisualInvariants(page, 'auto-reopened /customer-says review modal')

        // Reloading after URL cleanup must NOT auto-open modal again
        await page.reload({ waitUntil: 'load' })
        await page.locator('[data-customer-says-write-review-trigger="true"]').waitFor({ state: 'visible' })
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)
        assert.deepEqual(session.pageErrors, [])
      } finally {
        await session.close()
      }
    }

    // Flow B: PDP Reply -> real login -> auto-opens Reply to Chris M. modal + strips open/replyTo + verifies PDP open=review & open=question
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      try {
        const { page } = session
        await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })
        await section.locator('[data-pdp-tab="qa"]').click()
        await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()

        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') ===
              `/product/${PRODUCT_HANDLE}?open=reply&replyTo=qa_existing_1`
        )

        await page.locator('#account-email').waitFor({ state: 'visible' })
        await page.locator('#account-email').fill('marcus@example.com')
        await page.locator('button', { hasText: 'Sign in with password' }).click()
        await page.locator('input[type="password"]').waitFor({ state: 'visible' })
        await page.locator('input[type="password"]').fill('Password123')
        await page.locator('form button[type="submit"]').click()

        // Returns to PDP, strips open & replyTo, activates Q&A tab, and auto-opens "Reply to Chris M."
        await page.locator('#pdp-qa-content').waitFor({ state: 'visible' })
        await page.waitForFunction(
          (handle) =>
            window.location.pathname === `/product/${handle}` &&
            window.location.search === '',
          PRODUCT_HANDLE
        )
        assert.equal(
          ((await page.locator('[data-pdp-qa-modal="true"] h2').textContent()) ?? '').trim(),
          'Reply to Chris M.'
        )
        assert.equal(await section.locator('[data-pdp-tab="qa"]').getAttribute('aria-selected'), 'true')
        await assertCleanVisualInvariants(page, 'auto-reopened PDP reply modal')

        // Reloading after URL cleanup stays closed
        await page.reload({ waitUntil: 'load' })
        await section.waitFor({ state: 'visible' })
        assert.equal(await page.locator('[data-pdp-qa-modal="true"]').count(), 0)

        // Authenticated return with ?open=question auto-opens Ask a Question modal & strips URL
        await page.goto(`/product/${PRODUCT_HANDLE}?open=question`, { waitUntil: 'load' })
        await page.locator('#pdp-qa-content').waitFor({ state: 'visible' })
        await page.waitForFunction(() => window.location.search === '')
        assert.equal(
          ((await page.locator('[data-pdp-qa-modal="true"] h2').textContent()) ?? '').trim(),
          'Ask a Question'
        )

        // Authenticated return with ?open=review auto-opens Write a Store Review modal & strips URL
        await page.goto(`/product/${PRODUCT_HANDLE}?open=review`, { waitUntil: 'load' })
        await page.locator('#pdp-review-content').waitFor({ state: 'visible' })
        await page.waitForFunction(() => window.location.search === '')

        assert.deepEqual(session.pageErrors, [])
      } finally {
        await session.close()
      }
    }
  })

  it('authenticates via real Path=/account HttpOnly cookies, submits email-free review & Q&A with pending moderation receipt without spoofing public lists', async () => {
    const session = await createIsolatedPage({ width: 1440, height: 900 })
    try {
      const { page } = session

      await page.goto('/customer-says', { waitUntil: 'load' })
      const loginStatus = await page.evaluate(async () => {
        const res = await fetch('/account/api/auth/password/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
        })
        return res.status
      })
      assert.equal(loginStatus, 200)

      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await page.locator('#pdp-review-content').waitFor({ state: 'visible' })
      assert.equal(await page.locator('#pdp-review-email').count(), 0, 'Must NOT render email input')
      assert.equal(await page.locator('#pdp-review-name').inputValue(), 'Marcus Cole')

      await page.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles({
        name: 'unboxing.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await page.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      const pendingReviewText = 'Pending moderation sentinel review text 243-abc.'
      await page.locator('#pdp-review-content').fill(pendingReviewText)
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()

      const receipt = page.locator('[data-pdp-write-review-modal="true"] [data-feedback-moderation-receipt="pending"]')
      await receipt.waitFor({ state: 'visible' })
      const receiptText = (await receipt.textContent()) ?? ''
      assert.ok(receiptText.includes('Submitted for review'))
      assert.ok(receiptText.includes('once approved'))
      await assertCleanVisualInvariants(page, 'desktop pending review receipt')

      await page.locator('[data-feedback-receipt-done="true"]').click()
      await page.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })

      await page.locator('[data-feedback-moderation-receipt="pending"]').waitFor({ state: 'visible' })
      const publicGridText = (await page.locator('[data-customer-says-reviews-grid="true"]').textContent()) ?? ''
      assert.equal(
        publicGridText.includes(pendingReviewText),
        false,
        'Pending review MUST NOT be optimistically inserted into public reviews list'
      )
      assert.equal(recordedMediaCalls.length, 1)
      assert.equal(recordedMediaCalls[0].auth, `Bearer ${LIVE_ACCESS_TOKEN}`)
      assert.equal(recordedFeedbackCalls.length, 1)
      assert.equal(recordedFeedbackCalls[0].auth, `Bearer ${LIVE_ACCESS_TOKEN}`)
      assert.equal('email' in recordedFeedbackCalls[0].body, false)

      await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
      const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
      await section.waitFor({ state: 'visible' })
      await section.locator('[data-pdp-tab="qa"]').click()
      await section.locator('[data-pdp-ask-question-trigger="true"]').click()
      await page.locator('#pdp-qa-content').waitFor({ state: 'visible' })
      assert.equal(await page.locator('#pdp-qa-email').count(), 0, 'Q&A modal must NOT render email input')

      const pendingQuestionText = 'Pending moderation sentinel question 243-xyz?'
      await page.locator('#pdp-qa-content').fill(pendingQuestionText)
      await page.locator('[data-pdp-qa-modal="true"] button[type="submit"]').click()

      const qaReceipt = page.locator('[data-pdp-qa-modal="true"] [data-feedback-moderation-receipt="pending"]')
      await qaReceipt.waitFor({ state: 'visible' })
      assert.ok(((await qaReceipt.textContent()) ?? '').includes('Question submitted'))
      await page.locator('[data-feedback-receipt-done="true"]').click()

      const qaPanelText = (await section.locator('[data-pdp-panel="qa"]').textContent()) ?? ''
      assert.equal(
        qaPanelText.includes(pendingQuestionText),
        false,
        'Pending question MUST NOT be optimistically inserted into public Q&A list'
      )

      assert.deepEqual(session.pageErrors, [])
      assert.deepEqual(session.consoleErrors, [])
    } finally {
      await session.close()
    }
  })

  it('P1-1 + P1-2: survives 429 & 401, invalidates auth cache on 401 close/reopen, and restores content/rating/attachment after Sign In Again same-account roundtrip', async () => {
    const session = await createIsolatedPage({ width: 1440, height: 900 })
    try {
      const { page } = session

      await page.goto('/customer-says?rating=5', { waitUntil: 'load' })
      await page.evaluate(async () => {
        await fetch('/account/api/auth/password/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
        })
      })

      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await page.locator('#pdp-review-content').waitFor({ state: 'visible' })

      // Select 4 stars, upload 1 PNG, edit display name, and fill review body
      await page.locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 4 out of 5 stars"]').click()
      await page.locator('#pdp-review-name').fill('Marcus C.')
      const draftText = 'My 4-star custom chain draft that must survive 429, 401, and Sign In Again.'
      await page.locator('#pdp-review-content').fill(draftText)
      await page.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles({
        name: 'clasp-photo.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await page.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      // 1. Trigger 429 -> clear alert & draft intact
      feedbackMode = 'rate_limit_429'
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      const alert429 = page.locator('[data-pdp-write-review-modal="true"] [role="alert"]')
      await alert429.waitFor({ state: 'visible' })
      assert.ok(((await alert429.textContent()) ?? '').includes('Too many submissions'))
      assert.equal(await page.locator('#pdp-review-content').inputValue(), draftText)

      // 2. Trigger mid-session 401 -> inline re-auth prompt + draft persisted to sessionStorage + cache invalidated
      feedbackMode = 'expired_401'
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      await page.locator('[data-feedback-reauth-alert="true"]').waitFor({ state: 'visible' })
      assert.equal(
        await page.locator('[data-feedback-reauth-cta="true"]').getAttribute('href'),
        '/account/login?next=%2Fcustomer-says%3Frating%3D5%26open%3Dreview'
      )
      assert.equal(await page.locator('#pdp-review-content').inputValue(), draftText)

      // 3. P1-2 + Item 247: Closing & re-clicking after 401 MUST re-probe session (strictly 1 request from /customer-says) and redirect straight to /account/login (zero modal)
      let customerSaysSessionProbesAfter401 = 0
      await page.route('**/account/api/auth/session', async (route) => {
        const referer = route.request().headers()['referer'] ?? ''
        try {
          if (new URL(referer).pathname === '/customer-says') {
            customerSaysSessionProbesAfter401 += 1
          }
        } catch {
          // Ignore absent referer
        }
        await route.continue()
      })
      await page.keyboard.press('Escape')
      await page.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })

      feedbackMode = 'pending'
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === '/customer-says?rating=5&open=review'
      )
      await page.unroute('**/account/api/auth/session')
      assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)
      assert.equal(await page.locator('[data-feedback-auth-gate="true"]').count(), 0)
      assert.equal(
        customerSaysSessionProbesAfter401,
        1,
        'Re-clicking after 401 must issue exactly 1 fresh /account/api/auth/session probe from /customer-says'
      )

      // 4. P1-1 + Item 247: Sign in as SAME account on real /account/login -> return to /customer-says?rating=5 -> modal AUTO-OPENS with draft restored & URL cleaned!
      await page.locator('#account-email').waitFor({ state: 'visible' })
      await page.locator('#account-email').fill('marcus@example.com')
      await page.locator('button', { hasText: 'Sign in with password' }).click()
      await page.locator('input[type="password"]').waitFor({ state: 'visible' })
      await page.locator('input[type="password"]').fill('Password123')
      await page.locator('form button[type="submit"]').click()

      await page.locator('#pdp-review-content').waitFor({ state: 'visible' })
      await page.locator('[data-feedback-draft-restored="true"]').waitFor({ state: 'visible' })
      await page.waitForFunction(
        () =>
          window.location.pathname === '/customer-says' &&
          window.location.search === '?rating=5'
      )

      assert.equal(await page.locator('#pdp-review-content').inputValue(), draftText)
      assert.equal(await page.locator('#pdp-review-name').inputValue(), 'Marcus C.')
      assert.equal(
        await page
          .locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 4 out of 5 stars"]')
          .getAttribute('aria-pressed'),
        'true',
        'Restored star rating must remain 4 / 5'
      )
      assert.equal(
        await page
          .locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]')
          .count(),
        1,
        'Restored attachment must remain present after re-login'
      )

      // Submit restored draft -> clears sessionStorage draft cleanly
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      await page
        .locator('[data-pdp-write-review-modal="true"] [data-feedback-moderation-receipt="pending"]')
        .waitFor({ state: 'visible' })
      await page.locator('[data-feedback-receipt-done="true"]').click()

      // Reopening after successful submit must start clean
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await page.locator('#pdp-review-content').waitFor({ state: 'visible' })
      assert.equal(await page.locator('#pdp-review-content').inputValue(), '')
      assert.equal(
        await page
          .locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]')
          .count(),
        0
      )

      assert.deepEqual(session.pageErrors, [])
    } finally {
      await session.close()
    }
  })

  it('P1-1 + P1-2: 3-tab cross-tab logout & account switch (and 401 -> cross-tab switch to B) completely resets open modal drafts, attachments, ratings, reply target, and 401 alerts', async () => {
    const context = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    await installExternalRouteStub(context)
    try {
      const tabReviews = await context.newPage()
      const tabPdp = await context.newPage()
      const tabAccount = await context.newPage()
      tabReviews.setDefaultTimeout(10000)
      tabPdp.setDefaultTimeout(10000)
      tabAccount.setDefaultTimeout(10000)

      // Sign in as Account A (Marcus Cole)
      await tabReviews.goto('/customer-says', { waitUntil: 'load' })
      await tabReviews.evaluate(async () => {
        await fetch('/account/api/auth/password/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
        })
      })

      // Tab 1: Open Write a Review modal as A -> fill 4-star draft + 1 PNG attachment
      await tabReviews.locator('[data-customer-says-write-review-trigger="true"]').click()
      await tabReviews.locator('#pdp-review-content').waitFor({ state: 'visible' })
      await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 4 out of 5 stars"]').click()
      await tabReviews.locator('#pdp-review-name').fill('Marcus Custom')
      await tabReviews.locator('#pdp-review-content').fill('Account A private store review draft')
      await tabReviews.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles({
        name: 'account-a-review.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      // Tab 2: Open PDP Reply modal (replying to Chris M.) as A -> fill draft + 1 PNG attachment
      await tabPdp.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
      const section = tabPdp.locator('main [data-pdp-reviews-qa-section="true"]')
      await section.waitFor({ state: 'visible' })
      await section.locator('[data-pdp-tab="qa"]').click()
      await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
      await tabPdp.locator('#pdp-qa-content').waitFor({ state: 'visible' })
      assert.ok(((await tabPdp.locator('[data-pdp-qa-modal="true"] h2').textContent()) ?? '').includes('Reply to Chris M.'))
      await tabPdp.locator('#pdp-qa-name').fill('Marcus Custom')
      await tabPdp.locator('#pdp-qa-content').fill('Account A private reply draft to Chris')
      await tabPdp.locator('[data-pdp-qa-modal="true"] input[type="file"]').setInputFiles({
        name: 'account-a-reply.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await tabPdp.locator('[data-pdp-qa-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      // Tab 3: Open /account/profile and click real "Sign out of this device"
      await tabAccount.goto('/account/profile', { waitUntil: 'load' })
      const signOutBtn = tabAccount.locator('button', { hasText: 'Sign out of this device' })
      await signOutBtn.waitFor({ state: 'visible' })
      await signOutBtn.click()
      await tabAccount.waitForURL((u) => u.pathname === '/account/login')

      // Tab 1 & Tab 2 open modals must immediately flip to Sign-In Gate (never stuck on Verifying spinner)
      await tabReviews.bringToFront()
      await tabReviews.locator('[data-feedback-auth-gate="true"]').waitFor({ state: 'visible' })
      assert.equal(await tabReviews.locator('[data-feedback-auth-loading="true"]').count(), 0)
      assert.equal(await tabReviews.locator('#pdp-review-content').count(), 0)

      await tabPdp.bringToFront()
      await tabPdp.locator('[data-feedback-auth-gate="true"]').waitFor({ state: 'visible' })
      assert.equal(await tabPdp.locator('[data-feedback-auth-loading="true"]').count(), 0)
      assert.equal(await tabPdp.locator('#pdp-qa-content').count(), 0)

      // Path A: Tab 3 signs in as Account B (Sora Kim) while Tab 1 & Tab 2 modals remain OPEN
      await tabAccount.bringToFront()
      await tabAccount.locator('#account-email').waitFor({ state: 'visible' })
      await tabAccount.locator('#account-email').fill('other@example.com')
      await tabAccount.locator('button', { hasText: 'Sign in with password' }).click()
      await tabAccount.locator('input[type="password"]').waitFor({ state: 'visible' })
      await tabAccount.locator('input[type="password"]').fill('Password123')
      await tabAccount.locator('form button[type="submit"]').click()
      await tabAccount.waitForURL(
        (u) => u.pathname.startsWith('/account') && u.pathname !== '/account/login'
      )

      // Tab 1 (Store Review): MUST reset content, rating (5/5), attachments (0), and prefill Sora Kim
      await tabReviews.bringToFront()
      await tabReviews.locator('#pdp-review-content').waitFor({ state: 'visible' })
      await tabReviews.waitForFunction(
        () => (document.getElementById('pdp-review-name') as HTMLInputElement)?.value === 'Sora Kim'
      )
      assert.equal(await tabReviews.locator('#pdp-review-content').inputValue(), '')
      assert.equal(
        await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').count(),
        0,
        'Old Account A attachments must be purged when switching to Account B'
      )
      assert.equal(
        await tabReviews
          .locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 5 out of 5 stars"]')
          .getAttribute('aria-pressed'),
        'true',
        'Store review rating must reset to default 5/5 for Account B'
      )

      // Tab 2 (PDP Reply -> switched to Account B): MUST reset content, attachments (0), replyTarget, and prefill Sora Kim
      await tabPdp.bringToFront()
      await tabPdp.locator('#pdp-qa-content').waitFor({ state: 'visible' })
      await tabPdp.waitForFunction(
        () => (document.getElementById('pdp-qa-name') as HTMLInputElement)?.value === 'Sora Kim'
      )
      assert.equal(await tabPdp.locator('#pdp-qa-content').inputValue(), '')
      assert.equal(
        await tabPdp.locator('[data-pdp-qa-modal="true"] button[aria-label="Remove attachment"]').count(),
        0,
        'Old Account A Q&A attachments must be purged when switching to Account B'
      )
      assert.equal(
        ((await tabPdp.locator('[data-pdp-qa-modal="true"] h2').textContent()) ?? '').trim(),
        'Ask a Question',
        'Old Account A reply target (Chris M.) must be cleared when switching to Account B'
      )

      // Path B: 401 in Tab 1 (as Account B) -> Tab 3 logs in as Account A -> Tab 1 clears B's draft, attachment, 4-star, 401 alert & sessionStorage
      await tabReviews.bringToFront()
      await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 4 out of 5 stars"]').click()
      await tabReviews.locator('#pdp-review-content').fill('Account B draft before 401 switch')
      await tabReviews.locator('[data-pdp-write-review-modal="true"] input[type="file"]').setInputFiles({
        name: 'account-b-401.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      feedbackMode = 'expired_401'
      await tabReviews.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      await tabReviews.locator('[data-feedback-reauth-alert="true"]').waitFor({ state: 'visible' })

      // Tab 3 logs in as Account A (Marcus Cole) while Tab 1 remains open on the 401 state
      feedbackMode = 'pending'
      await tabAccount.bringToFront()
      await tabAccount.goto('/account/login', { waitUntil: 'load' })
      await tabAccount.locator('#account-email').waitFor({ state: 'visible' })
      await tabAccount.locator('#account-email').fill('marcus@example.com')
      await tabAccount.locator('button', { hasText: 'Sign in with password' }).click()
      await tabAccount.locator('input[type="password"]').waitFor({ state: 'visible' })
      await tabAccount.locator('input[type="password"]').fill('Password123')
      await tabAccount.locator('form button[type="submit"]').click()
      await tabAccount.waitForURL(
        (u) => u.pathname.startsWith('/account') && u.pathname !== '/account/login'
      )

      // Tab 1 must immediately wipe Account B's draft, attachment, 4-star rating, 401 alert, and sessionStorage draft
      await tabReviews.bringToFront()
      await tabReviews.waitForFunction(
        () => (document.getElementById('pdp-review-name') as HTMLInputElement)?.value === 'Marcus Cole'
      )
      assert.equal(await tabReviews.locator('#pdp-review-content').inputValue(), '')
      assert.equal(
        await tabReviews.locator('[data-pdp-write-review-modal="true"] button[aria-label="Remove attachment"]').count(),
        0
      )
      assert.equal(
        await tabReviews.locator('[data-feedback-reauth-alert="true"]').count(),
        0,
        'Stale 401 alert from previous account must clear on cross-tab switch'
      )
      assert.equal(
        await tabReviews
          .locator('[data-pdp-write-review-modal="true"] button[aria-label="Rate 5 out of 5 stars"]')
          .getAttribute('aria-pressed'),
        'true'
      )
      const remainingStoredDraft = await tabReviews.evaluate(() =>
        window.sessionStorage.getItem('d4u:feedback-draft:v1:review')
      )
      assert.equal(remainingStoredDraft, null, 'Old account sessionStorage draft must be cleared on account switch')
    } finally {
      await context.close()
    }
  })

  it('Item 247 R2 (P1-1): PDP enforces a single mutually exclusive modal when manual click races a delayed ?open= return intent (both reverse directions, single Esc returns to page)', async () => {
    // Direction 1: ?open=question delayed -> switch to Reviews tab & click Write a Review -> ONLY "Write a Store Review" opens, 1 Esc closes all
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      try {
        const { page } = session
        await page.goto('/customer-says', { waitUntil: 'load' })
        await page.evaluate(async () => {
          await fetch('/account/api/auth/password/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
          })
        })

        const barrier = { release: null as (() => void) | null }
        let sessionRequests = 0
        await page.route('**/account/api/auth/session', async (route) => {
          sessionRequests += 1
          await new Promise<void>((resolve) => {
            barrier.release = resolve
          })
          await route.continue()
        })

        await page.goto(
          `/product/${PRODUCT_HANDLE}?discussion_page=1&open=question#questions-discussion`,
          { waitUntil: 'load' }
        )
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })
        await page.waitForFunction(() => true)

        await section.locator('[data-pdp-tab="reviews"]').click()
        await section.locator('[data-pdp-write-review-trigger="true"]').click()

        // URL open=question should already be stripped while preserving discussion_page & hash
        await page.waitForFunction(
          () =>
            window.location.search === '?discussion_page=1' &&
            window.location.hash === '#questions-discussion'
        )

        barrier.release?.()
        await page.locator('[data-pdp-write-review-modal="true"] #pdp-review-content').waitFor({ state: 'visible' })
        await page.waitForTimeout(150)

        assert.equal(sessionRequests, 1, 'Auto-open and manual click should reuse one single-flight probe')
        assert.equal(await page.locator('[role="dialog"]').count(), 1, 'Must render strictly 1 dialog in DOM')
        assert.equal(
          ((await page.locator('[role="dialog"] h2').textContent()) ?? '').trim(),
          'Write a Store Review'
        )

        await page.keyboard.press('Escape')
        await page.locator('[role="dialog"]').waitFor({ state: 'hidden' })
        assert.equal(await page.locator('[role="dialog"]').count(), 0, 'Single Esc must return cleanly to page')
        assert.deepEqual(session.pageErrors, [])
      } finally {
        await session.close()
      }
    }

    // Direction 2: ?open=review delayed -> switch to Q&A tab & click nested Reply (Taylor) -> ONLY "Reply to Taylor" opens, 1 Esc closes all
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      try {
        const { page } = session
        await page.goto('/customer-says', { waitUntil: 'load' })
        await page.evaluate(async () => {
          await fetch('/account/api/auth/password/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
          })
        })

        const barrier = { release: null as (() => void) | null }
        let sessionRequests = 0
        await page.route('**/account/api/auth/session', async (route) => {
          sessionRequests += 1
          await new Promise<void>((resolve) => {
            barrier.release = resolve
          })
          await route.continue()
        })

        await page.goto(`/product/${PRODUCT_HANDLE}?open=review`, { waitUntil: 'load' })
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })

        await section.locator('[data-pdp-tab="qa"]').click()
        await section.locator('[data-pdp-qa-reply-id="qa_nested"]').click()
        await page.waitForFunction(() => window.location.search === '')

        barrier.release?.()
        await page.locator('[data-pdp-qa-modal="true"] #pdp-qa-content').waitFor({ state: 'visible' })
        await page.waitForTimeout(150)

        assert.equal(sessionRequests, 1)
        assert.equal(await page.locator('[role="dialog"]').count(), 1, 'Must render strictly 1 dialog in DOM')
        assert.equal(
          ((await page.locator('[role="dialog"] h2').textContent()) ?? '').trim(),
          'Reply to Taylor'
        )

        await page.keyboard.press('Escape')
        await page.locator('[role="dialog"]').waitFor({ state: 'hidden' })
        assert.equal(await page.locator('[role="dialog"]').count(), 0, 'Single Esc must return cleanly to page')
        assert.deepEqual(session.pageErrors, [])
      } finally {
        await session.close()
      }
    }
  })

  it('Item 247 R2 (P2-1 + P2-2): deduplicates cached-guest double-clicks to 1 login request across all 4 entries and cleans temporary URL params when intent probe turns stale', async () => {
    const session = await createIsolatedPage({ width: 1440, height: 900 })
    try {
      const { page } = session

      // --- Part A (P2-1): Cached guest double-click across all 4 entry points emits strictly 1 /account/login navigation request ---
      // Seed shared cache as guest via direct ?open=review visit on /customer-says
      await page.goto('/customer-says?open=review', { waitUntil: 'load' })
      await page.waitForFunction(
        () => window.location.pathname === '/customer-says' && window.location.search === ''
      )

      let loginNavRequests = 0
      let sourceSessionProbes = 0
      await page.route('**/account/login**', async (route) => {
        const req = route.request()
        const isNavOrRsc =
          req.isNavigationRequest() ||
          req.headers()['rsc'] === '1' ||
          new URL(req.url()).searchParams.has('_rsc')
        if (isNavOrRsc) {
          loginNavRequests += 1
          await new Promise((r) => setTimeout(r, 450))
        }
        await route.continue()
      })
      await page.route('**/account/api/auth/session', async (route) => {
        const referer = route.request().headers()['referer'] ?? ''
        try {
          const refPath = new URL(referer).pathname
          if (refPath === '/customer-says' || refPath === `/product/${PRODUCT_HANDLE}`) {
            sourceSessionProbes += 1
          }
        } catch {
          // Ignore absent referer
        }
        await route.continue()
      })

      // 1. /customer-says Write a Review double-click
      const csBtn = page.locator('[data-customer-says-write-review-trigger="true"]')
      await csBtn.evaluate((el) => {
        ;(el as HTMLButtonElement).click()
        ;(el as HTMLButtonElement).click()
      })
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === '/customer-says?open=review'
      )
      assert.equal(loginNavRequests, 1, '/customer-says cached double-click must emit strictly 1 login nav request')
      assert.equal(sourceSessionProbes, 0)

      // 2. Navigate via SPA to PDP (use goBack + link or fresh seed on PDP)
      await page.goto(`/product/${PRODUCT_HANDLE}?open=review`, { waitUntil: 'load' })
      const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
      await section.waitFor({ state: 'visible' })
      await page.waitForFunction(() => window.location.search === '')
      sourceSessionProbes = 0

      // 2a. PDP Write a Review double-click
      loginNavRequests = 0
      sourceSessionProbes = 0
      await section.locator('[data-pdp-write-review-trigger="true"]').evaluate((el) => {
        ;(el as HTMLButtonElement).click()
        ;(el as HTMLButtonElement).click()
      })
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=review`
      )
      await page.locator('#account-email').waitFor({ state: 'visible' })
      assert.equal(loginNavRequests, 1, 'PDP Write a Review cached double-click must emit strictly 1 login nav request')
      assert.equal(sourceSessionProbes, 0)

      // 2b. PDP Ask a Question double-click (back to PDP retains in-memory guest cache)
      await page.goBack()
      await section.waitFor({ state: 'visible' })
      await section.locator('[data-pdp-tab="qa"]').click()
      loginNavRequests = 0
      sourceSessionProbes = 0
      await section.locator('[data-pdp-ask-question-trigger="true"]').evaluate((el) => {
        ;(el as HTMLButtonElement).click()
        ;(el as HTMLButtonElement).click()
      })
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=question`
      )
      await page.locator('#account-email').waitFor({ state: 'visible' })
      assert.equal(loginNavRequests, 1, 'PDP Ask a Question cached double-click must emit strictly 1 login nav request')
      assert.equal(sourceSessionProbes, 0)

      // 2c. PDP nested Reply double-click
      await page.goBack()
      await section.waitFor({ state: 'visible' })
      await section.locator('[data-pdp-tab="qa"]').click()
      loginNavRequests = 0
      sourceSessionProbes = 0
      await section.locator('[data-pdp-qa-reply-id="qa_nested"]').evaluate((el) => {
        ;(el as HTMLButtonElement).click()
        ;(el as HTMLButtonElement).click()
      })
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=reply&replyTo=qa_nested`
      )
      await page.locator('#account-email').waitFor({ state: 'visible' })
      assert.equal(loginNavRequests, 1, 'PDP Reply cached double-click must emit strictly 1 login nav request')
      assert.equal(sourceSessionProbes, 0)

      await page.unroute('**/account/login**')
      await page.unroute('**/account/api/auth/session')

      // --- Part B (P2-2): Delayed intent probe invalidated by SESSION_CHANGE_EVENT (stale) still strips open/replyTo while preserving filters, pagination, and hash ---
      for (const caseCfg of [
        {
          url: '/customer-says?rating=5&sort=rating_desc&page=2&open=review#reviews-top',
          expectedPath: '/customer-says',
          expectedSearch: '?rating=5&sort=rating_desc&page=2',
          expectedHash: '#reviews-top',
        },
        {
          url: `/product/${PRODUCT_HANDLE}?discussion_page=1&open=reply&replyTo=qa_nested#questions-discussion`,
          expectedPath: `/product/${PRODUCT_HANDLE}`,
          expectedSearch: '?discussion_page=1',
          expectedHash: '#questions-discussion',
        },
      ]) {
        const staleBarrier = { release: null as (() => void) | null }
        let probeSeen = false
        await page.route('**/account/api/auth/session', async (route) => {
          probeSeen = true
          await new Promise<void>((resolve) => {
            staleBarrier.release = resolve
          })
          await route
            .fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ authenticated: false, customer: null }),
            })
            .catch(() => {})
        })

        await page.goto(caseCfg.url, { waitUntil: 'load' })
        await page.waitForFunction(() => true)
        // Wait until the delayed intent probe has actually been issued
        for (let i = 0; i < 40 && !probeSeen; i += 1) {
          await page.waitForTimeout(25)
        }
        assert.equal(probeSeen, true, `Expected delayed session probe on ${caseCfg.url}`)

        await page.evaluate((evName) => {
          window.dispatchEvent(
            new CustomEvent(evName, { detail: { senderId: 'stale-test', eventId: `evt-${Date.now()}` } })
          )
        }, SESSION_CHANGE_EVENT)

        staleBarrier.release?.()
        await page.waitForFunction(
          (exp) =>
            window.location.pathname === exp.expectedPath &&
            window.location.search === exp.expectedSearch &&
            window.location.hash === exp.expectedHash,
          caseCfg
        )
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
        await page.unroute('**/account/api/auth/session')
      }

      assert.deepEqual(session.pageErrors, [])
    } finally {
      await session.close()
    }
  })

  it('Item 247 R2 (P1-2): hung session probe aborts after overall timeout, unlocks button on both same-page and cross-page SPA navigation, and succeeds on retry', async () => {
    // 1. Same-page hang on /customer-says -> real timeout unlocks button & shows inline retry -> retry redirects to /account/login
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      const releaseHangs: Array<() => void> = []
      try {
        const { page } = session
        let attempt = 0
        await page.route('**/account/api/auth/session', async (route) => {
          attempt += 1
          if (attempt === 1) {
            await new Promise<void>((resolve) => {
              releaseHangs.push(resolve)
            })
            await route.abort('aborted').catch(() => {})
            return
          }
          await route.continue()
        })

        await page.goto('/customer-says?rating=5', { waitUntil: 'load' })
        const btn = page.locator('[data-customer-says-write-review-trigger="true"]')
        await btn.click()
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-customer-says-write-review-trigger="true"]')
              ?.getAttribute('aria-busy') === 'true'
        )
        assert.equal(await page.locator('[role="dialog"]').count(), 0)

        // Wait for the real 8000ms AbortController timeout to release the slot & button
        await page
          .locator('[data-feedback-auth-probe-error="true"]')
          .waitFor({ state: 'visible', timeout: 13000 })
        assert.equal(await btn.isDisabled(), false)
        assert.equal(await btn.getAttribute('aria-busy'), 'false')
        assert.equal(await page.locator('[role="dialog"]').count(), 0)

        // Retry succeeds immediately and redirects to /account/login?next=...
        await page.locator('[data-feedback-auth-probe-retry="true"]').click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === '/customer-says?rating=5&open=review'
        )
        assert.ok(attempt >= 2)
        assert.deepEqual(session.pageErrors, [])
      } finally {
        for (const fn of releaseHangs) fn()
        await session.close()
      }
    }

    // 2. Cross-page hang: PDP probe hangs -> SPA link to /customer-says -> click Write a Review -> timeout unlocks & retry redirects to /customer-says login target
    {
      const session = await createIsolatedPage({ width: 1440, height: 900 })
      const releaseHangs: Array<() => void> = []
      try {
        const { page } = session
        let sourceAttempts = 0
        await page.route('**/account/api/auth/session', async (route) => {
          const referer = route.request().headers()['referer'] ?? ''
          const isSourcePage =
            referer.includes(`/product/${PRODUCT_HANDLE}`) || referer.includes('/customer-says')
          if (isSourcePage) {
            sourceAttempts += 1
            if (sourceAttempts === 1) {
              await new Promise<void>((resolve) => {
                releaseHangs.push(resolve)
              })
              await route.abort('aborted').catch(() => {})
              return
            }
          }
          await route.continue()
        })

        await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })
        await section.locator('[data-pdp-write-review-trigger="true"]').click()

        // Navigate SPA to /customer-says while PDP's probe is still hanging
        await section.locator('a[href="/customer-says"]').first().click()
        await page.waitForURL((u) => u.pathname === '/customer-says')

        const csBtn = page.locator('[data-customer-says-write-review-trigger="true"]')
        await csBtn.waitFor({ state: 'visible' })
        await csBtn.click()
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-customer-says-write-review-trigger="true"]')
              ?.getAttribute('aria-busy') === 'true'
        )

        // Shared probe times out cleanly instead of hanging forever
        await page
          .locator('[data-feedback-auth-probe-error="true"]')
          .waitFor({ state: 'visible', timeout: 13000 })
        assert.equal(await csBtn.isDisabled(), false)
        assert.equal(await csBtn.getAttribute('aria-busy'), 'false')
        assert.equal(sourceAttempts, 1)

        // Retry on /customer-says initiates a fresh probe and redirects straight to /account/login?next=%2Fcustomer-says%3Fopen%3Dreview
        await csBtn.click()
        await page.waitForURL(
          (u) =>
            u.pathname === '/account/login' &&
            u.searchParams.get('next') === '/customer-says?open=review'
        )
        assert.equal(sourceAttempts, 2)
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
        assert.deepEqual(session.pageErrors, [])
      } finally {
        for (const fn of releaseHangs) fn()
        await session.close()
      }
    }
  })

  it('Item 313 P1-4 + P2-2: deleting an attachment during an in-flight upload never resurrects it (review & Q&A + 401 draft), and closing modal during R2 PUT aborts before complete', async () => {
    const session = await createIsolatedPage({ width: 1440, height: 900 })
    try {
      const { page } = session

      await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
      const loginStatus = await page.evaluate(async () => {
        const res = await fetch('/account/api/auth/password/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email: 'marcus@example.com', password: 'Password123' }),
        })
        return res.status
      })
      assert.equal(loginStatus, 200)

      // Route overrides to deterministically control upload B's complete, 401, and PUT pause
      let completeSeq = 0
      const pauseGate: {
        complete: (() => void) | null
        put: (() => void) | null
      } = {
        complete: null,
        put: null,
      }
      const releaseComplete = () => {
        const fn = pauseGate.complete
        pauseGate.complete = null
        fn?.()
      }
      const releasePut = () => {
        const fn = pauseGate.put
        pauseGate.put = null
        fn?.()
      }
      let pauseNextComplete = false
      let failNextComplete401 = false
      let completeCallCount = 0
      let pauseNextR2Put = false

      await page.route('**/account/api/review-media-upload/complete', async (route) => {
        completeCallCount += 1
        completeSeq += 1
        const idx = completeSeq
        if (pauseNextComplete) {
          pauseNextComplete = false
          await new Promise<void>((resolve) => {
            pauseGate.complete = resolve
          })
        }
        if (failNextComplete401) {
          failNextComplete401 = false
          await route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            url: `https://img.365d4u.com/c365/medusa/review-p14-${idx}-01J00000000000000000000000.webp`,
            key: `c365/medusa/review-p14-${idx}-01J00000000000000000000000.webp`,
            content_type: 'image/webp',
            size_bytes: 16,
          }),
        })
      })

      await page.route('https://acct123.r2.cloudflarestorage.com/**', async (route) => {
        if (pauseNextR2Put) {
          pauseNextR2Put = false
          await new Promise<void>((resolve) => {
            pauseGate.put = resolve
          })
        }
        await route.fulfill({ status: 200, body: '' })
      })

      const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
      await section.waitFor({ state: 'visible' })

      // 1) Review modal: upload A -> pause B complete -> delete A -> release B -> only B remains & submits!
      await section.locator('[data-pdp-write-review-trigger="true"]').click()
      const reviewModal = page.locator('[data-pdp-write-review-modal="true"]')
      await reviewModal.locator('#pdp-review-content').waitFor({ state: 'visible' })
      await reviewModal.locator('input[type="file"]').setInputFiles({
        name: 'a.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await reviewModal.locator('button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      pauseNextComplete = true
      await reviewModal.locator('input[type="file"]').setInputFiles({
        name: 'b.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      // Wait until B reached complete and is paused
      await page.waitForFunction(() => document.querySelector('[data-pdp-write-review-modal="true"] input[type="file"]')?.hasAttribute('disabled'))
      const revCompleteDeadline = Date.now() + 5000
      while (!pauseGate.complete && Date.now() < revCompleteDeadline) {
        await page.waitForTimeout(25)
      }
      assert.ok(pauseGate.complete, 'Expected review upload B complete to be paused')
      // Delete A while B is still uploading!
      await reviewModal.locator('button[aria-label="Remove attachment"]').click()
      assert.equal(await reviewModal.locator('button[aria-label="Remove attachment"]').count(), 0)
      // Release B -> ONLY B should appear (A MUST NOT resurrect!)
      releaseComplete()
      await reviewModal.locator('button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })
      assert.equal(
        await reviewModal.locator('button[aria-label="Remove attachment"]').count(),
        1,
        'Deleted attachment A MUST NOT reappear when upload B finishes'
      )

      await reviewModal.locator('#pdp-review-content').fill('Review keeping only attachment B.')
      await reviewModal.locator('button[type="submit"]').click()
      await reviewModal.locator('[data-feedback-moderation-receipt="pending"]').waitFor({ state: 'visible' })
      const submittedReviewMedia = (recordedFeedbackCalls[recordedFeedbackCalls.length - 1]?.body.media ?? []) as Array<{ url: string }>
      assert.equal(submittedReviewMedia.length, 1)
      assert.ok(submittedReviewMedia[0].url.includes('review-p14-2'), `Expected only B, got ${submittedReviewMedia[0].url}`)
      await page.locator('[data-feedback-receipt-done="true"]').click()
      await reviewModal.waitFor({ state: 'hidden' })

      // 2) Q&A modal: upload A -> pause B complete (will 401) -> delete A -> release B -> saved draft MUST have 0 attachments!
      await section.locator('[data-pdp-tab="qa"]').click()
      await section.locator('[data-pdp-ask-question-trigger="true"]').click()
      const qaModal = page.locator('[data-pdp-qa-modal="true"]')
      await qaModal.locator('#pdp-qa-content').waitFor({ state: 'visible' })
      await qaModal.locator('#pdp-qa-content').fill('QA draft after deleting attachment A')
      await qaModal.locator('input[type="file"]').setInputFiles({
        name: 'qa-a.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await qaModal.locator('button[aria-label="Remove attachment"]').waitFor({ state: 'visible' })

      pauseNextComplete = true
      failNextComplete401 = true
      await qaModal.locator('input[type="file"]').setInputFiles({
        name: 'qa-b.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      await page.waitForFunction(() => document.querySelector('[data-pdp-qa-modal="true"] input[type="file"]')?.hasAttribute('disabled'))
      const qaCompleteDeadline = Date.now() + 5000
      while (!pauseGate.complete && Date.now() < qaCompleteDeadline) {
        await page.waitForTimeout(25)
      }
      assert.ok(pauseGate.complete, 'Expected QA upload B complete to be paused')
      await qaModal.locator('button[aria-label="Remove attachment"]').click()
      assert.equal(await qaModal.locator('button[aria-label="Remove attachment"]').count(), 0)
      releaseComplete()
      await qaModal.locator('[data-feedback-reauth-alert="true"]').waitFor({ state: 'visible' })
      const savedDraftAttachments = await page.evaluate(() => {
        for (let i = 0; i < sessionStorage.length; i += 1) {
          const k = sessionStorage.key(i)
          if (k && k.includes('draft')) {
            const raw = sessionStorage.getItem(k)
            if (raw && raw.includes('QA draft after deleting attachment A')) {
              return (JSON.parse(raw) as { attachments?: unknown[] }).attachments ?? []
            }
          }
        }
        return null
      })
      assert.deepEqual(savedDraftAttachments, [], '401 draft MUST NOT contain attachment A deleted during upload B')
      await page.keyboard.press('Escape')
      await qaModal.waitFor({ state: 'hidden' })

      // 3) P2-2: Pause R2 PUT -> press Escape to close modal -> release PUT -> complete MUST NOT be called!
      await section.locator('[data-pdp-tab="reviews"]').click()
      await section.locator('[data-pdp-write-review-trigger="true"]').click()
      await reviewModal.locator('#pdp-review-content').waitFor({ state: 'visible' })
      const completesBeforeClose = completeCallCount
      pauseNextR2Put = true
      await reviewModal.locator('input[type="file"]').setInputFiles({
        name: 'cancel-put.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_HEADER),
      })
      // Wait until PUT is paused in flight
      const putWaitDeadline = Date.now() + 5000
      while (!pauseGate.put && Date.now() < putWaitDeadline) {
        await page.waitForTimeout(25)
      }
      assert.ok(pauseGate.put, 'Expected R2 PUT to be intercepted and paused')
      await page.keyboard.press('Escape')
      await reviewModal.waitFor({ state: 'hidden' })
      releasePut()
      await page.waitForTimeout(250)
      assert.equal(
        completeCallCount,
        completesBeforeClose,
        'P2-2: Closing modal during in-flight R2 PUT MUST abort and NEVER call /complete'
      )

      assert.deepEqual(session.pageErrors, [])
    } finally {
      await session.close()
    }
  })
})
