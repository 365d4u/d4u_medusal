import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  SELF_SERVE_DEPOSIT_FIELDS,
  type SelfServeDepositResponse,
} from '../../../packages/contracts/src/self-serve-deposit.ts'
import type { StoreCustomProductPricing } from '../../../packages/contracts/src/custom-product-pricing.ts'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import {
  isSelfServeDepositEligible,
  parseStoreCustomProductPricing,
} from '../src/lib/custom-product-pricing.ts'
import { resolveLoginNotice } from '../src/lib/login-notice.ts'
import {
  areSelfServeAttemptSnapshotsEqual,
  buildSelfServeDepositLoginHref,
  classifySelfServeDepositError,
  createSelfServeDepositCheckout,
  generateSelfServeIdempotencyKey,
  validateSelfServeDepositBrief,
  validateSelfServeDepositResponse,
} from '../src/lib/self-serve-deposit.ts'
import { handleSelfServeDeposit } from '../src/lib/self-serve-deposit-bff.ts'
import { StoreApiError } from '../src/lib/store-api.ts'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const VALID_CARD_TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345' // 43 base64url chars
const VALID_DEVICE_ID = 'dev_1234567890abcdef1234567890abcdef'

const PRICING_ELIGIBLE: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 95000,
  estimated_total_max_cents: 150000,
  estimated_price_note:
    'Final quote depends on stone size, gold karat (14K/18K), and custom bail engraving.',
  self_serve_deposit_enabled: true,
}

const PRICING_DISABLED: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: 10000,
  estimated_total_min_cents: 120000,
  estimated_total_max_cents: 180000,
  estimated_price_note: 'Available via private concierge consultation.',
  self_serve_deposit_enabled: false,
}

const PRICING_NO_DEPOSIT: StoreCustomProductPricing = {
  pricing_mode: 'custom_quote',
  currency_code: 'usd',
  deposit_cents: null,
  estimated_total_min_cents: 220000,
  estimated_total_max_cents: 320000,
  estimated_price_note: null,
  self_serve_deposit_enabled: false,
}

const MOCK_JEWELRY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
  <defs>
    <radialGradient id="bg" cx="50%" cy="44%" r="60%">
      <stop offset="0%" stop-color="#262626"/>
      <stop offset="100%" stop-color="#060606"/>
    </radialGradient>
  </defs>
  <rect width="900" height="900" fill="url(#bg)"/>
  <circle cx="450" cy="400" r="185" fill="none" stroke="#E5E2DC" stroke-width="14"/>
  <polygon points="450,240 540,400 450,560 360,400" fill="none" stroke="#FFFFFF" stroke-width="10"/>
  <circle cx="450" cy="400" r="24" fill="#FFFFFF"/>
  <text x="450" y="690" text-anchor="middle" fill="#D4D4D4" font-family="sans-serif" font-size="24" letter-spacing="8">365D4U ATELIER</text>
</svg>`

const MOCK_JEWELRY_SVG_2 = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
  <rect width="900" height="900" fill="#101010"/>
  <rect x="260" y="210" width="380" height="380" rx="28" fill="none" stroke="#E5E2DC" stroke-width="12"/>
  <circle cx="450" cy="400" r="88" fill="none" stroke="#FFFFFF" stroke-width="8"/>
  <text x="450" y="690" text-anchor="middle" fill="#BDB9B0" font-family="sans-serif" font-size="22" letter-spacing="6">3D CAD DETAIL</text>
</svg>`

function makeBffEnv(extra: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://www.365d4u.com',
    NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
    MEDUSA_BACKEND_URL: 'https://api.365d4u.internal',
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_self_serve_297',
    ...extra,
  }
}

function makeSignedRequest(options: {
  origin?: string | null
  contentType?: string | null
  cookie?: string
  idempotencyHeader?: string | null
  body?: unknown
  rawBody?: string
}): Request {
  const headers = new Headers()
  if (options.origin !== null) {
    headers.set('origin', options.origin ?? 'https://www.365d4u.com')
  }
  if (options.contentType !== null) {
    headers.set('content-type', options.contentType ?? 'application/json')
  }
  if (options.cookie) {
    headers.set('cookie', options.cookie)
  }
  if (options.idempotencyHeader !== undefined && options.idempotencyHeader !== null) {
    headers.set('Idempotency-Key', options.idempotencyHeader)
  }
  return new Request('https://www.365d4u.com/account/api/custom-orders/self-serve-deposit', {
    method: 'POST',
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : JSON.stringify(options.body ?? {}),
  })
}

