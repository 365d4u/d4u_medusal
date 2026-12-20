import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import {
  SMS_CONSENT_CARRIER_DISCLOSURE,
  SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ERRORS,
  SMS_CONSENT_OPTIONAL_DISCLAIMER,
  SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_PHONE_REQUIRED_MESSAGE,
  SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  SMS_CONSENT_SUCCESS_WITH_SMS,
  SMS_CONSENT_TERMS_COPY,
  validateSmsConsentSubmission,
} from '../../../packages/contracts/src/sms-consent.ts'
import {
  handleSmsConsentSubmission,
  MAX_SMS_CONSENT_BODY_BYTES,
  SMS_CONSENT_UPSTREAM_PATH,
} from '../src/lib/sms-consent-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const MOCK_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

const PROD_ENV: Record<string, string | undefined> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://365d4u.com',
  NEXT_PUBLIC_SITE_URL: 'https://365d4u.com',
  MEDUSA_BACKEND_URL: 'https://api.365d4u.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_sms_consent_307',
}

function makeSmsConsentRequest(
  body: string | ReadableStream<Uint8Array>,
  options: {
    origin?: string | null
    referer?: string | null
    contentType?: string | null
    headers?: Record<string, string>
  } = {}
): Request {
  const headers = new Headers()
  if (options.origin !== null) {
    headers.set('origin', options.origin ?? 'https://365d4u.com')
  }
  if (options.referer) {
    headers.set('referer', options.referer)
  }
  if (options.contentType !== null) {
    headers.set('content-type', options.contentType ?? 'application/json')
  }
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      headers.set(k, v)
    }
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    headers,
    body,
  }
  if (typeof body !== 'string') {
    init.duplex = 'half'
  }
  return new Request('https://365d4u.com/shop/api/sms-consent', init)
}

function assertPrivacyHeaders(res: Response) {
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
}

async function allocateFreePort(host: string): Promise<number> {
  const srv = createNetServer()
  srv.listen(0, host)
  await once(srv, 'listening')
  const addr = srv.address()
  assert.ok(addr && typeof addr !== 'string')
  const port = addr.port
  srv.close()
  await once(srv, 'close')
  return port
}

