import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  isJwtAccessTokenExpired,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  formatRetryAfterWaitMessage,
  isValidGuestReviewEmail,
  mapFeedbackSubmissionError,
  mapMediaUploadError,
  validateGuestStoreReviewSubmission,
} from '../src/lib/pdp-reviews-qa.ts'
import {
  handleDiscussionSubmit,
  handleReviewMediaUploadComplete,
  handleReviewMediaUploadPrepare,
  handleReviewVideoUpload,
  handleStoreReviewSubmit,
  normalizeGuestReviewEmail,
} from '../src/lib/shop-feedback-bff.ts'
import {
  ReviewMediaUploadError,
  uploadReviewMediaFile,
} from '../src/components/reviews/MediaUploadHelper.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

const R2_ORIGIN = 'https://acct123.r2.cloudflarestorage.com'
const VIDEO_PREFIX = '/d4u-media/c365/medusa/pending-video/'
const VALID_IMAGE_UUID_1 = '11111111-2222-4333-8444-555555555551'
const VALID_IMAGE_UUID_2 = '11111111-2222-4333-8444-555555555552'
const VALID_IMAGE_URL_1 = `${R2_ORIGIN}/d4u-media/c365/medusa/pending-media/store-review-${VALID_IMAGE_UUID_1}.webp?X-Amz-Signature=sig1`
const VALID_IMAGE_URL_2 = `${R2_ORIGIN}/d4u-media/c365/medusa/pending-media/store-review-${VALID_IMAGE_UUID_2}.webp?X-Amz-Signature=sig2`
const VALID_VIDEO_URL_1 = `${R2_ORIGIN}/d4u-media/c365/medusa/pending-video/review-clip-1.mp4?X-Amz-Signature=vsig1`
const VALID_TICKET_1 = `eyJzY29wZSI6InN0b3JlLXJldmlldyIsImlkIjoxfQ.${'A'.repeat(43)}`
const VALID_TICKET_2 = `eyJzY29wZSI6InN0b3JlLXJldmlldyIsImlkIjoyfQ.${'B'.repeat(43)}`
const VALID_GUEST_TOKEN_1 = 'G'.repeat(43)
const VALID_GUEST_TOKEN_2 = 'H'.repeat(43)
const VALID_GUEST_TOKEN_V = 'V'.repeat(43)

const PROD_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item334',
  APP_ORIGIN: 'https://www.365d4u.com',
  NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
  R2_UPLOAD_ORIGIN: R2_ORIGIN,
  R2_UPLOAD_PATH_PREFIX: VIDEO_PREFIX,
  R2_BUCKET: 'd4u-media',
  TRUST_CF_CONNECTING_IP: 'true',
}