async function allocateFreePort(): Promise<number> {
  const srv = createServer()
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

describe('Item 297 Wave 2 Lane A: Unit invariants (projection, eligibility, brief validation, response check, login redirect, zero dev jargon)', () => {
  it('enforces exact self-serve eligibility and fails closed when self_serve_deposit_enabled is omitted or false', () => {
    const parsedEligible = parseStoreCustomProductPricing({
      ...PRICING_ELIGIBLE,
      updated_by: 'staff_secret',
    })
    assert.deepEqual(parsedEligible, PRICING_ELIGIBLE)
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: true,
        customPricing: parsedEligible,
      }),
      true
    )

    // Omitted self_serve_deposit_enabled on unmigrated payload MUST fail closed to false
    const omittedFlag = parseStoreCustomProductPricing({
      pricing_mode: 'custom_quote',
      currency_code: 'usd',
      deposit_cents: 10000,
      estimated_total_min_cents: 95000,
      estimated_total_max_cents: 150000,
      estimated_price_note: null,
    })
    assert.ok(omittedFlag)
    assert.equal(omittedFlag.self_serve_deposit_enabled, false)
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: true,
        customPricing: omittedFlag,
      }),
      false
    )

    // Explicit false, missing deposit, non-quote product, and standard pricing must all be false
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: true,
        customPricing: PRICING_DISABLED,
      }),
      false
    )
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: true,
        customPricing: PRICING_NO_DEPOSIT,
      }),
      false
    )
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: false,
        requiresQuote: false,
        customPricing: PRICING_ELIGIBLE,
      }),
      false
    )
    assert.equal(
      isSelfServeDepositEligible({
        isCustomQuote: true,
        customPricing: null,
      }),
      false
    )
  })

  it('validates optional brief fields by Unicode code points, rejects < and >, cleans controls, and omits blank values', () => {
    const empty = validateSelfServeDepositBrief({
      metal_preference: '   ',
      size_note: '',
      preferred_contact: '\t\n',
      notes: '',
    })
    assert.equal(empty.valid, true)
    assert.deepEqual(empty.sanitized, {})

    const valid = validateSelfServeDepositBrief({
      metal_preference: '  14K Yellow Gold ',
      size_note: 'Ring\tsize 9',
      preferred_contact: 'WhatsApp',
      notes: 'Round diamond\nsetting',
    })
    assert.equal(valid.valid, true)
    assert.deepEqual(valid.sanitized, {
      metal_preference: '14K Yellow Gold',
      size_note: 'Ring size 9',
      preferred_contact: 'WhatsApp',
      notes: 'Round diamond setting',
    })

    const angleBrackets = validateSelfServeDepositBrief({
      metal_preference: '<b>Gold</b>',
      notes: 'Custom <script>alert(1)</script>',
    })
    assert.equal(angleBrackets.valid, false)
    assert.ok(angleBrackets.errors.metal_preference)
    assert.ok(angleBrackets.errors.notes)

    // Unicode code point length (surrogate pair emoji = 1 code point)
    const exact100Emoji = '💎'.repeat(100)
    assert.equal(
      validateSelfServeDepositBrief({ metal_preference: exact100Emoji }).valid,
      true
    )
    const over100Emoji = '💎'.repeat(101)
    assert.equal(
      validateSelfServeDepositBrief({ metal_preference: over100Emoji }).valid,
      false
    )
  })

  it('strictly validates 201 card_token (43 base64url chars) and exact pay_path === /pay/<card_token>', () => {
    const validPayload: SelfServeDepositResponse = {
      draft_id: 'co_draft_1',
      draft_number: 'D4U-2026-001',
      card_id: 'cc_ss_abc',
      card_token: VALID_CARD_TOKEN,
      card_no: 'PC-2026-001',
      pay_path: `/pay/${VALID_CARD_TOKEN}`,
      product_id: 'prod_lion_1',
      product_title: 'Bespoke Lion Medallion',
      deposit_cents: 10000,
      estimated_total_cents: 95000,
      currency_code: 'usd',
      expires_at: '2026-12-21T10:00:00.000Z',
      reused: false,
    }
    const ok = validateSelfServeDepositResponse(validPayload)
    assert.equal(ok.ok, true)
    if (ok.ok) {
      assert.equal(ok.payPath, `/pay/${VALID_CARD_TOKEN}`)
    }

    // Mismatched pay_path / open redirect / malformed token MUST be rejected
    assert.equal(
      validateSelfServeDepositResponse({
        ...validPayload,
        pay_path: 'https://evil.example/pay/' + VALID_CARD_TOKEN,
      }).ok,
      false
    )
    assert.equal(
      validateSelfServeDepositResponse({
        ...validPayload,
        pay_path: '/pay/different_token_12345678901234567890123456',
      }).ok,
      false
    )
    assert.equal(
      validateSelfServeDepositResponse({
        ...validPayload,
        card_token: 'short_token',
        pay_path: '/pay/short_token',
      }).ok,
      false
    )
  })

  it('builds allowlisted login redirect URLs and maps every HTTP error to zero-jargon customer copy', () => {
    const loginHref = buildSelfServeDepositLoginHref(
      'bespoke-diamond-lion-medallion',
      'deposit'
    )
    assert.equal(
      loginHref,
      '/account/login?next=%2Fproduct%2Fbespoke-diamond-lion-medallion&reason=deposit'
    )
    const parsedLogin = new URL(loginHref, 'https://www.365d4u.com')
    assert.equal(
      sanitizeAccountNextPath(parsedLogin.searchParams.get('next')),
      '/product/bespoke-diamond-lion-medallion'
    )
    assert.deepEqual(resolveLoginNotice('deposit'), {
      message: 'Sign in to start your custom design deposit.',
      variant: 'info',
    })

    // Unsafe handle falls back safely to /account
    const badHandleHref = buildSelfServeDepositLoginHref('../../evil', 'deposit')
    const parsedBad = new URL(badHandleHref, 'https://www.365d4u.com')
    assert.equal(parsedBad.searchParams.get('next'), '/account')

    // Verify zero internal dev jargon across ALL classified error states
    const forbiddenJargon =
      /\b(Idempotency-Key|Draft|HttpOnly|409|401|429|500|card_token|pay_path|SKU|anchor|BFF|JWT|Medusa)\b/i
    const samples: unknown[] = [
      new StoreApiError(401, 'UNAUTHORIZED', 'Sign-in required'),
      new StoreApiError(409, 'SELF_SERVE_DEPOSIT_DISABLED', 'Self-serve deposits are disabled'),
      new StoreApiError(409, 'DEPOSIT_NOT_CONFIGURED', 'No deposit is configured'),
      new StoreApiError(409, 'NOT_CUSTOM_QUOTE_PRODUCT', 'Product does not use custom quotes'),
      new StoreApiError(409, 'CARD_EXPIRED', 'Payment card expired'),
      new StoreApiError(409, 'PAYMENT_CONFLICT', 'Idempotency conflict'),
      new StoreApiError(409, 'COMBINED_PAYMENT_CONFLICT', 'Combined conflict'),
      new StoreApiError(409, 'CONFLICT', 'Generic conflict'),
      new StoreApiError(200, 'UNEXPECTED_STATUS', 'Unexpected status'),
      new StoreApiError(429, 'RATE_LIMITED', 'Too many requests', undefined, 25),
      new StoreApiError(400, 'INVALID_CUSTOMER_EMAIL', 'Bad email'),
      new StoreApiError(400, 'INVALID_DRAFT_REQUEST', 'Invalid draft'),
      new StoreApiError(404, 'NOT_FOUND', 'Not found'),
      new StoreApiError(422, 'PHYSICAL_ANCHOR_UNAVAILABLE', 'Anchor unavailable'),
      new StoreApiError(500, 'CUSTOMIZATION_UNAVAILABLE', 'Internal error'),
      new TypeError('Failed to fetch'),
    ]

    for (const err of samples) {
      const classified = classifySelfServeDepositError(err)
      assert.equal(
        forbiddenJargon.test(classified.message),
        false,
        `Customer copy leaked dev jargon: "${classified.message}"`
      )
    }

    const disabled409 = classifySelfServeDepositError(
      new StoreApiError(409, 'SELF_SERVE_DEPOSIT_DISABLED', 'Disabled')
    )
    assert.equal(disabled409.kind, 'unavailable_quote_fallback')
    assert.equal(disabled409.shouldRefreshPricing, true)
    assert.equal(disabled409.preserveIdempotencyKey, false)

    // P1-2: CARD_EXPIRED, PAYMENT_CONFLICT, and generic CONFLICT are recoverable and invalidate the old key
    for (const code of ['CARD_EXPIRED', 'PAYMENT_CONFLICT', 'COMBINED_PAYMENT_CONFLICT', 'CONFLICT']) {
      const recoverable = classifySelfServeDepositError(
        new StoreApiError(409, code, 'Conflict')
      )
      assert.equal(recoverable.kind, 'recoverable_conflict', `${code} must be recoverable_conflict`)
      assert.equal(recoverable.preserveIdempotencyKey, false, `${code} must invalidate old key`)
      assert.equal(recoverable.shouldRefreshPricing, false, `${code} must not force quote fallback refresh`)
    }

    // P2: Unexpected non-201 status classifies as retryable preserving key
    const unexpected200 = classifySelfServeDepositError(
      new StoreApiError(200, 'UNEXPECTED_STATUS', 'Unexpected')
    )
    assert.equal(unexpected200.kind, 'retryable')
    assert.equal(unexpected200.preserveIdempotencyKey, true)

    // P1-1: Attempt snapshot equality covers add, edit, clear, whitespace equivalence, and product changes
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: { metal_preference: '14K Gold', notes: 'Lion' } },
        { productId: 'prod_1', sanitizedBrief: { metal_preference: '14K Gold', notes: 'Lion' } }
      ),
      true
    )
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: validateSelfServeDepositBrief({ metal_preference: ' 14K\tGold ' }).sanitized },
        { productId: 'prod_1', sanitizedBrief: validateSelfServeDepositBrief({ metal_preference: '14K Gold' }).sanitized }
      ),
      true
    )
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: { notes: 'A' } },
        { productId: 'prod_1', sanitizedBrief: { notes: 'B' } }
      ),
      false
    )
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: {} },
        { productId: 'prod_1', sanitizedBrief: { size_note: '9' } }
      ),
      false
    )
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: { preferred_contact: 'SMS' } },
        { productId: 'prod_1', sanitizedBrief: {} }
      ),
      false
    )
    assert.equal(
      areSelfServeAttemptSnapshotsEqual(
        { productId: 'prod_1', sanitizedBrief: {} },
        { productId: 'prod_2', sanitizedBrief: {} }
      ),
      false
    )

    const rateLimited = classifySelfServeDepositError(
      new StoreApiError(429, 'RATE_LIMITED', 'Slow down', undefined, 17)
    )
    assert.equal(rateLimited.kind, 'rate_limited')
    assert.equal(rateLimited.retryAfterSeconds, 17)
    assert.match(rateLimited.message, /17 seconds/)

    const key = generateSelfServeIdempotencyKey()
    assert.match(key, /^[A-Za-z0-9_.:-]{1,128}$/)
  })

  it('enforces zero backdrop effects and zero card_token logging across all Item 297 files', () => {
    const item297Files = [
      'src/app/account/api/custom-orders/self-serve-deposit/route.ts',
      'src/lib/self-serve-deposit-bff.ts',
      'src/lib/self-serve-deposit.ts',
      'src/lib/custom-product-pricing.ts',
      'src/lib/login-notice.ts',
      'src/components/pdp/CustomDepositActionContext.tsx',
      'src/components/pdp/SelfServeDepositModal.tsx',
      'src/components/pdp/CustomProductDetailClient.tsx',
      'src/components/pdp/CustomProductCommunityClient.tsx',
      'src/components/pdp/ProductDeferredSections.tsx',
      'src/lib/deposit-checkout-policy.ts',
      'src/app/pay/deposit/[handle]/page.tsx',
      'src/components/CardCheckoutClient.tsx',
    ]

    for (const rel of item297Files) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-(?:blur|filter)/i.test(src),
        false,
        `${rel} must never contain backdrop effects`
      )
      assert.equal(
        /console\.(?:log|info|warn|error|debug)[^\n]*(?:card_token|pay_path)/i.test(src),
        false,
        `${rel} must never log card_token or pay_path`
      )
    }

    assert.deepEqual(SELF_SERVE_DEPOSIT_FIELDS, [
      'product_id',
      'idempotency_key',
      'notes',
      'preferred_contact',
      'metal_preference',
      'size_note',
    ])
  })
})