describe('Item 307 Static Guards: compliance copy, solid surfaces, privacy & scope', () => {
  it('enforces zero backdrop-blur, zero marketing opt-in, zero client storage, and zero contradictory copy', () => {
    const pageSource = readFileSync(
      path.join(SRC_ROOT, 'app/sms-consent/page.tsx'),
      'utf8'
    )
    const formSource = readFileSync(
      path.join(SRC_ROOT, 'components/editorial/SmsConsentForm.tsx'),
      'utf8'
    )
    const bffSource = readFileSync(
      path.join(SRC_ROOT, 'lib/sms-consent-bff.ts'),
      'utf8'
    )
    const routeSource = readFileSync(
      path.join(SRC_ROOT, 'app/shop/api/sms-consent/route.ts'),
      'utf8'
    )
    const legalSource = readFileSync(
      path.join(SRC_ROOT, 'content/pages/legal.ts'),
      'utf8'
    )
    const termsPageSource = readFileSync(
      path.join(SRC_ROOT, 'app/terms-conditions/page.tsx'),
      'utf8'
    )

    for (const [name, src] of [
      ['sms-consent/page.tsx', pageSource],
      ['SmsConsentForm.tsx', formSource],
    ] as const) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${name} must not use backdrop-blur or backdrop-filter`
      )
      assert.equal(
        /marketing_sms_consent|sms-marketing-consent/i.test(src),
        false,
        `${name} must not add marketing SMS fields or routes`
      )
    }

    assert.equal(
      /localStorage|sessionStorage|document\.cookie|history\.(pushState|replaceState)|trackEvent|dispatchTracking/i.test(
        formSource
      ),
      false,
      'SmsConsentForm.tsx must never persist form data or fire tracking events'
    )

    assert.equal(
      /console\.(log|info|warn|error|debug)/i.test(bffSource),
      false,
      'sms-consent-bff.ts must never log personal data or raw payloads'
    )

    assert.match(routeSource, /export\s+const\s+dynamic\s*=\s*['"]force-dynamic['"]/)
    assert.match(routeSource, /export\s+async\s+function\s+POST\b/)

    const contradictoryPattern =
      /by (?:opting in or )?providing your phone number|submitting your phone number,\s*or requesting order updates,\s*you agree to receive/i
    assert.equal(contradictoryPattern.test(pageSource), false)
    assert.equal(contradictoryPattern.test(legalSource), false)
    assert.equal(contradictoryPattern.test(termsPageSource), false)
  })
})

describe('Item 307 BFF Unit Tests: POST /shop/api/sms-consent', () => {
  it('rejects cross-origin and missing-origin requests with 403 FORBIDDEN_ORIGIN', async () => {
    let fetchCalled = false
    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true
      return new Response('{}', { status: 201 })
    }

    const crossOriginReq = makeSmsConsentRequest(
      JSON.stringify({ first_name: 'Ana' }),
      { origin: 'https://evil.example' }
    )
    const res403 = await handleSmsConsentSubmission(crossOriginReq, {
      env: PROD_ENV,
      fetchImpl,
    })
    assert.equal(res403.status, 403)
    assertPrivacyHeaders(res403)
    assert.deepEqual(await res403.json(), {
      code: 'FORBIDDEN_ORIGIN',
      message: 'Cross-origin request rejected.',
    })
    assert.equal(fetchCalled, false)

    const noOriginReq = makeSmsConsentRequest(
      JSON.stringify({ first_name: 'Ana' }),
      { origin: null }
    )
    const resNoOrigin = await handleSmsConsentSubmission(noOriginReq, {
      env: PROD_ENV,
      fetchImpl,
    })
    assert.equal(resNoOrigin.status, 403)
    assertPrivacyHeaders(resNoOrigin)
    assert.equal(fetchCalled, false)
  })

  it('falls back to same-origin Referer when Origin is absent and rejects non-JSON with 415', async () => {
    let fetchCalled = false
    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true
      return new Response(
        JSON.stringify({
          ok: true,
          id: 'smsconsent_ref_ok',
          sms_consent: false,
          consent_copy_version: SMS_CONSENT_COPY_VERSION,
          message: SMS_CONSENT_SUCCESS_WITHOUT_SMS,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const refererReq = makeSmsConsentRequest(
      JSON.stringify({
        first_name: 'Ana',
        last_name: 'Chen',
        phone: '+1 212 555 0142',
        sms_consent: false,
        terms_accepted: true,
      }),
      { origin: null, referer: 'https://365d4u.com/sms-consent' }
    )
    const okRes = await handleSmsConsentSubmission(refererReq, {
      env: PROD_ENV,
      fetchImpl,
    })
    assert.equal(okRes.status, 201)
    assertPrivacyHeaders(okRes)
    assert.equal(fetchCalled, true)

    fetchCalled = false
    const badMimeReq = makeSmsConsentRequest('first_name=Ana', {
      contentType: 'application/x-www-form-urlencoded',
    })
    const res415 = await handleSmsConsentSubmission(badMimeReq, {
      env: PROD_ENV,
      fetchImpl,
    })
    assert.equal(res415.status, 415)
    assertPrivacyHeaders(res415)
    assert.deepEqual(await res415.json(), {
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Content-Type must be application/json.',
    })
    assert.equal(fetchCalled, false)
  })

  it('enforces exact 8192-byte UTF-8 body limit (8192 passes, 8193 returns 413 via both Content-Length and streaming)', async () => {
    let upstreamCalls = 0
    const fetchImpl: typeof fetch = async () => {
      upstreamCalls += 1
      return new Response(
        JSON.stringify({
          ok: true,
          id: 'smsconsent_8192',
          sms_consent: true,
          consent_copy_version: SMS_CONSENT_COPY_VERSION,
          message: SMS_CONSENT_SUCCESS_WITH_SMS,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    // Build exact 8192-byte UTF-8 valid JSON payload (padded with JSON whitespace)
    const baseJson = JSON.stringify({
      first_name: 'Ana',
      last_name: 'Chen',
      phone: '+1 212 555 0142',
      email: null,
      sms_consent: true,
      terms_accepted: true,
      sms_form_version: SMS_CONSENT_COPY_VERSION,
      source_url: '/sms-consent',
      company: '',
    })
    const baseBytes = Buffer.byteLength(baseJson, 'utf8')
    const exact8192 = baseJson + ' '.repeat(MAX_SMS_CONSENT_BODY_BYTES - baseBytes)
    assert.equal(Buffer.byteLength(exact8192, 'utf8'), 8192)

    const res8192 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(exact8192),
      { env: PROD_ENV, fetchImpl }
    )
    assert.equal(res8192.status, 201)
    assertPrivacyHeaders(res8192)
    assert.equal(upstreamCalls, 1)

    // 8193 bytes via streamed chunks WITHOUT Content-Length header
    const over8193 = exact8192 + ' '
    assert.equal(Buffer.byteLength(over8193, 'utf8'), 8193)
    const bytes8193 = new TextEncoder().encode(over8193)
    const stream8193 = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes8193.subarray(0, 4096))
        controller.enqueue(bytes8193.subarray(4096))
        controller.close()
      },
    })
    const resStream413 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(stream8193),
      { env: PROD_ENV, fetchImpl }
    )
    assert.equal(resStream413.status, 413)
    assertPrivacyHeaders(resStream413)
    assert.deepEqual(await resStream413.json(), {
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds 8 KiB limit.',
    })
    assert.equal(upstreamCalls, 1)

    // Multi-byte UTF-8 body (< 8192 JS code units, but 8193 UTF-8 bytes)
    const prefix = '{"first_name":"'
    const suffix = '"}'
    // Each 'é' is 2 bytes in UTF-8, 1 char in JS. 4088 * 2 = 8176 + 17 = 8193 bytes.
    const multiByteBody = prefix + 'é'.repeat(4088) + suffix
    assert.ok(multiByteBody.length < 8192)
    assert.equal(Buffer.byteLength(multiByteBody, 'utf8'), 8193)
    const resMulti413 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(multiByteBody),
      { env: PROD_ENV, fetchImpl }
    )
    assert.equal(resMulti413.status, 413)
    assertPrivacyHeaders(resMulti413)
    assert.equal(upstreamCalls, 1)

    // Oversized Content-Length header rejected upfront
    const resHeader413 = await handleSmsConsentSubmission(
      makeSmsConsentRequest('{}', { headers: { 'content-length': '8193' } }),
      { env: PROD_ENV, fetchImpl }
    )
    assert.equal(resHeader413.status, 413)
    assertPrivacyHeaders(resHeader413)
    assert.equal(upstreamCalls, 1)
  })

  it('strictly enforces SMS_CONSENT_FIELDS allowlist and rejects non-objects or unknown fields with 400 INVALID_BODY', async () => {
    let fetchCalled = false
    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true
      return new Response('{}', { status: 201 })
    }

    const badPayloads = [
      '',
      'not-json{',
      '[]',
      '"hello"',
      'null',
      JSON.stringify({
        first_name: 'Ana',
        last_name: 'Chen',
        phone: '+1 212 555 0142',
        terms_accepted: true,
        marketing_sms_consent: true,
      }),
      JSON.stringify({
        first_name: 'Ana',
        last_name: 'Chen',
        phone: '+1 212 555 0142',
        phone_normalized: '+12125550142',
        terms_accepted: true,
      }),
      JSON.stringify({
        first_name: 'Ana',
        last_name: 'Chen',
        phone: '+1 212 555 0142',
        terms_accepted: true,
        unexpected_field: 'smuggled',
      }),
    ]

    for (const raw of badPayloads) {
      const res = await handleSmsConsentSubmission(makeSmsConsentRequest(raw), {
        env: PROD_ENV,
        fetchImpl,
      })
      assert.equal(res.status, 400, `Expected 400 for payload: ${raw}`)
      assertPrivacyHeaders(res)
      assert.deepEqual(await res.json(), {
        code: 'INVALID_BODY',
        message: SMS_CONSENT_ERRORS.INVALID_BODY,
      })
    }
    assert.equal(fetchCalled, false)
  })

  it('forwards raw allowlisted fields (including honeypot & booleans), trusted client IP/UA, and strips credentials', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}
    let capturedCache: RequestCache | undefined

    const fetchImpl: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedCache = init?.cache
      capturedHeaders = Object.fromEntries(
        new Headers(init?.headers).entries()
      )
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          ok: true,
          id: null,
          sms_consent: false,
          consent_copy_version: SMS_CONSENT_COPY_VERSION,
          message: SMS_CONSENT_SUCCESS_WITHOUT_SMS,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const req = makeSmsConsentRequest(
      JSON.stringify({
        first_name: 'Bot',
        last_name: 'Trap',
        phone: '+1 (212) 555-0142',
        email: null,
        sms_consent: false,
        terms_accepted: true,
        sms_form_version: SMS_CONSENT_COPY_VERSION,
        source_url: '/sms-consent',
        company: 'Spam Corp',
      }),
      {
        headers: {
          'user-agent': '365D4U-Test-Agent/1.0',
          'x-real-ip': '203.0.113.42',
          cookie: 'd4u_cust_at=secret_token',
          authorization: 'Bearer secret_jwt',
        },
      }
    )

    const res = await handleSmsConsentSubmission(req, {
      env: PROD_ENV,
      fetchImpl,
    })

    assert.equal(res.status, 201)
    assertPrivacyHeaders(res)
    assert.deepEqual(await res.json(), {
      ok: true,
      id: null,
      sms_consent: false,
      consent_copy_version: SMS_CONSENT_COPY_VERSION,
      message: SMS_CONSENT_SUCCESS_WITHOUT_SMS,
    })

    assert.equal(capturedUrl, `https://api.365d4u.test${SMS_CONSENT_UPSTREAM_PATH}`)
    assert.equal(capturedCache, 'no-store')
    assert.equal(capturedHeaders['x-publishable-api-key'], 'pk_test_sms_consent_307')
    assert.equal(capturedHeaders['content-type'], 'application/json')
    assert.equal(capturedHeaders['user-agent'], '365D4U-Test-Agent/1.0')
    assert.equal(capturedHeaders['x-real-ip'], '203.0.113.42')
    assert.equal(capturedHeaders['x-forwarded-for'], '203.0.113.42')
    assert.equal(capturedHeaders['cookie'], undefined)
    assert.equal(capturedHeaders['authorization'], undefined)

    assert.deepEqual(capturedBody, {
      first_name: 'Bot',
      last_name: 'Trap',
      phone: '+1 (212) 555-0142',
      email: null,
      sms_consent: false,
      terms_accepted: true,
      sms_form_version: SMS_CONSENT_COPY_VERSION,
      source_url: '/sms-consent',
      company: 'Spam Corp',
    })
    assert.equal('phone_normalized' in capturedBody, false)
  })

  it('respects TRUST_CF_CONNECTING_IP and never fabricates 127.0.0.1 on missing/invalid IP headers', async () => {
    let capturedHeaders: Record<string, string> = {}
    const fetchImpl: typeof fetch = async (_input, init) => {
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries())
      return new Response(
        JSON.stringify({
          ok: true,
          id: 'smsconsent_ip_test',
          sms_consent: true,
          consent_copy_version: SMS_CONSENT_COPY_VERSION,
          message: SMS_CONSENT_SUCCESS_WITH_SMS,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const body = JSON.stringify({
      first_name: 'Ana',
      last_name: 'Chen',
      phone: '+1 212 555 0142',
      sms_consent: true,
      terms_accepted: true,
    })

    // Without TRUST_CF_CONNECTING_IP, cf-connecting-ip is ignored and 127.0.0.1 is NOT synthesized
    await handleSmsConsentSubmission(
      makeSmsConsentRequest(body, {
        headers: { 'cf-connecting-ip': '198.51.100.77' },
      }),
      { env: { ...PROD_ENV, NODE_ENV: 'test' }, fetchImpl }
    )
    assert.equal(capturedHeaders['x-forwarded-for'], undefined)

    // Invalid x-real-ip in non-production must NEVER fabricate 127.0.0.1
    await handleSmsConsentSubmission(
      makeSmsConsentRequest(body, {
        headers: { 'x-real-ip': 'not-an-ip' },
      }),
      { env: { ...PROD_ENV, NODE_ENV: 'test' }, fetchImpl }
    )
    assert.equal(capturedHeaders['x-forwarded-for'], undefined)

    // With TRUST_CF_CONNECTING_IP=true and no XFF, cf-connecting-ip populates x-forwarded-for
    await handleSmsConsentSubmission(
      makeSmsConsentRequest(body, {
        headers: { 'cf-connecting-ip': '198.51.100.77' },
      }),
      {
        env: { ...PROD_ENV, TRUST_CF_CONNECTING_IP: 'true' },
        fetchImpl,
      }
    )
    assert.equal(capturedHeaders['x-forwarded-for'], '198.51.100.77')

    // Loopback-only XFF (as synthesized by Next.js) falls back to valid X-Real-IP
    for (const loopbackXff of [
      '127.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      '127.0.0.1, ::1',
    ]) {
      await handleSmsConsentSubmission(
        makeSmsConsentRequest(body, {
          headers: {
            'x-forwarded-for': loopbackXff,
            'x-real-ip': '203.0.113.42',
          },
        }),
        { env: PROD_ENV, fetchImpl }
      )
      assert.equal(
        capturedHeaders['x-forwarded-for'],
        '203.0.113.42',
        `Loopback XFF "${loopbackXff}" should fall back to X-Real-IP`
      )
    }

    // Loopback-only XFF + CF-Connecting-IP works ONLY when TRUST_CF_CONNECTING_IP=true
    await handleSmsConsentSubmission(
      makeSmsConsentRequest(body, {
        headers: {
          'x-forwarded-for': '127.0.0.1',
          'cf-connecting-ip': '198.51.100.77',
        },
      }),
      {
        env: { ...PROD_ENV, TRUST_CF_CONNECTING_IP: 'true' },
        fetchImpl,
      }
    )
    assert.equal(capturedHeaders['x-forwarded-for'], '198.51.100.77')

    await handleSmsConsentSubmission(
      makeSmsConsentRequest(body, {
        headers: {
          'x-forwarded-for': '127.0.0.1',
          'cf-connecting-ip': '198.51.100.77',
        },
      }),
      { env: PROD_ENV, fetchImpl }
    )
    assert.equal(capturedHeaders['x-forwarded-for'], undefined)

    // Real multi-hop XFF chains are preserved verbatim for backend right-to-left accountIp evaluation
    for (const multiHopXff of [
      '198.51.100.5, 203.0.113.9',
      '203.0.113.9, 127.0.0.1',
    ]) {
      await handleSmsConsentSubmission(
        makeSmsConsentRequest(body, {
          headers: {
            'x-forwarded-for': multiHopXff,
            'x-real-ip': '198.51.100.99',
          },
        }),
        { env: PROD_ENV, fetchImpl }
      )
      assert.equal(capturedHeaders['x-forwarded-for'], multiHopXff)
    }
  })

  it('losslessly proxies 400 validation errors, 429 + Retry-After, 503, and masks unexpected upstream failures', async () => {
    const validBody = JSON.stringify({
      first_name: 'Ana',
      last_name: 'Chen',
      phone: '123',
      sms_consent: false,
      terms_accepted: true,
    })

    // 400 known validation error
    const res400 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(validBody),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              code: 'INVALID_PHONE',
              message: SMS_CONSENT_ERRORS.INVALID_PHONE,
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(res400.status, 400)
    assertPrivacyHeaders(res400)
    assert.deepEqual(await res400.json(), {
      code: 'INVALID_PHONE',
      message: SMS_CONSENT_ERRORS.INVALID_PHONE,
    })

    // 400 Medusa framework publishable key error -> safe 503 without leaking internal detail
    const resFramework400 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(validBody),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              type: 'not_allowed',
              message: 'A valid publishable key is required to proceed with the request',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(resFramework400.status, 503)
    assertPrivacyHeaders(resFramework400)
    assert.deepEqual(await resFramework400.json(), {
      code: 'SUBMISSION_UNAVAILABLE',
      message: 'Unable to save your submission. Please try again.',
    })

    // 429 preserving Retry-After header and retry_after_seconds JSON
    const res429 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(validBody),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              code: 'RATE_LIMITED',
              message: SMS_CONSENT_ERRORS.RATE_LIMITED,
              retry_after_seconds: 420,
            }),
            {
              status: 429,
              headers: {
                'Content-Type': 'application/json',
                'Retry-After': '420',
              },
            }
          ),
      }
    )
    assert.equal(res429.status, 429)
    assertPrivacyHeaders(res429)
    assert.equal(res429.headers.get('retry-after'), '420')
    assert.deepEqual(await res429.json(), {
      code: 'RATE_LIMITED',
      message: SMS_CONSENT_ERRORS.RATE_LIMITED,
      retry_after_seconds: 420,
    })

    // 503 upstream failure
    const res503 = await handleSmsConsentSubmission(
      makeSmsConsentRequest(validBody),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              code: 'SUBMISSION_UNAVAILABLE',
              message: 'Unable to save your submission. Please try again.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          ),
      }
    )
    assert.equal(res503.status, 503)
    assertPrivacyHeaders(res503)
    assert.deepEqual(await res503.json(), {
      code: 'SUBMISSION_UNAVAILABLE',
      message: 'Unable to save your submission. Please try again.',
    })

    // Network failure
    const resNetErr = await handleSmsConsentSubmission(
      makeSmsConsentRequest(validBody),
      {
        env: PROD_ENV,
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED 127.0.0.1:9000')
        },
      }
    )
    assert.equal(resNetErr.status, 503)
    assertPrivacyHeaders(resNetErr)
    assert.deepEqual(await resNetErr.json(), {
      code: 'SUBMISSION_UNAVAILABLE',
      message: 'Unable to save your submission. Please try again.',
    })
  })
})