const JARGON_PATTERN = /\b(?:cloudflare\s*r2|cloudflare|r2|presigned|bff|medusa|guest_token)\b/i

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig_test`
}

const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

describe('Item 334 Wave 2: Guest Store Review & Scoped Direct Upload Unit & BFF Tests', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
  })

  it('allows guest POST /shop/api/reviews with IP forwarding, strict email/name/rating validation, honeypot review_id:null compatibility, 429 Retry-After, and jargon-free 5xx', async () => {
    // 1. Valid guest review forwards visitor real IP via x-forwarded-for (fallback from x-real-ip / cf-connecting-ip), NO Authorization header
    let seenHeaders: Headers | null = null
    let seenBody: Record<string, unknown> | null = null

    const okRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'cf-connecting-ip': '198.51.100.77',
          'user-agent': 'Item334-Test/1.0',
        },
        body: JSON.stringify({
          type: 'review',
          email: '  Ada.Lovelace@Example.COM  ',
          name: 'Ada Lovelace',
          rating: 5,
          content: 'Craftsmanship and packaging exceeded expectations.',
          company: '',
          media: [
            {
              type: 'image',
              url: 'https://img.365d4u.com/c365/medusa/review-media/store-review-1.webp',
            },
          ],
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://api.365d4u.com/store/feedback')
          seenHeaders = new Headers(init?.headers)
          seenBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              success: true,
              review_id: 'rev_guest_uuid_01',
              status: 'pending',
              requires_approval: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(seenHeaders!.get('authorization'), null, 'Guest upstream call must NOT send Authorization')
    assert.equal(seenHeaders!.get('cookie'), null, 'Guest upstream call must NOT send Cookie')
    assert.equal(seenHeaders!.get('x-publishable-api-key'), 'pk_test_item334')
    assert.equal(seenHeaders!.get('x-forwarded-for'), '198.51.100.77')
    assert.deepEqual(seenBody, {
      type: 'review',
      email: 'ada.lovelace@example.com',
      name: 'Ada Lovelace',
      rating: 5,
      content: 'Craftsmanship and packaging exceeded expectations.',
      company: '',
      media: [
        {
          type: 'image',
          url: 'https://img.365d4u.com/c365/medusa/review-media/store-review-1.webp',
        },
      ],
    })
    const okJson = (await okRes.json()) as Record<string, unknown>
    assert.equal(okJson.success, true)
    assert.equal(okJson.review_id, 'rev_guest_uuid_01')
    assert.equal(okJson.status, 'pending')
    assert.equal(okJson.requires_approval, true)

    // 2. Honeypot response ({ success: true, review_id: null, status: 'pending', requires_approval: true }) MUST return 200, NOT 502!
    const honeypotRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.19',
        },
        body: JSON.stringify({
          type: 'review',
          email: 'bot@example.com',
          name: 'Bot Tester',
          rating: 5,
          content: 'Honeypot test review content.',
          company: 'Spam LLC',
          media: [],
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              success: true,
              review_id: null,
              status: 'pending',
              requires_approval: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(honeypotRes.status, 200, 'Honeypot review_id:null must succeed with HTTP 200')
    const honeypotJson = (await honeypotRes.json()) as Record<string, unknown>
    assert.equal(honeypotJson.success, true)
    assert.equal(honeypotJson.review_id, null)
    assert.equal(honeypotJson.status, 'pending')
    assert.equal(honeypotJson.requires_approval, true)
    assert.equal(honeypotJson.message, okJson.message, 'Honeypot message must match normal pending message')

    // 3. Strict guest email & field validation (0 upstream calls)
    let badUpstreamCalls = 0
    const rejectFetch: typeof fetch = async () => {
      badUpstreamCalls += 1
      return new Response('{}', { status: 200 })
    }

    const badEmails = [
      '',
      'not-an-email',
      'user@localhost',
      'a@b.c',
      `${'a'.repeat(65)}@example.com`,
      `user@${'b'.repeat(64)}.com`,
      `user\n@example.com`,
      `${'a'.repeat(245)}@example.com`,
    ]
    for (const badEmail of badEmails) {
      assert.equal(normalizeGuestReviewEmail(badEmail), null, `Expected invalid email: ${badEmail}`)
      assert.equal(isValidGuestReviewEmail(badEmail), false)
      const r = await handleStoreReviewSubmit(
        new Request('https://www.365d4u.com/shop/api/reviews', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'review',
            email: badEmail,
            name: 'Ada',
            rating: 5,
            content: 'Valid content here.',
          }),
        }),
        { env: PROD_ENV, fetchImpl: rejectFetch }
      )
      assert.equal(r.status, 400)
      assert.equal(((await r.json()) as { code: string }).code, 'INVALID_EMAIL')
    }

    // Invalid name (<script>), string rating ("5"), long company (>200)
    for (const invalidPayload of [
      { email: 'ada@example.com', name: '<b>Ada</b>', rating: 5, content: 'Great piece!' },
      { email: 'ada@example.com', name: 'Ada', rating: '5', content: 'Great piece!' },
      { email: 'ada@example.com', name: 'Ada', rating: 5, content: 'Great piece!', company: 'x'.repeat(201) },
    ]) {
      const r = await handleStoreReviewSubmit(
        new Request('https://www.365d4u.com/shop/api/reviews', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidPayload),
        }),
        { env: PROD_ENV, fetchImpl: rejectFetch }
      )
      assert.equal(r.status, 400)
    }
    assert.equal(badUpstreamCalls, 0)

    // 4. 429 preserves Retry-After; 5xx strips any upstream technical jargon
    const res429 = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'review',
          email: 'ada@example.com',
          name: 'Ada',
          rating: 5,
          content: 'Love the chain!',
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '120' },
          }),
      }
    )
    assert.equal(res429.status, 429)
    assert.equal(res429.headers.get('retry-after'), '120')

    const res500 = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'review',
          email: 'ada@example.com',
          name: 'Ada',
          rating: 5,
          content: 'Love the chain!',
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ message: 'Medusa BFF Cloudflare R2 presigned error' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(res500.status, 502)
    const body500 = (await res500.json()) as { message: string }
    assert.equal(JARGON_PATTERN.test(body500.message), false, `5xx leaked tech jargon: ${body500.message}`)
  })

  it('strictly preserves login gates for product_review, /account/api/*, unscoped uploads, and NEVER silently downgrades expired customer sessions to guest', async () => {
    let upstreamCalls = 0
    const countingFetch: typeof fetch = async () => {
      upstreamCalls += 1
      return new Response('{}', { status: 200 })
    }

    // 1. product_review via /shop/api/reviews or /shop/api/discussion without session -> 401
    const prodReviewRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'product_review',
          email: 'ada@example.com',
          name: 'Ada',
          rating: 5,
          content: 'Should require login.',
        }),
      }),
      { env: PROD_ENV, fetchImpl: countingFetch }
    )
    assert.equal(prodReviewRes.status, 401)

    const discussionRes = await handleDiscussionSubmit(
      new Request('https://www.365d4u.com/shop/api/discussion', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: 'prod_1', content: 'Does this come in 14k?' }),
      }),
      { env: PROD_ENV, fetchImpl: countingFetch }
    )
    assert.equal(discussionRes.status, 401)

    // 2. /account/api/reviews without cookies -> ALWAYS 401 even with valid guest fields
    const acctReviewRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'review',
          email: 'ada@example.com',
          name: 'Ada',
          rating: 5,
          content: 'Account route must never accept guest.',
        }),
      }),
      { env: PROD_ENV, fetchImpl: countingFetch }
    )
    assert.equal(acctReviewRes.status, 401)

    // 3. Unscoped or wrong-scope or mixed-field guest uploads -> ALWAYS 401
    for (const badBody of [
      { filename: 'a.webp', content_type: 'image/webp', content_length: 1024 },
      { scope: 'product_review', filename: 'a.webp', content_type: 'image/webp', content_length: 1024 },
      { scope: 'STORE_REVIEW', filename: 'a.webp', content_type: 'image/webp', content_length: 1024 },
      { scope: 'store_review', product_id: 'prod_1', filename: 'a.webp', content_type: 'image/webp', content_length: 1024 },
    ]) {
      const r = await handleReviewMediaUploadPrepare(
        new Request('https://www.365d4u.com/shop/api/review-media-upload/prepare', {
          method: 'POST',
          headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
          body: JSON.stringify(badBody),
        }),
        { env: PROD_ENV, fetchImpl: countingFetch }
      )
      assert.equal(r.status, 401, `Expected 401 for ${JSON.stringify(badBody)}`)
    }

    const badVideoNoScope = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prepare', bytes: 2048 }),
      }),
      { env: PROD_ENV, fetchImpl: countingFetch }
    )
    assert.equal(badVideoNoScope.status, 401)

    const acctImgWithScope = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'store_review',
          filename: 'a.webp',
          content_type: 'image/webp',
          content_length: 1024,
        }),
      }),
      { env: PROD_ENV, fetchImpl: countingFetch }
    )
    assert.equal(acctImgWithScope.status, 401)
    assert.equal(upstreamCalls, 0)

    // 4. Authenticated customer ALWAYS takes priority over guest fields on /shop/api/reviews
    let authSeenHeader: string | null = null
    let authSeenBody: Record<string, unknown> | null = null
    const authPriorityRes = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: 'd4u_cust_at=live_customer_jwt',
        },
        body: JSON.stringify({
          type: 'review',
          email: 'spoof@example.com',
          company: 'ignored-honeypot',
          name: 'Marcus',
          rating: 5,
          content: 'Authenticated customer should take priority.',
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (_url, init) => {
          authSeenHeader = new Headers(init?.headers).get('authorization')
          authSeenBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              success: true,
              review_id: 'rev_auth_1',
              status: 'approved',
              requires_approval: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(authPriorityRes.status, 200)
    assert.equal(authSeenHeader, 'Bearer live_customer_jwt')
    assert.equal('email' in authSeenBody!, false)
    assert.equal('company' in authSeenBody!, false)

    // 5. Expired customer JWT + revoked RT on /shop/api/reviews & scoped upload MUST return 401 & clear cookies, NEVER downgrade to guest
    const nowMs = Date.now()
    const expiredJwt = makeUnsignedJwt({ exp: Math.floor(nowMs / 1000) - 60 })
    assert.equal(isJwtAccessTokenExpired(expiredJwt, nowMs), true)
    let businessCallsAfterExpired = 0
    const expiredFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/store/account/auth/refresh')) {
        return new Response(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      businessCallsAfterExpired += 1
      return new Response('{}', { status: 200 })
    }
    const expiredCookie = `d4u_cust_at=${expiredJwt}; d4u_cust_rt=revoked_rt; d4u_cust_did=valid_device_id_1234567890`

    const expiredReview = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/shop/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: expiredCookie,
        },
        body: JSON.stringify({
          type: 'review',
          email: 'ada@example.com',
          name: 'Ada',
          rating: 5,
          content: 'Must not silently downgrade to guest!',
        }),
      }),
      { env: PROD_ENV, nowMs: () => nowMs, fetchImpl: expiredFetch }
    )
    assert.equal(expiredReview.status, 401)
    assert.ok(expiredReview.headers.getSetCookie().some((c) => c.includes('Max-Age=0')))

    const expiredImgPrep = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: expiredCookie,
        },
        body: JSON.stringify({
          scope: 'store_review',
          filename: 'photo.webp',
          content_type: 'image/webp',
          content_length: 1024,
        }),
      }),
      { env: PROD_ENV, nowMs: () => nowMs, fetchImpl: expiredFetch }
    )
    assert.equal(expiredImgPrep.status, 401)
    assert.equal(businessCallsAfterExpired, 0, 'Expired customer session must emit 0 guest business calls')
  })

  it('supports guest scoped image & video prepare/complete BFF flows with guest_token validation, IP forwarding, 4 KiB cap, and 429 Retry-After', async () => {
    // 1. Guest image prepare
    let prepUpstreamBody: Record<string, unknown> | null = null
    let prepUpstreamHeaders: Headers | null = null
    const imgPrepRes = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/prepare', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-real-ip': '198.51.100.88',
        },
        body: JSON.stringify({
          scope: 'store_review',
          filename: 'pendant.webp',
          content_type: 'image/webp',
          content_length: 4096,
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://api.365d4u.com/store/review-media-upload/prepare')
          prepUpstreamHeaders = new Headers(init?.headers)
          prepUpstreamBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              upload_url: VALID_IMAGE_URL_1,
              method: 'PUT',
              headers: { 'Content-Type': 'image/webp', 'X-Amz-Extra': 'stripped' },
              upload_ticket: VALID_TICKET_1,
              expires_in_seconds: 300,
              guest_token: VALID_GUEST_TOKEN_1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(imgPrepRes.status, 200)
    assert.equal(prepUpstreamHeaders!.get('authorization'), null)
    assert.equal(prepUpstreamHeaders!.get('x-forwarded-for'), '198.51.100.88')
    assert.deepEqual(prepUpstreamBody, {
      scope: 'store_review',
      filename: 'pendant.webp',
      content_type: 'image/webp',
      content_length: 4096,
    })
    const imgPrepJson = (await imgPrepRes.json()) as Record<string, unknown>
    assert.equal(imgPrepJson.guest_token, VALID_GUEST_TOKEN_1)
    assert.deepEqual(imgPrepJson.headers, { 'Content-Type': 'image/webp' })

    // Passing guest_token on prepare is rejected with 403 INVALID_UPLOAD_TICKET
    const prepWithToken = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/prepare', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'store_review',
          guest_token: VALID_GUEST_TOKEN_1,
          filename: 'pendant.webp',
          content_type: 'image/webp',
          content_length: 4096,
        }),
      }),
      { env: PROD_ENV }
    )
    assert.equal(prepWithToken.status, 403)

    // 2. Guest image complete (requires valid 43-char guest_token)
    const badTokenComplete = await handleReviewMediaUploadComplete(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/complete', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'store_review',
          upload_ticket: VALID_TICKET_1,
          guest_token: 'too-short',
        }),
      }),
      { env: PROD_ENV }
    )
    assert.equal(badTokenComplete.status, 403)

    let compUpstreamBody: Record<string, unknown> | null = null
    const imgCompRes = await handleReviewMediaUploadComplete(
      new Request('https://www.365d4u.com/shop/api/review-media-upload/complete', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-forwarded-for': '198.51.100.88',
        },
        body: JSON.stringify({
          scope: 'store_review',
          upload_ticket: VALID_TICKET_1,
          guest_token: VALID_GUEST_TOKEN_1,
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (_url, init) => {
          compUpstreamBody = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              url: 'https://img.365d4u.com/c365/medusa/review-media/store-review-1.webp',
              key: 'c365/medusa/review-media/store-review-1.webp',
              content_type: 'image/webp',
              size_bytes: 4096,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(imgCompRes.status, 200)
    assert.deepEqual(compUpstreamBody, {
      scope: 'store_review',
      upload_ticket: VALID_TICKET_1,
      guest_token: VALID_GUEST_TOKEN_1,
    })

    // 3. Guest video prepare + complete + 429 Retry-After
    const vidPrepRes = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          'x-forwarded-for': '198.51.100.88',
        },
        body: JSON.stringify({ scope: 'store_review', action: 'prepare', bytes: 800000 }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}'))
          assert.deepEqual(parsed, { scope: 'store_review', action: 'prepare', bytes: 800000 })
          return new Response(
            JSON.stringify({
              url: VALID_VIDEO_URL_1,
              headers: { 'content-type': 'video/mp4', 'x-amz-date': 'strip' },
              receipt: 'vid_receipt_1',
              guest_token: VALID_GUEST_TOKEN_V,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(vidPrepRes.status, 200)
    const vidPrepJson = (await vidPrepRes.json()) as Record<string, unknown>
    assert.equal(vidPrepJson.guest_token, VALID_GUEST_TOKEN_V)
    assert.deepEqual(vidPrepJson.headers, { 'content-type': 'video/mp4' })

    const vidCompRes = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'store_review',
          action: 'complete',
          receipt: 'vid_receipt_1',
          guest_token: VALID_GUEST_TOKEN_V,
        }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}'))
          assert.deepEqual(parsed, {
            scope: 'store_review',
            action: 'complete',
            receipt: 'vid_receipt_1',
            guest_token: VALID_GUEST_TOKEN_V,
          })
          return new Response(
            JSON.stringify({
              url: 'https://img.365d4u.com/c365/medusa/review-video/review-clip-1.mp4',
              type: 'video',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(vidCompRes.status, 200)
    assert.deepEqual(await vidCompRes.json(), {
      url: 'https://img.365d4u.com/c365/medusa/review-video/review-clip-1.mp4',
      type: 'video',
    })

    const vid429 = await handleReviewVideoUpload(
      new Request('https://www.365d4u.com/shop/api/review-video-upload', {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'store_review', action: 'prepare', bytes: 2048 }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'Wait' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '75' },
          }),
      }
    )
    assert.equal(vid429.status, 429)
    assert.equal(vid429.headers.get('retry-after'), '75')
  })

  it('pairs per-file guest_token cleanly across concurrent image & video uploads with zero cross-contamination and keeps default uploadReviewMediaFile scoped to /account/api/*', async () => {
    const file1 = new File([new Uint8Array(1000)], 'ring-one.gif', { type: 'image/gif' })
    const file2 = new File([new Uint8Array(2000)], 'ring-two.gif', { type: 'image/gif' })
    const videoFile = new File([new Uint8Array(4000)], 'unbox.mp4', { type: 'video/mp4' })

    const completedPairs: Array<{ endpoint: string; body: Record<string, unknown> }> = []
    const putCalls: Array<{ url: string; headers: Headers; init: RequestInit }> = []

    const concurrentFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === '/shop/api/review-media-upload/prepare') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          scope?: string
          filename?: string
          content_length?: number
        }
        assert.equal(body.scope, 'store_review')
        const isFirst = body.content_length === 1000
        // Stagger timing so file1 and file2 overlap in flight
        await new Promise((r) => setTimeout(r, isFirst ? 25 : 5))
        return new Response(
          JSON.stringify({
            upload_url: isFirst ? VALID_IMAGE_URL_1 : VALID_IMAGE_URL_2,
            method: 'PUT',
            headers: { 'Content-Type': 'image/gif' },
            upload_ticket: isFirst ? VALID_TICKET_1 : VALID_TICKET_2,
            expires_in_seconds: 300,
            guest_token: isFirst ? VALID_GUEST_TOKEN_1 : VALID_GUEST_TOKEN_2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url === '/shop/api/review-video-upload') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        assert.equal(body.scope, 'store_review')
        if (body.action === 'prepare') {
          await new Promise((r) => setTimeout(r, 15))
          return new Response(
            JSON.stringify({
              url: VALID_VIDEO_URL_1,
              headers: { 'content-type': 'video/mp4' },
              receipt: 'receipt_concurrent_v1',
              guest_token: VALID_GUEST_TOKEN_V,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        completedPairs.push({ endpoint: url, body })
        return new Response(
          JSON.stringify({
            url: 'https://img.365d4u.com/c365/medusa/review-video/concurrent-v1.mp4',
            type: 'video',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.startsWith(R2_ORIGIN)) {
        const headers = new Headers(init?.headers)
        putCalls.push({ url, headers, init: init ?? {} })
        // Reverse delay on PUT to force interleaved complete order
        await new Promise((r) => setTimeout(r, url === VALID_IMAGE_URL_1 ? 5 : 25))
        return new Response(null, { status: 200 })
      }
      if (url === '/shop/api/review-media-upload/complete') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        completedPairs.push({ endpoint: url, body })
        const suffix = body.upload_ticket === VALID_TICKET_1 ? '1' : '2'
        return new Response(
          JSON.stringify({
            url: `https://img.365d4u.com/c365/medusa/review-media/concurrent-${suffix}.gif`,
            key: `c365/medusa/review-media/concurrent-${suffix}.gif`,
            content_type: 'image/gif',
            size_bytes: 1000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const [res1, res2, resV] = await Promise.all([
      uploadReviewMediaFile(file1, {
        scope: 'store_review',
        fetchImpl: concurrentFetch,
        allowedUploadOrigin: R2_ORIGIN,
        allowedUploadPrefix: VIDEO_PREFIX,
      }),
      uploadReviewMediaFile(file2, {
        scope: 'store_review',
        fetchImpl: concurrentFetch,
        allowedUploadOrigin: R2_ORIGIN,
        allowedUploadPrefix: VIDEO_PREFIX,
      }),
      uploadReviewMediaFile(videoFile, {
        scope: 'store_review',
        fetchImpl: concurrentFetch,
        allowedUploadOrigin: R2_ORIGIN,
        allowedUploadPrefix: VIDEO_PREFIX,
      }),
    ])

    // Returned objects contain ONLY { type, url } — NEVER guest_token!
    assert.deepEqual(res1, {
      type: 'image',
      url: 'https://img.365d4u.com/c365/medusa/review-media/concurrent-1.gif',
    })
    assert.deepEqual(res2, {
      type: 'image',
      url: 'https://img.365d4u.com/c365/medusa/review-media/concurrent-2.gif',
    })
    assert.deepEqual(resV, {
      type: 'video',
      url: 'https://img.365d4u.com/c365/medusa/review-video/concurrent-v1.mp4',
    })

    // Each file's complete matched its own paired guest_token
    const comp1 = completedPairs.find((c) => c.body.upload_ticket === VALID_TICKET_1)
    const comp2 = completedPairs.find((c) => c.body.upload_ticket === VALID_TICKET_2)
    const compV = completedPairs.find((c) => c.body.receipt === 'receipt_concurrent_v1')
    assert.equal(comp1?.body.guest_token, VALID_GUEST_TOKEN_1)
    assert.equal(comp2?.body.guest_token, VALID_GUEST_TOKEN_2)
    assert.equal(compV?.body.guest_token, VALID_GUEST_TOKEN_V)

    // PUT calls never carry guest_token, scope, cookies, or redirects
    assert.equal(putCalls.length, 3)
    for (const p of putCalls) {
      assert.equal(p.init.credentials, 'omit')
      assert.equal(p.init.redirect, 'error')
      assert.equal(p.init.referrerPolicy, 'no-referrer')
      assert.deepEqual([...p.headers.keys()], ['content-type'])
      assert.equal(p.url.includes(VALID_GUEST_TOKEN_1), false)
      assert.equal(p.url.includes(VALID_GUEST_TOKEN_2), false)
      assert.equal(p.url.includes(VALID_GUEST_TOKEN_V), false)
    }

    // Default (unscoped) uploadReviewMediaFile calls /account/api/* with NO scope or guest_token
    const defaultUrls: string[] = []
    await uploadReviewMediaFile(file1, {
      fetchImpl: async (input, init) => {
        const u = String(input)
        defaultUrls.push(u)
        if (u === '/account/api/review-media-upload/prepare') {
          const b = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          assert.equal('scope' in b, false)
          return new Response(
            JSON.stringify({
              upload_url: VALID_IMAGE_URL_1,
              method: 'PUT',
              headers: { 'Content-Type': 'image/gif' },
              upload_ticket: VALID_TICKET_1,
              expires_in_seconds: 300,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        if (u === VALID_IMAGE_URL_1) return new Response(null, { status: 200 })
        if (u === '/account/api/review-media-upload/complete') {
          const b = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          assert.deepEqual(b, { upload_ticket: VALID_TICKET_1 })
          return new Response(
            JSON.stringify({
              url: 'https://img.365d4u.com/c365/medusa/review-media/auth-1.gif',
              key: 'c365/medusa/review-media/auth-1.gif',
              content_type: 'image/gif',
              size_bytes: 1000,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        throw new Error(`Unexpected default URL: ${u}`)
      },
      allowedUploadOrigin: R2_ORIGIN,
      allowedUploadPrefix: VIDEO_PREFIX,
    })
    assert.deepEqual(defaultUrls, [
      '/account/api/review-media-upload/prepare',
      VALID_IMAGE_URL_1,
      '/account/api/review-media-upload/complete',
    ])
  })

  it('enforces zero backdrop-blur, zero PDP guest opt-in, and consumer-friendly rate-limit & validation helpers', () => {
    const filesToAudit = [
      'src/components/reviews/CustomerReviewsClient.tsx',
      'src/components/pdp/ProductReviewsQaModals.tsx',
      'src/components/reviews/MediaUploadHelper.ts',
      'src/lib/shop-feedback-bff.ts',
      'src/lib/pdp-reviews-qa.ts',
    ]
    for (const rel of filesToAudit) {
      const content = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(/backdrop-blur|backdrop-filter/i.test(content), false, `${rel} must contain 0 backdrop-blur/filter`)
    }

    // PDP callers must NEVER pass allowGuest or scope: 'store_review'
    for (const pdpRel of [
      'src/components/pdp/ProductDiscussionClient.tsx',
      'src/components/pdp/CustomProductCommunityClient.tsx',
    ]) {
      const content = readFileSync(path.join(WEB_ROOT, pdpRel), 'utf8')
      assert.equal(content.includes('allowGuest'), false, `${pdpRel} must NOT pass allowGuest`)
      assert.equal(content.includes('store_review'), false, `${pdpRel} must NOT pass store_review`)
    }

    // Rate limit & validation copy checks (zero tech jargon)
    assert.equal(
      formatRetryAfterWaitMessage('45', 'submission'),
      'Too many submissions right now. Please wait about 45 seconds and try again.'
    )
    assert.equal(
      formatRetryAfterWaitMessage('90', 'upload'),
      'Too many uploads right now. Please wait about 2 minutes and try again.'
    )
    assert.equal(
      mapFeedbackSubmissionError('INVALID_INPUT', 400, 'review', {
        serverMessage: 'Please revise your submission and try again.',
      }),
      'Please revise your submission and try again.'
    )
    assert.equal(
      mapMediaUploadError(new ReviewMediaUploadError('Too many', { status: 429, retryAfter: '30' })),
      'Too many uploads right now. Please wait about 30 seconds and try again.'
    )
    assert.equal(
      validateGuestStoreReviewSubmission({
        rating: 5,
        name: 'Ada',
        email: 'ada@example.com',
        content: 'Authentic shine and craftsmanship.',
      }),
      null
    )
  })
})

describe('Item 334 Wave 2: Real Next.js + Playwright /customer-says Guest Review & PDP Boundary E2E', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let origin = ''

  const PRODUCT_HANDLE = 'item334-test-pendant'
  const PRODUCT_ID = 'prod_item334_pendant'
  const LIVE_ACCESS_TOKEN = 'item334_live_at'

  let feedbackBehavior: 'normal' | 'honeypot' | 'rate_limit_429' | 'expired_401' = 'normal'
  let recordedFeedbackPosts: Array<{ auth: string | null; body: Record<string, unknown> }> = []
  let recordedImagePrepPosts: Array<{ auth: string | null; body: Record<string, unknown> }> = []
  let recordedImageCompPosts: Array<{ auth: string | null; body: Record<string, unknown> }> = []

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(Buffer.from(c)))
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8')
        res.setHeader('Content-Type', 'application/json')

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

        if (url.pathname === `/store/catalog/products/${PRODUCT_HANDLE}`) {
          res.end(
            JSON.stringify({
              region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
              product: {
                id: PRODUCT_ID,
                handle: PRODUCT_HANDLE,
                title: 'Custom Iced Pendant',
                subtitle: 'VVS Moissanite',
                description: '<p>Handcrafted custom pendant.</p>',
                thumbnail: 'https://img.365d4u.com/wp-content/uploads/pendant-334.jpg',
                media: [{ type: 'image', url: 'https://img.365d4u.com/wp-content/uploads/pendant-334.jpg' }],
                from_price: '450.00',
                requires_quote: false,
                is_ready_to_ship: true,
                sales_channel_id: 'sc_default',
                region_id: 'reg_usd',
                currency_code: 'usd',
                options: [],
                variants: [
                  {
                    id: 'var_334_1',
                    title: 'Standard',
                    sku: 'SKU-334',
                    price: '450.00',
                    compare_at_price: '550.00',
                    in_stock: true,
                    options: [],
                  },
                ],
                categories: [{ id: 'pcat_pendants', name: 'Pendants', handle: 'pendants' }],
                tags: [],
              },
            })
          )
          return
        }

        if (url.pathname === '/store/legacy') {
          const action = url.searchParams.get('action')
          if (action === 'reviews') {
            res.end(
              JSON.stringify({
                total: 2,
                current_page: 1,
                max_pages: 1,
                reviews: [
                  {
                    id: 'rev_334_1',
                    reviewer_name: 'Elena Ross',
                    rating: 5,
                    title: 'Museum-Grade Craftsmanship',
                    content:
                      'Every single stone hits in daylight and the double-lock clasp feels super solid.',
                    review_date: '2026-11-18 10:00:00',
                    media: [],
                  },
                  {
                    id: 'rev_334_2',
                    reviewer_name: 'Devon Brooks',
                    rating: 5,
                    title: 'Seamless Custom Process',
                    content:
                      'The 3D CAD preview matched the finished pendant down to the millimeter.',
                    review_date: '2026-11-10 10:00:00',
                    media: [],
                  },
                ],
              })
            )
            return
          }
          if (action === 'product_reviews') {
            res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
            return
          }
          res.end(JSON.stringify({}))
          return
        }

        if (url.pathname === '/store/account/profile' && req.method === 'GET') {
          if (req.headers.authorization === `Bearer ${LIVE_ACCESS_TOKEN}`) {
            res.end(
              JSON.stringify({
                id: 'cust_334',
                email: 'marcus@example.com',
                first_name: 'Marcus',
                last_name: 'Cole',
              })
            )
            return
          }
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }

        if (url.pathname === '/store/review-media-upload/prepare' && req.method === 'POST') {
          const body = JSON.parse(rawBody || '{}') as Record<string, unknown>
          recordedImagePrepPosts.push({ auth: req.headers.authorization ?? null, body })
          res.end(
            JSON.stringify({
              upload_url: VALID_IMAGE_URL_1,
              method: 'PUT',
              headers: { 'Content-Type': String(body.content_type || 'image/png') },
              upload_ticket: VALID_TICKET_1,
              expires_in_seconds: 300,
              ...(body.scope === 'store_review' && !req.headers.authorization
                ? { guest_token: VALID_GUEST_TOKEN_1 }
                : {}),
            })
          )
          return
        }

        if (url.pathname === '/store/review-media-upload/complete' && req.method === 'POST') {
          const body = JSON.parse(rawBody || '{}') as Record<string, unknown>
          recordedImageCompPosts.push({ auth: req.headers.authorization ?? null, body })
          res.end(
            JSON.stringify({
              url: 'https://img.365d4u.com/c365/medusa/review-media/guest-photo-334.png',
              key: 'c365/medusa/review-media/guest-photo-334.png',
              content_type: 'image/png',
              size_bytes: TINY_PNG_BUFFER.byteLength,
            })
          )
          return
        }

        if (url.pathname === '/store/feedback' && req.method === 'POST') {
          const body = JSON.parse(rawBody || '{}') as Record<string, unknown>
          recordedFeedbackPosts.push({ auth: req.headers.authorization ?? null, body })
          if (feedbackBehavior === 'rate_limit_429') {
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
          if (feedbackBehavior === 'expired_401') {
            res.statusCode = 401
            res.end(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Expired' }))
            return
          }
          if (feedbackBehavior === 'honeypot' || body.company) {
            res.end(
              JSON.stringify({
                success: true,
                review_id: null,
                status: 'pending',
                requires_approval: true,
              })
            )
            return
          }
          res.end(
            JSON.stringify({
              success: true,
              review_id: 'rev_guest_e2e_1',
              status: 'pending',
              requires_approval: true,
            })
          )
          return
        }

        res.statusCode = 404
        res.end(JSON.stringify({ message: 'Not found' }))
      })
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', () => resolve()))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item334',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item334',
      STOREFRONT_COOKIE_SECRET: 'item334_test_secret_at_least_32_characters_long',
      R2_UPLOAD_ORIGIN: R2_ORIGIN,
      R2_UPLOAD_PATH_PREFIX: VIDEO_PREFIX,
      R2_BUCKET: 'd4u-media',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: R2_ORIGIN,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: VIDEO_PREFIX,
    }
    delete env.APP_ORIGIN
    delete env.NEXT_PUBLIC_SITE_URL

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    workspace = await mkdtemp(path.join(WEB_ROOT, '.item334-'))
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
      server.stderr.on('data', (chunk) => {
        output += chunk
      })
      server.stdout.on('data', (chunk) => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })

    browser = await chromium.launch({ headless: true })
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
  })

  beforeEach(() => {
    feedbackBehavior = 'normal'
    recordedFeedbackPosts = []
    recordedImagePrepPosts = []
    recordedImageCompPosts = []
  })

  async function assertZeroBlurInDialog(page: Page) {
    const blurred = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('[role="dialog"], [data-pdp-modal-overlay]'))
      return nodes
        .map((el) => {
          const style = window.getComputedStyle(el)
          const bf = (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).backdropFilter || ''
          return bf && bf !== 'none' ? `${el.tagName}:${bf}` : null
        })
        .filter(Boolean)
    })
    assert.deepEqual(blurred, [], 'Modal and overlay must have 0 backdrop-filter/backdrop-blur')
  }

  it('opens guest Write a Review modal directly on /customer-says without login, captures screenshot, uploads scoped photo, submits review + honeypot + handles 429, and keeps PDP login-gated', async () => {
    const context = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    // Stub direct storage PUT to R2 origin inside browser (no real network)
    await page.route(`${R2_ORIGIN}/**`, async (route) => {
      assert.equal(route.request().method(), 'PUT')
      await route.fulfill({ status: 200, body: '' })
    })
    // Stub CDN thumbnail image so preview renders cleanly in headless Chromium
    await page.route('https://img.365d4u.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: TINY_PNG_BUFFER,
      })
    })

    try {
      // 1. Open /customer-says as unauthenticated guest -> click Write a Review -> opens modal directly (NO redirect!)
      await page.goto('/customer-says', { waitUntil: 'load' })
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()

      const modal = page.locator('[data-pdp-write-review-modal="true"]')
      await modal.waitFor({ state: 'visible' })
      assert.equal(new URL(page.url()).pathname, '/customer-says')
      assert.equal(await modal.getAttribute('data-review-submission-mode'), 'guest')
      assert.equal(await page.locator('[data-feedback-auth-probe-error="true"]').count(), 0)
      await assertZeroBlurInDialog(page)

      // Verify all guest fields & helper copy & visually hidden honeypot
      await page.locator('#pdp-review-name').fill('Ada Lovelace')
      await page.locator('#pdp-review-email').fill('ada@example.com')
      await page
        .locator('#pdp-review-content')
        .fill('The pendant craftsmanship and packaging were extraordinary from start to finish.')

      const modalText = await modal.innerText()
      assert.ok(modalText.includes('For verification & moderation only — never published.'))
      assert.ok(modalText.includes('All reviews are reviewed by our team before appearing publicly.'))
      assert.equal(JARGON_PATTERN.test(modalText), false, `Modal copy contains tech jargon: ${modalText}`)

      const companyInput = page.locator('#pdp-review-company')
      assert.equal(await companyInput.getAttribute('tabindex'), '-1')
      assert.equal(await companyInput.getAttribute('autocomplete'), 'off')
      assert.equal(await companyInput.locator('..').getAttribute('aria-hidden'), 'true')

      // Upload a test photo in guest mode (verifies scoped /shop/api/review-media-upload/* + guest_token pairing)
      await modal.locator('input[type="file"]').setInputFiles({
        name: 'unboxing.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BUFFER,
      })
      await modal.locator('img[alt="Uploaded review photo"]').waitFor({ state: 'visible' })

      assert.equal(recordedImagePrepPosts.length, 1)
      assert.equal(recordedImagePrepPosts[0].auth, null)
      assert.equal(recordedImagePrepPosts[0].body.scope, 'store_review')

      assert.equal(recordedImageCompPosts.length, 1)
      assert.equal(recordedImageCompPosts[0].auth, null)
      assert.equal(recordedImageCompPosts[0].body.scope, 'store_review')
      assert.equal(recordedImageCompPosts[0].body.upload_ticket, VALID_TICKET_1)
      assert.equal(recordedImageCompPosts[0].body.guest_token, VALID_GUEST_TOKEN_1)

      // Capture screenshot of the guest Write a Review modal
      const screenshotPath = '/tmp/item334-customer-says-guest-modal.png'
      await mkdir(path.dirname(screenshotPath), { recursive: true })
      await page.waitForTimeout(220)
      await page.screenshot({
        path: screenshotPath,
        fullPage: false,
        animations: 'disabled',
      })
      const shotInfo = await stat(screenshotPath)
      assert.ok(shotInfo.size > 5_000, 'Captured guest modal screenshot should be non-empty')

      // Submit guest review -> pending moderation receipt
      await modal.locator('button[type="submit"]').click()
      const receipt = modal.locator('[data-feedback-moderation-receipt="pending"]')
      await receipt.waitFor({ state: 'visible' })
      assert.ok((await receipt.innerText()).includes('Submitted for review'))
      assert.equal(recordedFeedbackPosts.length, 1)
      assert.equal(recordedFeedbackPosts[0].auth, null)
      assert.equal(recordedFeedbackPosts[0].body.type, 'review')
      assert.equal(recordedFeedbackPosts[0].body.email, 'ada@example.com')
      assert.equal(recordedFeedbackPosts[0].body.name, 'Ada Lovelace')
      assert.equal(recordedFeedbackPosts[0].body.rating, 5)
      assert.deepEqual(recordedFeedbackPosts[0].body.media, [
        {
          type: 'image',
          url: 'https://img.365d4u.com/c365/medusa/review-media/guest-photo-334.png',
        },
      ])

      await modal.locator('[data-feedback-receipt-done="true"]').click()
      await modal.waitFor({ state: 'hidden' })

      // 2. Honeypot response (review_id: null) shows identical pending receipt!
      feedbackBehavior = 'honeypot'
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await modal.waitFor({ state: 'visible' })
      await page.locator('#pdp-review-name').fill('Quiet Visitor')
      await page.locator('#pdp-review-email').fill('quiet@example.com')
      await page.locator('#pdp-review-content').fill('Testing honeypot parity.')
      await modal.locator('button[type="submit"]').click()
      await modal.locator('[data-feedback-moderation-receipt="pending"]').waitFor({ state: 'visible' })
      await modal.locator('[data-feedback-receipt-done="true"]').click()

      // 3. 429 rate-limit shows Retry-After friendly wait copy
      feedbackBehavior = 'rate_limit_429'
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await modal.waitFor({ state: 'visible' })
      await page.locator('#pdp-review-name').fill('Rate Tester')
      await page.locator('#pdp-review-email').fill('rate@example.com')
      await page.locator('#pdp-review-content').fill('Checking rate limit messaging.')
      await modal.locator('button[type="submit"]').click()
      const alertText = await modal.locator('[role="alert"]').innerText()
      assert.ok(alertText.includes('45 seconds'), `Expected Retry-After copy, got: ${alertText}`)
      await modal.locator('[data-pdp-write-review-modal-close="true"]').click()

      // 4. PDP (/product/item334-test-pendant) MUST still require login & redirect to /account/login!
      await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
      const pdpSection = page.locator('main [data-pdp-reviews-qa-section="true"]')
      await pdpSection.waitFor({ state: 'visible' })
      await pdpSection.locator('[data-pdp-write-review-trigger="true"]').click()
      await page.waitForURL(
        (u) =>
          u.pathname === '/account/login' &&
          u.searchParams.get('next') === `/product/${PRODUCT_HANDLE}?open=review`
      )
      assert.equal(await page.locator('[data-pdp-write-review-modal="true"]').count(), 0)

      assert.deepEqual(pageErrors, [])
    } finally {
      await context.close()
    }
  })

  it('keeps authenticated /customer-says users on the authenticated path and shows re-auth alert (never silent guest downgrade) on 401', async () => {
    const context = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    await context.addCookies([
      {
        name: 'd4u_cust_at',
        value: LIVE_ACCESS_TOKEN,
        url: `${origin}/account`,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    const page = await context.newPage()
    try {
      await page.goto('/customer-says', { waitUntil: 'load' })
      await page.locator('[data-customer-says-write-review-trigger="true"]').click()

      const modal = page.locator('[data-pdp-write-review-modal="true"]')
      await modal.waitFor({ state: 'visible' })
      assert.equal(await modal.getAttribute('data-review-submission-mode'), 'authenticated')
      assert.equal(await page.locator('#pdp-review-name').inputValue(), 'Marcus Cole')
      assert.equal(await page.locator('#pdp-review-email').count(), 0, 'Authenticated modal does not force email entry')
      assert.ok((await modal.innerText()).includes('marcus@example.com'))

      // Mid-session 401 -> shows SessionExpiredInlineAlert, NEVER silently downgrades to guest!
      feedbackBehavior = 'expired_401'
      await page.locator('#pdp-review-content').fill('Session expired test review.')
      await modal.locator('button[type="submit"]').click()
      await modal.locator('[data-feedback-reauth-alert="true"]').waitFor({ state: 'visible' })
      assert.equal(await modal.getAttribute('data-review-submission-mode'), 'authenticated')
      assert.equal(await page.locator('#pdp-review-email').count(), 0)
    } finally {
      await context.close()
    }
  })
})
