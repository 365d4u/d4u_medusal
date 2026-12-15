import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import { resetBffRefreshStateForTests } from '../src/lib/bff-auth.ts'
import { handleNewsletterSubscribe } from '../src/lib/newsletter-bff.ts'
import {
  buildFeedbackLoginHref,
  resolveFeedbackSubmissionReceipt,
} from '../src/lib/pdp-reviews-qa.ts'
import {
  handleDiscussionSubmit,
  handleReviewMediaUpload,
  handleReviewVideoUpload,
  handleStoreReviewSubmit,
} from '../src/lib/shop-feedback-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SCREENSHOT_PATH =
  '/Users/wilson/Library/Application Support/orca/chat-scratch/74d5bf378e7ce305ff78f7f14bff3748/item243-w2-feedback-auth-ui.png'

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

describe('Item 243 Wave 2: BFF Mandatory Customer Auth, Rate-Limit & Newsletter IP Unit Tests', () => {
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
      new Request('https://www.365d4u.com/shop/api/reviews', {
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

    const resMedia = await handleReviewMediaUpload(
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
    assert.equal(resMedia.status, 401)
    assert.deepEqual(await resMedia.json(), {
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })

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

  it('forwards Bearer token, allows omitted email/name, passes through pending moderation status, and refreshes expired access tokens', async () => {
    const seenAuthHeaders: string[] = []
    const seenBodies: Record<string, unknown>[] = []
    let feedbackAttempt = 0

    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

    const res = await handleStoreReviewSubmit(
      new Request('https://www.365d4u.com/account/api/reviews', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: 'd4u_cust_at=expired_at; d4u_cust_rt=valid_rt_123; d4u_cust_did=valid_device_id_1234567890',
        },
        body: JSON.stringify({
          rating: 5,
          content: 'Craftsmanship is unreal and arrived ahead of schedule.',
        }),
      }),
      {
        env: TEST_ENV,
        fetchImpl: async (url, init) => {
          const u = String(url)
          if (u.endsWith('/store/account/auth/refresh')) {
            return new Response(
              JSON.stringify({
                access_token: 'fresh_at_456',
                refresh_token: 'fresh_rt_456',
                expires_in: 900,
                refresh_expires_at: futureIso,
                customer: { id: 'cust_1', email: 'marcus@example.com' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          if (u.endsWith('/store/feedback')) {
            feedbackAttempt += 1
            seenAuthHeaders.push(new Headers(init?.headers).get('authorization') ?? '')
            seenBodies.push(JSON.parse(String(init?.body ?? '{}')))
            if (feedbackAttempt === 1) {
              return new Response(JSON.stringify({ message: 'Unauthorized' }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
              })
            }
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

    assert.equal(res.status, 200)
    assert.deepEqual(seenAuthHeaders, ['Bearer expired_at', 'Bearer fresh_at_456'])
    assert.equal('email' in seenBodies[1], false)
    assert.equal('name' in seenBodies[1], false)
    assert.equal(seenBodies[1].type, 'review')
    assert.equal(seenBodies[1].rating, 5)
    const setCookies = res.headers.getSetCookie()
    assert.ok(setCookies.some((c) => c.startsWith('d4u_cust_at=fresh_at_456;') && c.includes('Path=/account')))

    const json = (await res.json()) as {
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

    const media429 = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/account/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
          Cookie: authCookie,
        },
        body: PNG_HEADER,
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

    const media401 = await handleReviewMediaUpload(
      new Request('https://www.365d4u.com/account/api/review-media', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/octet-stream',
          Cookie: authCookie,
        },
        body: PNG_HEADER,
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

  it('allows /customer-says and /product/<handle>?discussion_page=N in sanitizeAccountNextPath and enforces zero backdrop-blur in feedback UI', () => {
    assert.equal(sanitizeAccountNextPath('/customer-says'), '/customer-says')
    assert.equal(
      sanitizeAccountNextPath('/customer-says?rating=5&sort=rating_desc&page=2'),
      '/customer-says?rating=5&sort=rating_desc&page=2'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/cuban-chain?discussion_page=2'),
      '/product/cuban-chain?discussion_page=2'
    )
    assert.equal(sanitizeAccountNextPath('/customer-says?evil=1'), '/account')
    assert.equal(sanitizeAccountNextPath('/product/cuban-chain?evil=1'), '/account')
    assert.equal(
      buildFeedbackLoginHref('/customer-says?rating=5'),
      '/account/login?next=%2Fcustomer-says%3Frating%3D5'
    )

    assert.equal(
      resolveFeedbackSubmissionReceipt({ status: 'pending', requires_approval: true }, 'review').status,
      'pending'
    )
    assert.equal(
      resolveFeedbackSubmissionReceipt({ status: 'approved', requires_approval: false }, 'question').status,
      'approved'
    )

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
})

describe('Item 243 Wave 2: Real Next.js + Playwright Chromium Auth Gate, Pending Moderation & Draft Preservation E2E', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let origin = ''

  const PRODUCT_HANDLE = 'item243-cuban-chain'
  const PRODUCT_ID = 'prod_item243_chain'
  const LIVE_ACCESS_TOKEN = 'item243_live_customer_at'
  const LIVE_REFRESH_TOKEN = 'item243_live_customer_rt'

  let feedbackMode: 'pending' | 'approved' | 'rate_limit_429' | 'expired_401' = 'pending'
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
    total: 1,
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
        children: [],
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
          res.end(
            JSON.stringify({
              access_token: LIVE_ACCESS_TOKEN,
              refresh_token: LIVE_REFRESH_TOKEN,
              expires_in: 900,
              refresh_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
              customer: {
                id: 'cust_243',
                email: 'marcus@example.com',
                first_name: 'Marcus',
                last_name: 'Cole',
              },
            })
          )
          return
        }

        if (url.pathname === '/store/account/profile' && req.method === 'GET') {
          if (req.headers.authorization === `Bearer ${LIVE_ACCESS_TOKEN}`) {
            res.end(
              JSON.stringify({
                id: 'cust_243',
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

        if (url.pathname === '/store/account/auth/refresh' && req.method === 'POST') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'SESSION_REVOKED', message: 'Session revoked.' }))
          return
        }

        if (url.pathname === '/store/review-media' && req.method === 'POST') {
          recordedMediaCalls.push({ auth: req.headers.authorization ?? null })
          if (req.headers.authorization !== `Bearer ${LIVE_ACCESS_TOKEN}`) {
            res.statusCode = 401
            res.end(JSON.stringify({ message: 'Please sign in to submit a review or question.' }))
            return
          }
          res.end(
            JSON.stringify({
              url: 'https://img.365d4u.com/wp-content/uploads/uploaded-243.png',
              type: 'image',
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

          if (
            feedbackMode === 'expired_401' ||
            req.headers.authorization !== `Bearer ${LIVE_ACCESS_TOKEN}`
          ) {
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

    // Omit APP_ORIGIN/NEXT_PUBLIC_SITE_URL so local loopback smoke mode matches ephemeral port cleanly.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item243',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item243',
      STOREFRONT_COOKIE_SECRET: 'item243_test_secret_at_least_32_characters_long',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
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
  })

  beforeEach(() => {
    feedbackMode = 'pending'
    recordedFeedbackCalls = []
    recordedMediaCalls = []
  })

  async function createIsolatedPage(viewport: { width: number; height: number }): Promise<{
    page: Page
    pageErrors: string[]
    consoleErrors: string[]
    close: () => Promise<void>
  }> {
    const context = await browser!.newContext({ baseURL: origin, viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    )
    await page.route('**/*', (route) => {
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
    return { page, pageErrors, consoleErrors, close: () => context.close() }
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

  it('shows monochrome Sign-In Gate on /customer-says & /product/[handle] for guests (desktop 1440x900 & mobile 390x844), blocks anonymous uploads/posts, and captures screenshot', async () => {
    for (const [label, viewport] of [
      ['desktop', { width: 1440, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
    ] as const) {
      const session = await createIsolatedPage(viewport)
      try {
        const { page } = session

        // 1. /customer-says?rating=5
        await page.goto('/customer-says?rating=5', { waitUntil: 'load' })
        const writeBtn = page.locator('[data-customer-says-write-review-trigger="true"]')
        await writeBtn.waitFor({ state: 'visible' })
        await writeBtn.click()

        const authGate = page.locator('[data-feedback-auth-gate="true"]')
        await authGate.waitFor({ state: 'visible' })
        const cta = page.locator('[data-feedback-auth-cta="true"]')
        assert.equal((await cta.textContent())?.trim(), 'Sign In / Create Account')
        assert.equal(
          await cta.getAttribute('href'),
          '/account/login?next=%2Fcustomer-says%3Frating%3D5'
        )
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"] input[type="file"]').count(), 0)
        assert.equal(await page.locator('[data-pdp-write-review-modal="true"] textarea').count(), 0)
        await assertCleanVisualInvariants(page, `${label} /customer-says auth gate`)

        if (label === 'desktop') {
          await page.waitForTimeout(260)
          await mkdir(path.dirname(SCREENSHOT_PATH), { recursive: true })
          await page.screenshot({
            path: SCREENSHOT_PATH,
            fullPage: false,
            animations: 'disabled',
          })
        }

        // Escape closes modal and restores focus to Write a Review button
        await page.keyboard.press('Escape')
        await page.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })
        await page.waitForFunction(
          () =>
            document.activeElement?.getAttribute(
              'data-customer-says-write-review-trigger'
            ) === 'true'
        )

        // 2. /product/[handle] Write a Review + Ask a Question + Reply
        await page.goto(`/product/${PRODUCT_HANDLE}`, { waitUntil: 'load' })
        const section = page.locator('main [data-pdp-reviews-qa-section="true"]')
        await section.waitFor({ state: 'visible' })

        await section.locator('[data-pdp-write-review-trigger="true"]').click()
        await page.locator('[data-feedback-auth-gate="true"]').waitFor({ state: 'visible' })
        assert.equal(
          await page.locator('[data-feedback-auth-cta="true"]').getAttribute('href'),
          `/account/login?next=%2Fproduct%2F${PRODUCT_HANDLE}`
        )
        await assertCleanVisualInvariants(page, `${label} PDP review auth gate`)
        await page.keyboard.press('Escape')

        await section.locator('[data-pdp-tab="qa"]').click()
        await section.locator('[data-pdp-ask-question-trigger="true"]').click()
        await page.locator('[data-feedback-auth-gate="true"]').waitFor({ state: 'visible' })
        assert.equal(await page.locator('[data-pdp-qa-modal="true"] input[type="file"]').count(), 0)
        await assertCleanVisualInvariants(page, `${label} PDP Q&A auth gate`)
        await page.keyboard.press('Escape')

        await section.locator('[data-pdp-qa-reply-trigger="true"]').first().click()
        await page.locator('[data-feedback-auth-gate="true"]').waitFor({ state: 'visible' })
        await page.keyboard.press('Escape')

        assert.equal(recordedFeedbackCalls.length, 0, 'Zero anonymous feedback writes allowed')
        assert.equal(recordedMediaCalls.length, 0, 'Zero anonymous media uploads allowed')
        assert.deepEqual(session.pageErrors, [])
        assert.deepEqual(session.consoleErrors, [])
      } finally {
        await session.close()
      }
    }
  })

  it('authenticates via real Path=/account HttpOnly cookies, submits email-free review & Q&A with pending moderation receipt without spoofing public lists', async () => {
    const session = await createIsolatedPage({ width: 1440, height: 900 })
    try {
      const { page } = session

      // Establish real Path=/account HttpOnly customer session cookies through the real BFF login route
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

      // 1. Submit Store Review on /customer-says with real PNG upload + no email input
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

      // Honest pending moderation receipt shown inside modal
      const receipt = page.locator('[data-pdp-write-review-modal="true"] [data-feedback-moderation-receipt="pending"]')
      await receipt.waitFor({ state: 'visible' })
      const receiptText = (await receipt.textContent()) ?? ''
      assert.ok(receiptText.includes('Submitted for review'))
      assert.ok(receiptText.includes('once approved'))
      await assertCleanVisualInvariants(page, 'desktop pending review receipt')

      await page.locator('[data-feedback-receipt-done="true"]').click()
      await page.locator('[data-pdp-write-review-modal="true"]').waitFor({ state: 'hidden' })

      // Page-level confirmation banner stays visible while pending review is NOT inserted into public grid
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

      // 2. Submit Product Question on /product/[handle]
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

  it('preserves user draft on 429 rate-limit and mid-session 401 expiry with clear re-auth prompt', async () => {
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

      await page.locator('[data-customer-says-write-review-trigger="true"]').click()
      await page.locator('#pdp-review-content').waitFor({ state: 'visible' })

      const draftText = 'My carefully written review draft that must survive 429 and 401.'
      await page.locator('#pdp-review-content').fill(draftText)

      // 1. Trigger 429 -> clear error message & draft intact
      feedbackMode = 'rate_limit_429'
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      const alert429 = page.locator('[data-pdp-write-review-modal="true"] [role="alert"]')
      await alert429.waitFor({ state: 'visible' })
      assert.ok(((await alert429.textContent()) ?? '').includes('Too many submissions'))
      assert.equal(await page.locator('#pdp-review-content').inputValue(), draftText)

      // 2. Trigger mid-session 401 -> inline re-auth prompt with login link & draft intact
      feedbackMode = 'expired_401'
      await page.locator('[data-pdp-write-review-modal="true"] button[type="submit"]').click()
      const reauthAlert = page.locator('[data-feedback-reauth-alert="true"]')
      await reauthAlert.waitFor({ state: 'visible' })
      assert.equal(
        await page.locator('[data-feedback-reauth-cta="true"]').getAttribute('href'),
        '/account/login?next=%2Fcustomer-says'
      )
      assert.equal(
        await page.locator('#pdp-review-content').inputValue(),
        draftText,
        'User draft must be preserved after mid-session 401'
      )

      assert.deepEqual(session.pageErrors, [])
    } finally {
      await session.close()
    }
  })
})