describe('Item 307 Playwright Chromium E2E: /sms-consent desktop & mobile', () => {
  const host = '127.0.0.1'
  const captureScreenshots = process.env.ITEM307_CAPTURE_SCREENSHOTS === '1'

  interface RecordedUpstreamCall {
    headers: Record<string, string | string[] | undefined>
    body: Record<string, unknown>
  }

  let upstreamCalls: RecordedUpstreamCall[] = []
  let nextUpstreamBehavior:
    | { mode: 'normal'; delayMs?: number }
    | { mode: 'rate_limit'; retryAfterSeconds: number }
    | { mode: 'honeypot_null_id' } = { mode: 'normal' }

  const medusa: Server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', `http://${host}`).pathname
    if (pathname === '/store/sms-consent' && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const parsed = JSON.parse(raw) as Record<string, unknown>
        upstreamCalls.push({ headers: req.headers, body: parsed })

        const respond = () => {
          if (nextUpstreamBehavior.mode === 'rate_limit') {
            const seconds = nextUpstreamBehavior.retryAfterSeconds
            res.writeHead(429, {
              'Content-Type': 'application/json',
              'Retry-After': String(seconds),
            })
            res.end(
              JSON.stringify({
                code: 'RATE_LIMITED',
                message: SMS_CONSENT_ERRORS.RATE_LIMITED,
                retry_after_seconds: seconds,
              })
            )
            return
          }

          const validation = validateSmsConsentSubmission(parsed)
          if (!validation.ok) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(
              JSON.stringify({
                code: validation.code,
                message: validation.message,
              })
            )
            return
          }

          const isHoneypot =
            validation.honeypot || nextUpstreamBehavior.mode === 'honeypot_null_id'
          const smsConsent = validation.honeypot
            ? validation.sms_consent
            : validation.value.sms_consent

          res.writeHead(201, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              ok: true,
              id: isHoneypot ? null : `smsconsent_e2e_${upstreamCalls.length}`,
              sms_consent: smsConsent,
              consent_copy_version: SMS_CONSENT_COPY_VERSION,
              message: smsConsent
                ? SMS_CONSENT_SUCCESS_WITH_SMS
                : SMS_CONSENT_SUCCESS_WITHOUT_SMS,
            })
          )
        }

        const delayMs =
          nextUpstreamBehavior.mode === 'normal'
            ? (nextUpstreamBehavior.delayMs ?? 0)
            : 0
        if (delayMs > 0) {
          setTimeout(respond, delayMs)
        } else {
          respond()
        }
      })
      return
    }

    if (pathname.startsWith('/store/announcements')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ announcements: [] }))
      return
    }
    if (pathname.startsWith('/store/product-categories')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ product_categories: [], count: 0 }))
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({}))
  })

  let browser: Browser
  let workspace: string | undefined
  let nextProc: ChildProcess | undefined
  let origin: string

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const medusaAddr = medusa.address()
    assert.ok(medusaAddr && typeof medusaAddr !== 'string')
    const backend = `http://${host}:${medusaAddr.port}`

    const webPort = await allocateFreePort(host)
    const appOrigin = `http://${host}:${webPort}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
      APP_ORIGIN: appOrigin,
      NEXT_PUBLIC_SITE_URL: appOrigin,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item307_e2e',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item307_e2e',
      STOREFRONT_COOKIE_SECRET: 'local-item307-e2e-cookie-secret-only',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    const canReuseBuild =
      process.env.ITEM307_USE_BUILD === '1' &&
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID'))
    if (!canReuseBuild) {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item307-'))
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
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), {
          recursive: true,
        })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    nextProc = spawn(
      process.execPath,
      [cli, 'start', '-H', host, '-p', String(webPort)],
      { cwd, env }
    )

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`Next server failed to start:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        if (log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(appOrigin)
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (
      nextProc?.pid &&
      nextProc.exitCode === null &&
      nextProc.signalCode === null
    ) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  async function openConsentPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: { mobile?: boolean; allowHttpErrorStatus?: boolean } = {}
  ): Promise<Page> {
    upstreamCalls = []
    nextUpstreamBehavior = { mode: 'normal' }
    const mobile = options.mobile ?? viewport.width < 768
    const page = await browser.newPage({
      baseURL: origin,
      viewport,
      deviceScaleFactor: 2,
      isMobile: mobile,
      hasTouch: mobile,
    })
    page.setDefaultTimeout(8000)

    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (
          options.allowHttpErrorStatus &&
          /status of (400|429|503)/.test(text)
        ) {
          return
        }
        errors.push(`console.error: ${text}`)
      }
    })
    t.after(async () => {
      await page.close()
      assert.deepEqual(errors, [])
    })

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: null } })
        }
        if (
          url.pathname === '/account/api/profile' ||
          url.pathname === '/account/api/auth/session' ||
          url.pathname === '/account/api/addresses' ||
          url.pathname === '/account/api/wishlist'
        ) {
          return route.fulfill({
            json: {
              authenticated: false,
              customer: null,
              addresses: [],
              items: [],
            },
          })
        }
        if (
          url.pathname.startsWith('/api/tracking') ||
          url.pathname.startsWith('/account/api/tracking')
        ) {
          return route.fulfill({ json: { ok: true, accepted: 0 } })
        }
        return route.continue()
      }
      const resourceType = route.request().resourceType()
      if (resourceType === 'image') {
        return route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: MOCK_PNG_1X1,
        })
      }
      return route.fulfill({ status: 204, body: '' })
    })

    await page.goto('/sms-consent', { waitUntil: 'networkidle' })
    await page.locator('form[data-testid="sms-consent-form"][data-hydrated="true"]').waitFor()
    return page
  }

  async function assertZeroBackdropAndNoOverflow(page: Page, label: string) {
    const audit = await page.evaluate(() => {
      const backdropOffenders: string[] = []
      const elements = document.querySelectorAll('*')
      for (const el of elements) {
        const style = getComputedStyle(el)
        const bf = style.backdropFilter || ''
        const wbf =
          (style as CSSStyleDeclaration & { webkitBackdropFilter?: string })
            .webkitBackdropFilter || ''
        if (
          (bf && bf !== 'none') ||
          (wbf && wbf !== 'none')
        ) {
          backdropOffenders.push(`${el.tagName}.${el.className}: ${bf || wbf}`)
        }
      }
      return {
        backdropOffenders,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }
    })
    assert.deepEqual(
      audit.backdropOffenders,
      [],
      `[${label}] Found disallowed backdrop-filter elements`
    )
    assert.ok(
      audit.scrollWidth <= audit.innerWidth,
      `[${label}] Horizontal overflow: scrollWidth=${audit.scrollWidth} > innerWidth=${audit.innerWidth}`
    )
  }

  it('renders a single optional unchecked SMS checkbox, optional tel input without required, required email, and submits WITH SMS consent', async (t) => {
    // 1) Assert raw SSR HTML guarantees zero forced opt-in attributes before JS even runs
    const ssrResponse = await fetch(`${origin}/sms-consent`)
    assert.equal(ssrResponse.status, 200)
    const ssrHtml = await ssrResponse.text()
    const formMatch = ssrHtml.match(/<form\b[^>]*data-testid="sms-consent-form"[\s\S]*?<\/form>/i)
    assert.ok(formMatch, 'SSR HTML must contain the sms-consent form')
    const formHtml = formMatch[0]
    const ssrTelMatch = formHtml.match(/<input\b[^>]*type="tel"[^>]*>/i)
    assert.ok(ssrTelMatch, 'SSR HTML must contain input[type="tel"]')
    assert.equal(/\brequired\b/i.test(ssrTelMatch[0]), false, 'SSR input[type="tel"] must NOT have required attribute')
    assert.equal(/\baria-required\b/i.test(ssrTelMatch[0]), false, 'SSR input[type="tel"] must NOT have aria-required attribute')
    const ssrEmailMatch = formHtml.match(/<input\b[^>]*type="email"[^>]*>/i)
    assert.ok(ssrEmailMatch, 'SSR HTML must contain input[type="email"]')
    assert.equal(/\brequired\b/i.test(ssrEmailMatch[0]), true, 'SSR input[type="email"] must have required attribute')
    const ssrCheckboxes = formHtml.match(/<input\b[^>]*type="checkbox"[^>]*>/gi) ?? []
    assert.equal(ssrCheckboxes.length, 1, 'SSR form must contain ONLY 1 checkbox (optional SMS)')
    assert.equal(/\brequired\b/i.test(ssrCheckboxes[0]), false, 'SSR SMS checkbox must NOT have required attribute')
    assert.equal(/\baria-required\b/i.test(ssrCheckboxes[0]), false, 'SSR SMS checkbox must NOT have aria-required attribute')
    assert.equal(/\bchecked\b/i.test(ssrCheckboxes[0]), false, 'SSR SMS checkbox must NOT be pre-checked')
    assert.equal(formHtml.includes('id="sms-consent-terms"'), false, 'SSR form must NOT contain legacy required terms checkbox')
    assert.equal(formHtml.includes('name="terms_accepted"'), false, 'SSR form must NOT contain legacy terms_accepted input')

    const page = await openConsentPage(t, { width: 1440, height: 900 })

    // Verify heading & authoritative copy
    assert.equal(
      await page.locator('h1').textContent(),
      'Receive 365D4U Order & Design Updates'
    )
    const bodyText = await page.locator('main').innerText()
    assert.ok(bodyText.includes(SMS_CONSENT_ORDER_SUPPORT_COPY))
    assert.ok(bodyText.includes(SMS_CONSENT_CARRIER_DISCLOSURE))
    assert.ok(bodyText.includes(SMS_CONSENT_OPTIONAL_DISCLAIMER))
    assert.ok(bodyText.includes('365D4U'))
    assert.ok(bodyText.includes('custom jewelry orders, design updates, shipping notifications, and customer support'))
    assert.ok(bodyText.includes('Order & Customer Support SMS'))
    assert.ok(bodyText.includes('Message frequency varies'))
    assert.ok(bodyText.includes('Msg & data rates may apply'))
    assert.ok(bodyText.includes('Reply STOP to opt out'))
    assert.ok(bodyText.includes('Reply HELP for help'))
    assert.ok(bodyText.includes('support@365d4u.com'))

    // Exactly 1 checkbox in the entire form (optional SMS only), strictly unchecked and non-required
    const checkboxes = page.locator('form[data-testid="sms-consent-form"] input[type="checkbox"]')
    assert.equal(await checkboxes.count(), 1)
    const smsCheckbox = page.locator('#sms-consent-sms-opt-in')
    assert.equal(await smsCheckbox.isChecked(), false)
    assert.equal(await smsCheckbox.getAttribute('required'), null)
    assert.equal(await smsCheckbox.getAttribute('aria-required'), null)
    assert.equal(await page.locator('#sms-consent-terms').count(), 0)

    // Email is required; Phone is strictly optional (no required/aria-required even when SMS is checked)
    const emailInput = page.locator('#sms-consent-email')
    const phoneInput = page.locator('#sms-consent-phone')
    assert.notEqual(await emailInput.getAttribute('required'), null)
    assert.equal(await emailInput.getAttribute('aria-required'), 'true')
    assert.equal(await phoneInput.getAttribute('required'), null)
    assert.equal(await phoneInput.getAttribute('aria-required'), null)

    // Verify exact static Terms copy below submit button and policy links open in new tab with safe rel
    assert.equal(
      await page.getByTestId('sms-consent-terms-copy').textContent(),
      SMS_CONSENT_TERMS_COPY
    )
    const termsLink = page.locator(
      '[data-testid="sms-consent-terms-copy"] a[href="/terms-conditions"]'
    )
    const privacyLink = page.locator(
      '[data-testid="sms-consent-terms-copy"] a[href="/privacy-policy"]'
    )
    assert.equal(await termsLink.getAttribute('target'), '_blank')
    assert.equal(await termsLink.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(await privacyLink.getAttribute('target'), '_blank')
    assert.equal(await privacyLink.getAttribute('rel'), 'noopener noreferrer')

    await assertZeroBackdropAndNoOverflow(page, 'desktop-default')

    if (captureScreenshots || process.env.ITEM333_CAPTURE_SCREENSHOT === '1') {
      await page.screenshot({
        path: process.env.ITEM333_CAPTURE_SCREENSHOT === '1'
          ? '/tmp/item333-sms-consent-10dlc.png'
          : '/tmp/item307-sms-consent-desktop.png',
        fullPage: true,
      })
    }

    // Submit WITH SMS consent checked (phone input must still have NO required attribute even when checked)
    await page.fill('#sms-consent-first-name', 'Ana')
    await page.fill('#sms-consent-last-name', 'Chen')
    await page.fill('#sms-consent-email', 'ana@example.com')
    await page.fill('#sms-consent-phone', '+1 (212) 555-0142')
    await smsCheckbox.check()
    assert.equal(await phoneInput.getAttribute('required'), null)
    assert.equal(await phoneInput.getAttribute('aria-required'), null)

    await page.click('[data-testid="sms-consent-submit"]')
    await page.getByTestId('sms-consent-success').waitFor()

    assert.equal(
      await page.getByTestId('sms-consent-success-message').textContent(),
      SMS_CONSENT_SUCCESS_WITH_SMS
    )
    assert.equal(
      await page.getByTestId('sms-consent-saved-status').textContent(),
      'Opted in'
    )

    assert.equal(upstreamCalls.length, 1)
    assert.deepEqual(upstreamCalls[0].body, {
      first_name: 'Ana',
      last_name: 'Chen',
      phone: '+1 (212) 555-0142',
      email: 'ana@example.com',
      sms_consent: true,
      terms_accepted: true,
      sms_form_version: SMS_CONSENT_COPY_VERSION,
      source_url: '/sms-consent',
      company: '',
    })

    // Privacy check: no form values in URL, localStorage, or sessionStorage
    const privacyAudit = await page.evaluate(() => ({
      href: window.location.href,
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
    }))
    for (const sensitive of ['Ana', 'Chen', '555-0142', 'ana@example.com']) {
      assert.equal(privacyAudit.href.includes(sensitive), false)
      assert.equal(privacyAudit.local.includes(sensitive), false)
      assert.equal(privacyAudit.session.includes(sensitive), false)
    }

    if (captureScreenshots) {
      await page.screenshot({
        path: '/tmp/item307-sms-consent-success.png',
        fullPage: false,
      })
    }

    // Reset button restores clean unchecked form
    await page.click('[data-testid="sms-consent-reset"]')
    await page.getByTestId('sms-consent-form').waitFor()
    assert.equal(await page.inputValue('#sms-consent-first-name'), '')
    assert.equal(await smsCheckbox.isChecked(), false)
  })

  it('submits email-only WITHOUT phone or SMS consent (and succeeds even when server returns id: null)', async (t) => {
    const page = await openConsentPage(t, { width: 1440, height: 900 })
    nextUpstreamBehavior = { mode: 'honeypot_null_id' }

    await page.fill('#sms-consent-first-name', 'Marcus')
    await page.fill('#sms-consent-last-name', 'Vance')
    await page.fill('#sms-consent-email', 'marcus@example.com')
    // Leave phone blank and sms_consent unchecked

    await page.click('[data-testid="sms-consent-submit"]')
    await page.getByTestId('sms-consent-success').waitFor()

    assert.equal(
      await page.getByTestId('sms-consent-success-message').textContent(),
      SMS_CONSENT_SUCCESS_WITHOUT_SMS
    )
    assert.equal(
      await page.getByTestId('sms-consent-saved-status').textContent(),
      'Not opted in'
    )
    assert.equal(upstreamCalls.length, 1)
    assert.equal(upstreamCalls[0].body.sms_consent, false)
    assert.equal(upstreamCalls[0].body.phone, null)
    assert.equal(upstreamCalls[0].body.email, 'marcus@example.com')
    assert.equal(upstreamCalls[0].body.terms_accepted, true)
  })

  it('displays accurate validation errors for missing required fields, SMS opt-in without/invalid phone, optional invalid phone, and invalid email', async (t) => {
    const page = await openConsentPage(t, { width: 1440, height: 900 })
    const submitBtn = page.getByTestId('sms-consent-submit')
    const errorBox = page.getByTestId('sms-consent-error')

    // Missing required fields (first name, last name, email)
    await submitBtn.click()
    await errorBox.waitFor()
    assert.ok(
      (await errorBox.innerText()).includes(
        SMS_CONSENT_ERRORS.MISSING_REQUIRED_FIELDS
      )
    )
    assert.equal(
      await page.locator('#sms-consent-first-name').getAttribute('aria-invalid'),
      'true'
    )
    assert.equal(
      await page.locator('#sms-consent-email').getAttribute('aria-invalid'),
      'true'
    )
    assert.equal(upstreamCalls.length, 0)

    // Invalid email
    await page.fill('#sms-consent-first-name', 'Ana')
    await page.fill('#sms-consent-last-name', 'Chen')
    await page.fill('#sms-consent-email', 'not-an-email')
    await submitBtn.click()
    await errorBox.waitFor()
    assert.ok(
      (await errorBox.innerText()).includes(SMS_CONSENT_ERRORS.INVALID_EMAIL)
    )
    assert.equal(
      await page.locator('#sms-consent-email').getAttribute('aria-invalid'),
      'true'
    )
    assert.equal(upstreamCalls.length, 0)

    // Checked SMS with empty phone -> clear SMS phone prompt & highlights phone input
    await page.fill('#sms-consent-email', 'ana@example.com')
    await page.locator('#sms-consent-sms-opt-in').check()
    await submitBtn.click()
    await errorBox.waitFor()
    assert.ok(
      (await errorBox.innerText()).includes(SMS_CONSENT_PHONE_REQUIRED_MESSAGE)
    )
    assert.equal(
      await page.locator('#sms-consent-phone').getAttribute('aria-invalid'),
      'true'
    )
    assert.equal(upstreamCalls.length, 0)

    // Checked SMS with invalid phone (short, letters, extension, misplaced plus) -> clear SMS phone prompt
    for (const badPhone of ['123', '212abc5550142', '+1 212 555 0142 ext 9', '123+4567890']) {
      await page.fill('#sms-consent-phone', badPhone)
      await submitBtn.click()
      await errorBox.waitFor()
      assert.ok(
        (await errorBox.innerText()).includes(SMS_CONSENT_PHONE_REQUIRED_MESSAGE),
        `Expected SMS phone error for checked SMS with "${badPhone}"`
      )
      assert.equal(
        await page.locator('#sms-consent-phone').getAttribute('aria-invalid'),
        'true'
      )
      assert.equal(upstreamCalls.length, 0)
    }

    // Unchecked SMS with invalid phone (short, letters, extension, misplaced plus) -> standard invalid phone message
    await page.locator('#sms-consent-sms-opt-in').uncheck()
    for (const badPhone of ['123', '212abc5550142', '+1 212 555 0142 ext 9', '123+4567890']) {
      await page.fill('#sms-consent-phone', badPhone)
      await submitBtn.click()
      await errorBox.waitFor()
      assert.ok(
        (await errorBox.innerText()).includes(SMS_CONSENT_ERRORS.INVALID_PHONE),
        `Expected invalid phone error for unchecked SMS with "${badPhone}"`
      )
      assert.equal(
        await page.locator('#sms-consent-phone').getAttribute('aria-invalid'),
        'true'
      )
      assert.equal(upstreamCalls.length, 0)
    }

    // Unchecked SMS with valid optional phone -> saves cleanly without SMS opt-in
    await page.fill('#sms-consent-phone', '+1 212 555 0142')
    await submitBtn.click()
    await page.getByTestId('sms-consent-success').waitFor()
    assert.equal(upstreamCalls.length, 1)
    assert.equal(upstreamCalls[0].body.sms_consent, false)
    assert.equal(upstreamCalls[0].body.phone, '+1 212 555 0142')
  })

  it('prevents duplicate submissions while in flight and handles 429 cooldown countdown', async (t) => {
    const page = await openConsentPage(
      t,
      { width: 1440, height: 900 },
      { allowHttpErrorStatus: true }
    )
    const submitBtn = page.getByTestId('sms-consent-submit')

    // 1) In-flight double-submit prevention
    nextUpstreamBehavior = { mode: 'normal', delayMs: 350 }
    await page.fill('#sms-consent-first-name', 'Ana')
    await page.fill('#sms-consent-last-name', 'Chen')
    await page.fill('#sms-consent-email', 'ana@example.com')

    await submitBtn.click()
    // Button immediately disables while request is in flight
    assert.equal(await submitBtn.isDisabled(), true)
    await submitBtn.click({ force: true })
    await page.getByTestId('sms-consent-success').waitFor()
    assert.equal(upstreamCalls.length, 1)

    // 2) 429 cooldown countdown suppresses repeat clicks and auto-clears RATE_LIMITED on expiry
    await page.click('[data-testid="sms-consent-reset"]')
    await page.getByTestId('sms-consent-form').waitFor()
    upstreamCalls = []
    nextUpstreamBehavior = { mode: 'rate_limit', retryAfterSeconds: 2 }

    await page.fill('#sms-consent-first-name', 'Ana')
    await page.fill('#sms-consent-last-name', 'Chen')
    await page.fill('#sms-consent-email', 'ana@example.com')
    await submitBtn.click()

    await page.getByTestId('sms-consent-cooldown').waitFor()
    const errorText = await page.getByTestId('sms-consent-error').innerText()
    assert.ok(errorText.includes(SMS_CONSENT_ERRORS.RATE_LIMITED))
    assert.match(errorText, /[12]s/)
    assert.equal(await submitBtn.isDisabled(), true)
    assert.match((await submitBtn.textContent()) ?? '', /Try again in [12]s/)

    // Forced click during cooldown must NOT send another request
    await submitBtn.click({ force: true })
    assert.equal(upstreamCalls.length, 1)

    // Once cooldown reaches 0, RATE_LIMITED error clears automatically and submit re-enables
    await page.getByTestId('sms-consent-error').waitFor({ state: 'detached' })
    assert.equal(await submitBtn.isDisabled(), false)
    assert.equal((await submitBtn.textContent())?.trim(), 'Save my preferences')

    // Re-submitting after cooldown expires succeeds cleanly
    nextUpstreamBehavior = { mode: 'normal' }
    await submitBtn.click()
    await page.getByTestId('sms-consent-success').waitFor()
    assert.equal(upstreamCalls.length, 2)
  })

  it('prevents PII from entering any URL when JavaScript is disabled or before React hydrates', async (t) => {
    // 1) JavaScript disabled completely
    const noJsContext = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 800 },
      javaScriptEnabled: false,
    })
    const noJsPage = await noJsContext.newPage()
    t.after(async () => {
      await noJsContext.close()
    })

    const noJsUrls: string[] = []
    noJsPage.on('request', (req) => noJsUrls.push(req.url()))
    noJsPage.on('framenavigated', (frame) => {
      if (frame === noJsPage.mainFrame()) noJsUrls.push(frame.url())
    })

    await noJsPage.goto('/sms-consent', { waitUntil: 'domcontentloaded' })
    assert.equal(
      await noJsPage.locator('form[data-testid="sms-consent-form"]').getAttribute('method'),
      'post'
    )
    assert.equal(
      await noJsPage.locator('form[data-testid="sms-consent-form"]').getAttribute('action'),
      '/shop/api/sms-consent'
    )
    assert.equal(
      await noJsPage.getByTestId('sms-consent-submit').isDisabled(),
      true
    )
    assert.equal(
      await noJsPage.getByTestId('sms-consent-noscript').isVisible(),
      true
    )

    await noJsPage.fill('#sms-consent-first-name', 'NoJsFirst')
    await noJsPage.fill('#sms-consent-last-name', 'NoJsLast')
    await noJsPage.fill('#sms-consent-email', 'nojs-pii@example.com')
    await noJsPage.fill('#sms-consent-phone', '+1 212 555 0188')
    await noJsPage.locator('#sms-consent-phone').press('Enter')
    await noJsPage.locator('#sms-consent-email').press('Enter')
    await noJsPage.getByTestId('sms-consent-submit').click({ force: true })
    await noJsPage.waitForTimeout(300)

    const noJsAllUrls = [...noJsUrls, noJsPage.url()]
    for (const sensitive of ['NoJsFirst', 'NoJsLast', '555', 'nojs-pii']) {
      for (const recordedUrl of noJsAllUrls) {
        assert.equal(
          recordedUrl.includes(sensitive),
          false,
          `Disabled-JS URL leaked PII (${sensitive}): ${recordedUrl}`
        )
      }
    }
    assert.equal(new URL(noJsPage.url()).search, '')

    // 2) Pre-hydration with delayed JS chunks
    upstreamCalls = []
    nextUpstreamBehavior = { mode: 'normal' }
    const preHydratePage = await browser.newPage({
      baseURL: origin,
      viewport: { width: 1280, height: 800 },
    })
    preHydratePage.setDefaultTimeout(8000)
    t.after(async () => {
      await preHydratePage.close()
    })

    const preHydrateUrls: string[] = []
    preHydratePage.on('request', (req) => preHydrateUrls.push(req.url()))
    preHydratePage.on('framenavigated', (frame) => {
      if (frame === preHydratePage.mainFrame()) preHydrateUrls.push(frame.url())
    })

    let releaseJs!: () => void
    const jsGate = new Promise<void>((resolve) => {
      releaseJs = resolve
    })

    await preHydratePage.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (url.pathname.startsWith('/_next/static/') && url.pathname.endsWith('.js')) {
          await jsGate
          return route.continue()
        }
        if (url.pathname === '/account/api/cart') {
          return route.fulfill({ json: { cart: null } })
        }
        if (
          url.pathname === '/account/api/profile' ||
          url.pathname === '/account/api/auth/session' ||
          url.pathname === '/account/api/addresses' ||
          url.pathname === '/account/api/wishlist'
        ) {
          return route.fulfill({
            json: { authenticated: false, customer: null, addresses: [], items: [] },
          })
        }
        if (
          url.pathname.startsWith('/api/tracking') ||
          url.pathname.startsWith('/account/api/tracking')
        ) {
          return route.fulfill({ json: { ok: true, accepted: 0 } })
        }
        return route.continue()
      }
      if (route.request().resourceType() === 'image') {
        return route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: MOCK_PNG_1X1,
        })
      }
      return route.fulfill({ status: 204, body: '' })
    })

    await preHydratePage.goto('/sms-consent', { waitUntil: 'domcontentloaded' })
    assert.equal(
      await preHydratePage
        .locator('form[data-testid="sms-consent-form"]')
        .getAttribute('data-hydrated'),
      'false'
    )
    assert.equal(
      await preHydratePage.getByTestId('sms-consent-submit').isDisabled(),
      true
    )

    await preHydratePage.fill('#sms-consent-first-name', 'PreHydrateFirst')
    await preHydratePage.fill('#sms-consent-last-name', 'PreHydrateLast')
    await preHydratePage.fill('#sms-consent-email', 'prehydrate@example.com')
    await preHydratePage.fill('#sms-consent-phone', '+1 415 555 0177')
    await preHydratePage.locator('#sms-consent-phone').press('Enter')
    await preHydratePage.getByTestId('sms-consent-submit').click({ force: true })
    await preHydratePage.waitForTimeout(300)

    assert.equal(upstreamCalls.length, 0)
    assert.equal(new URL(preHydratePage.url()).search, '')

    // Release JS chunks; once hydrated, form submits cleanly via JSON POST
    releaseJs()
    await preHydratePage
      .locator('form[data-testid="sms-consent-form"][data-hydrated="true"]')
      .waitFor()
    assert.equal(
      await preHydratePage.getByTestId('sms-consent-submit').isDisabled(),
      false
    )
    // Controlled React state starts empty upon hydration; fill & submit normally
    await preHydratePage.fill('#sms-consent-first-name', 'PostHydrateFirst')
    await preHydratePage.fill('#sms-consent-last-name', 'PostHydrateLast')
    await preHydratePage.fill('#sms-consent-email', 'posthydrate@example.com')
    await preHydratePage.getByTestId('sms-consent-submit').click()
    await preHydratePage.getByTestId('sms-consent-success').waitFor()
    assert.equal(upstreamCalls.length, 1)

    const allPrePostUrls = [...preHydrateUrls, preHydratePage.url()]
    for (const sensitive of [
      'PreHydrateFirst',
      'PreHydrateLast',
      'PostHydrateFirst',
      '555',
      'prehydrate@example.com',
      'posthydrate@example.com',
    ]) {
      for (const recordedUrl of allPrePostUrls) {
        assert.equal(
          recordedUrl.includes(sensitive),
          false,
          `Hydration-window URL leaked PII (${sensitive}): ${recordedUrl}`
        )
      }
    }
  })

  it('recovers valid X-Real-IP through real Next.js server when loopback X-Forwarded-For is synthesized', async () => {
    upstreamCalls = []
    nextUpstreamBehavior = { mode: 'normal' }

    const res = await fetch(`${origin}/shop/api/sms-consent`, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Real-IP': '203.0.113.88',
      },
      body: JSON.stringify({
        first_name: 'Proxy',
        last_name: 'Test',
        email: 'proxy@example.com',
        phone: null,
        sms_consent: false,
        terms_accepted: true,
        sms_form_version: SMS_CONSENT_COPY_VERSION,
        source_url: '/sms-consent',
        company: '',
      }),
    })

    assert.equal(res.status, 201)
    assertPrivacyHeaders(res)
    assert.equal(upstreamCalls.length, 1)
    assert.equal(upstreamCalls[0].headers['x-forwarded-for'], '203.0.113.88')
    assert.equal(upstreamCalls[0].headers['x-real-ip'], '203.0.113.88')
  })

  it('supports keyboard Tab focus traversal (skipping hidden honeypot) and clean 390px mobile layout', async (t) => {
    const page = await openConsentPage(
      t,
      { width: 390, height: 844 },
      { mobile: true }
    )

    await assertZeroBackdropAndNoOverflow(page, 'mobile-390')

    if (captureScreenshots) {
      await page.screenshot({
        path: '/tmp/item307-sms-consent-mobile.png',
        fullPage: true,
      })
    }

    // Start focus at First name and Tab through every interactive control in the form
    await page.locator('#sms-consent-first-name').focus()
    const visitedIds: string[] = []
    for (let step = 0; step < 12; step += 1) {
      const active = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        return {
          id: el?.id || '',
          name: el?.getAttribute('name') || '',
          testId: el?.getAttribute('data-testid') || '',
          tag: el?.tagName.toLowerCase() || '',
        }
      })
      visitedIds.push(active.id || active.testId || active.tag)
      assert.notEqual(
        active.name,
        'company',
        'Keyboard Tab must skip hidden honeypot company field'
      )
      if (active.testId === 'sms-consent-submit') break
      await page.keyboard.press('Tab')
    }

    assert.ok(visitedIds.includes('sms-consent-first-name'))
    assert.ok(visitedIds.includes('sms-consent-last-name'))
    assert.ok(visitedIds.includes('sms-consent-email'))
    assert.ok(visitedIds.includes('sms-consent-phone'))
    assert.ok(visitedIds.includes('sms-consent-sms-opt-in'))
    assert.ok(visitedIds.includes('sms-consent-submit'))
  })
})