describe('Item 297 Wave 2 Lane A: BFF Route Security & Contract (`handleSelfServeDeposit`)', () => {
  beforeEach(() => {
    resetBffRefreshStateForTests()
  })

  it('rejects missing origin, cross-origin, non-JSON content type, unknown fields, and malformed Idempotency-Key header', async () => {
    const env = makeBffEnv()
    const failFetch: typeof fetch = async () => {
      throw new Error('Upstream fetch must not run on rejected BFF requests')
    }

    // Missing Origin
    const noOrigin = await handleSelfServeDeposit(
      makeSignedRequest({ origin: null, body: { product_id: 'prod_1' } }),
      { env, fetchImpl: failFetch }
    )
    assert.equal(noOrigin.status, 403)
    assert.equal(noOrigin.headers.get('cache-control'), 'no-store')
    assert.equal(noOrigin.headers.get('referrer-policy'), 'no-referrer')

    // Cross-origin
    const badOrigin = await handleSelfServeDeposit(
      makeSignedRequest({
        origin: 'https://evil.example',
        body: { product_id: 'prod_1' },
      }),
      { env, fetchImpl: failFetch }
    )
    assert.equal(badOrigin.status, 403)

    // Non-JSON Content-Type
    const badCt = await handleSelfServeDeposit(
      makeSignedRequest({
        contentType: 'text/plain',
        body: { product_id: 'prod_1' },
      }),
      { env, fetchImpl: failFetch }
    )
    assert.equal(badCt.status, 415)

    // Unknown field injection (amount, email, customer_id, currency_code, shipping_fee_cents, sku)
    for (const forbiddenField of [
      'amount_cents',
      'customer_id',
      'email',
      'currency_code',
      'shipping_fee_cents',
      'sku',
    ]) {
      const unknownRes = await handleSelfServeDeposit(
        makeSignedRequest({
          cookie: `${ACCESS_COOKIE_NAME}=at_valid`,
          idempotencyHeader: '11111111-1111-4111-8111-111111111111',
          body: { product_id: 'prod_1', [forbiddenField]: 'injected' },
        }),
        { env, fetchImpl: failFetch }
      )
      assert.equal(
        unknownRes.status,
        400,
        `Unknown field "${forbiddenField}" must be rejected with 400`
      )
      assert.equal(unknownRes.headers.get('cache-control'), 'no-store')
    }

    // Malformed Idempotency-Key header
    const badIdemp = await handleSelfServeDeposit(
      makeSignedRequest({
        cookie: `${ACCESS_COOKIE_NAME}=at_valid`,
        idempotencyHeader: 'bad key with spaces!',
        body: { product_id: 'prod_1' },
      }),
      { env, fetchImpl: failFetch }
    )
    assert.equal(badIdemp.status, 400)
    const badIdempJson = (await badIdemp.json()) as Record<string, unknown>
    assert.equal(badIdempJson.code, 'IDEMPOTENCY_KEY_REQUIRED')
  })

  it('forwards allowed fields + Idempotency-Key + Bearer + publishable key and preserves 201, no-store, no-referrer, 401, 409, and 429 Retry-After', async () => {
    const env = makeBffEnv()
    const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url, headers, body })

      if (body.product_id === 'prod_ok') {
        return new Response(
          JSON.stringify({
            draft_id: 'co_draft_297',
            draft_number: 'D4U-2026-297',
            card_id: 'cc_ss_297',
            card_token: VALID_CARD_TOKEN,
            card_no: 'PC-2026-297',
            pay_path: `/pay/${VALID_CARD_TOKEN}`,
            product_id: 'prod_ok',
            product_title: 'Bespoke Diamond Lion Medallion',
            deposit_cents: 10000,
            estimated_total_cents: 95000,
            currency_code: 'usd',
            expires_at: '2026-12-21T10:00:00.000Z',
            reused: false,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (body.product_id === 'prod_disabled') {
        return new Response(
          JSON.stringify({
            code: 'SELF_SERVE_DEPOSIT_DISABLED',
            message: 'Self-serve deposits are disabled',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (body.product_id === 'prod_rate_limited') {
        return new Response(
          JSON.stringify({
            code: 'RATE_LIMITED',
            message: 'Too many requests',
            retry_after_seconds: 42,
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '42',
            },
          }
        )
      }

      return new Response(
        JSON.stringify({ code: 'UNAUTHORIZED', message: 'Sign-in required' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const cookie = `${ACCESS_COOKIE_NAME}=at_good; ${DEVICE_ID_COOKIE_NAME}=${VALID_DEVICE_ID}`
    const idemp = '22222222-2222-4222-8222-222222222222'

    // 201 Happy Path
    const okRes = await handleSelfServeDeposit(
      makeSignedRequest({
        cookie,
        idempotencyHeader: idemp,
        body: {
          product_id: 'prod_ok',
          idempotency_key: idemp,
          metal_preference: '14K Gold',
          size_note: '9',
          preferred_contact: 'SMS',
          notes: 'Iced lion bail',
        },
      }),
      { env, fetchImpl: mockFetch }
    )
    assert.equal(okRes.status, 201)
    assert.equal(okRes.headers.get('cache-control'), 'no-store')
    assert.equal(okRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff')
    const okJson = (await okRes.json()) as SelfServeDepositResponse
    assert.equal(okJson.card_token, VALID_CARD_TOKEN)
    assert.equal(okJson.pay_path, `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0].url,
      'https://api.365d4u.internal/store/custom-orders/self-serve-deposit'
    )
    assert.equal(calls[0].headers.get('x-publishable-api-key'), 'pk_test_self_serve_297')
    assert.equal(calls[0].headers.get('authorization'), 'Bearer at_good')
    assert.equal(calls[0].headers.get('idempotency-key'), idemp)
    assert.deepEqual(calls[0].body, {
      product_id: 'prod_ok',
      idempotency_key: idemp,
      metal_preference: '14K Gold',
      size_note: '9',
      preferred_contact: 'SMS',
      notes: 'Iced lion bail',
    })

    // 409 Conflict forwarding
    const conflictRes = await handleSelfServeDeposit(
      makeSignedRequest({
        cookie,
        idempotencyHeader: idemp,
        body: { product_id: 'prod_disabled', idempotency_key: idemp },
      }),
      { env, fetchImpl: mockFetch }
    )
    assert.equal(conflictRes.status, 409)
    assert.equal(conflictRes.headers.get('cache-control'), 'no-store')
    assert.equal(conflictRes.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(await conflictRes.json(), {
      code: 'SELF_SERVE_DEPOSIT_DISABLED',
      message: 'Self-serve deposits are disabled',
    })

    // 429 Rate Limit forwarding with Retry-After preserved
    const rlRes = await handleSelfServeDeposit(
      makeSignedRequest({
        cookie,
        idempotencyHeader: idemp,
        body: { product_id: 'prod_rate_limited', idempotency_key: idemp },
      }),
      { env, fetchImpl: mockFetch }
    )
    assert.equal(rlRes.status, 429)
    assert.equal(rlRes.headers.get('retry-after'), '42')
    assert.equal(rlRes.headers.get('cache-control'), 'no-store')
    const rlJson = (await rlRes.json()) as Record<string, unknown>
    assert.equal(rlJson.retry_after_seconds, 42)

    // 401 Unauthenticated (no cookies)
    const noAuthRes = await handleSelfServeDeposit(
      makeSignedRequest({
        idempotencyHeader: idemp,
        body: { product_id: 'prod_ok', idempotency_key: idemp },
      }),
      { env, fetchImpl: mockFetch }
    )
    assert.equal(noAuthRes.status, 401)
    assert.equal(noAuthRes.headers.get('cache-control'), 'no-store')
  })

  it('automatically refreshes an expired access token and replays with the exact same Idempotency-Key', async () => {
    const env = makeBffEnv()
    const idemp = '33333333-3333-4333-8333-333333333333'
    const depositCalls: Array<{ auth: string | null; key: string | null }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)

      if (url.endsWith('/store/account/auth/refresh')) {
        return new Response(
          JSON.stringify({
            access_token: 'at_refreshed_new',
            refresh_token: 'rt_rotated_new',
            expires_in: 900,
            refresh_expires_at: '2027-01-20T00:00:00.000Z',
            customer: { id: 'cus_1', email: 'buyer@example.com' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url.endsWith('/store/custom-orders/self-serve-deposit')) {
        const auth = headers.get('authorization')
        const key = headers.get('idempotency-key')
        depositCalls.push({ auth, key })
        if (auth === 'Bearer at_stale') {
          return new Response(
            JSON.stringify({ code: 'TOKEN_EXPIRED', message: 'Expired' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response(
          JSON.stringify({
            draft_id: 'co_draft_refreshed',
            card_id: 'cc_ss_refreshed',
            card_token: VALID_CARD_TOKEN,
            pay_path: `/pay/${VALID_CARD_TOKEN}`,
            product_id: 'prod_ok',
            product_title: 'Bespoke Lion Medallion',
            deposit_cents: 10000,
            estimated_total_cents: 95000,
            currency_code: 'usd',
            expires_at: '2026-12-21T10:00:00.000Z',
            reused: false,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }

      return new Response('{}', { status: 404 })
    }

    const res = await handleSelfServeDeposit(
      makeSignedRequest({
        cookie: `${ACCESS_COOKIE_NAME}=at_stale; ${REFRESH_COOKIE_NAME}=rt_old; ${DEVICE_ID_COOKIE_NAME}=${VALID_DEVICE_ID}`,
        idempotencyHeader: idemp,
        body: { product_id: 'prod_ok', idempotency_key: idemp },
      }),
      { env, fetchImpl: mockFetch, nowMs: () => Date.parse('2026-12-20T00:00:00.000Z') }
    )

    assert.equal(res.status, 201)
    assert.equal(depositCalls.length, 2)
    assert.deepEqual(depositCalls, [
      { auth: 'Bearer at_stale', key: idemp },
      { auth: 'Bearer at_refreshed_new', key: idemp },
    ])
    const setCookies = res.headers.getSetCookie()
    assert.ok(setCookies.some((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=at_refreshed_new`)))
    assert.ok(setCookies.some((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=rt_rotated_new`)))
  })

  it('client createSelfServeDepositCheckout sends Idempotency-Key in header and body and preserves Retry-After on 429', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const idemp = '44444444-4444-4444-8444-444444444444'

    await assert.rejects(
      () =>
        createSelfServeDepositCheckout(
          {
            productId: 'prod_lion_1',
            idempotencyKey: idemp,
            brief: { metal_preference: '14K Gold', size_note: '  ', notes: '' },
          },
          {
            fetchImpl: async (url, init) => {
              seenUrl = String(url)
              seenInit = init
              return new Response(
                JSON.stringify({
                  code: 'RATE_LIMITED',
                  message: 'Slow down',
                  retry_after_seconds: 19,
                }),
                {
                  status: 429,
                  headers: {
                    'Content-Type': 'application/json',
                    'Retry-After': '19',
                  },
                }
              )
            },
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 429)
        assert.equal(err.code, 'RATE_LIMITED')
        assert.equal(err.retryAfterSeconds, 19)
        return true
      }
    )

    assert.equal(seenUrl, '/account/api/custom-orders/self-serve-deposit')
    assert.equal(seenInit?.credentials, 'same-origin')
    const sentHeaders = new Headers(seenInit?.headers)
    assert.equal(sentHeaders.get('Idempotency-Key'), idemp)
    assert.deepEqual(JSON.parse(String(seenInit?.body)), {
      product_id: 'prod_lion_1',
      idempotency_key: idemp,
      metal_preference: '14K Gold',
    })

    // P2: Strict HTTP 201 enforcement — reject unexpected 200 even with valid JSON body
    await assert.rejects(
      () =>
        createSelfServeDepositCheckout(
          {
            productId: 'prod_lion_1',
            idempotencyKey: idemp,
          },
          {
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  draft_id: 'co_draft_200',
                  card_id: 'cc_ss_200',
                  card_token: VALID_CARD_TOKEN,
                  pay_path: `/pay/${VALID_CARD_TOKEN}`,
                  product_id: 'prod_lion_1',
                  product_title: 'Lion',
                  deposit_cents: 10000,
                  estimated_total_cents: 95000,
                  currency_code: 'usd',
                  expires_at: '2026-12-21T10:00:00.000Z',
                  reused: false,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              ),
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof StoreApiError)
        assert.equal(err.status, 200)
        assert.equal(err.code, 'UNEXPECTED_STATUS')
        return true
      }
    )
  })
})

describe('Item 297 Wave 2 Lane A: Playwright Chromium E2E (eligible/disabled PDPs, member and guest checkout, brief modal, retries, 409/429/401, 2x DPR screenshots)', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let page: Page | null = null
  let origin = ''
  let upstreamOrigin = ''
  let workspace = ''

  type DepositBehavior =
    | 'ok'
    | 'fail_500_once_then_ok'
    | 'fail_500_once_strict_replay'
    | 'conflict_409_disabled'
    | 'conflict_409_card_expired_once_then_ok'
    | 'conflict_409_payment_conflict_once_then_ok'
    | 'unexpected_200_once_then_201'
    | 'rate_limit_429'
    | 'rate_limit_429_1s_once_then_ok'
    | 'unauthorized_401'
    | 'slow_then_ok'

  let depositBehavior: DepositBehavior = 'ok'
  let failed500Once = false
  let consumedOnceError = false
  let savedKeyBriefs = new Map<string, string>()
  let depositRequests: Array<{
    idempotencyHeader: string | null
    body: Record<string, unknown>
    auth: string | null
  }> = []
  let intentRequests: Array<{
    token: string
    body: Record<string, unknown>
  }> = []
  let lastDepositEmail: string | null = null
  let lastDepositWasGuest = false
  let authSessionValid = true
  let unifiedDeposit = false
  const previewAuth: Array<string | undefined> = []
  let releaseSlowDeposit: (() => void) | null = null

  const CATALOG_FIXTURES = [
    {
      id: 'prod_297_eligible',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'bespoke-diamond-lion-medallion',
      title: 'Bespoke Diamond Lion Medallion',
      subtitle: 'Custom 3D CAD Sculpt · Hand-Set VVS Moissanite & Solid Gold',
      thumbnail: 'https://img.365d4u.com/item297-lion-1.png',
      hover_image: 'https://img.365d4u.com/item297-lion-2.png',
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_ELIGIBLE,
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 14,
      favorites_count: 87,
      category_handles: ['high-custom', 'pendant'],
      created_at: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'prod_297_disabled',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'private-atelier-crest-pendant',
      title: 'Private Atelier Crest Pendant',
      subtitle: 'Concierge-Only High Custom Commission',
      thumbnail: 'https://img.365d4u.com/item297-crest.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_DISABLED,
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 6,
      favorites_count: 19,
      category_handles: ['high-custom', 'pendant'],
      created_at: '2026-12-14T00:00:00.000Z',
    },
    {
      id: 'prod_297_no_deposit',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'one-of-one-crown-chain',
      title: 'One-of-One Crown Chain',
      subtitle: 'Bespoke Quote Only · No Preset Deposit',
      thumbnail: 'https://img.365d4u.com/item297-crown.png',
      hover_image: null,
      video_url: null,
      video_width: null,
      video_height: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      custom_pricing: PRICING_NO_DEPOSIT,
      in_stock: false,
      sale: null,
      rating_avg: 5,
      review_count: 3,
      favorites_count: 11,
      category_handles: ['high-custom', 'chain'],
      created_at: '2026-12-13T00:00:00.000Z',
    },
  ]

  function buildDetailResponse(handle: string) {
    const card = CATALOG_FIXTURES.find((c) => c.handle === handle)
    if (!card) return null
    return {
      region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
      product: {
        ...card,
        description:
          '<p>Individually sculpted in 3D CAD and hand-set by master jewelers in 14K/18K solid gold or 925 sterling silver with D-color VVS stones.</p>',
        specifications:
          '<p>Available in 10K, 14K, 18K Solid Gold and 925 Sterling Silver. Includes 1.5-year free craftsmanship warranty and insured worldwide shipping.</p>',
        media: [
          { type: 'image', url: card.thumbnail },
          ...(card.hover_image ? [{ type: 'image', url: card.hover_image }] : []),
        ],
        options: [],
        categories: [
          { id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' },
          { id: 'pcat_pendant', handle: 'pendant', name: 'Pendant' },
        ],
        tags: [{ id: 'tag_bs', value: 'best-seller' }],
        variants: [],
      },
    }
  }

  async function readJsonBody(req: import('node:http').IncomingMessage) {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }

  before(async () => {
    const nextPort = await allocateFreePort()
    const expectedOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Accept, x-publishable-api-key'
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }

      if (url.pathname === '/store/payments/capabilities' && unifiedDeposit) {
        res.end(JSON.stringify({ version: 1, card: true }))
        return
      }
      if (url.pathname === '/store/payments/resolve' && unifiedDeposit) {
        previewAuth.push(req.headers.authorization)
        const body = await readJsonBody(req)
        assert.equal((body.target as {kind: string}).kind, 'self_serve_deposit')
        res.end(JSON.stringify({
          version: 1, target_type: 'payment_card', display_ref: 'bespoke-diamond-lion-medallion',
          target_revision: 'a'.repeat(64), amount_cents: 10000, currency_code: 'usd', channels: ['paypal'], current: null,
          card: {
            unissued: true, card_no: '', status: 'open', effective_status: 'open', expires_at: null,
            currency_code: 'usd', total_amount_cents: 10000, suggested_total_cents: 10000,
            ocean_over_limit: false, ocean_exempt: false, ocean_sandbox: false,
            items: [{
              custom_order_id: 'pending', custom_order_no: '', item_kind: 'new_draft_deposit',
              target_type: 'custom_draft', label: 'Bespoke Diamond Lion Medallion', amount_cents: 10000,
              suggested_amount_cents: 10000, allow_amount_edit: false, allow_customer_deselect: false,
            }],
          },
        }))
        return
      }
      if (url.pathname === '/store/payment-policy' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            methods: [
              { id: 'pp_paypal_paypal', enabled: true },
              { id: 'pp_oceanpayment_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-applepay_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-klarna_oceanpayment', enabled: true },
              { id: 'pp_oceanpayment-afterpay_oceanpayment', enabled: true },
            ],
            ocean: { enabled: true, threshold: 1000, currency: 'usd' },
            ocean_sandbox: true,
            applepay_enabled: true,
            applepay_hosted: false,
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

      if (url.pathname === '/store/catalog/products') {
        res.end(
          JSON.stringify({
            products: CATALOG_FIXTURES,
            count: CATALOG_FIXTURES.length,
            limit: 24,
            offset: 0,
          })
        )
        return
      }

      if (url.pathname.startsWith('/store/catalog/products/')) {
        const handle = decodeURIComponent(
          url.pathname.slice('/store/catalog/products/'.length)
        )
        const payload = buildDetailResponse(handle)
        if (!payload) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not found' }))
          return
        }
        res.end(JSON.stringify(payload))
        return
      }

      if (url.pathname === '/store/account/profile') {
        const auth = req.headers.authorization
        if (!authSessionValid || auth !== 'Bearer at_item297_valid') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(
          JSON.stringify({
            id: 'cus_297',
            email: 'collector@365d4u.test',
            first_name: 'Alex',
            last_name: 'Collector',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
            custom_orders_summary: {
              active_count: 0,
              pending_review_count: 0,
              unpaid_balances_by_currency: [],
            },
          })
        )
        return
      }

      if (url.pathname === '/store/account/auth/email-lookup' && req.method === 'POST') {
        res.end(
          JSON.stringify({
            exists: true,
            has_password: true,
            providers: [],
          })
        )
        return
      }

      if (url.pathname === '/store/account/auth/password/login' && req.method === 'POST') {
        authSessionValid = true
        res.end(
          JSON.stringify({
            access_token: 'at_item297_valid',
            refresh_token: 'rt_item297_valid',
            expires_in: 900,
            refresh_expires_at: '2027-01-20T00:00:00.000Z',
            customer: {
              id: 'cus_297',
              email: 'collector@365d4u.test',
              first_name: 'Alex',
              last_name: 'Collector',
              phone: null,
              has_password: true,
              linked_providers: [],
              active_session_count: 1,
              custom_orders_summary: {
                active_count: 0,
                pending_review_count: 0,
                unpaid_balances_by_currency: [],
              },
            },
          })
        )
        return
      }

      if (url.pathname === '/store/account/auth/refresh' && req.method === 'POST') {
        res.statusCode = 401
        res.end(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Session revoked' }))
        return
      }

      if (['/store/custom-orders/self-serve-deposit', '/store/guest-deposits'].includes(url.pathname) && req.method === 'POST') {
        const body = await readJsonBody(req)
        const idempotencyHeader =
          typeof req.headers['idempotency-key'] === 'string'
            ? req.headers['idempotency-key']
            : null
        const auth = req.headers.authorization ?? null
        depositRequests.push({ idempotencyHeader, body, auth })

        if (url.pathname === '/store/guest-deposits') {
          assert.match(String(req.headers['x-d4u-deposit-session']), /^[\w-]{43}$/)
          assert.equal(auth, null)
        } else if (depositBehavior === 'unauthorized_401' || auth !== 'Bearer at_item297_valid') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Sign-in required' }))
          return
        }

        if (depositBehavior === 'conflict_409_disabled') {
          res.statusCode = 409
          res.end(
            JSON.stringify({
              code: 'SELF_SERVE_DEPOSIT_DISABLED',
              message: 'Self-serve deposits are disabled',
            })
          )
          return
        }

        if (depositBehavior === 'conflict_409_card_expired_once_then_ok' && !consumedOnceError) {
          consumedOnceError = true
          res.statusCode = 409
          res.end(
            JSON.stringify({
              code: 'CARD_EXPIRED',
              message: 'Deposit card has expired',
            })
          )
          return
        }

        if (depositBehavior === 'conflict_409_payment_conflict_once_then_ok' && !consumedOnceError) {
          consumedOnceError = true
          res.statusCode = 409
          res.end(
            JSON.stringify({
              code: 'PAYMENT_CONFLICT',
              message: 'Existing checkout attempt conflicts',
            })
          )
          return
        }

        if (depositBehavior === 'unexpected_200_once_then_201' && !consumedOnceError) {
          consumedOnceError = true
          res.statusCode = 200
          res.end(
            JSON.stringify({
              draft_id: 'co_draft_200',
              card_id: 'cc_ss_200',
              card_token: VALID_CARD_TOKEN,
              pay_path: `/pay/${VALID_CARD_TOKEN}`,
              product_id: String(body.product_id ?? 'prod_297_eligible'),
              product_title: 'Bespoke Diamond Lion Medallion',
              deposit_cents: 10000,
              estimated_total_cents: 95000,
              currency_code: 'usd',
              expires_at: '2026-12-21T10:00:00.000Z',
              reused: false,
            })
          )
          return
        }

        if (depositBehavior === 'rate_limit_429') {
          res.statusCode = 429
          res.setHeader('Retry-After', '12')
          res.end(
            JSON.stringify({
              code: 'RATE_LIMITED',
              message: 'Too many requests',
              retry_after_seconds: 12,
            })
          )
          return
        }

        if (depositBehavior === 'rate_limit_429_1s_once_then_ok' && !consumedOnceError) {
          consumedOnceError = true
          res.statusCode = 429
          res.setHeader('Retry-After', '1')
          res.end(
            JSON.stringify({
              code: 'RATE_LIMITED',
              message: 'Too many requests',
              retry_after_seconds: 1,
            })
          )
          return
        }

        if (depositBehavior === 'fail_500_once_strict_replay') {
          const briefFingerprint = JSON.stringify({
            metal_preference: body.metal_preference ?? '',
            size_note: body.size_note ?? '',
            preferred_contact: body.preferred_contact ?? '',
            notes: body.notes ?? '',
          })
          const key = idempotencyHeader ?? String(body.idempotency_key ?? '')
          const existingFingerprint = savedKeyBriefs.get(key)
          if (existingFingerprint !== undefined && existingFingerprint !== briefFingerprint) {
            res.statusCode = 409
            res.end(
              JSON.stringify({
                code: 'PAYMENT_CONFLICT',
                message: 'Idempotency key already used with different brief',
              })
            )
            return
          }
          if (!failed500Once) {
            failed500Once = true
            savedKeyBriefs.set(key, briefFingerprint)
            res.statusCode = 500
            res.end(
              JSON.stringify({
                code: 'CUSTOMIZATION_UNAVAILABLE',
                message: 'Temporary error after saving attempt',
              })
            )
            return
          }
          savedKeyBriefs.set(key, briefFingerprint)
        }

        if (depositBehavior === 'fail_500_once_then_ok' && !failed500Once) {
          failed500Once = true
          res.statusCode = 500
          res.end(
            JSON.stringify({
              code: 'CUSTOMIZATION_UNAVAILABLE',
              message: 'Temporary error',
            })
          )
          return
        }

        if (depositBehavior === 'slow_then_ok') {
          await new Promise<void>((resolve) => {
            releaseSlowDeposit = resolve
          })
        }

        lastDepositWasGuest = url.pathname === '/store/guest-deposits'
        lastDepositEmail = lastDepositWasGuest
          ? String(body.email ?? 'guest@example.test').trim().toLowerCase()
          : 'collector@365d4u.test'

        res.statusCode = 201
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.end(
          JSON.stringify({
            draft_id: 'co_draft_297_live',
            draft_number: 'D4U-2026-297',
            card_id: 'cc_ss_297_live',
            card_token: VALID_CARD_TOKEN,
            card_no: 'PC-2026-297',
            pay_path: `/pay/${VALID_CARD_TOKEN}`,
            product_id: String(body.product_id ?? 'prod_297_eligible'),
            product_title: 'Bespoke Diamond Lion Medallion',
            deposit_cents: 10000,
            estimated_total_cents: 95000,
            currency_code: 'usd',
            expires_at: '2026-12-21T10:00:00.000Z',
            reused: depositRequests.length > 1,
          })
        )
        return
      }

      if (url.pathname === `/store/payment-cards/${VALID_CARD_TOKEN}` && req.method === 'GET') {
        assert.equal(req.headers.authorization, undefined, 'Card GET must stay token-authenticated only')
        assert.equal(req.headers.cookie, undefined, 'Card GET must never receive customer cookies')
        const rawEmail = lastDepositEmail || 'collector@365d4u.test'
        const at = rawEmail.lastIndexOf('@')
        const maskedEmail = at > 0 ? `${rawEmail[0]}***${rawEmail.slice(at)}` : 'c***@365d4u.test'
        res.end(
          JSON.stringify({
            id: 'cc_ss_297_live',
            card_no: 'PC-2026-297',
            status: 'open',
            effective_status: 'open',
            masked_customer_email: maskedEmail,
            requires_matching_email: lastDepositWasGuest,
            currency_code: 'usd',
            total_amount_cents: 10000,
            suggested_total_cents: 10000,
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            ocean_over_limit: false,
            ocean_exempt: false,
            receipt: null,
            payment_policy: {
              methods: {
                paypal_ppcp: { enabled: true },
                ocean_card: { enabled: true },
                ocean_applepay: { enabled: true },
                klarna: { enabled: true },
                afterpay: { enabled: true },
              },
              ocean_embedded: {
                enabled: true,
                applepay_enabled: true,
                sandbox: true,
              },
              applepay_hosted: false,
              ocean_sandbox: true,
              ocean: { enabled: true, threshold: 1000, currency: 'usd' },
              installment_currencies: ['USD'],
              installment_countries: ['US'],
            },
            items: [
              {
                item_type: 'custom_order',
                target_type: 'custom_draft',
                custom_order_id: 'co_draft_297_live',
                custom_order_no: 'D4U-2026-297',
                item_kind: 'new_draft_deposit',
                label: 'Bespoke Diamond Lion Medallion',
                amount_cents: 10000,
                suggested_amount_cents: 10000,
                allow_customer_deselect: false,
              },
            ],
          })
        )
        return
      }

      if (url.pathname === `/store/payment-cards/${VALID_CARD_TOKEN}/payment-intents` && req.method === 'POST') {
        assert.equal(req.headers.authorization, undefined, 'Card intent POST must stay token-authenticated only')
        assert.equal(req.headers.cookie, undefined, 'Card intent POST must never receive customer cookies')
        const body = await readJsonBody(req)
        intentRequests.push({ token: VALID_CARD_TOKEN, body })
        res.statusCode = 201
        res.end(
          JSON.stringify({
            id: 'pi_297_live_1',
            intent_no: 'd4u_ci_297_1',
            return_ref: 'rt_item297live0000000000000000000000000001',
            status: 'pending_gateway',
            payment_provider: body.payment_provider ?? 'paypal_ppcp',
            amount_cents: 10000,
            currency_code: 'usd',
            session: {
              kind: 'paypal_redirect',
              approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=item297live',
            },
          })
        )
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'reviews' || action === 'product_reviews') {
          res.end(JSON.stringify({ total: 0, current_page: 1, max_pages: 1, reviews: [] }))
          return
        }
        res.end(JSON.stringify({}))
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'mock_evt', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item297',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item297',
      STOREFRONT_COOKIE_SECRET: 'item297_test_secret_at_least_32_characters_long',
      APP_ORIGIN: expectedOrigin,
      NEXT_PUBLIC_SITE_URL: expectedOrigin,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM297_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item297-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(
        path.resolve(WEB_ROOT, '../../packages'),
        path.join(workspace, 'packages'),
        'dir'
      )
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const server = spawn(
      process.execPath,
      [cli, 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      { cwd, env }
    )
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 25000)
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

    browser = await chromium.launch()
  })

  after(async () => {
    await page?.close().catch(() => {})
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

  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const consoleMessages: string[] = []

  async function openPage(
    viewport: { width: number; height: number } = { width: 1440, height: 900 },
    deviceScaleFactor = 2
  ) {
    await page?.close().catch(() => {})
    page = await browser!.newPage({
      baseURL: origin,
      viewport,
      deviceScaleFactor,
    })
    page.setDefaultTimeout(12000)
    page.on('console', (msg) => {
      consoleMessages.push(msg.text())
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
    })
    await page.route('**/*', (route) => {
      const reqUrl = route.request().url()
      if (reqUrl.startsWith('https://img.365d4u.com/') || reqUrl.startsWith('https://img.3654u.top/')) {
        const body = reqUrl.includes('-2') ? MOCK_JEWELRY_SVG_2 : MOCK_JEWELRY_SVG
        return route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body,
        })
      }
      if (reqUrl.startsWith('https://www.sandbox.paypal.com/')) {
        return route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><html><body><h1>PayPal Sandbox Mock</h1></body></html>',
        })
      }
      if (reqUrl.startsWith(origin) || reqUrl.startsWith(upstreamOrigin)) {
        return route.continue()
      }
      return route.abort()
    })
    return page
  }

  async function setLoggedInCookies(p: Page) {
    const host = new URL(origin).hostname
    await p.context().addCookies([
      {
        name: ACCESS_COOKIE_NAME,
        value: 'at_item297_valid',
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: REFRESH_COOKIE_NAME,
        value: 'rt_item297_valid',
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: DEVICE_ID_COOKIE_NAME,
        value: VALID_DEVICE_ID,
        domain: host,
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
  }

  async function assertLayoutHygiene(p: Page, label: string) {
    const metrics = await p.evaluate(() => {
      const overflowX =
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      const nodes = Array.from(document.querySelectorAll('main *, [role="dialog"], [role="dialog"] *, [data-testid="self-serve-deposit-overlay"]'))
      const blurredNodes: string[] = []
      for (const node of nodes) {
        const style = window.getComputedStyle(node)
        const bf = style.backdropFilter || (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none'
        if (bf && bf !== 'none') {
          blurredNodes.push(`${node.tagName}:${bf}`)
        }
      }
      return { overflowX, blurredNodes }
    })
    assert.ok(
      metrics.overflowX <= 1,
      `${label}: horizontal overflow detected (${metrics.overflowX}px)`
    )
    assert.deepEqual(
      metrics.blurredNodes,
      [],
      `${label}: expected zero elements with backdrop effects`
    )
    assert.deepEqual(pageErrors, [], `${label}: uncaught page errors`)
    assert.equal(
      consoleMessages.some((m) => m.includes(VALID_CARD_TOKEN)),
      false,
      `${label}: card_token must NEVER be logged to console`
    )
  }

  beforeEach(async () => {
    depositBehavior = 'ok'
    failed500Once = false
    consumedOnceError = false
    savedKeyBriefs = new Map()
    depositRequests = []
    intentRequests = []
    lastDepositEmail = null
    lastDepositWasGuest = false
    authSessionValid = true
    unifiedDeposit = false
    previewAuth.length = 0
    releaseSlowDeposit = null
    consoleErrors.length = 0
    pageErrors.length = 0
    consoleMessages.length = 0
    await openPage({ width: 1440, height: 900 }, 2)
  })

  it('renders eligible custom PDP with Pay Deposit primary CTA, preserved in-place Request a Custom Quote menu, and How to Start deposit action; hides on disabled/no-deposit PDPs', async () => {
    const p = page!

    // 1. Eligible Custom PDP (Desktop 1440x900 @ 2x DPR)
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    const depositCta = p.getByTestId('pdp-self-serve-deposit-cta')
    const quoteCta = p.getByTestId('pdp-custom-quote-cta')
    await depositCta.waitFor({ state: 'visible' })
    await quoteCta.waitFor({ state: 'visible' })

    assert.equal((await depositCta.textContent())?.trim(), 'Pay $100 Deposit to Start')
    assert.equal((await quoteCta.textContent())?.trim(), 'Request a Custom Quote')

    // Optional desktop screenshot capture (when env path provided)
    if (process.env.ITEM297_DESKTOP_SHOT) {
      await p.screenshot({ path: process.env.ITEM297_DESKTOP_SHOT, fullPage: false })
    }

    // Preserved in-place anchored quote contact menu (aligned flush left with quoteCta, FloatingContactWidget stays closed)
    await quoteCta.click()
    const quotePanel = p.getByTestId('pdp-custom-quote-panel')
    await quotePanel.waitFor({ state: 'visible' })
    assert.equal(
      await p.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    const btnBox = await quoteCta.boundingBox()
    const panelBox = await quotePanel.boundingBox()
    assert.ok(btnBox && panelBox)
    assert.ok(
      Math.abs(panelBox.x - btnBox.x) <= 2,
      `Anchored quote panel must remain left-aligned with Request a Custom Quote button`
    )
    await p.keyboard.press('Escape')
    await p.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )

    // "How to Start" tab (Item 338 Plan A): 4-step process first + compact single-row action bar + warranty/shipping strip
    await p.locator('[data-custom-pdp-pill="how-to-start"]').click()
    const howToStartPanel = p.locator('[data-custom-pdp-panel="how-to-start"]')
    await howToStartPanel.waitFor({ state: 'visible' })
    const howToStartPanelText = (await howToStartPanel.textContent()) ?? ''
    assert.equal(howToStartPanelText.includes('CHOOSE HOW TO BEGIN'), false)
    assert.equal(howToStartPanelText.includes('FASTEST START'), false)
    assert.equal(howToStartPanelText.includes('HAVE QUESTIONS FIRST?'), false)
    assert.equal(howToStartPanelText.includes('HOW CUSTOM ORDERS WORK'), false)
    assert.match(howToStartPanelText, /4 Simple Steps to Your Custom Piece/)

    const howToStartBar = p.getByTestId('how-to-start-action-bar')
    await howToStartBar.waitFor({ state: 'visible' })
    assert.match(
      (await howToStartBar.textContent()) ?? '',
      /\$100 deposit · 100% credited toward your piece\./
    )
    assert.equal(
      (await p.getByTestId('how-to-start-deposit-cta').textContent())?.trim(),
      'Pay $100 Deposit'
    )
    assert.equal(
      (await p.getByTestId('how-to-start-quote-cta').textContent())?.trim(),
      'Ask a Concierge'
    )
    await p.getByTestId('how-to-start-quote-cta').click()
    await p.getByTestId('how-to-start-quote-panel').waitFor({ state: 'visible' })
    await p.keyboard.press('Escape')

    const guaranteesStrip = p.getByTestId('how-to-start-guarantees-strip')
    await guaranteesStrip.waitFor({ state: 'visible' })
    const guaranteesText = (await guaranteesStrip.textContent()) ?? ''
    assert.match(guaranteesText, /1\.5-Year Free Warranty/)
    assert.match(guaranteesText, /18-month craftsmanship & stone coverage/)
    assert.match(guaranteesText, /Insured Global Shipping/)
    assert.match(guaranteesText, /Free insured US & \$300\+ express/)

    await assertLayoutHygiene(p, 'Eligible custom PDP desktop')

    // Mobile 390x844 @ 2x DPR check + optional mobile screenshot
    await openPage({ width: 390, height: 844 }, 2)
    await page!.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await page!.getByTestId('pdp-self-serve-deposit-cta').waitFor({ state: 'visible' })
    await page!.getByTestId('pdp-custom-quote-cta').waitFor({ state: 'visible' })
    if (process.env.ITEM297_MOBILE_SHOT) {
      await page!.screenshot({ path: process.env.ITEM297_MOBILE_SHOT, fullPage: false })
    }
    await assertLayoutHygiene(page!, 'Eligible custom PDP mobile 390x844')

    // 2. Disabled custom PDP (`self_serve_deposit_enabled: false`) hides deposit CTA & preserves Stage 1
    await page!.setViewportSize({ width: 1440, height: 900 })
    await page!.goto('/product/private-atelier-crest-pendant', { waitUntil: 'networkidle' })
    assert.equal(await page!.getByTestId('pdp-self-serve-deposit-cta').count(), 0)
    assert.equal(
      (await page!.getByTestId('pdp-custom-quote-cta').textContent())?.trim(),
      'Get Price'
    )
    await page!.locator('[data-custom-pdp-pill="how-to-start"]').click()
    assert.equal(await page!.getByTestId('how-to-start-deposit-cta').count(), 0)
    assert.match(
      (await page!.getByTestId('how-to-start-action-bar').textContent()) ?? '',
      /Ready to begin\? Share your idea with a concierge\./
    )
    assert.equal(
      (await page!.getByTestId('how-to-start-quote-cta').textContent())?.trim(),
      'Ask a Concierge'
    )

    // 3. No-deposit custom PDP (`deposit_cents: null`) hides deposit CTA & preserves Stage 1
    await page!.goto('/product/one-of-one-crown-chain', { waitUntil: 'networkidle' })
    assert.equal(await page!.getByTestId('pdp-self-serve-deposit-cta').count(), 0)
    assert.equal(
      (await page!.getByTestId('pdp-custom-quote-cta').textContent())?.trim(),
      'Get Price'
    )
    await page!.locator('[data-custom-pdp-pill="how-to-start"]').click()
    assert.equal(await page!.getByTestId('how-to-start-deposit-cta').count(), 0)
    assert.match(
      (await page!.getByTestId('how-to-start-action-bar').textContent()) ?? '',
      /Ready to begin\? Share your idea with a concierge\./
    )
    await page!.getByTestId('how-to-start-quote-cta').click()
    await page!.getByTestId('how-to-start-quote-panel').waitFor({ state: 'visible' })
    await page!.keyboard.press('Escape')
  })

  async function fillDirectDepositCheckoutForm(
    p: Page,
    overrides: Partial<{ email: string; firstName: string; lastName: string; address1: string; city: string; province: string; postalCode: string; phone: string }> = {}
  ) {
    await p.locator('#card-email').fill(overrides.email ?? 'Guest@Example.Test')
    await p.locator('#card-shipping-first-name').fill(overrides.firstName ?? 'Maya')
    await p.locator('#card-shipping-last-name').fill(overrides.lastName ?? 'Lin')
    await p.locator('#card-shipping-address-1').fill(overrides.address1 ?? '725 Fifth Avenue')
    await p.locator('#card-shipping-city').fill(overrides.city ?? 'New York')
    await p.locator('#card-shipping-province').selectOption(overrides.province ?? 'NY')
    await p.locator('#card-shipping-postal-code').fill(overrides.postalCode ?? '10022')
    await p.locator('#card-shipping-phone').fill(overrides.phone ?? '+12125550194')
  }

  it('lets guests go straight from custom PDP to /pay/deposit/[handle] with zero PDP email modal and pay after entering email once', async () => {
    const p = page!
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()

    // Zero email modal or popup on PDP — guest lands directly on the deposit payment page
    assert.equal(await p.getByTestId('self-serve-deposit-modal').count(), 0)
    await p.waitForURL((u) => u.pathname === '/pay/deposit/bespoke-diamond-lion-medallion')
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(depositRequests.length, 0, 'Landing on /pay/deposit/[handle] must NOT create a junk draft card')
    assert.equal(await p.locator('#card-email').inputValue(), '')

    // Invalid email blocks submit with 0 API calls
    await fillDirectDepositCheckoutForm(p, { email: 'invalid' })
    await p.getByTestId('card-pay-button').click()
    await p.locator('#card-email-error').waitFor({ state: 'visible' })
    assert.equal(depositRequests.length, 0)
    assert.equal(intentRequests.length, 0)

    // Enter valid email ONCE + optional design notes -> single click issues card + initiates payment
    await p.locator('#card-email').fill('Guest@Example.Test')
    await p.getByTestId('deposit-optional-brief').locator('summary').click()
    await p.locator('#deposit-brief-notes').fill('Custom iced lion bail')
    await p.getByTestId('card-pay-button').click()

    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    assert.equal(depositRequests.length, 1)
    assert.equal(depositRequests[0].auth, null)
    assert.equal(depositRequests[0].body.email, 'guest@example.test')
    assert.equal(depositRequests[0].body.notes, 'Custom iced lion bail')
    assert.equal(intentRequests.length, 1)
    assert.equal(intentRequests[0].body.email, 'guest@example.test')
    const cookie = (await p.context().cookies(`${origin}/pay/api/self-serve-deposit`)).find((c) => c.name === 'd4u_guest_deposit')
    assert.equal(cookie?.path, '/pay/api/self-serve-deposit')
    assert.equal(cookie?.httpOnly, true)
    assert.equal(cookie?.sameSite, 'Lax')
  })

  it('seamlessly sends an expired member directly to /pay/deposit/[handle] after a 401 without a PDP modal', async () => {
    const p = page!
    await setLoggedInCookies(p)
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    depositBehavior = 'unauthorized_401'
    await p.getByTestId('pdp-self-serve-deposit-cta').click()

    assert.equal(await p.getByTestId('self-serve-deposit-modal').count(), 0)
    await p.waitForURL((u) => u.pathname === '/pay/deposit/bespoke-diamond-lion-medallion')
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })

    // Member attempt hit 401; guest checkout completes cleanly with a fresh guest key
    assert.equal(depositRequests.length, 1)
    await fillDirectDepositCheckoutForm(p, { email: 'guest@example.test' })
    await p.getByTestId('deposit-optional-brief').locator('summary').click()
    await p.locator('#deposit-brief-notes').fill('A brushed finish')
    await p.getByTestId('card-pay-button').click()

    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    assert.equal(depositRequests.at(-1)?.auth, null)
    assert.equal(depositRequests.at(-1)?.body.notes, 'A brushed finish')
    assert.notEqual(depositRequests.at(-1)?.idempotencyHeader, depositRequests[0].idempotencyHeader)
  })

  it('Item 709 opens a read-only member deposit preview from the PDP before issuing any card', async () => {
    unifiedDeposit = true
    const p = page!
    await setLoggedInCookies(p)
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.waitForURL('**/pay/deposit/bespoke-diamond-lion-medallion')
    await p.getByTestId('card-pay-button').waitFor()
    assert.ok(previewAuth.includes('Bearer at_item297_valid'))
    assert.equal(depositRequests.length, 0)
    assert.equal(intentRequests.length, 0)
  })

  it('sends signed-in buyer directly from PDP to /pay/<token> with zero modal, preserves Idempotency-Key across 500 retry, prevents double-click duplicates, and auto-prefills billing email', async () => {
    const p = page!
    await setLoggedInCookies(p)
    depositBehavior = 'fail_500_once_then_ok'

    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()

    // Zero PDP modal — first submit hits 500 -> shows inline retryable error and retains Idempotency-Key
    assert.equal(await p.getByTestId('self-serve-deposit-modal').count(), 0)
    const errorBanner = p.getByTestId('self-serve-deposit-error')
    await errorBanner.waitFor({ state: 'visible' })
    assert.equal(await errorBanner.getAttribute('data-error-kind'), 'retryable')
    assert.match((await errorBanner.textContent()) ?? '', /No payment was charged/i)
    assert.equal(depositRequests.length, 1)
    const firstKey = depositRequests[0].idempotencyHeader
    assert.ok(firstKey && /^[A-Za-z0-9_.:-]{1,128}$/.test(firstKey))
    assert.equal(depositRequests[0].body.idempotency_key, firstKey)

    // Retry while simulating slow response + rapid double click -> sends ONLY ONE retry with IDENTICAL Idempotency-Key
    depositBehavior = 'slow_then_ok'
    const depositBtn = p.getByTestId('pdp-self-serve-deposit-cta')
    await depositBtn.click()
    await depositBtn.click({ force: true })
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-self-serve-deposit-cta"]') as HTMLButtonElement | null
      return Boolean(btn?.disabled)
    })
    assert.equal(depositRequests.length, 2)
    assert.equal(
      depositRequests[1].idempotencyHeader,
      firstKey,
      'Retry MUST reuse the exact same Idempotency-Key'
    )
    assert.equal(depositRequests[1].body.idempotency_key, firstKey)
    assert.deepEqual(depositRequests[1].body, {
      product_id: 'prod_297_eligible',
      idempotency_key: firstKey,
    })

    // Release slow 201 response -> navigates to verified /pay/<card_token> and auto-prefills signed-in email
    releaseSlowDeposit?.()
    await p.waitForURL((u) => u.pathname === `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(new URL(p.url()).pathname, `/pay/${VALID_CARD_TOKEN}`)
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.querySelector('#card-email') as HTMLInputElement | null)?.value === 'collector@365d4u.test'
    )
    assert.equal(await p.locator('#card-email').inputValue(), 'collector@365d4u.test')
    assert.equal(
      consoleMessages.some((m) => m.includes(VALID_CARD_TOKEN)),
      false,
      'card_token must NEVER appear in browser console logs'
    )
  })

  it('handles 409 disabled fallback quote (from How to Start tab too), 429 rate-limit Retry-After countdown, 409 CARD_EXPIRED / PAYMENT_CONFLICT key rotation, and strict HTTP 201 on PDP', async () => {
    const p = page!
    await setLoggedInCookies(p)

    // 1. 409 SELF_SERVE_DEPOSIT_DISABLED from "How to Start" trigger -> reveals fallback quote CTA & opens quote menu
    depositBehavior = 'conflict_409_disabled'
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.locator('[data-custom-pdp-pill="how-to-start"]').click()
    await p.getByTestId('how-to-start-deposit-cta').click()

    const err409 = p.getByTestId('self-serve-deposit-error')
    await err409.waitFor({ state: 'visible' })
    assert.equal(await err409.getAttribute('data-error-kind'), 'unavailable_quote_fallback')
    assert.match((await err409.textContent()) ?? '', /Online deposit checkout is currently unavailable/i)
    const fallbackBtn = p.getByTestId('self-serve-deposit-fallback-quote')
    await fallbackBtn.waitFor({ state: 'visible' })
    await fallbackBtn.click()
    await p.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    await p.keyboard.press('Escape')

    // 2. 409 CARD_EXPIRED -> no auto-resend, manual retry rotates key -> 201 -> /pay/<token>
    depositBehavior = 'conflict_409_card_expired_once_then_ok'
    consumedOnceError = false
    const beforeExpired = depositRequests.length
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    const errExpired = p.getByTestId('self-serve-deposit-error')
    await errExpired.waitFor({ state: 'visible' })
    assert.equal(await errExpired.getAttribute('data-error-kind'), 'recoverable_conflict')
    assert.equal(await p.getByTestId('self-serve-deposit-fallback-quote').count(), 0)
    await p.waitForTimeout(350)
    assert.equal(depositRequests.length, beforeExpired + 1)
    const expiredKey1 = depositRequests[beforeExpired].idempotencyHeader
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.waitForURL((u) => u.pathname === `/pay/${VALID_CARD_TOKEN}`)
    assert.notEqual(depositRequests[beforeExpired + 1].idempotencyHeader, expiredKey1)

    // 3. 409 PAYMENT_CONFLICT -> manual retry rotates key -> 201 -> /pay/<token>
    depositBehavior = 'conflict_409_payment_conflict_once_then_ok'
    consumedOnceError = false
    const beforeConflict = depositRequests.length
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.getByTestId('self-serve-deposit-error').waitFor({ state: 'visible' })
    assert.equal(await p.getByTestId('self-serve-deposit-error').getAttribute('data-error-kind'), 'recoverable_conflict')
    const conflictKey1 = depositRequests[beforeConflict].idempotencyHeader
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.waitForURL((u) => u.pathname === `/pay/${VALID_CARD_TOKEN}`)
    assert.notEqual(depositRequests[beforeConflict + 1].idempotencyHeader, conflictKey1)

    // 4. Strict HTTP 201 check: HTTP 200 stays on PDP with retryable error, retry preserves same key -> 201
    depositBehavior = 'unexpected_200_once_then_201'
    consumedOnceError = false
    const before200 = depositRequests.length
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    const err200 = p.getByTestId('self-serve-deposit-error')
    await err200.waitFor({ state: 'visible' })
    assert.equal(await err200.getAttribute('data-error-kind'), 'retryable')
    assert.equal(new URL(p.url()).pathname, '/product/bespoke-diamond-lion-medallion')
    const key200 = depositRequests[before200].idempotencyHeader
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.waitForURL((u) => u.pathname === `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(depositRequests[before200 + 1].idempotencyHeader, key200)

    // 5. 429 countdown clears stale wait copy at 0 and manual retry reuses same key
    depositBehavior = 'rate_limit_429_1s_once_then_ok'
    consumedOnceError = false
    const beforeRl = depositRequests.length
    await p.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    const errRl = p.getByTestId('self-serve-deposit-error')
    await errRl.waitFor({ state: 'visible' })
    assert.equal(await errRl.getAttribute('data-error-kind'), 'rate_limited')
    assert.match((await errRl.textContent()) ?? '', /wait 1 second/i)
    assert.equal(await p.getByTestId('pdp-self-serve-deposit-cta').isDisabled(), true)
    await p.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="pdp-self-serve-deposit-cta"]') as HTMLButtonElement | null
      return Boolean(btn && !btn.disabled)
    })
    assert.doesNotMatch((await errRl.textContent()) ?? '', /wait 1 second/i)
    assert.match((await errRl.textContent()) ?? '', /try again now/i)
    const rlKey1 = depositRequests[beforeRl].idempotencyHeader
    await p.getByTestId('pdp-self-serve-deposit-cta').click()
    await p.waitForURL((u) => u.pathname === `/pay/${VALID_CARD_TOKEN}`)
    assert.equal(depositRequests[beforeRl + 1].idempotencyHeader, rlKey1)
    assert.deepEqual(pageErrors, [])
  })

  it('P1-1 & P2 on /pay/deposit/[handle]: validates brief & Unicode code-point emoji limits and rotates Idempotency-Key when brief or email changes after 500', async () => {
    const p = page!

    // 1. Whitespace-equivalent retry after 500 preserves exact Idempotency-Key
    depositBehavior = 'fail_500_once_strict_replay'
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillDirectDepositCheckoutForm(p, { email: 'guest@example.test' })
    await p.getByTestId('deposit-optional-brief').locator('summary').click()
    await p.locator('#deposit-brief-metal').fill('14K Gold')
    await p.getByTestId('card-pay-button').click()
    await p.locator('#card-error-message').waitFor({ state: 'visible' })
    assert.equal(depositRequests.length, 1)
    const wsKey1 = depositRequests[0].idempotencyHeader
    assert.ok(wsKey1)

    await p.locator('#deposit-brief-metal').fill('   14K Gold   ')
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    assert.equal(depositRequests.length, 2)
    assert.equal(depositRequests[1].idempotencyHeader, wsKey1)

    // 2. Mutating brief fields or email after 500 rotates Idempotency-Key cleanly (no 409 conflict)
    const fieldMutations: Array<{
      label: string
      selector: string
      initial: string
      mutated: string
    }> = [
      { label: 'notes edit', selector: '#deposit-brief-notes', initial: 'Design A', mutated: 'Design B' },
      { label: 'preferred_contact edit', selector: '#deposit-brief-contact', initial: 'Email', mutated: 'WhatsApp' },
      { label: 'metal_preference add', selector: '#deposit-brief-metal', initial: '', mutated: '18K White Gold' },
      { label: 'size_note clear', selector: '#deposit-brief-size', initial: 'Size 9', mutated: '' },
    ]
    for (const scenario of fieldMutations) {
      depositBehavior = 'fail_500_once_strict_replay'
      failed500Once = false
      savedKeyBriefs = new Map()
      const startLen: number = depositRequests.length

      await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
      await fillDirectDepositCheckoutForm(p, { email: 'guest@example.test' })
      await p.getByTestId('deposit-optional-brief').locator('summary').click()
      if (scenario.initial) {
        await p.locator(scenario.selector).fill(scenario.initial)
      }
      await p.getByTestId('card-pay-button').click()
      await p.locator('#card-error-message').waitFor({ state: 'visible' })
      assert.equal(depositRequests.length, startLen + 1, `${scenario.label}: expected 1st request`)
      const key1 = depositRequests[startLen].idempotencyHeader
      assert.ok(key1)

      await p.locator(scenario.selector).fill(scenario.mutated)
      await p.getByTestId('card-pay-button').click()
      await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
      assert.equal(depositRequests.length, startLen + 2, `${scenario.label}: expected 2nd request`)
      assert.notEqual(depositRequests[startLen + 1].idempotencyHeader, key1)
    }

    // 3. Angle bracket rejection & Unicode code-point emoji input (100 / 100 / 160 / 1000 💎) without UTF-16 truncation
    depositBehavior = 'ok'
    const beforeEmojiCount = depositRequests.length
    await p.goto('/pay/deposit/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })
    await fillDirectDepositCheckoutForm(p, { email: 'emoji@example.test' })
    await p.getByTestId('deposit-optional-brief').locator('summary').click()
    await p.locator('#deposit-brief-notes').fill('Bad <script> input')
    await p.getByTestId('card-pay-button').click()
    await p.getByTestId('self-serve-error-notes').waitFor({ state: 'visible' })
    assert.equal(depositRequests.length, beforeEmojiCount)

    await p.locator('#deposit-brief-metal').fill('💎'.repeat(101))
    await p.locator('#deposit-brief-notes').fill('Clean note')
    await p.getByTestId('card-pay-button').click()
    await p.getByTestId('self-serve-error-metal_preference').waitFor({ state: 'visible' })
    assert.equal(depositRequests.length, beforeEmojiCount)

    await p.locator('#deposit-brief-metal').fill('💎'.repeat(100))
    await p.locator('#deposit-brief-size').fill('💎'.repeat(100))
    await p.locator('#deposit-brief-contact').fill('💎'.repeat(160))
    await p.locator('#deposit-brief-notes').fill('💎'.repeat(1000))
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    const emojiReq = depositRequests[beforeEmojiCount]
    assert.equal(Array.from(String(emojiReq.body.metal_preference)).length, 100)
    assert.equal(Array.from(String(emojiReq.body.size_note)).length, 100)
    assert.equal(Array.from(String(emojiReq.body.preferred_contact)).length, 160)
    assert.equal(Array.from(String(emojiReq.body.notes)).length, 1000)
  })

  it('P3 compact mobile viewports (375x667 & 320x568): >= 44px CTA height, visible 500 & 409 error alerts, and unobstructed How to Start quote menu', async () => {
    for (const vp of [
      { width: 375, height: 667 },
      { width: 320, height: 568 },
    ]) {
      const mp = await openPage(vp, 2)
      await mp.emulateMedia({ reducedMotion:'reduce' })
      await setLoggedInCookies(mp)
      await mp.goto('/product/bespoke-diamond-lion-medallion', { waitUntil: 'networkidle' })

      const ctaBtn = mp.getByTestId('pdp-self-serve-deposit-cta')
      const ctaBox = await ctaBtn.boundingBox()
      assert.ok(ctaBox)
      assert.ok(
        ctaBox.height >= 44,
        `${vp.width}x${vp.height}: mobile Pay Deposit button must be >=44px tall, got ${ctaBox.height}`
      )

      depositBehavior = 'fail_500_once_then_ok'
      failed500Once = false
      await ctaBtn.click()
      const mErr = mp.getByTestId('self-serve-deposit-error')
      await mErr.waitFor({ state: 'visible' })
      const err500Box = await mErr.boundingBox()
      assert.ok(err500Box)
      assert.ok(
        err500Box.y >= 0 && err500Box.y + err500Box.height <= vp.height,
        `${vp.width}x${vp.height}: 500 error alert must be 100% inside viewport: ${JSON.stringify(err500Box)}`
      )

      depositBehavior = 'conflict_409_disabled'
      await ctaBtn.click()
      const mFallback = mp.getByTestId('self-serve-deposit-fallback-quote')
      await mFallback.waitFor({ state: 'visible' })
      const fbBox = await mFallback.boundingBox()
      assert.ok(fbBox)
      assert.ok(
        fbBox.y >= 0 && fbBox.y + fbBox.height <= vp.height,
        `${vp.width}x${vp.height}: 409 fallback quote button must be 100% inside viewport: ${JSON.stringify(fbBox)}`
      )

      // How to Start quote menu flips / sizes cleanly above mobile sticky bar so SMS/WhatsApp/Phone are all unobstructed
      await mp.evaluate(() => {
        const footer = document.querySelector('footer')
        if (footer) {
          const spacer = document.createElement('div')
          spacer.style.height = '1200px'
          footer.parentElement?.insertBefore(spacer, footer)
        }
      })
      // Center the tab away from the sticky header before switching panels.
      const howToStart = mp.locator('[data-custom-pdp-pill="how-to-start"]')
      await howToStart.evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }))
      await howToStart.click()
      const htsQuoteBtn = mp.getByTestId('how-to-start-quote-cta')
      await htsQuoteBtn.scrollIntoViewIfNeeded()
      await htsQuoteBtn.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const targetBottom = window.innerHeight - 110
        window.scrollBy({ top: rect.bottom - targetBottom, behavior: 'instant' })
        window.dispatchEvent(new Event('scroll'))
      })
      await mp.waitForTimeout(200)
      await htsQuoteBtn.click()
      const htsPanel = mp.getByTestId('how-to-start-quote-panel')
      await htsPanel.waitFor({ state: 'visible' })
      await mp.waitForTimeout(100)

      const stickyBar = mp.locator('[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]')
      const stickyVisible = (await stickyBar.count()) > 0
      const panelRect = await htsPanel.boundingBox()
      assert.ok(panelRect)
      if (stickyVisible) {
        const stickyRect = await stickyBar.boundingBox()
        assert.ok(stickyRect)
        assert.ok(
          panelRect.y + panelRect.height <= stickyRect.y + 1,
          `${vp.width}x${vp.height}: How to Start quote menu must stay clear above sticky bar: panel=${JSON.stringify(panelRect)}, sticky=${JSON.stringify(stickyRect)}`
        )
      }
      assert.ok(
        panelRect.x >= 0 && panelRect.x + panelRect.width <= vp.width + 1,
        `${vp.width}x${vp.height}: How to Start quote menu must stay within viewport width`
      )
      for (const ch of ['sms', 'whatsapp', 'phone'] as const) {
        const chLoc = mp.getByTestId(`how-to-start-quote-channel-${ch}`)
        // Scroll only the menu body. Scrolling the document can move its trigger
        // out of view and dismiss the menu before Playwright performs a hit test.
        const reachable = await chLoc.evaluate((link) => {
          const body = link.closest<HTMLElement>('[data-testid="how-to-start-quote-body"]')!
          body.scrollTop += link.getBoundingClientRect().top - body.getBoundingClientRect().top
          const rect = link.getBoundingClientRect()
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          return link.matches('a[href]') && link.contains(hit)
        })
        assert.ok(reachable, vp.width + 'px unobstructed ' + ch + ' menu link')
      }
      await assertLayoutHygiene(mp, `Compact mobile ${vp.width}x${vp.height} How to Start quote menu`)
      await mp.keyboard.press('Escape')
    }
  })
})
