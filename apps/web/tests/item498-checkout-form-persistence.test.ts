import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  handleAccountLogout,
  handlePublicAuthIssue,
} from '../src/lib/bff-auth.ts'
import {
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  RECEIPT_COOKIE_MAX_AGE_SECONDS,
  RECEIPT_COOKIE_NAME,
  buildCookieTimestamps,
  handleCartDelete,
  signStorefrontCookieValue,
} from '../src/lib/cart-checkout-bff.ts'
import {
  DRAFT_DEPOSIT_BRIEF_LIMITS,
  checkoutDraftStorageKey,
  pruneCheckoutDraftIndices,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  saveCheckoutDraftWithResult,
  scheduleNextExpiryCleanup,
  sha256HexSync,
} from '../src/lib/checkout-draft.ts'
import { handleCheckoutDraft } from '../src/lib/checkout-draft-bff.ts'
import {
  CART_DRAFT_COOKIE,
  DRAFT_COOKIE,
  DRAFT_GEN_COOKIE,
  clearDraftOnAuthChange,
} from '../src/lib/checkout-draft-cookie.ts'
import { SELF_SERVE_DEPOSIT_LIMITS } from '../src/lib/self-serve-deposit.ts'
import { inspectDraft } from './checkout-draft-assertions.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const TEST_COOKIE_SECRET = 'item498_test_secret_at_least_32_characters_long'
const DEPOSIT_HANDLE = 'baguette-block-cuban-chain'
const LAZY_DEPOSIT_CARD_TOKEN = 'ITEM498LazyDepositCardToken0123456789abcdef'
const CARD_TOKEN_A = 'tok_item498_card_A_0123456789ABCDEF'
const CARD_TOKEN_B = 'tok_item498_card_B_9876543210FEDCBA'
const CARD_TOKEN_MATCH = 'tok_item498_match_email_0123456789AB'
const CARD_TOKEN_EXPIRING = 'tok_item498_expiring_0123456789ABCDE'
const INVOICE_TOKEN_A = 'inv_4ape.dlltXvAz9fcGwy6rU7fxZTE-'
const INVOICE_TOKEN_B = 'inv_4apf.dlltXvAz9fcGwy6rU7fxZTE-'
const INVOICE_TOKEN_404 = 'inv_4apg.dlltXvAz9fcGwy6rU7fxZTE-'
const PAYIT_KEY_A = 'wc_order_F2ab7F2ab71Zz'
const VALID_DEVICE_ID = 'dev_item498_1234567890abcdef12345678'

const FULL_POLICY_METHODS = [
  { id: 'pp_paypal_paypal', label: 'PayPal', enabled: true },
  { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', enabled: true },
  { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', enabled: true },
  { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Klarna', enabled: true },
  { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', enabled: true },
]

const FIVE_CHANNEL_CARD_POLICY = {
  methods: {
    paypal_ppcp: { enabled: true },
    ocean_card: { enabled: true },
    ocean_applepay: { enabled: true },
    klarna: { enabled: true },
    afterpay: { enabled: true },
  },
  ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
  applepay_hosted: false,
  ocean_sandbox: false,
  ocean: { enabled: true, threshold: 1000, currency: 'usd' },
  installment_currencies: ['USD'],
  installment_countries: ['US'],
}

const DEPOSIT_PRODUCT = {
  id: 'prod_item498_cuban',
  sales_channel_id: 'sc_default',
  region_id: 'reg_usd',
  handle: DEPOSIT_HANDLE,
  title: 'Baguette block cuban chain',
  subtitle: 'Custom 14K Solid Gold Cuban Chain',
  thumbnail: '/brand/365d4u-wordmark-black.svg',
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
  custom_pricing: {
    pricing_mode: 'custom_quote',
    deposit_cents: 10000,
    estimated_total_min_cents: 120000,
    estimated_total_max_cents: 180000,
    currency_code: 'usd',
    self_serve_deposit_enabled: true,
  },
  in_stock: false,
  sale: null,
  rating_avg: 5,
  review_count: 14,
  favorites_count: 25,
  category_handles: ['high-custom'],
  created_at: '2026-12-20T00:00:00.000Z',
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

function makeSignedCartCookieValue(cartId: string, secret = TEST_COOKIE_SECRET, nowMs = Date.now()): string {
  return signStorefrontCookieValue(
    CART_COOKIE_NAME,
    {
      cart_id: cartId,
      sales_channel_id: 'sc_default',
      attempt_epoch: 0,
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    },
    secret
  )
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, String(value))
    },
  }
}

function gate() {
  let release!: () => void
  return { wait: new Promise<void>((resolve) => { release = resolve }), release }
}

describe('Item 498 Unit: SHA-256 sync key isolation, P1/P2 BFF enforcement, and TTL sweep', () => {
  const origin = 'https://www.365d4u.com'
  const env = {
    NODE_ENV: 'production',
    APP_ORIGIN: origin,
    STOREFRONT_COOKIE_SECRET: 's'.repeat(48),
    MEDUSA_BACKEND_URL: 'https://medusa.example.test',
    MEDUSA_PUBLISHABLE_KEY: 'pk_item498_unit',
  }
  const shipping = {
    first_name: 'Wilson',
    last_name: 'Boss',
    address_1: '725 Fifth Avenue',
    address_2: 'Suite 1200',
    city: 'New York',
    province: 'NY',
    country_code: 'US',
    postal_code: '10022',
    phone: '+12125550194',
  }
  const billing = {
    first_name: 'Maya',
    last_name: 'Lin',
    address_1: '350 Madison Ave',
    address_2: '',
    city: 'New York',
    province: 'NY',
    country_code: 'US',
    postal_code: '10017',
    phone: '+12125550199',
  }
  const contact = {
    email: '1boss@gmail.com',
    shipping,
    sameAddress: false,
    billing,
  }

  function makeReq(body: object, cookie = '', extraHeaders: Record<string, string> = {}) {
    return new Request(origin + '/pay/api/checkout-draft', {
      method: 'POST',
      headers: {
        origin,
        cookie,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    })
  }

  it('matches node:crypto SHA-256, aligns deposit brief limits to 1000 code points (P2-2), and sweeps all expired entries without skipping (P2-1)', () => {
    for (const sample of ['', 'abc', `card:${CARD_TOKEN_A}`, `invoice:${INVOICE_TOKEN_A}`, 'a'.repeat(120)]) {
      const expected = createHash('sha256').update(sample).digest('hex')
      assert.equal(sha256HexSync(sample), expected)
    }
    assert.deepEqual(DRAFT_DEPOSIT_BRIEF_LIMITS, SELF_SERVE_DEPOSIT_LIMITS)
    assert.equal(DRAFT_DEPOSIT_BRIEF_LIMITS.notes, 1000)

    const cardKeyA = checkoutDraftStorageKey('card', CARD_TOKEN_A)
    const cardKeyB = checkoutDraftStorageKey('card', CARD_TOKEN_B)
    const invKeyA = checkoutDraftStorageKey('invoice', INVOICE_TOKEN_A)
    assert.notEqual(cardKeyA, cardKeyB)
    assert.ok(!cardKeyA.includes(CARD_TOKEN_A), 'storage key must never include raw card token')
    assert.ok(!invKeyA.includes(INVOICE_TOKEN_A), 'storage key must never include raw invoice token')

    // P2-1: 12 expired + 1 live entry must leave ONLY the 1 live entry (no skipped expired items)
    const storage = createMemoryStorage()
    const nowMs = 1_700_000_000_000
    for (let i = 0; i < 12; i++) {
      const k = checkoutDraftStorageKey('card', `tok_expired_${String(i).padStart(8, '0')}`)
      storage.setItem(k, JSON.stringify({ nonce: `${String(i).padStart(2, '0')}${'a'.repeat(41)}`, exp: nowMs - 1000 }))
    }
    const freshKey = checkoutDraftStorageKey('card', 'tok_live_00000001')
    storage.setItem(freshKey, JSON.stringify({ nonce: 'b'.repeat(43), exp: nowMs + 600_000 }))
    pruneCheckoutDraftIndices(storage, nowMs)
    assert.equal(storage.length, 1)
    assert.ok(storage.getItem(freshKey))

    // Also caps at 12 newest live entries when 16 live entries exist
    for (let i = 0; i < 15; i++) {
      const k = checkoutDraftStorageKey('card', `tok_live_${String(i + 2).padStart(8, '0')}`)
      storage.setItem(k, JSON.stringify({ nonce: `${String(i).padStart(2, '0')}${'c'.repeat(41)}`, exp: nowMs + 100_000 + i * 1000 }))
    }
    pruneCheckoutDraftIndices(storage, nowMs)
    assert.equal(storage.length, 12)
  })

  it('enforces nonce-bound multi-read, strict cart signed cookie, deposit product check, in-flight clear revocation, transient upstream recovery, and strict proxy host checks (P1-1, P1-2, P2-3, P2-4)', async () => {
    const longNotes = 'B'.repeat(800)
    const meta = {
      provider: 'klarna',
      orderNote: 'Please include gift box',
      includeNote: true,
      depositBrief: {
        metal_preference: '14K Yellow Gold',
        size_note: '20 in',
        preferred_contact: 'WhatsApp',
        notes: longNotes,
      },
    }

    // P2-4: Valid local loopback reverse proxy with single canonical X-Forwarded-Host -> 200
    const saveRes = await handleCheckoutDraft(
      new Request('http://127.0.0.1:3001/pay/api/checkout-draft', {
        method: 'POST',
        headers: {
          origin,
          host: '127.0.0.1:3001',
          'x-forwarded-host': 'www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact, meta }),
      }),
      { env }
    )
    assert.equal(saveRes.status, 200)
    const { nonce } = (await saveRes.json()) as { nonce: string; exp: number }
    const setCookie = saveRes.headers.get('set-cookie')!
    assert.ok(setCookie.startsWith(DRAFT_COOKIE + '='))
    const cookie = setCookie.split(';')[0]
    assert.doesNotMatch(cookie, /1boss|Fifth|Wilson|Maya|gift box|14K|BBBB/i)

    // P2-4: Reject arbitrary Host + X-Forwarded-Host, multi-value X-Forwarded-Host, and conflicting X-Forwarded-Host
    for (const badHeaders of [
      { host: 'arbitrary.evil.test', 'x-forwarded-host': 'www.365d4u.com' },
      { host: '127.0.0.1:3001', 'x-forwarded-host': 'www.365d4u.com, evil.test' },
      { host: 'www.365d4u.com', 'x-forwarded-host': 'evil.test' },
    ]) {
      const badProxy = await handleCheckoutDraft(
        new Request('http://127.0.0.1:3001/pay/api/checkout-draft', {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json', ...badHeaders },
          body: JSON.stringify({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
        }),
        { env }
      )
      assert.equal(badProxy.status, 403)
    }

    // Rejects any sensitive card fields inside meta
    for (const badField of ['card_number', 'cvv', 'expiry', 'payment_token']) {
      const badMetaRes = await handleCheckoutDraft(
        makeReq({
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN_A,
          contact,
          meta: { ...meta, [badField]: '4111111111111111' },
        }),
        { env }
      )
      assert.equal(badMetaRes.status, 400)
    }

    const openFetch: typeof fetch = async () =>
      Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })

    // P1-1: Missing nonce or wrong nonce rejected with 204 and does NOT destroy owner's cookie
    const noNonceRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A }, cookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(noNonceRes.status, 204)
    assert.equal(noNonceRes.headers.get('set-cookie'), null)

    const wrongNonceRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: 'Z'.repeat(43) }, cookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(wrongNonceRes.status, 204)
    assert.equal(wrongNonceRes.headers.get('set-cookie'), null)

    // Multiple reads with exact matching nonce succeed (preserving 800-char notes!)
    for (let i = 0; i < 2; i++) {
      const readRes = await handleCheckoutDraft(
        makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce }, cookie),
        { env, fetchImpl: openFetch }
      )
      assert.equal(readRes.status, 200)
      const body = (await readRes.json()) as { email: string; meta: typeof meta }
      assert.equal(body.email, contact.email)
      assert.equal(body.meta.depositBrief.notes.length, 800)
    }

    // P1-1: Independent worker module instance (empty in-memory grants/revocation Maps)
    // can still read repeatedly with the same secret + matching nonce (cross-process durable).
    const worker2 = (await import(
      new URL('../src/lib/checkout-draft-bff.ts?worker2=1', import.meta.url).href
    )) as typeof import('../src/lib/checkout-draft-bff.ts')
    const crossProcRead = await worker2.handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce }, cookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(crossProcRead.status, 200)
    const crossProcBody = (await crossProcRead.json()) as { email: string }
    assert.equal(crossProcBody.email, contact.email)

    // Different card target gets 204 without leaking or deleting Card A's cookie
    const wrongTargetRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_B, nonce }, cookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(wrongTargetRes.status, 204)
    assert.equal(wrongTargetRes.headers.get('set-cookie'), null)

    // P2-3: Ambiguous clear (target without kind) rejected with 400; wrong scoped clear keeps cookie
    assert.equal(
      (await handleCheckoutDraft(makeReq({ action: 'clear', target: CARD_TOKEN_A }, cookie), { env })).status,
      400
    )
    const clearWrongRes = await handleCheckoutDraft(
      makeReq({ action: 'clear', kind: 'card', target: CARD_TOKEN_B }, cookie),
      { env }
    )
    assert.equal(clearWrongRes.status, 204)
    assert.equal(clearWrongRes.headers.get('set-cookie'), null)

    // P1-1: Replaced cookie ciphertext cannot be replayed, and does NOT emit Max-Age=0 over the newer cookie
    const save2Res = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }, cookie),
      { env }
    )
    assert.equal(save2Res.status, 200)
    const save2Body = (await save2Res.json()) as { nonce: string }
    const cookie2 = save2Res.headers.get('set-cookie')!.split(';')[0]
    const replayOld = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce }, cookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(replayOld.status, 204)
    assert.equal(replayOld.headers.get('set-cookie'), null)

    // P1-1: In-flight read paused on upstream while clear executes -> resumes as 204 + Max-Age=0
    const upstreamStarted = gate()
    const upstreamResume = gate()
    const inFlightRead = handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: save2Body.nonce }, cookie2),
      {
        env,
        fetchImpl: async () => {
          upstreamStarted.release()
          await upstreamResume.wait
          return Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })
        },
      }
    )
    await upstreamStarted.wait
    const clearDuringRead = await handleCheckoutDraft(
      makeReq({ action: 'clear', kind: 'card', target: CARD_TOKEN_A }, cookie2),
      { env }
    )
    assert.equal(clearDuringRead.status, 204)
    assert.match(clearDuringRead.headers.get('set-cookie')!, /Max-Age=0/)
    upstreamResume.release()
    const inFlightResult = await inFlightRead
    assert.equal(inFlightResult.status, 204)
    assert.match(inFlightResult.headers.get('set-cookie')!, /Max-Age=0/)

    // Transient errors preserve both reads and one-time restores.
    for (const badUpstream of [
      async () => new Response('boom', { status: 500 }),
      async () => new Response('{malformed', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      async () => { throw new Error('network timeout') },
    ]) {
      const freshSave = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
        { env }
      )
      const freshNonce = ((await freshSave.json()) as { nonce: string }).nonce
      const freshCookie = freshSave.headers.get('set-cookie')!.split(';')[0]
      const res = await handleCheckoutDraft(
        makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: freshNonce }, freshCookie),
        { env, fetchImpl: badUpstream }
      )
      assert.equal(res.status, 204)
      assert.equal(res.headers.get('set-cookie'), null)
      assert.equal(res.headers.get('x-d4u-draft-preserved'), '1')
      const restore = () => makeReq({ action:'restore',kind:'card',target:CARD_TOKEN_A,nonce:freshNonce },freshCookie)
      const failed = await handleCheckoutDraft(restore(),{ env,fetchImpl:badUpstream })
      assert.equal(failed.headers.get('set-cookie'),null)
      assert.equal(failed.headers.get('x-d4u-draft-preserved'),'1')
      const recovered = await handleCheckoutDraft(restore(),{ env,fetchImpl:async()=>Response.json({
        status:'open',effective_status:'open',expires_at:null,receipt:null,
      }) })
      assert.equal(recovered.status,200)
      assert.equal((await recovered.json()).email,contact.email)
    }

    // P1-2: Card expires WHILE waiting for upstream -> post-fetch now() detects expiry & expires cookie
    let fakeNow = 1_700_000_000_000
    const expSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env, nowMs: () => fakeNow }
    )
    const expNonce = ((await expSave.json()) as { nonce: string }).nonce
    const expCookie = expSave.headers.get('set-cookie')!.split(';')[0]
    const expiresIso = new Date(fakeNow + 10_000).toISOString()
    const crossingRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: expNonce }, expCookie),
      {
        env,
        nowMs: () => fakeNow,
        fetchImpl: async () => {
          fakeNow += 15_000
          return Response.json({ status: 'open', effective_status: 'open', expires_at: expiresIso, receipt: null })
        },
      }
    )
    assert.equal(crossingRes.status, 204)
    assert.match(crossingRes.headers.get('set-cookie')!, /Max-Age=0/)

    // P1-1: Cart draft strictly requires signed d4u_web_cart_v1 cookie matching cart_id
    const cartId = 'cart_item498_unit_01'
    const signedCartCookie = `${CART_COOKIE_NAME}=${encodeURIComponent(makeSignedCartCookieValue(cartId, env.STOREFRONT_COOKIE_SECRET))}`
    const cartSaveNoCookie = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'cart', target: cartId, contact }),
      { env }
    )
    assert.equal(cartSaveNoCookie.status, 204)
    const cartSaveOk = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'cart', target: cartId, contact }, signedCartCookie),
      { env }
    )
    assert.equal(cartSaveOk.status, 200)
    const cartNonce = ((await cartSaveOk.json()) as { nonce: string }).nonce
    const cartDraftCookie = cartSaveOk.headers.get('set-cookie')!.split(';')[0]
    const cartReadOk = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'cart', target: cartId, nonce: cartNonce }, `${cartDraftCookie}; ${signedCartCookie}`),
      { env }
    )
    assert.equal(cartReadOk.status, 200)
    // Missing cart cookie (even with no receipt cookie) MUST reject 204 + Max-Age=0
    const cartReadMissingSigned = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'cart', target: cartId, nonce: cartNonce }, cartDraftCookie),
      { env }
    )
    assert.equal(cartReadMissingSigned.status, 204)
    assert.match(cartReadMissingSigned.headers.get('set-cookie')!, /Max-Age=0/)

    // P1-1: Incomplete product responses preserve the draft until eligibility is known
    const depSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'deposit', target: DEPOSIT_HANDLE, contact }),
      { env }
    )
    const depNonce = ((await depSave.json()) as { nonce: string }).nonce
    const depCookie = depSave.headers.get('set-cookie')!.split(';')[0]
    const depEmptyRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'deposit', target: DEPOSIT_HANDLE, nonce: depNonce }, depCookie),
      { env, fetchImpl: async () => Response.json({}) }
    )
    assert.equal(depEmptyRes.status, 204)
    assert.equal(depEmptyRes.headers.get('set-cookie'),null)
    assert.equal(depEmptyRes.headers.get('x-d4u-draft-preserved'),'1')
    const closed = await handleCheckoutDraft(
      makeReq({ action:'read',kind:'deposit',target:DEPOSIT_HANDLE,nonce:depNonce },depCookie),
      { env,fetchImpl:async()=>new Response(null,{status:404}) }
    )
    assert.match(closed.headers.get('set-cookie')!,/Max-Age=0/)

    // P2-3: DELETE /account/api/cart uses dedicated CART_DRAFT_COOKIE (__Secure-d4u_cart_draft_v1)
    // and NEVER emits DRAFT_COOKIE (__Secure-d4u_checkout_draft_v1), physically isolating card/invoice drafts.
    const delCartNoDraft = await handleCartDelete(
      new Request(origin + '/account/api/cart', { method: 'DELETE', headers: { origin } }),
      { env }
    )
    assert.equal(delCartNoDraft.status, 200)
    assert.equal(
      delCartNoDraft.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_COOKIE}=`)),
      false,
      'DELETE /account/api/cart must NEVER emit DRAFT_COOKIE Max-Age=0'
    )
    assert.ok(
      delCartNoDraft.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${CART_DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')),
      'DELETE /account/api/cart immediately expires dedicated CART_DRAFT_COOKIE'
    )

    const cardDraftForDel = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env }
    )
    const cardCookieForDel = cardDraftForDel.headers.get('set-cookie')!.split(';')[0]
    assert.ok(cardCookieForDel.startsWith(`${DRAFT_COOKIE}=`))
    assert.ok(cartDraftCookie.startsWith(`${CART_DRAFT_COOKIE}=`))
    const delCartWithCardDraft = await handleCartDelete(
      new Request(origin + '/account/api/cart', {
        method: 'DELETE',
        headers: { origin, cookie: `${cardCookieForDel}; ${signedCartCookie}` },
      }),
      { env }
    )
    assert.equal(delCartWithCardDraft.status, 200)
    assert.equal(
      delCartWithCardDraft.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_COOKIE}=`)),
      false,
      'DELETE /account/api/cart must NEVER expire a card draft cookie'
    )

    const delCartWithMatchingCartDraft = await handleCartDelete(
      new Request(origin + '/account/api/cart', {
        method: 'DELETE',
        headers: { origin, cookie: `${cartDraftCookie}; ${signedCartCookie}` },
      }),
      { env }
    )
    assert.equal(delCartWithMatchingCartDraft.status, 200)
    assert.ok(
      delCartWithMatchingCartDraft.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${CART_DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')),
      'DELETE /account/api/cart expires dedicated CART_DRAFT_COOKIE'
    )
    assert.equal(
      delCartWithMatchingCartDraft.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_COOKIE}=`)),
      false,
      'DELETE /account/api/cart must NEVER touch DRAFT_COOKIE'
    )
  })

  it('enforces R3 generation cookie binding, cross-process & same-nonce revocation, restore recheck, corrected email, zlib 1000-CJK/Emoji round-trip, TTL immutability, timer rescheduling, and d4u_auth_session_signal_v1 (P0-1, P1-1, P1-3, P2-1, P2-2)', async () => {
    const openFetch: typeof fetch = async () =>
      Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })

    // 1. P0-1: Independent signed generation cookie __Secure-d4u_draft_gen_v1
    const saveInitial = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env }
    )
    assert.equal(saveInitial.status, 200)
    assert.equal(
      saveInitial.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`)),
      false,
      'save must NEVER write or overwrite __Secure-d4u_draft_gen_v1'
    )
    const initialNonce = ((await saveInitial.json()) as { nonce: string }).nonce
    const initialDraftCookie = saveInitial.headers.get('set-cookie')!.split(';')[0]

    // Logout, login (handlePublicAuthIssue), clearDraftOnAuthChange(res, { env }), and global clear ALL rotate DRAFT_GEN_COOKIE
    const logoutRes = await handleAccountLogout(
      new Request(origin + '/account/api/auth/logout', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: '{}',
      }),
      { env }
    )
    assert.equal(logoutRes.status, 200)
    const logoutGenHeader = logoutRes.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`))
    assert.ok(logoutGenHeader, 'handleAccountLogout must rotate __Secure-d4u_draft_gen_v1')
    assert.match(logoutGenHeader!, /Path=\/pay\/api\/checkout-draft; Max-Age=86400; HttpOnly; Secure; SameSite=Lax$/)
    const rotatedGenCookie = logoutGenHeader!.split(';')[0]

    const loginRes = await handlePublicAuthIssue(
      new Request(origin + '/account/api/auth/password/login', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'new@example.test', password: 'Password123!' }),
      }),
      '/store/account/auth/password/login',
      ['email', 'password'],
      {
        env,
        fetchImpl: async () =>
          Response.json({
            access_token: 'at_new',
            refresh_token: 'rt_new',
            expires_in: 900,
            refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
            customer: { id: 'cus_new', email: 'new@example.test' },
          }),
      }
    )
    assert.equal(loginRes.status, 200)
    assert.ok(
      loginRes.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`)),
      'handlePublicAuthIssue must rotate __Secure-d4u_draft_gen_v1'
    )

    const authWrapped = clearDraftOnAuthChange(
      new Response(null, { headers: { 'Set-Cookie': 'd4u_cust_at=new_tok' } }),
      { env }
    )
    assert.ok(
      authWrapped.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`)),
      'clearDraftOnAuthChange(res, { env }) must rotate __Secure-d4u_draft_gen_v1'
    )

    const globalClearRes = await handleCheckoutDraft(makeReq({ action: 'clear' }), { env })
    assert.equal(globalClearRes.status, 204)
    assert.ok(
      globalClearRes.headers.getSetCookie().some((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`)),
      'global clear without prior draft cookie must still rotate __Secure-d4u_draft_gen_v1'
    )

    // Late save cookie (gen='g0') presented alongside rotated DRAFT_GEN_COOKIE -> 204 + Max-Age=0 on read & restore!
    const lateReadAfterLogout = await handleCheckoutDraft(
      makeReq(
        { action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: initialNonce },
        `${initialDraftCookie}; ${rotatedGenCookie}`
      ),
      { env, fetchImpl: openFetch }
    )
    assert.equal(lateReadAfterLogout.status, 204)
    assert.match(lateReadAfterLogout.headers.get('set-cookie')!, /Max-Age=0/)

    // Tampered DRAFT_GEN_COOKIE is rejected on save and read
    const tamperedGen = `${DRAFT_GEN_COOKIE}=fakegen1234567890.${'x'.repeat(43)}`
    const tamperedSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }, tamperedGen),
      { env }
    )
    assert.equal(tamperedSave.status, 204)
    assert.equal(tamperedSave.headers.get('set-cookie'), null)

    // Saving under the rotated gen cookie works cleanly for subsequent reads
    const postLogoutSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }, rotatedGenCookie),
      { env }
    )
    assert.equal(postLogoutSave.status, 200)
    const postLogoutNonce = ((await postLogoutSave.json()) as { nonce: string }).nonce
    const postLogoutDraftCookie = postLogoutSave.headers.get('set-cookie')!.split(';')[0]
    const postLogoutRead = await handleCheckoutDraft(
      makeReq(
        { action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: postLogoutNonce },
        `${postLogoutDraftCookie}; ${rotatedGenCookie}`
      ),
      { env, fetchImpl: openFetch }
    )
    assert.equal(postLogoutRead.status, 200)

    // 2. P1-1: Same-nonce keepalive replacement during in-flight read does NOT revoke shared nonce or clobber new cookie
    const sharedNonce = 'K'.repeat(43)
    const kaSave1 = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact, nonce: sharedNonce }),
      { env }
    )
    assert.equal(kaSave1.status, 200)
    const kaCookie1 = kaSave1.headers.get('set-cookie')!.split(';')[0]
    const kaReadStarted = gate()
    const kaReadResume = gate()
    const kaReadInFlight = handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: sharedNonce }, kaCookie1),
      {
        env,
        fetchImpl: async () => {
          kaReadStarted.release()
          await kaReadResume.wait
          return Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })
        },
      }
    )
    await kaReadStarted.wait
    const kaSave2 = await handleCheckoutDraft(
      makeReq(
        {
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN_A,
          contact: { ...contact, email: 'updated.keepalive@example.test' },
          nonce: sharedNonce,
        },
        kaCookie1
      ),
      { env }
    )
    assert.equal(kaSave2.status, 200)
    const kaCookie2 = kaSave2.headers.get('set-cookie')!.split(';')[0]
    kaReadResume.release()
    const kaRead1Res = await kaReadInFlight
    assert.equal(kaRead1Res.status, 204)
    assert.equal(
      kaRead1Res.headers.get('set-cookie'),
      null,
      'Stale read of replaced ciphertext must NOT emit Max-Age=0 over newer cookie'
    )
    const kaRead2Res = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: sharedNonce }, kaCookie2),
      { env, fetchImpl: openFetch }
    )
    assert.equal(kaRead2Res.status, 200)
    assert.equal(((await kaRead2Res.json()) as { email: string }).email, 'updated.keepalive@example.test')

    // 3. P1-1: Legacy `restore` re-checks revocation AFTER awaiting checkPayable()
    const restSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env }
    )
    const restNonce = ((await restSave.json()) as { nonce: string }).nonce
    const restCookie = restSave.headers.get('set-cookie')!.split(';')[0]
    const restStarted = gate()
    const restResume = gate()
    const restInFlight = handleCheckoutDraft(
      makeReq({ action: 'restore', kind: 'card', target: CARD_TOKEN_A, nonce: restNonce }, restCookie),
      {
        env,
        fetchImpl: async () => {
          restStarted.release()
          await restResume.wait
          return Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })
        },
      }
    )
    await restStarted.wait
    await handleCheckoutDraft(
      makeReq({ action: 'clear', kind: 'card', target: CARD_TOKEN_A }, restCookie),
      { env }
    )
    restResume.release()
    const restResult = await restInFlight
    assert.equal(restResult.status, 204)
    assert.match(restResult.headers.get('set-cookie')!, /Max-Age=0/)

    // 4. P1-1: REAL separate OS child-process revocation (replace, clear, discard) while child pauses on upstream
    const childModes = ['replace', 'clear', 'discard'] as const
    for (const mode of childModes) {
      const procSave = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
        { env }
      )
      assert.equal(procSave.status, 200)
      const procNonce = ((await procSave.json()) as { nonce: string }).nonce
      const procCookie = procSave.headers.get('set-cookie')!.split(';')[0]

      const childScript = `
        import { handleCheckoutDraft } from ${JSON.stringify(new URL('../src/lib/checkout-draft-bff.ts', import.meta.url).href)};
        const req = new Request(${JSON.stringify(origin + '/pay/api/checkout-draft')}, {
          method: 'POST',
          headers: {
            origin: ${JSON.stringify(origin)},
            cookie: ${JSON.stringify(procCookie)},
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'read', kind: 'card', target: ${JSON.stringify(CARD_TOKEN_A)}, nonce: ${JSON.stringify(procNonce)} }),
        });
        const res = await handleCheckoutDraft(req, {
          env: ${JSON.stringify(env)},
          fetchImpl: async () => {
            process.stdout.write('PAUSED\\n');
            await new Promise((resolve) => process.stdin.once('data', resolve));
            return Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null });
          },
        });
        const text = await res.text();
        process.stdout.write(JSON.stringify({ status: res.status, text, setCookie: res.headers.get('set-cookie') }) + '\\n');
      `
      const child = spawn(
        process.execPath,
        ['--import', './tests/ts-resolve-hook.mjs', '--experimental-strip-types', '--input-type=module', '-e', childScript],
        { cwd: WEB_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }
      )
      let childOut = ''
      const paused = gate()
      child.stdout!.on('data', (d) => {
        childOut += d.toString()
        if (childOut.includes('PAUSED')) paused.release()
      })
      await paused.wait

      // Parent process mutates while child is paused in checkPayable()
      if (mode === 'replace') {
        await handleCheckoutDraft(
          makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact: { ...contact, email: 'replaced@example.test' } }, procCookie),
          { env }
        )
      } else if (mode === 'clear') {
        await handleCheckoutDraft(
          makeReq({ action: 'clear', kind: 'card', target: CARD_TOKEN_A }, procCookie),
          { env }
        )
      } else {
        await handleCheckoutDraft(
          makeReq({ action: 'discard', nonce: procNonce }, procCookie),
          { env }
        )
      }

      child.stdin!.write('GO\n')
      child.stdin!.end()
      await once(child, 'exit')
      const resultLine = childOut.trim().split('\n').pop()!
      const parsedChild = JSON.parse(resultLine) as { status: number; text: string; setCookie: string | null }
      assert.equal(parsedChild.status, 204, `Cross-process in-flight read must return 204 after parent ${mode}`)
      assert.equal(parsedChild.text, '', `Cross-process read after parent ${mode} must leak zero email`)
      if (mode === 'replace') {
        assert.equal(parsedChild.setCookie, null, 'Cross-process replace must not emit Max-Age=0 over new cookie')
      } else {
        assert.match(parsedChild.setCookie || '', /Max-Age=0/)
      }
    }

    // 5. P1-3: A valid draft may include a corrected email
    const matchSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_MATCH, contact }),
      { env }
    )
    const matchNonce = ((await matchSave.json()) as { nonce: string }).nonce
    const matchCookie = matchSave.headers.get('set-cookie')!.split(';')[0]
    const mismatchServerRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_MATCH, nonce: matchNonce }, matchCookie),
      {
        env,
        fetchImpl: async () =>
          Response.json({
            status: 'open',
            effective_status: 'open',
            expires_at: null,
            receipt: null,
            requires_matching_email: true,
            masked_customer_email: 'o***@owner.test',
          }),
      }
    )
    assert.equal(mismatchServerRes.status, 200)
    assert.equal((await mismatchServerRes.json()).email, contact.email)
    assert.equal(mismatchServerRes.headers.get('set-cookie'),null)

    const matchingSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_MATCH, contact: { ...contact, email: 'owner@owner.test' } }),
      { env }
    )
    const matchingNonce = ((await matchingSave.json()) as { nonce: string }).nonce
    const matchingCookie = matchingSave.headers.get('set-cookie')!.split(';')[0]
    const matchingServerRes = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_MATCH, nonce: matchingNonce }, matchingCookie),
      {
        env,
        fetchImpl: async () =>
          Response.json({
            status: 'open',
            effective_status: 'open',
            expires_at: null,
            receipt: null,
            requires_matching_email: true,
            masked_customer_email: 'o***@owner.test',
          }),
      }
    )
    assert.equal(matchingServerRes.status, 200)
    assert.equal(((await matchingServerRes.json()) as { email: string }).email, 'owner@owner.test')

    // 6. P2-1: Unchanged re-save preserves exact exp (0ms shift); real edit extends exp
    let ttlClock = 1_750_000_000_000
    const ttlSave1 = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env, nowMs: () => ttlClock }
    )
    const ttlBody1 = (await ttlSave1.json()) as { nonce: string; exp: number }
    const ttlCookie1 = ttlSave1.headers.get('set-cookie')!.split(';')[0]
    ttlClock += 120_000
    const ttlSaveUnchanged = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact, nonce: ttlBody1.nonce }, ttlCookie1),
      { env, nowMs: () => ttlClock }
    )
    const ttlBodyUnchanged = (await ttlSaveUnchanged.json()) as { nonce: string; exp: number }
    assert.equal(ttlBodyUnchanged.exp, ttlBody1.exp, 'Unchanged re-save must NOT extend TTL exp')
    const ttlCookie2 = ttlSaveUnchanged.headers.get('set-cookie')!.split(';')[0]
    const ttlSaveEdited = await handleCheckoutDraft(
      makeReq(
        {
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN_A,
          contact: { ...contact, email: 'edited.ttl@example.test' },
          nonce: ttlBody1.nonce,
        },
        ttlCookie2
      ),
      { env, nowMs: () => ttlClock }
    )
    const ttlBodyEdited = (await ttlSaveEdited.json()) as { nonce: string; exp: number }
    assert.equal(ttlBodyEdited.exp, ttlClock + 900_000, 'Real edit must extend TTL to now + 900s')

    // 7. P2-2: 1000 distinct Chinese chars AND 1000 distinct 4-byte Emoji + full dual addresses fit < 3800 bytes via zlib
    const cjk1000 = Array.from({ length: 1000 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
    const emoji1000 = Array.from({ length: 1000 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join('')
    for (const [label, notesText] of [
      ['1000 CJK', cjk1000],
      ['1000 Emoji', emoji1000],
    ] as const) {
      const uniMeta = {
        provider: 'klarna',
        depositBrief: {
          metal_preference: '18K Yellow Gold 黄金',
          size_note: '20 inches / 50cm',
          preferred_contact: 'WhatsApp +12125550194',
          notes: notesText,
        },
      }
      const uniSave = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'deposit', target: DEPOSIT_HANDLE, contact, meta: uniMeta }),
        { env }
      )
      assert.equal(uniSave.status, 200, `${label} full deposit form must save with 200`)
      const uniSetCookie = uniSave.headers.get('set-cookie')!
      const uniVal = uniSetCookie.split(';')[0].slice(DRAFT_COOKIE.length + 1)
      assert.ok(uniVal.length <= 3800, `${label} encrypted cookie must stay <= 3800 bytes (got ${uniVal.length})`)
      const uniNonce = ((await uniSave.json()) as { nonce: string }).nonce
      const uniRead = await handleCheckoutDraft(
        makeReq({ action: 'read', kind: 'deposit', target: DEPOSIT_HANDLE, nonce: uniNonce }, uniSetCookie.split(';')[0]),
        {
          env,
          fetchImpl: async () =>
            Response.json({ product: { id: 'prod_1', custom_pricing: { self_serve_deposit_enabled: true } } }),
        }
      )
      assert.equal(uniRead.status, 200)
      const uniBody = (await uniRead.json()) as { email: string; meta: { depositBrief: { notes: string } } }
      assert.equal(uniBody.email, contact.email)
      assert.equal(uniBody.meta.depositBrief.notes, notesText, `${label} must round-trip losslessly`)
    }

    // P2-2: Extreme incompressible overflow must return 204 WITHOUT destroying previous valid draft cookie
    const goodSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env }
    )
    const goodNonce = ((await goodSave.json()) as { nonce: string }).nonce
    const goodCookie = goodSave.headers.get('set-cookie')!.split(';')[0]
    const randomUnicode = (len: number, baseCodePoint: number, span: number) => {
      let s = ''
      let seed = 0x12345678 ^ baseCodePoint ^ len
      for (let i = 0; i < len; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        s += String.fromCodePoint(baseCodePoint + (seed % span))
      }
      return s
    }
    const hugeIncompressibleContact = {
      email: 'overflow@example.test',
      sameAddress: false,
      shipping: {
        first_name: randomUnicode(200, 0x4e00, 0x4000),
        last_name: randomUnicode(200, 0x5000, 0x4000),
        address_1: randomUnicode(500, 0x4e00, 0x5000),
        address_2: randomUnicode(250, 0x6000, 0x3000),
        city: randomUnicode(500, 0x5500, 0x4000),
        province: randomUnicode(200, 0x6500, 0x3000),
        postal_code: randomUnicode(200, 0x7000, 0x2000),
        country_code: 'US',
        phone: randomUnicode(200, 0x7500, 0x2000),
      },
      billing: {
        first_name: randomUnicode(200, 0x4e11, 0x4000),
        last_name: randomUnicode(200, 0x5011, 0x4000),
        address_1: randomUnicode(500, 0x4e22, 0x5000),
        address_2: randomUnicode(250, 0x6022, 0x3000),
        city: randomUnicode(500, 0x5522, 0x4000),
        province: randomUnicode(200, 0x6522, 0x3000),
        postal_code: randomUnicode(200, 0x7022, 0x2000),
        country_code: 'US',
        phone: randomUnicode(200, 0x7522, 0x2000),
      },
    }
    const overflowRes = await handleCheckoutDraft(
      makeReq(
        {
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN_A,
          contact: hugeIncompressibleContact,
          meta: {
            orderNote: randomUnicode(500, 0x1f300, 0x400),
            depositBrief: {
              metal_preference: randomUnicode(100, 0x4e33, 0x3000),
              size_note: randomUnicode(100, 0x5033, 0x3000),
              preferred_contact: randomUnicode(160, 0x5533, 0x3000),
              notes: randomUnicode(1000, 0x1f300, 0x400),
            },
          },
        },
        goodCookie
      ),
      { env }
    )
    assert.equal(overflowRes.status, 204)
    assert.equal(overflowRes.headers.get('set-cookie'), null, 'Overflow must NOT emit Max-Age=0 over prior valid cookie')
    const stillValidAfterOverflow = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: goodNonce }, goodCookie),
      { env, fetchImpl: openFetch }
    )
    assert.equal(stillValidAfterOverflow.status, 200, 'Prior valid cookie must remain readable after overflow save')

    // 8. P0-1 client module check: changing real `d4u_auth_session_signal_v1` blocks restore before & after read
    // and P2-1 timer reschedules after sweeping first batch.
    const prevWindow = (globalThis as Record<string, unknown>).window
    const prevFetch = globalThis.fetch
    const mockSession = createMemoryStorage()
    const mockLocal = createMemoryStorage()
    const keyA = checkoutDraftStorageKey('card', CARD_TOKEN_A)
    try {
      ;(globalThis as Record<string, unknown>).window = {
        sessionStorage: mockSession,
        localStorage: mockLocal,
        opener: null,
      }
      mockLocal.setItem('d4u_auth_session_signal_v1', JSON.stringify({ senderId: 's1', eventId: 'e1' }))
      globalThis.fetch = (async () =>
        Response.json({ nonce: 'N'.repeat(43), exp: Date.now() + 600_000 })) as typeof fetch
      const savedOk = await saveCheckoutDraft('card', CARD_TOKEN_A, contact, () => true)
      assert.equal(savedOk, true)

      // Change the REAL d4u_auth_session_signal_v1 key without dispatching DOM event -> restore MUST return null!
      mockLocal.setItem('d4u_auth_session_signal_v1', JSON.stringify({ senderId: 's2', eventId: 'e2' }))
      let readCallsAfterSignalChange = 0
      globalThis.fetch = (async (_u, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string }
        if (body.action === 'read') readCallsAfterSignalChange += 1
        return Response.json(contact)
      }) as typeof fetch
      const rejectedBySignal = await restoreCheckoutDraft('card', CARD_TOKEN_A)
      assert.equal(rejectedBySignal, null)
      assert.equal(readCallsAfterSignalChange, 0, 'Pre-read authSignal check must block stale restore immediately')

      // Timer reschedules for batch 2 after batch 1 expires
      const nowTimer = Date.now()
      const k1 = checkoutDraftStorageKey('card', 'tok_timer_batch_1_0001')
      const k2 = checkoutDraftStorageKey('card', 'tok_timer_batch_2_0002')
      mockSession.setItem(k1, JSON.stringify({ nonce: 'A'.repeat(43), exp: nowTimer + 80 }))
      mockSession.setItem(k2, JSON.stringify({ nonce: 'B'.repeat(43), exp: nowTimer + 220 }))
      scheduleNextExpiryCleanup(mockSession)
      await new Promise((r) => setTimeout(r, 150))
      assert.equal(mockSession.getItem(k1), null, 'First expiring batch must be pruned')
      assert.ok(mockSession.getItem(k2), 'Second batch must still be live before its expiry')
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(mockSession.getItem(k2), null, 'Rescheduled timer must also prune second expiring batch')
      assert.equal(mockSession.getItem(keyA), null)
    } finally {
      ;(globalThis as Record<string, unknown>).window = prevWindow
      globalThis.fetch = prevFetch
    }
  })

  it('enforces R4 Codex R3 counterexamples: expected_gen_tag guard, 3-process 3200+ concurrent O_APPEND bucket log (0 loss), X-D4U-Draft-Preserved same-nonce index preservation, out-of-order rev=3->rev=2 guard, overflow minRev recovery, and malformed REDIS_URL safety', async () => {
    const { readdir, stat, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const openFetch: typeof fetch = async () =>
      Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })

    // 1. expected_gen_tag guard + verify_gen + cart/card dual cookie expiry on auth change
    const genSave1 = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact, rev: 1 }),
      { env }
    )
    assert.equal(genSave1.status, 200)
    const genSave1Body = (await genSave1.json()) as { nonce: string; exp: number; gen_tag: string }
    assert.match(genSave1Body.gen_tag, /^[0-9a-f]{16}$/)
    assert.equal(genSave1.headers.get('x-d4u-draft-gen-tag'), genSave1Body.gen_tag)

    const logoutResR4 = await handleAccountLogout(
      new Request(origin + '/account/api/auth/logout', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: '{}',
      }),
      { env }
    )
    const logoutCookiesR4 = logoutResR4.headers.getSetCookie()
    assert.ok(logoutCookiesR4.some((c) => c.startsWith(`${DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')))
    assert.ok(logoutCookiesR4.some((c) => c.startsWith(`${CART_DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')))
    const rotatedGenR4 = logoutCookiesR4.find((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`))!.split(';')[0]

    // Saving with stale expected_gen_tag under rotated gen cookie -> 204 + X-D4U-Draft-Gen-Changed: 1 + Max-Age=0
    const staleGenSave = await handleCheckoutDraft(
      makeReq(
        {
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN_A,
          contact: { ...contact, email: 'stale.resurrect@example.test' },
          rev: 2,
          expected_gen_tag: genSave1Body.gen_tag,
        },
        rotatedGenR4
      ),
      { env }
    )
    assert.equal(staleGenSave.status, 204)
    assert.equal(staleGenSave.headers.get('x-d4u-draft-gen-changed'), '1')
    const staleGenSetCookies = staleGenSave.headers.getSetCookie()
    assert.ok(staleGenSetCookies.some((c) => c.startsWith(`${DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')))
    assert.ok(staleGenSetCookies.some((c) => c.startsWith(`${CART_DRAFT_COOKIE}=;`) && c.includes('Max-Age=0')))

    // verify_gen rejects stale gen_tag with X-D4U-Draft-Gen-Changed: 1 and accepts current gen_tag with 200
    const verifyStale = await handleCheckoutDraft(
      makeReq({ action: 'verify_gen', expected_gen_tag: genSave1Body.gen_tag }, rotatedGenR4),
      { env }
    )
    assert.equal(verifyStale.status, 204)
    assert.equal(verifyStale.headers.get('x-d4u-draft-gen-changed'), '1')

    const freshAfterLogout = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact, rev: 1 }, rotatedGenR4),
      { env }
    )
    assert.equal(freshAfterLogout.status, 200)
    const freshGenTag = ((await freshAfterLogout.json()) as { gen_tag: string }).gen_tag
    assert.notEqual(freshGenTag, genSave1Body.gen_tag)
    const verifyFresh = await handleCheckoutDraft(
      makeReq({ action: 'verify_gen', expected_gen_tag: freshGenTag }, rotatedGenR4),
      { env }
    )
    assert.equal(verifyFresh.status, 200)

    // 2. Same-cookie out-of-order save (rev=3 arrives BEFORE rev=2 carrying identical old cookie C1)
    const oooEnv = { ...env, CHECKOUT_DRAFT_REVOCATION_DIR: await mkdtemp(path.join(tmpdir(), 'd4u-r4-ooo-')), REDIS_URL: '' }
    try {
      const oooNonce = 'R'.repeat(43)
      const oooSave1 = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact: { ...contact, email: 'rev1@example.test' }, nonce: oooNonce, rev: 1 }),
        { env: oooEnv }
      )
      assert.equal(oooSave1.status, 200)
      const oooCookie1 = oooSave1.headers.get('set-cookie')!.split(';')[0]

      // rev=3 arrives FIRST carrying C1
      const oooSave3 = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact: { ...contact, email: 'rev3@example.test' }, nonce: oooNonce, rev: 3 }, oooCookie1),
        { env: oooEnv }
      )
      assert.equal(oooSave3.status, 200)
      const oooCookie3 = oooSave3.headers.get('set-cookie')!.split(';')[0]

      // rev=2 arrives SECOND carrying the SAME old C1 -> rejected 204 + X-D4U-Draft-Preserved: 1, NO Set-Cookie!
      const oooSave2 = await handleCheckoutDraft(
        makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact: { ...contact, email: 'rev2@example.test' }, nonce: oooNonce, rev: 2 }, oooCookie1),
        { env: oooEnv }
      )
      assert.equal(oooSave2.status, 204)
      assert.equal(oooSave2.headers.get('x-d4u-draft-preserved'), '1')
      assert.equal(oooSave2.headers.get('set-cookie'), null)

      // Even from a separate OS process, rev=2 carrying C1 is STILL rejected by bucket log `v` entry!
      const oooChildScript = `
        import { handleCheckoutDraft } from ${JSON.stringify(new URL('../src/lib/checkout-draft-bff.ts', import.meta.url).href)};
        const req = new Request(${JSON.stringify(origin + '/pay/api/checkout-draft')}, {
          method: 'POST',
          headers: { origin: ${JSON.stringify(origin)}, cookie: ${JSON.stringify(oooCookie1)}, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'save', kind: 'card', target: ${JSON.stringify(CARD_TOKEN_A)}, contact: ${JSON.stringify({ ...contact, email: 'rev2-child@example.test' })}, nonce: ${JSON.stringify(oooNonce)}, rev: 2 }),
        });
        const res = await handleCheckoutDraft(req, { env: ${JSON.stringify(oooEnv)} });
        process.stdout.write(JSON.stringify({ status: res.status, preserved: res.headers.get('x-d4u-draft-preserved'), setCookie: res.headers.get('set-cookie') }) + '\\n');
      `
      const oooChild = spawn(
        process.execPath,
        ['--import', './tests/ts-resolve-hook.mjs', '--experimental-strip-types', '--input-type=module', '-e', oooChildScript],
        { cwd: WEB_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let oooOut = ''
      oooChild.stdout!.on('data', (d) => { oooOut += d.toString() })
      await once(oooChild, 'exit')
      const oooParsed = JSON.parse(oooOut.trim().split('\n').pop()!) as { status: number; preserved: string | null; setCookie: string | null }
      assert.equal(oooParsed.status, 204)
      assert.equal(oooParsed.preserved, '1')
      assert.equal(oooParsed.setCookie, null)

      // C3 (rev=3) remains intact and readable
      const oooRead3 = await handleCheckoutDraft(
        makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: oooNonce }, oooCookie3),
        { env: oooEnv, fetchImpl: openFetch }
      )
      assert.equal(oooRead3.status, 200)
      assert.equal(((await oooRead3.json()) as { email: string }).email, 'rev3@example.test')
    } finally {
      await rm(oooEnv.CHECKOUT_DRAFT_REVOCATION_DIR, { recursive: true, force: true })
    }

    // 3. Same-nonce replacement read emits X-D4U-Draft-Preserved: 1 & client does NOT delete live index;
    //    Client overflow 204 preserves minRev=1 so rev=1 still restores cleanly!
    const prevWinR4 = (globalThis as Record<string, unknown>).window
    const prevFetchR4 = globalThis.fetch
    const mockSessionR4 = createMemoryStorage()
    const mockLocalR4 = createMemoryStorage()
    const clientEnvR4 = { ...env, CHECKOUT_DRAFT_REVOCATION_DIR: await mkdtemp(path.join(tmpdir(), 'd4u-r4-cli-')), REDIS_URL: '' }
    try {
      ;(globalThis as Record<string, unknown>).window = {
        sessionStorage: mockSessionR4,
        localStorage: mockLocalR4,
        opener: null,
      }
      let activeBrowserCookies = ''
      const applyCookieHeader = (res: Response) => {
        for (const sc of res.headers.getSetCookie()) {
          const [pair] = sc.split(';')
          const name = pair.slice(0, pair.indexOf('='))
          const existingPairs = activeBrowserCookies
            ? activeBrowserCookies.split('; ').filter((p) => !p.startsWith(name + '='))
            : []
          if (!sc.includes('Max-Age=0')) existingPairs.push(pair)
          activeBrowserCookies = existingPairs.join('; ')
        }
      }
      const delayedReadGate = gate()
      const delayedReadStarted = gate()
      let holdFirstRead = false
      globalThis.fetch = (async (_u, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string }
        const reqCookie = activeBrowserCookies
        if (holdFirstRead && body.action === 'read') {
          holdFirstRead = false
          const resPromise = handleCheckoutDraft(makeReq(body, reqCookie), {
            env: clientEnvR4,
            fetchImpl: async () => {
              delayedReadStarted.release()
              await delayedReadGate.wait
              return Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null })
            },
          })
          const res = await resPromise
          applyCookieHeader(res)
          return res
        }
        const res = await handleCheckoutDraft(makeReq(body, reqCookie), {
          env: clientEnvR4,
          fetchImpl: openFetch,
        })
        applyCookieHeader(res)
        return res
      }) as typeof fetch

      // 3a. Save rev=1 -> 200 (use isolated token so prior unit tests' in-memory rev map doesn't bleed in)
      const R4_CLIENT_TOKEN = 'tok_item498_r4_client_0123456789'
      const saved1 = await saveCheckoutDraftWithResult('card', R4_CLIENT_TOKEN, { ...contact, email: 'v1.keep@example.test' }, () => true)
      assert.equal(saved1.saved, true)
      assert.equal(saved1.genChanged, false)
      const scopeKeyA = checkoutDraftStorageKey('card', R4_CLIENT_TOKEN)
      assert.equal(JSON.parse(mockSessionR4.getItem(scopeKeyA)!).minRev, 1)

      // 3b. Overflow save rev=2 -> 204 -> minRev MUST stay 1 -> restoreCheckoutDraft recovers rev=1!
      const randUni = (len: number, base: number, span: number) => {
        let s = ''
        let seed = 0x55aa1234 ^ base ^ len
        for (let i = 0; i < len; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          s += String.fromCodePoint(base + (seed % span))
        }
        return s
      }
      const hugeOverflowDraft = {
        email: 'overflow.client@example.test',
        sameAddress: false,
        shipping: {
          first_name: randUni(200, 0x4e00, 0x4000),
          last_name: randUni(200, 0x5000, 0x4000),
          address_1: randUni(500, 0x4e00, 0x5000),
          address_2: randUni(250, 0x6000, 0x3000),
          city: randUni(500, 0x5500, 0x4000),
          province: randUni(200, 0x6500, 0x3000),
          postal_code: randUni(200, 0x7000, 0x2000),
          country_code: 'US',
          phone: randUni(200, 0x7500, 0x2000),
        },
        billing: {
          first_name: randUni(200, 0x4e11, 0x4000),
          last_name: randUni(200, 0x5011, 0x4000),
          address_1: randUni(500, 0x4e22, 0x5000),
          address_2: randUni(250, 0x6022, 0x3000),
          city: randUni(500, 0x5522, 0x4000),
          province: randUni(200, 0x6522, 0x3000),
          postal_code: randUni(200, 0x7022, 0x2000),
          country_code: 'US',
          phone: randUni(200, 0x7522, 0x2000),
        },
        orderNote: randUni(500, 0x1f300, 0x400),
      }
      const overflowSaved = await saveCheckoutDraft('card', R4_CLIENT_TOKEN, hugeOverflowDraft, () => true)
      assert.equal(overflowSaved, false, 'Overflow save must return false')
      assert.equal(JSON.parse(mockSessionR4.getItem(scopeKeyA)!).minRev, 1, 'Overflow 204 must NOT advance minRev')
      const restoredAfterOverflow = await restoreCheckoutDraft('card', R4_CLIENT_TOKEN)
      assert.ok(restoredAfterOverflow, 'Previous valid rev=1 draft MUST remain restorable after overflow 204')
      assert.equal(restoredAfterOverflow!.email, 'v1.keep@example.test')

      // 3c. Delayed read paused while same-nonce keepalive replaces cookie -> server emits X-D4U-Draft-Preserved: 1
      //     and client MUST NOT delete the live scoped index or legacy index!
      holdFirstRead = true
      const pausedReadPromise = restoreCheckoutDraft('card', R4_CLIENT_TOKEN)
      await delayedReadStarted.wait
      const kaStarted = saveCheckoutDraftKeepalive(
        'card',
        R4_CLIENT_TOKEN,
        { ...contact, email: 'v3.preserved@example.test' },
        () => true
      )
      assert.equal(kaStarted, true)
      await new Promise((r) => setTimeout(r, 80))
      delayedReadGate.release()
      assert.equal(await pausedReadPromise, null, 'Stale replaced read must return null')
      assert.ok(mockSessionR4.getItem(scopeKeyA), 'Same-nonce X-D4U-Draft-Preserved: 1 must NOT delete scoped index')
      assert.ok(mockSessionR4.getItem('d4u_checkout_draft_v1'), 'Same-nonce X-D4U-Draft-Preserved: 1 must NOT delete legacy index')
      const restoredLatest = await restoreCheckoutDraft('card', R4_CLIENT_TOKEN)
      assert.ok(restoredLatest, 'Next restore must succeed with newer keepalive version')
      assert.equal(restoredLatest!.email, 'v3.preserved@example.test')
    } finally {
      ;(globalThis as Record<string, unknown>).window = prevWinR4
      globalThis.fetch = prevFetchR4
      await rm(clientEnvR4.CHECKOUT_DRAFT_REVOCATION_DIR, { recursive: true, force: true })
    }

    // 4. Malformed REDIS_URL percent-encoding never throws URIError + disallowed dir degrades safely +
    //    old bucket files (>1 bucket old) are unlinked automatically!
    const badRedisEnv = {
      ...env,
      REDIS_URL: 'redis://user:%ZZbad@127.0.0.1:6379/0',
      CHECKOUT_DRAFT_REVOCATION_DIR: '/etc/d4u-forbidden-rev-dir',
    }
    const badRedisSave = await handleCheckoutDraft(
      makeReq({ action: 'save', kind: 'card', target: CARD_TOKEN_A, contact }),
      { env: badRedisEnv }
    )
    assert.equal(badRedisSave.status, 200)
    const badRedisNonce = ((await badRedisSave.json()) as { nonce: string }).nonce
    const badRedisCookie = badRedisSave.headers.get('set-cookie')!.split(';')[0]
    const badRedisClear = await handleCheckoutDraft(
      makeReq({ action: 'clear', kind: 'card', target: CARD_TOKEN_A }, badRedisCookie),
      { env: badRedisEnv }
    )
    assert.equal(badRedisClear.status, 204)
    const badRedisRead = await handleCheckoutDraft(
      makeReq({ action: 'read', kind: 'card', target: CARD_TOKEN_A, nonce: badRedisNonce }, badRedisCookie),
      { env: badRedisEnv, fetchImpl: openFetch }
    )
    assert.equal(badRedisRead.status, 204, 'In-process revocation must still reject cleared cookie when Redis/dir are degraded')

    // 5. P1-1 High-Concurrency Stress: 3,240+ pre-existing live entries + 3 concurrent OS writer processes
    //    processing 36 drafts (BOTH replace AND clear modes) -> 4th fresh OS process reads 100% 204 (0 lost!)
    for (const stressMode of ['replace', 'clear'] as const) {
      const stressDir = await mkdtemp(path.join(tmpdir(), `d4u-r4-stress-${stressMode}-`))
      const stressEnv = {
        ...env,
        STOREFRONT_COOKIE_SECRET: `stress_${stressMode}_secret_at_least_32_characters_long_0001`,
        CHECKOUT_DRAFT_REVOCATION_DIR: stressDir,
        REDIS_URL: '',
      }
      try {
        // Seed an expired old bucket (currentBucket - 2) to prove automatic bounded cleanup
        const nowStress = Date.now()
        const curBucket = Math.floor(nowStress / 900_000)
        // Generate 3,240 live revocation records via real BFF replacements on a seed token
        let rollingCookie = ''
        const seedNonce = 'S'.repeat(43)
        for (let i = 0; i < 3240; i++) {
          const r = await handleCheckoutDraft(
            makeReq(
              {
                action: 'save',
                kind: 'card',
                target: CARD_TOKEN_B,
                contact: { ...contact, email: `seed${i}@example.test` },
                nonce: seedNonce,
              },
              rollingCookie
            ),
            { env: stressEnv }
          )
          rollingCookie = r.headers.get('set-cookie')!.split(';')[0]
        }

        // Verify bucket file exists with 0o600 permissions and name matches d4u-draft-rev-<hash>-b<bucket>.log
        const filesBefore = await readdir(stressDir)
        const bucketFile = filesBefore.find((f) => /^d4u-draft-rev-[0-9a-f]{24}-b\d+\.log$/.test(f))
        assert.ok(bucketFile, `Expected bucket log file in ${stressDir}, found ${filesBefore.join(', ')}`)
        const bucketStat = await stat(path.join(stressDir, bucketFile!))
        assert.equal(bucketStat.mode & 0o777, 0o600, 'Bucket log file must be mode 0600')
        const keyHashFromFile = bucketFile!.slice('d4u-draft-rev-'.length, 'd4u-draft-rev-'.length + 24)
        const staleBucketPath = path.join(stressDir, `d4u-draft-rev-${keyHashFromFile}-b${curBucket - 2}.log`)
        await writeFile(staleBucketPath, 'c,stale,1\n', { mode: 0o600 })

        // Issue 36 independent target drafts
        const targets: Array<{ target: string; cookie: string; nonce: string }> = []
        for (let i = 0; i < 36; i++) {
          const target = `tok_stress_${stressMode}_${String(i).padStart(4, '0')}_abcd`
          const res = await handleCheckoutDraft(
            makeReq({ action: 'save', kind: 'card', target, contact: { ...contact, email: `orig.${i}@example.test` } }),
            { env: stressEnv }
          )
          assert.equal(res.status, 200)
          const idx = (await res.json()) as { nonce: string }
          targets.push({ target, cookie: res.headers.get('set-cookie')!.split(';')[0], nonce: idx.nonce })
        }

        // Spawn 3 independent OS writer processes concurrently (12 drafts each!)
        const writerChunks = [targets.slice(0, 12), targets.slice(12, 24), targets.slice(24, 36)]
        const writerStatuses = await Promise.all(
          writerChunks.map(
            (chunk, workerIdx) =>
              new Promise<number[]>((resolvePromise, rejectPromise) => {
                const script = `
                  import { handleCheckoutDraft } from ${JSON.stringify(new URL('../src/lib/checkout-draft-bff.ts', import.meta.url).href)};
                  const env = ${JSON.stringify(stressEnv)};
                  const mode = ${JSON.stringify(stressMode)};
                  const chunk = ${JSON.stringify(chunk)};
                  const baseContact = ${JSON.stringify(contact)};
                  const origin = ${JSON.stringify(origin)};
                  const statuses = [];
                  for (let i = 0; i < chunk.length; i++) {
                    const item = chunk[i];
                    const body = mode === 'replace'
                      ? { action: 'save', kind: 'card', target: item.target, nonce: item.nonce, contact: { ...baseContact, email: 'new.w' + ${workerIdx} + '.' + i + '@example.test' } }
                      : { action: 'clear', kind: 'card', target: item.target };
                    const req = new Request(origin + '/pay/api/checkout-draft', {
                      method: 'POST',
                      headers: { origin, cookie: item.cookie, 'Content-Type': 'application/json' },
                      body: JSON.stringify(body),
                    });
                    const res = await handleCheckoutDraft(req, { env });
                    statuses.push(res.status);
                  }
                  process.stdout.write(JSON.stringify(statuses) + '\\n');
                `
                const child = spawn(
                  process.execPath,
                  ['--import', './tests/ts-resolve-hook.mjs', '--experimental-strip-types', '--input-type=module', '-e', script],
                  { cwd: WEB_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
                )
                let out = ''
                let errOut = ''
                child.stdout!.on('data', (d) => { out += d.toString() })
                child.stderr!.on('data', (d) => { errOut += d.toString() })
                child.on('exit', (code) => {
                  if (code !== 0) rejectPromise(new Error(`Writer ${workerIdx} exited ${code}: ${errOut}`))
                  else resolvePromise(JSON.parse(out.trim().split('\n').pop()!) as number[])
                })
              })
          )
        )
        const expectedWriterStatus = stressMode === 'replace' ? 200 : 204
        for (const statuses of writerStatuses) {
          assert.equal(statuses.length, 12)
          assert.ok(statuses.every((s) => s === expectedWriterStatus))
        }

        // 4th brand-new OS reader process verifies ALL 36 old cookies return 204 (0/36 leaks!)
        // and triggers automatic cleanup of the stale bucket `curBucket - 2`.
        const readerResult = await new Promise<{ statuses: number[]; leakedEmails: number }>((resolvePromise, rejectPromise) => {
          const readerScript = `
            import { handleCheckoutDraft } from ${JSON.stringify(new URL('../src/lib/checkout-draft-bff.ts', import.meta.url).href)};
            const env = ${JSON.stringify(stressEnv)};
            const targets = ${JSON.stringify(targets)};
            const origin = ${JSON.stringify(origin)};
            const openFetch = async () => Response.json({ status: 'open', effective_status: 'open', expires_at: null, receipt: null });
            const statuses = [];
            let leakedEmails = 0;
            for (const item of targets) {
              const req = new Request(origin + '/pay/api/checkout-draft', {
                method: 'POST',
                headers: { origin, cookie: item.cookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'read', kind: 'card', target: item.target, nonce: item.nonce }),
              });
              const res = await handleCheckoutDraft(req, { env, fetchImpl: openFetch });
              statuses.push(res.status);
              const txt = await res.text();
              if (txt.includes('orig.')) leakedEmails += 1;
            }
            // Wait briefly for fire-and-forget old bucket unlink to settle
            await new Promise((r) => setTimeout(r, 80));
            process.stdout.write(JSON.stringify({ statuses, leakedEmails }) + '\\n');
          `
          const child = spawn(
            process.execPath,
            ['--import', './tests/ts-resolve-hook.mjs', '--experimental-strip-types', '--input-type=module', '-e', readerScript],
            { cwd: WEB_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
          )
          let out = ''
          let errOut = ''
          child.stdout!.on('data', (d) => { out += d.toString() })
          child.stderr!.on('data', (d) => { errOut += d.toString() })
          child.on('exit', (code) => {
            if (code !== 0) rejectPromise(new Error(`Reader exited ${code}: ${errOut}`))
            else resolvePromise(JSON.parse(out.trim().split('\n').pop()!) as { statuses: number[]; leakedEmails: number })
          })
        })
        assert.equal(readerResult.leakedEmails, 0, `${stressMode}: 0 leaked emails allowed across 36 concurrent entries`)
        assert.equal(
          readerResult.statuses.filter((s) => s === 204).length,
          36,
          `${stressMode}: 36/36 old snapshots MUST return 204 (got ${JSON.stringify(readerResult.statuses)})`
        )
        const filesAfter = await readdir(stressDir)
        assert.equal(
          filesAfter.includes(path.basename(staleBucketPath)),
          false,
          'Stale bucket file older than bucket - 1 must be automatically unlinked'
        )
      } finally {
        await rm(stressDir, { recursive: true, force: true })
      }
    }
  })
})

describe('Item 498 E2E: Encrypted HttpOnly Cookie + opaque nonce persistence across all 3 checkout surfaces & Codex P0/P1/P2 regressions', () => {
  let upstream: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let context: BrowserContext | null = null
  let page: Page | null = null
  let workspace: string | null = null
  let origin = ''
  let upstreamOrigin = ''

  let sessionCustomerEmail: string | null = null
  let cardStatuses: Record<string, 'open' | 'paid'> = {}
  let cardRequiresMatch: Record<string, boolean> = {}
  let cardMaskedEmail: Record<string, string> = {}
  let cardExpiresAt: Record<string, string | null> = {}
  let invoiceStatuses: Record<string, 'unpaid' | 'paid' | '404'> = {}
  let invoicePrefillEmail: Record<string, string> = {}
  let invoicePrefillShipping: Record<string, Record<string, string> | null> = {}
  let lastReturnRefByToken: Record<string, string> = {}
  let cardIntentCounter = 0

  before(async () => {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const nextPort = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    const expectedOrigin = `http://127.0.0.1:${nextPort}`

    upstream = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'content-type,x-publishable-api-key,idempotency-key,x-d4u-deposit-session'
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }

      if (url.pathname === '/store/account/profile' && req.method === 'GET') {
        if (req.headers.authorization !== 'Bearer at_item498_valid' || !sessionCustomerEmail) {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
          return
        }
        res.end(
          JSON.stringify({
            id: 'cus_498_1',
            email: sessionCustomerEmail,
            first_name: 'Boss',
            last_name: 'Member',
            phone: null,
            has_password: true,
            linked_providers: [],
            active_session_count: 1,
          })
        )
        return
      }

      if (
        (url.pathname === '/store/account/logout' || url.pathname === '/store/account/auth/logout') &&
        req.method === 'POST'
      ) {
        sessionCustomerEmail = null
        res.end(JSON.stringify({ ok: true, logged_out: true, revoked_count: 1 }))
        return
      }

      if (url.pathname === '/store/payment-policy' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            methods: FULL_POLICY_METHODS,
            ocean: { enabled: true, threshold: 1000, currency: 'usd' },
            ocean_sandbox: false,
            applepay_enabled: true,
            ocean_embedded: { enabled: true, applepay_enabled: true, sandbox: false },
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

      if (url.pathname.startsWith('/store/catalog/products/')) {
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd', countries: [] },
            product: {
              ...DEPOSIT_PRODUCT,
              description: '<p>Bespoke baguette block cuban chain.</p>',
              specifications: '<p>14K/18K solid gold.</p>',
              media: [{ type: 'image', url: DEPOSIT_PRODUCT.thumbnail }],
              options: [],
              categories: [{ id: 'pcat_hc', handle: 'high-custom', name: 'High Custom' }],
              tags: [],
              variants: [],
            },
          })
        )
        return
      }

      if (url.pathname === '/store/guest-deposits' && req.method === 'POST') {
        res.statusCode = 201
        res.end(
          JSON.stringify({
            draft_id: 'co_draft_498',
            draft_number: 'D4U-2026-498',
            card_id: 'cc_498_lazy',
            card_token: LAZY_DEPOSIT_CARD_TOKEN,
            card_no: 'PC-2026-498-LAZY',
            pay_path: `/pay/${LAZY_DEPOSIT_CARD_TOKEN}`,
            product_id: DEPOSIT_PRODUCT.id,
            product_title: DEPOSIT_PRODUCT.title,
            deposit_cents: 10000,
            estimated_total_cents: 120000,
            currency_code: 'usd',
            expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            reused: false,
          })
        )
        return
      }

      const cardMatch = url.pathname.match(/^\/store\/payment-cards\/([^/]+)$/)
      if (cardMatch && req.method === 'GET') {
        const tok = decodeURIComponent(cardMatch[1])
        const status = cardStatuses[tok] ?? 'open'
        const isPaid = status === 'paid'
        const expiresAt =
          tok in cardExpiresAt
            ? cardExpiresAt[tok]
            : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
        res.end(
          JSON.stringify({
            id: `cc_${tok.slice(-6)}`,
            card_no: `PC-498-${tok.slice(-6)}`,
            status,
            effective_status: status,
            masked_customer_email:
              cardMaskedEmail[tok] ??
              (tok === CARD_TOKEN_B ? 'b***@example.test' : '1***@gmail.com'),
            requires_matching_email: Boolean(cardRequiresMatch[tok]),
            currency_code: 'usd',
            total_amount_cents: 10000,
            suggested_total_cents: 10000,
            expires_at: expiresAt,
            ocean_over_limit: false,
            ocean_exempt: false,
            receipt: isPaid
              ? {
                  amount_cents: 10000,
                  currency_code: 'usd',
                  payment_method: 'paypal_ppcp',
                  masked_customer_email: '1***@gmail.com',
                  paid_at: '2026-12-23T01:00:00.000Z',
                  items: [
                    {
                      item_type: 'custom_order',
                      order_no: 'D4U-2026-498',
                      title: 'Baguette block cuban chain',
                      amount_cents: 10000,
                    },
                  ],
                }
              : null,
            payment_policy: FIVE_CHANNEL_CARD_POLICY,
            items: [
              {
                item_type: 'custom_order',
                target_type: 'custom_draft',
                custom_order_id: `co_${tok.slice(-6)}`,
                custom_order_no: `D4U-498-${tok.slice(-4)}`,
                item_kind: 'new_draft_deposit',
                label: 'Baguette block cuban chain',
                amount_cents: 10000,
                suggested_amount_cents: 10000,
                allow_customer_deselect: false,
              },
            ],
          })
        )
        return
      }

      const intentMatch = url.pathname.match(/^\/store\/payment-cards\/([^/]+)\/payment-intents$/)
      if (intentMatch && req.method === 'POST') {
        const tok = decodeURIComponent(intentMatch[1])
        const body = await readJson(req)
        cardIntentCounter += 1
        const provider = String(body.payment_provider || 'paypal_ppcp')
        const returnRef = `rt_item498_${String(cardIntentCounter).padStart(30, '0')}`
        lastReturnRefByToken[tok] = returnRef
        res.statusCode = 201
        res.end(
          JSON.stringify({
            id: `pi_498_${cardIntentCounter}`,
            intent_no: `PI-498-${cardIntentCounter}`,
            return_ref: returnRef,
            status: 'pending_gateway',
            payment_provider: provider,
            amount_cents: 10000,
            currency_code: 'usd',
            session:
              provider === 'klarna' || provider === 'afterpay'
                ? {
                    kind: 'ocean_redirect',
                    method: provider === 'klarna' ? 'Klarna' : 'Afterpay',
                    sandbox: false,
                    approval_url: `https://secure.oceanpayment.com/gateway/service/pay?method=${provider}&n=${cardIntentCounter}`,
                  }
                : {
                    approval_url: `https://www.sandbox.paypal.com/checkoutnow?token=item498_${cardIntentCounter}`,
                  },
          })
        )
        return
      }

      if (url.pathname === '/store/payment-cards/returns/confirm' && req.method === 'POST') {
        const body = await readJson(req)
        res.end(
          JSON.stringify({
            status: 'cancelled',
            safe_to_retry: true,
            intent_id: `pi_498_${cardIntentCounter}`,
            return_ref: body.return_ref,
          })
        )
        return
      }

      const buildInvoicePayload = (tok: string, displayId: number) => ({
        invoice: {
          display_id: displayId,
          id: `order_inv_${displayId}`,
          status: invoiceStatuses[tok] ?? 'unpaid',
          payment_path: `/pay/${tok}`,
          amount: 280,
          currency_code: 'usd',
          email: invoicePrefillEmail[tok] ?? '',
          shipping_address: invoicePrefillShipping[tok] ?? null,
          billing_address: null,
          items: [{ title: `Custom Concierge Invoice #${displayId}`, quantity: 1, unit_price: 280 }],
          payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
          ocean_allowed: true,
          payment_config: { ocean_sandbox: false, applepay_enabled: true, applepay_hosted: false },
          payment_methods: FULL_POLICY_METHODS,
        },
      })

      if (url.pathname === '/store/invoices/200498' && req.method === 'GET') {
        res.end(JSON.stringify(buildInvoicePayload(INVOICE_TOKEN_A, 200498)))
        return
      }

      const invMatch = url.pathname.match(/^\/store\/invoices\/by-token\/([^/]+)(?:\/(complete|method|payment))?$/)
      if (invMatch) {
        const tok = decodeURIComponent(invMatch[1])
        const action = invMatch[2]
        if (invoiceStatuses[tok] === '404') {
          res.statusCode = 404
          res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Invoice not found' }))
          return
        }
        const displayId = tok === INVOICE_TOKEN_B ? 200499 : tok === INVOICE_TOKEN_404 ? 200500 : 200498
        if (!action && req.method === 'GET') {
          res.end(JSON.stringify(buildInvoicePayload(tok, displayId)))
          return
        }
        if (action === 'complete' && req.method === 'POST') {
          res.end(JSON.stringify(buildInvoicePayload(tok, displayId)))
          return
        }
        if (action === 'method' && req.method === 'POST') {
          const body = await readJson(req)
          const payload = buildInvoicePayload(tok, displayId)
          payload.invoice.payment_choice = {
            provider_id: String(body.provider_id || 'pp_paypal_paypal'),
            version: 2,
          }
          res.end(JSON.stringify(payload))
          return
        }
        if (action === 'payment' && req.method === 'POST') {
          const body = await readJson(req)
          const provider = String(body.provider_id || 'pp_paypal_paypal')
          res.end(
            JSON.stringify({
              payment_choice: { provider_id: provider, version: 3 },
              session: {
                id: 'inv_sess_498',
                provider_id: provider,
                data:
                  provider === 'pp_oceanpayment_oceanpayment'
                    ? {
                        mode: 'embedded',
                        sandbox: false,
                        method: 'Credit Card',
                        fields: {
                          account: 'acc_498',
                          terminal: 'term_498',
                          order_number: 'inv_ord_498',
                          order_currency: 'USD',
                          order_amount: '280.00',
                          signValue: 'sig_inv_498',
                        },
                      }
                    : provider === 'pp_oceanpayment-klarna_oceanpayment'
                      ? {
                          mode: 'installment',
                          sandbox: false,
                          method: 'Klarna',
                          approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-inv-498',
                        }
                      : { approval_url: 'https://www.sandbox.paypal.com/checkoutnow?token=inv498' },
              },
            })
          )
          return
        }
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'evt_498', queued: false }))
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
      NEXT_TELEMETRY_DISABLED: '1',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item498',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item498',
      STOREFRONT_COOKIE_SECRET: TEST_COOKIE_SECRET,
      APP_ORIGIN: expectedOrigin,
      NEXT_PUBLIC_SITE_URL: expectedOrigin,
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM498_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item498-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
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

    nextProc = spawn(
      process.execPath,
      [cli, 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      { cwd, env }
    )
    origin = await new Promise<string>((resolve, reject) => {
      let out = ''
      const timer = setTimeout(() => reject(new Error(out)), 25000)
      nextProc!.once('exit', () => {
        clearTimeout(timer)
        reject(new Error(out))
      })
      nextProc!.once('error', reject)
      nextProc!.stderr?.on('data', (d) => {
        out += d
      })
      nextProc!.stdout?.on('data', (d) => {
        out += d
        const match = out.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && out.includes('Ready in')) {
          clearTimeout(timer)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await context?.close().catch(() => {})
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

  async function installDefaultRoutes(p: Page) {
    await p.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (
        url.hostname === 'www.sandbox.paypal.com' ||
        url.hostname === 'secure.oceanpayment.com'
      ) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: `<!doctype html><html><body><h1>Mock Gateway ${url.hostname}${url.search}</h1></body></html>`,
        })
        return
      }
      if (url.pathname.startsWith('/vendor/oceanpayment-')) {
        await route.fulfill({
          contentType: 'application/javascript',
          body: `
            window.Oceanpayment = {
              init() {
                const node = document.getElementById('oceanpayment-element');
                if (node) node.innerHTML = '<iframe id="oceanpayment-iframe-card" width="100%" height="140" srcdoc="<body>card</body>"></iframe>';
              },
              checkout() {}
            };
            window.OceanpaymentApplePay = {
              init() {
                const node = document.getElementById('oceanpayment-applepay-element');
                if (node) node.innerHTML = '<div id="mock-applepay-btn">Apple Pay Ready</div>';
              }
            };
          `,
        })
        return
      }
      if (url.origin === origin || url.origin === upstreamOrigin) {
        await route.continue()
        return
      }
      await route.fulfill({ status: 204, body: '' })
    })
  }

  async function createFreshContextAndPage() {
    await context?.close().catch(() => {})
    context = await browser!.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 960 },
      extraHTTPHeaders: { 'X-Real-IP': '203.0.113.88' },
    })
    page = await context.newPage()
    page.setDefaultTimeout(10000)
    await installDefaultRoutes(page)
    return page
  }

  async function setSignedCartCookie(cartId: string) {
    const host = new URL(origin).hostname
    await context!.addCookies([
      {
        name: CART_COOKIE_NAME,
        value: encodeURIComponent(makeSignedCartCookieValue(cartId)),
        domain: host,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
  }

  async function assertZeroPiiAndCardFieldsInStorage(
    p: Page,
    privatePattern: RegExp,
    forbiddenTokens: string[] = []
  ) {
    const snapshot = await p.evaluate(() => ({
      session: Object.entries(sessionStorage),
      local: Object.entries(localStorage),
      visibleCookies: document.cookie,
    }))
    const serialized = JSON.stringify(snapshot)
    assert.doesNotMatch(
      serialized,
      /card_number|cardNumber|cvv|cvc|expiry|exp_month|exp_year|security_code|signValue|4111111111111111/i,
      'Must NEVER store credit card sensitive fields in browser storage'
    )
    assert.doesNotMatch(
      serialized,
      privatePattern,
      'Must NEVER store plaintext payer PII in sessionStorage/localStorage/document.cookie'
    )
    assert.doesNotMatch(JSON.stringify(snapshot.local), /d4u_form_draft_v2|d4u_draft_nonce_v2|checkout_draft|cart_draft/i)
    assert.doesNotMatch(snapshot.visibleCookies, /checkout_draft|cart_draft/i)
    const draftKeys = snapshot.session
      .map(([k]) => k)
      .filter((k) => k.startsWith('d4u_draft_nonce_v2:') || k.startsWith('d4u_form_draft_v2:'))
    assert.ok(!draftKeys.some((k) => k.startsWith('d4u_form_draft_v2:')), 'No legacy plaintext v2 draft keys allowed')
    for (const token of forbiddenTokens) {
      for (const k of draftKeys) {
        assert.ok(!k.includes(token), `Draft key must never expose raw token ${token}`)
      }
    }
    const cookies = await p.context().cookies()
    for (const draftCookieEntry of cookies.filter(
      (c) => c.name === DRAFT_COOKIE || c.name === CART_DRAFT_COOKIE
    )) {
      assert.equal(draftCookieEntry.httpOnly, true)
      assert.equal(draftCookieEntry.secure, true)
      assert.equal(draftCookieEntry.path, '/pay/api/checkout-draft')
      assert.doesNotMatch(draftCookieEntry.value, privatePattern)
    }
  }

  beforeEach(async () => {
    sessionCustomerEmail = null
    cardStatuses = {}
    cardRequiresMatch = {}
    cardMaskedEmail = {}
    cardExpiresAt = {}
    invoiceStatuses = {}
    invoicePrefillEmail = {}
    invoicePrefillShipping = {}
    lastReturnRefByToken = {}
    cardIntentCounter = 0
    await createFreshContextAndPage()
  })

  it('Path 1 (/pay/deposit/[handle] -> /pay/[token]): preserves 800-char design notes (P2-2) & full form with zero plaintext PII in storage, migrates to card token, isolates deposit handle & new tabs', async () => {
    const p = page!
    const longDesignNotes = 'Custom baguette link engraving detail '.repeat(21) // 798 chars (>500, <=1000)
    await p.goto(`/pay/deposit/${DEPOSIT_HANDLE}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })

    await p.locator('#card-email').fill('1boss.deposit@gmail.com')
    await p.locator('#card-shipping-first-name').fill('Wilson')
    await p.locator('#card-shipping-last-name').fill('Chen')
    await p.locator('#card-shipping-address-1').fill('725 Fifth Avenue')
    if ((await p.locator('#card-shipping-address-2').count()) === 0) {
      await p.getByRole('button', { name: '+ Add apartment, suite, etc.' }).first().click()
    }
    await p.locator('#card-shipping-address-2').fill('Apt 18A')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10022')
    await p.locator('#card-shipping-phone').fill('+12125550194')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-first-name').fill('Maya')
    await p.locator('#card-billing-last-name').fill('Lin')
    await p.locator('#card-billing-address-1').fill('350 Madison Ave')
    await p.locator('#card-billing-city').fill('New York')
    await p.locator('#card-billing-province').selectOption('NY')
    await p.locator('#card-billing-postal-code').fill('10017')
    await p.locator('#card-billing-phone').fill('+12125550199')

    await p.locator('[data-testid="deposit-optional-brief"] summary').click()
    await p.locator('#deposit-brief-metal').fill('14K Yellow Gold')
    await p.locator('#deposit-brief-size').fill('20 inches')
    await p.locator('#deposit-brief-contact').fill('WhatsApp')
    await p.locator('#deposit-brief-notes').fill(longDesignNotes)
    const debouncedSave = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.getByTestId('card-payment-method-klarna').click()
    assert.equal((await debouncedSave).status(), 200)

    await assertZeroPiiAndCardFieldsInStorage(
      p,
      /1boss\.deposit|Wilson|Fifth Avenue|Madison Ave|2125550194|engraving detail/i
    )

    // Reload BEFORE clicking Pay: encrypted cookie + opaque nonce preserves all 798 chars of notes (P2-2)
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.getElementById('card-email') as HTMLInputElement | null)?.value === '1boss.deposit@gmail.com'
    )
    assert.equal(await p.inputValue('#card-shipping-first-name'), 'Wilson')
    assert.equal(await p.inputValue('#card-shipping-address-2'), 'Apt 18A')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), false)
    assert.equal(await p.inputValue('#card-billing-address-1'), '350 Madison Ave')
    assert.equal(await p.inputValue('#deposit-brief-metal'), '14K Yellow Gold')
    assert.equal(await p.inputValue('#deposit-brief-notes'), longDesignNotes)
    assert.equal(await p.isChecked('[data-testid="card-payment-method-klarna"]'), true)

    // Submit Pay -> lazily issues card_token, migrates draft, redirects to Klarna gateway
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')

    // Browser goBack() lands on /pay/[LAZY_DEPOSIT_CARD_TOKEN] with 100% of fields intact
    await p.goBack({ waitUntil: 'networkidle' })
    assert.ok(p.url().includes(`/pay/${LAZY_DEPOSIT_CARD_TOKEN}`))
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '1boss.deposit@gmail.com')
    assert.equal(await p.inputValue('#card-shipping-first-name'), 'Wilson')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '725 Fifth Avenue')
    assert.equal(await p.inputValue('#card-shipping-address-2'), 'Apt 18A')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), false)
    assert.equal(await p.inputValue('#card-billing-address-1'), '350 Madison Ave')
    assert.equal(await p.isChecked('[data-testid="card-payment-method-klarna"]'), true)

    // Full reload on /pay/[LAZY_DEPOSIT_CARD_TOKEN] STILL preserves 100% of fields with zero plaintext PII
    const expBeforeReadOnlyReload = await p.evaluate(
      (k) => JSON.parse(sessionStorage.getItem(k) || 'null')?.exp ?? null,
      checkoutDraftStorageKey('card', LAZY_DEPOSIT_CARD_TOKEN)
    )
    const readOnlySaves: string[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const action = route.request().postDataJSON()?.action
      if (action === 'save') readOnlySaves.push(action)
      await route.continue()
    })
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '1boss.deposit@gmail.com')
    assert.equal(await p.inputValue('#card-billing-address-1'), '350 Madison Ave')
    assert.equal(await p.isChecked('[data-testid="card-payment-method-klarna"]'), true)
    // P2-1: Reading or hiding without editing must NOT trigger `save` or renew TTL
    await p.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pagehide'))
    })
    await p.waitForTimeout(300)
    assert.deepEqual(readOnlySaves, [], 'Read-only reload/pagehide must never trigger save or renew TTL')
    const expAfterReadOnlyReload = await p.evaluate(
      (k) => JSON.parse(sessionStorage.getItem(k) || 'null')?.exp ?? null,
      checkoutDraftStorageKey('card', LAZY_DEPOSIT_CARD_TOKEN)
    )
    assert.equal(expAfterReadOnlyReload, expBeforeReadOnlyReload)
    await p.unroute('**/pay/api/checkout-draft')

    await assertZeroPiiAndCardFieldsInStorage(
      p,
      /1boss\.deposit|Wilson|Fifth Avenue|Madison Ave|2125550194|Maya/i,
      [LAZY_DEPOSIT_CARD_TOKEN]
    )

    // P1-1: Blank new tab opening the same card link has no nonce -> zero old PII!
    const blankTab = await context!.newPage()
    await installDefaultRoutes(blankTab)
    await blankTab.goto(`/pay/${LAZY_DEPOSIT_CARD_TOKEN}`, { waitUntil: 'networkidle' })
    await blankTab.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await blankTab.inputValue('#card-email'), '')
    assert.equal(await blankTab.inputValue('#card-shipping-address-1'), '')
    await blankTab.close()

    // P0-1: Revisiting public /pay/deposit/[handle] in the SAME tab after lazy card issuance shows 0 old PII
    await p.goto(`/pay/deposit/${DEPOSIT_HANDLE}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true)
  })

  it('Path 2 (/pay/[token]): preserves form on goBack/cancel/reload, isolates Card A/B without destroying Card A cookie (P1-5), preserves corrected guest contact (P1-3), and clears on natural expiry (P1-4)', async () => {
    const p = page!
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })

    await p.locator('#card-email').fill('1direct@gmail.com')
    await p.locator('#card-shipping-first-name').fill('Alex')
    await p.locator('#card-shipping-last-name').fill('Morgan')
    await p.locator('#card-shipping-address-1').fill('100 Broadway')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10005')
    await p.locator('#card-shipping-phone').fill('+12125550111')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-first-name').fill('Sam')
    await p.locator('#card-billing-last-name').fill('River')
    await p.locator('#card-billing-address-1').fill('200 Park Ave')
    await p.locator('#card-billing-city').fill('New York')
    await p.locator('#card-billing-province').selectOption('NY')
    await p.locator('#card-billing-postal-code').fill('10166')
    await p.locator('#card-billing-phone').fill('+12125550112')
    await p.getByTestId('card-payment-method-paypal_ppcp').click()

    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')

    await inspectDraft(p, origin, /1direct@|Alex|Broadway|Park Ave|2125550111|4111111111111111|cvv/i)

    // Hosted cancellation without a cancelled query flag restores the same card draft.
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '1direct@gmail.com')
    assert.equal(await p.inputValue('#card-billing-address-1'), '200 Park Ave')

    await p.getByTestId('card-payment-method-klarna').click()
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')
    const returnRef = lastReturnRefByToken[CARD_TOKEN_A]
    await p.goto(`/pay/return?ref=${encodeURIComponent(returnRef)}`, { waitUntil: 'networkidle' })
    await p.waitForURL((u) => u.pathname === `/pay/${CARD_TOKEN_A}`)
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.getByText(/haven’t been charged.*safely try again/).waitFor()
    assert.equal(await p.inputValue('#card-email'), '1direct@gmail.com')
    assert.equal(await p.isChecked('[data-testid="card-payment-method-klarna"]'), true)

    // 2. P1-5: Opening Card B shows 0 Card A fields AND does NOT destroy Card A's HttpOnly cookie!
    const cardBDraftRequests: string[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      cardBDraftRequests.push(route.request().postDataJSON()?.action ?? 'unknown')
      await route.continue()
    })
    await p.goto(`/pay/${CARD_TOKEN_B}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '')
    assert.deepEqual(cardBDraftRequests, [], 'Card B must not issue restore/read with Card A nonce')
    assert.ok(
      (await context!.cookies()).some((c) => c.name.includes('checkout_draft')),
      'Card A HttpOnly cookie must remain intact after visiting Card B'
    )
    await p.unroute('**/pay/api/checkout-draft')

    // Returning to Card A STILL restores 100% of Card A's form!
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '1direct@gmail.com')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '100 Broadway')
    assert.equal(await p.inputValue('#card-billing-address-1'), '200 Park Ave')

    // 3. Signed-in email prefill works when Card B has partial shipping draft with empty email
    await p.goto(`/pay/${CARD_TOKEN_B}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    const saveCardB = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#card-shipping-first-name').fill('Jordan')
    await p.locator('#card-shipping-city').fill('Boston')
    assert.equal((await saveCardB).status(), 200)
    sessionCustomerEmail = 'boss.member@365d4u.test'
    const host = new URL(origin).hostname
    await context!.addCookies([
      { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
    ])
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.waitForFunction(
      (expected) => (document.getElementById('card-email') as HTMLInputElement | null)?.value === expected,
      'boss.member@365d4u.test'
    )
    assert.equal(await p.inputValue('#card-shipping-first-name'), 'Jordan')
    assert.equal(await p.inputValue('#card-shipping-city'), 'Boston')

    // 4. Preserve edits for a valid open card even with an older mask.
    sessionCustomerEmail = null
    cardRequiresMatch[CARD_TOKEN_MATCH] = true
    cardMaskedEmail[CARD_TOKEN_MATCH] = 'o***@owner.test'
    await p.goto(`/pay/${CARD_TOKEN_MATCH}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    const mismatchSave = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#card-email').fill('wrong@other.test')
    await p.locator('#card-shipping-address-1').fill('999 Mismatch St')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-address-1').fill('888 Secret Billing Ave')
    assert.equal((await mismatchSave).status(), 200)
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), 'wrong@other.test')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '999 Mismatch St')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), false)
    // A persisted pageshow keeps the same draft
    await p.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await p.waitForTimeout(250)
    assert.equal(await p.inputValue('#card-email'), 'wrong@other.test')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '999 Mismatch St')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), false)

    // 5. P1-4: Card natural expiry via countdown triggers immediate cleanup of BOTH cookie & sessionStorage nonce
    await p.clock.install({ time: Date.now() })
    const startClock = await p.evaluate(() => Date.now())
    cardExpiresAt[CARD_TOKEN_EXPIRING] = new Date(startClock + 70_000).toISOString()
    await p.goto(`/pay/${CARD_TOKEN_EXPIRING}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    const expiringSave = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#card-email').fill('expiring@example.test')
    await p.locator('#card-shipping-address-1').fill('70 Second Way')
    await p.clock.runFor(500)
    assert.equal((await expiringSave).status(), 200)
    assert.ok((await context!.cookies()).some((c) => c.name.includes('checkout_draft')))

    const clearOnExpiry = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'clear'
    )
    await p.clock.runFor(95_000)
    await clearOnExpiry
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)
    const keyExp = checkoutDraftStorageKey('card', CARD_TOKEN_EXPIRING)
    assert.equal(await p.evaluate((k) => sessionStorage.getItem(k), keyExp), null)
  })

  it('Path 3 (/checkout): uses real signed cart cookie, preserves unchecked Order Note (P1-6), resets provider on Cart A->B (P2-2), skips clearing on unverified /checkout/success (P2-3), and saves draft for embedded Apple Pay (P1-5)', async () => {
    const p = page!
    let activeCartId = 'cart_item498_A'
    let lastSubmittedOrderNote: string | null = null
    let receiptAvailable = false
    const cartState: Record<string, Record<string, unknown>> = {
      cart_item498_A: {
        id: 'cart_item498_A',
        cart_revision: 'rev_a1',
        currency_code: 'usd',
        email: null,
        shipping_address: null,
        billing_address: null,
        item_count: 1,
        promotions: [],
        items: [{ id: 'li_498_a', product_title: '14K VVS Cuban Link', quantity: 1, unit_price: '299.00', line_total: '299.00' }],
        shipping_methods: [],
        item_subtotal: '299.00',
        total: '299.00',
        shipping_total: '0.00',
        discount_total: '0.00',
        tax_total: '0.00',
      },
      cart_item498_B: {
        id: 'cart_item498_B',
        cart_revision: 'rev_b1',
        currency_code: 'usd',
        email: null,
        shipping_address: null,
        billing_address: null,
        item_count: 1,
        promotions: [],
        items: [{ id: 'li_498_b', product_title: 'Diamond Stud Earrings', quantity: 1, unit_price: '199.00', line_total: '199.00' }],
        shipping_methods: [],
        item_subtotal: '199.00',
        total: '199.00',
        shipping_total: '0.00',
        discount_total: '0.00',
        tax_total: '0.00',
      },
    }

    await setSignedCartCookie(activeCartId)
    await p.addInitScript(() => {
      ;(window as unknown as { ApplePaySession?: { canMakePayments: () => boolean } }).ApplePaySession = {
        canMakePayments: () => true,
      }
    })

    await p.route('**/account/api/**', (route) => {
      const reqPath = new URL(route.request().url()).pathname
      if (reqPath === '/account/api/auth/session') {
        return route.fulfill({ status: 200, json: { authenticated: false, customer: null } })
      }
      if (reqPath === '/account/api/addresses') {
        return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      }
      if (reqPath === '/account/api/cart') {
        return route.fulfill({ json: { cart: cartState[activeCartId] } })
      }
      if (reqPath === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: FULL_POLICY_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      if (reqPath === '/account/api/checkout/status') {
        return route.fulfill({ status: 404, json: {} })
      }
      if (reqPath === '/account/api/checkout/address') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        const current = cartState[activeCartId]
        if (body.shipping_only) {
          current.shipping_address = body.shipping_address
          current.shipping_methods = [{ shipping_option_id: 'std_free' }]
        } else {
          lastSubmittedOrderNote = typeof body.order_note === 'string' ? body.order_note : null
          current.email = body.email
          current.shipping_address = body.shipping_address
          current.billing_address = body.same_as_shipping ? body.shipping_address : body.billing_address
          current.shipping_methods = [{ shipping_option_id: 'std_free' }]
        }
        return route.fulfill({
          json: {
            cart: current,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/shipping') {
        const current = cartState[activeCartId]
        current.shipping_methods = [{ shipping_option_id: 'std_free' }]
        return route.fulfill({
          json: {
            cart: current,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/prepare') {
        return route.fulfill({ json: { prepared: true } })
      }
      if (reqPath === '/account/api/checkout/payment') {
        const body = route.request().postDataJSON() as { provider_id: string }
        if (body.provider_id === 'pp_oceanpayment-applepay_oceanpayment') {
          return route.fulfill({
            json: {
              attempt_ref: 'chk_item498_applepay',
              state: 'awaiting_provider',
              provider_id: body.provider_id,
              cart_id: activeCartId,
              cart_revision: String(cartState[activeCartId].cart_revision),
              action: {
                kind: 'ocean_embedded',
                method: 'ApplePay',
                sandbox: false,
                fields: { account: 'acc', terminal: 'term', order_number: 'ap_498', signValue: 'sig_ap' },
              },
            },
          })
        }
        return route.fulfill({
          json: {
            attempt_ref: 'chk_item498_klarna',
            state: 'awaiting_provider',
            provider_id: body.provider_id,
            cart_id: activeCartId,
            cart_revision: String(cartState[activeCartId].cart_revision),
            action: {
              kind: 'ocean_redirect',
              method: 'Klarna',
              sandbox: false,
              approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-chk-498',
            },
          },
        })
      }
      if (reqPath === '/account/api/checkout/receipt') {
        if (!receiptAvailable) {
          return route.fulfill({ status: 404, json: { code: 'RECEIPT_NOT_FOUND' } })
        }
        return route.fulfill({
          json: {
            order: {
              id: 'ord_498_done',
              display_id: '204980',
              cart_id: 'cart_item498_A',
              total: '299.00',
              currency_code: 'usd',
              status: 'completed',
              completed_at: '2026-12-23T02:00:00.000Z',
              iat: Math.floor(Date.now() / 1000),
              exp: Math.floor(Date.now() / 1000) + 1800,
            },
          },
        })
      }
      return route.fulfill({ status: 404, json: {} })
    })

    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.locator('#checkout-email').fill('shopper498@example.test')
    await p.locator('#shipping-first-name').fill('Elena')
    await p.locator('#shipping-last-name').fill('Vance')
    await p.locator('#shipping-address-1').fill('400 Lexington Ave')
    await p.locator('#shipping-city').fill('New York')
    await p.locator('#shipping-province').selectOption('NY')
    await p.locator('#shipping-postal-code').fill('10174')
    await p.locator('#shipping-phone').fill('+12125550144')
    await p.getByTestId('checkout-shipping-options').getByText('FREE', { exact: true }).waitFor({ state: 'visible' })

    await p.getByLabel(/Use same address for billing/i).uncheck()
    await p.locator('#billing-first-name').fill('Marcus')
    await p.locator('#billing-last-name').fill('Reed')
    await p.locator('#billing-address-1').fill('88 Pine Street')
    await p.locator('#billing-city').fill('New York')
    await p.locator('#billing-province').selectOption('NY')
    await p.locator('#billing-postal-code').fill('10005')
    await p.locator('#billing-phone').fill('+12125550155')

    await p.getByLabel('Add a note to your order').check()
    await p.getByLabel('Order note').fill('Gift box with black ribbon please')
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()

    await p.getByTestId('checkout-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')

    await p.goBack({ waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.getElementById('checkout-email') as HTMLInputElement | null)?.value === 'shopper498@example.test'
    )
    assert.equal(await p.getByLabel('Order note').inputValue(), 'Gift box with black ribbon please')
    assert.equal(
      await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').getAttribute('aria-checked'),
      'true'
    )

    // P1-6: Explicitly uncheck Order Note -> reload -> stays UNCHECKED and submits order_note: ""
    const noteSave = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.getByLabel('Add a note to your order').uncheck()
    assert.equal((await noteSave).status(), 200)

    cartState.cart_item498_A.email = null
    cartState.cart_item498_A.shipping_address = null
    cartState.cart_item498_A.billing_address = null
    await p.reload({ waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.getElementById('checkout-email') as HTMLInputElement | null)?.value === 'shopper498@example.test'
    )
    assert.equal(await p.getByLabel('Add a note to your order').isChecked(), false)
    assert.equal(await p.getByLabel('Order note').count(), 0)
    assert.equal(await p.inputValue('#billing-address-1'), '88 Pine Street')
    await assertZeroPiiAndCardFieldsInStorage(p, /shopper498@|Elena|Lexington|Pine Street|Marcus|ribbon/i)

    // P1-5: Embedded Apple Pay on /checkout MUST save draft to encrypted HttpOnly Cookie + opaque nonce
    await p.getByTestId('checkout-shipping-options').getByText('FREE', { exact: true }).waitFor({ state: 'visible' })
    await p.getByTestId('payment-method-pp_oceanpayment-applepay_oceanpayment').click()
    const applePaySave = p.waitForResponse(
      (r) =>
        r.url().endsWith('/pay/api/checkout-draft') &&
        r.request().postDataJSON()?.action === 'save' &&
        r.request().postDataJSON()?.meta?.provider === 'pp_oceanpayment-applepay_oceanpayment'
    )
    await p.getByTestId('checkout-pay-button').click()
    assert.equal((await applePaySave).status(), 200)
    assert.equal(lastSubmittedOrderNote, '', 'Unchecked Order Note must submit empty order_note')
    assert.ok((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE))

    // P2-3: Manual visit to /checkout/success with NO verified receipt must NOT wipe active cart draft!
    receiptAvailable = false
    await p.goto('/checkout/success', { waitUntil: 'networkidle' })
    await p.getByTestId('checkout-success-fallback').waitFor({ state: 'visible' })
    assert.ok((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE))
    const cartKeyA = checkoutDraftStorageKey('cart', 'cart_item498_A')
    assert.ok(await p.evaluate((k) => sessionStorage.getItem(k), cartKeyA))

    // P2-2: In-place switch from Cart A (Apple Pay / Klarna) to Cart B WITHOUT remounting resets selectedProvider & leaks 0 fields
    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.getElementById('checkout-email') as HTMLInputElement | null)?.value === 'shopper498@example.test'
    )
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    assert.equal(
      await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').getAttribute('aria-checked'),
      'true'
    )
    activeCartId = 'cart_item498_B'
    await setSignedCartCookie(activeCartId)
    await p.evaluate(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'd4u_cart_signal_v1',
          newValue: JSON.stringify({ senderId: 'other-tab-cart-b', eventId: 'evt-switch-cart-b' }),
        })
      )
    })
    await p.getByText('Diamond Stud Earrings').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#checkout-email'), '')
    assert.equal(await p.inputValue('#shipping-first-name'), '')
    assert.equal(
      await p.getByTestId('payment-method-pp_oceanpayment-applepay_oceanpayment').getAttribute('aria-checked'),
      'false'
    )
    assert.equal(
      await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').getAttribute('aria-checked'),
      'false'
    )

    // Confirmed receipt on /checkout/success DOES clear cart drafts
    receiptAvailable = true
    const clearAfterReceipt = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'clear'
    )
    await p.goto('/checkout/success', { waitUntil: 'networkidle' })
    await p.getByTestId('checkout-success-receipt').waitFor({ state: 'visible' })
    await clearAfterReceipt
    assert.equal(await p.evaluate((k) => sessionStorage.getItem(k), cartKeyA), null)
    assert.equal((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE), false)
  })

  it('Path 4 (/payit & /pay/inv_...): preserves edits over prefilled server invoice, keeps embedded card cookie without save->discard (P1-5), and prevents 404 pagehide rewrite (P1-4)', async () => {
    const p = page!
    invoicePrefillEmail[INVOICE_TOKEN_A] = 'old.server@example.test'
    invoicePrefillShipping[INVOICE_TOKEN_A] = {
      first_name: 'OldFirst',
      last_name: 'OldLast',
      address_1: '1 Old Road',
      address_2: '',
      city: 'Chicago',
      province: 'IL',
      postal_code: '60601',
      country_code: 'US',
      phone: '+13125550100',
    }

    await p.goto(`/payit/200498/${PAYIT_KEY_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#invoice-email'), 'old.server@example.test')

    await p.locator('#invoice-email').fill('modified.payer@example.test')
    await p.locator('#invoice-shipping-first-name').fill('Claire')
    await p.locator('#invoice-shipping-last-name').fill('Bennett')
    await p.locator('#invoice-shipping-address-1').fill('999 Brickell Ave')
    await p.locator('#invoice-shipping-city').fill('Miami')
    await p.locator('#invoice-shipping-province').selectOption('FL')
    await p.locator('#invoice-shipping-postal-code').fill('33131')
    await p.locator('#invoice-shipping-phone').fill('+13055550188')
    await p.getByLabel(/Use same address for billing/i).uncheck()
    await p.locator('#invoice-billing-first-name').fill('David')
    await p.locator('#invoice-billing-last-name').fill('Stone')
    await p.locator('#invoice-billing-address-1').fill('500 Boylston St')
    await p.locator('#invoice-billing-city').fill('Boston')
    await p.locator('#invoice-billing-province').selectOption('MA')
    await p.locator('#invoice-billing-postal-code').fill('02116')
    await p.locator('#invoice-billing-phone').fill('+16175550177')
    await p.getByTestId('invoice-method-pp_oceanpayment-klarna_oceanpayment').click()

    await p.getByTestId('invoice-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')

    await p.goBack({ waitUntil: 'networkidle' })
    await p.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#invoice-email'), 'modified.payer@example.test')
    assert.equal(await p.inputValue('#invoice-shipping-address-1'), '999 Brickell Ave')
    assert.equal(await p.inputValue('#invoice-billing-address-1'), '500 Boylston St')
    assert.equal(await p.isChecked('[data-testid="invoice-method-pp_oceanpayment-klarna_oceanpayment"]'), true)
    await assertZeroPiiAndCardFieldsInStorage(
      p,
      /modified\.payer|Claire|Brickell|Boylston|3055550188/i,
      [INVOICE_TOKEN_A, INVOICE_TOKEN_B]
    )

    // P1-5: Embedded Credit Card on invoice must save WITHOUT triggering save -> discard!
    const embeddedDraftActions: string[] = []
    await p.getByTestId('invoice-method-pp_oceanpayment_oceanpayment').click()
    await p.locator('#oceanpayment-iframe-card').waitFor({ state: 'visible' })
    await p.waitForTimeout(300) // flush debounce before recording submit actions
    await p.route('**/pay/api/checkout-draft', async (route) => {
      embeddedDraftActions.push(route.request().postDataJSON()?.action ?? 'unknown')
      await route.continue()
    })
    const embeddedSave = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.getByTestId('invoice-pay-button').click()
    assert.equal((await embeddedSave).status(), 200)
    await p.waitForTimeout(300)
    assert.deepEqual(embeddedDraftActions, ['save'], 'Invoice embedded card submit must NEVER emit save -> discard')
    assert.ok((await context!.cookies()).some((c) => c.name.includes('checkout_draft')))
    await p.unroute('**/pay/api/checkout-draft')

    // P1-4: Invoice refresh returning 404 disables writes & clears both layers; navigating away (pagehide) must NOT rewrite!
    await p.goto(`/pay/${INVOICE_TOKEN_404}`, { waitUntil: 'networkidle' })
    await p.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    const save404 = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#invoice-email').fill('aboutto404@example.test')
    await p.locator('#invoice-shipping-address-1').fill('404 Ghost Rd')
    assert.equal((await save404).status(), 200)

    invoiceStatuses[INVOICE_TOKEN_404] = '404'
    const clear404 = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'clear'
    )
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await p.getByTestId('invoice-error-card').waitFor({ state: 'visible' })
    await clear404
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)

    // Navigate away to blank same-origin page (fires pagehide): must issue ZERO saves & keep cookie/storage empty!
    const post404Actions: string[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      post404Actions.push(route.request().postDataJSON()?.action ?? 'unknown')
      await route.continue()
    })
    await p.route(origin + '/blank-after-404', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Blank' })
    )
    await p.goto('/blank-after-404')
    await p.waitForTimeout(250)
    assert.deepEqual(post404Actions, [], 'Navigating away after 404 must never rewrite draft')
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)
    const inv404Key = checkoutDraftStorageKey('invoice', INVOICE_TOKEN_404)
    assert.equal(await p.evaluate((k) => sessionStorage.getItem(k), inv404Key), null)
  })

  it('Path 5 (Codex P0-1, P0-2, P1-4): cross-tab real logout wipes all PII on fresh reload, /checkout paused save + session switch blocks old gateway & cookie, and /account/checkout-resume Fresh Bag wipes both layers', async () => {
    const p = page!
    const host = new URL(origin).hostname

    // === P0-1: Cross-tab real /account/api/auth/logout clears HttpOnly Cookie; original tab fresh load has 0 old PII ===
    sessionCustomerEmail = 'payer.p0@example.test'
    await context!.addCookies([
      { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
    ])
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.locator('#card-email').fill('payer.p0@example.test')
    await p.locator('#card-shipping-first-name').fill('First')
    await p.locator('#card-shipping-last-name').fill('Payer')
    await p.locator('#card-shipping-address-1').fill('111 Private Ln')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10001')
    await p.locator('#card-shipping-phone').fill('+12125550101')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-first-name').fill('Bill')
    await p.locator('#card-billing-last-name').fill('Owner')
    await p.locator('#card-billing-address-1').fill('222 Secret Billing Rd')
    await p.locator('#card-billing-city').fill('New York')
    await p.locator('#card-billing-province').selectOption('NY')
    await p.locator('#card-billing-postal-code').fill('10002')
    await p.locator('#card-billing-phone').fill('+12125550102')
    await p.getByTestId('card-payment-method-paypal_ppcp').click()
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    assert.ok((await context!.cookies()).some((c) => c.name.includes('checkout_draft')))

    // Tab B calls REAL /account/api/auth/logout while Tab A is off-site on PayPal
    const tabB = await context!.newPage()
    await installDefaultRoutes(tabB)
    await tabB.route(origin + '/logout-host', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Logout Tab' })
    )
    await tabB.goto('/logout-host')
    const logoutStatus = await tabB.evaluate(async () => {
      const res = await fetch('/account/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      return res.status
    })
    assert.equal(logoutStatus, 200)
    await tabB.close()
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)

    // Tab A loads the same open card link fresh -> MUST show 0 old email, 0 old shipping, 0 old billing!
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true)
    assert.equal(await p.locator('#card-billing-address-1').count(), 0)
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)

    // === P0-2: /checkout session switch during paused draft `save` blocks old gateway navigation & discards late cookie ===
    const cartP02Id = 'cart_item498_p02'
    const cartP02: Record<string, unknown> = {
      id: cartP02Id,
      cart_revision: 'rev_p02',
      currency_code: 'usd',
      email: null,
      shipping_address: null,
      billing_address: null,
      item_count: 1,
      promotions: [],
      items: [{ id: 'li_p02', product_title: 'P02 Cuban Link', quantity: 1, unit_price: '299.00', line_total: '299.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }],
      item_subtotal: '299.00',
      total: '299.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    await setSignedCartCookie(cartP02Id)

    let pauseSubmitSave = false
    const savePaused = gate()
    const releaseSave = gate()
    const clearFinished = gate()
    const discardFinished = gate()
    let oceanNavigations = 0
    await p.route('https://secure.oceanpayment.com/**', async (route) => {
      oceanNavigations += 1
      await route.fulfill({ status: 200, contentType: 'text/html', body: 'Ocean' })
    })
    await p.route('**/account/api/**', (route) => {
      const reqPath = new URL(route.request().url()).pathname
      if (reqPath === '/account/api/auth/session') {
        return route.fulfill({ status: 200, json: { authenticated: false, customer: null } })
      }
      if (reqPath === '/account/api/addresses') {
        return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      }
      if (reqPath === '/account/api/cart') {
        return route.fulfill({ json: { cart: cartP02 } })
      }
      if (reqPath === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: FULL_POLICY_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      if (reqPath === '/account/api/checkout/status') return route.fulfill({ status: 404, json: {} })
      if (reqPath === '/account/api/checkout/address' || reqPath === '/account/api/checkout/shipping') {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>
        if (body.shipping_address) cartP02.shipping_address = body.shipping_address
        if (body.email) cartP02.email = body.email
        cartP02.shipping_methods = [{ shipping_option_id: 'std_free' }]
        return route.fulfill({
          json: {
            cart: cartP02,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/prepare') return route.fulfill({ json: { prepared: true } })
      if (reqPath === '/account/api/checkout/payment') {
        return route.fulfill({
          json: {
            attempt_ref: 'chk_p02_klarna',
            state: 'awaiting_provider',
            provider_id: 'pp_oceanpayment-klarna_oceanpayment',
            cart_id: cartP02Id,
            cart_revision: 'rev_p02',
            action: {
              kind: 'ocean_redirect',
              method: 'Klarna',
              sandbox: false,
              approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-p02',
            },
          },
        })
      }
      return route.fulfill({ status: 404, json: {} })
    })

    await p.route('**/pay/api/checkout-draft', async (route) => {
      const action = route.request().postDataJSON()?.action
      if (pauseSubmitSave && action === 'save') {
        pauseSubmitSave = false
        const resp = await route.fetch()
        savePaused.release()
        await releaseSave.wait
        await route.fulfill({ response: resp })
        return
      }
      if (action === 'clear') {
        const resp = await route.fetch()
        await route.fulfill({ response: resp })
        clearFinished.release()
        return
      }
      if (action === 'discard') {
        const resp = await route.fetch()
        await route.fulfill({ response: resp })
        discardFinished.release()
        return
      }
      await route.continue()
    })

    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.locator('#checkout-email').fill('p02@example.test')
    await p.locator('#shipping-first-name').fill('Race')
    await p.locator('#shipping-last-name').fill('Test')
    await p.locator('#shipping-address-1').fill('500 Race Way')
    await p.locator('#shipping-city').fill('New York')
    await p.locator('#shipping-province').selectOption('NY')
    await p.locator('#shipping-postal-code').fill('10001')
    await p.locator('#shipping-phone').fill('+12125550190')
    await p.getByTestId('checkout-shipping-options').getByText('FREE', { exact: true }).waitFor({ state: 'visible' })
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    await p.waitForTimeout(350) // let debounced save finish first

    pauseSubmitSave = true
    await p.getByTestId('checkout-pay-button').click()
    await savePaused.wait

    // Fire cross-tab session change while submit `save` is paused in-flight
    await p.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('d4u-session-changed', {
          detail: { senderId: 'other-tab-p02', eventId: 'evt-p02-switch' },
        })
      )
    })
    await clearFinished.wait
    await p.waitForTimeout(350)
    releaseSave.release()
    await discardFinished.wait
    await p.waitForTimeout(250)

    assert.equal(oceanNavigations, 0, 'Must NEVER navigate to old gateway after session switch during save')
    assert.ok(new URL(p.url()).pathname === '/checkout', 'Must remain on /checkout')
    assert.equal((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE || c.name === DRAFT_COOKIE), false, 'Late save cookie must be discarded')
    const remainingKeysP02 = await p.evaluate(() =>
      Object.keys(sessionStorage).filter(
        (k) => k === 'd4u_checkout_draft_v1' || k.startsWith('d4u_draft_nonce_v2:') || k.includes('klarna')
      )
    )
    assert.deepEqual(remainingKeysP02, [], 'No draft nonce or klarna handoff may persist after session switch')
    await p.unroute('**/pay/api/checkout-draft')
    await p.unroute('**/account/api/**')

    // === P1-4: /account/checkout-resume Start a Fresh Bag hits REAL DELETE /account/api/cart and clears both layers ===
    const cartResumeId = 'cart_item498_resume'
    await setSignedCartCookie(cartResumeId)
    await p.route(origin + '/seed-resume-draft', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Seed' })
    )
    await p.goto('/seed-resume-draft')
    const seededResume = await p.evaluate(async (cid) => {
      const res = await fetch('/pay/api/checkout-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          kind: 'cart',
          target: cid,
          contact: {
            email: 'resume@example.test',
            shipping: {
              first_name: 'Res', last_name: 'Ume', address_1: '1 St', address_2: '',
              city: 'NY', province: 'NY', country_code: 'US', postal_code: '10001', phone: '2125550100',
            },
            sameAddress: true,
          },
        }),
      })
      const idx = await res.json()
      sessionStorage.setItem('d4u_checkout_draft_v1', JSON.stringify(idx))
      return res.status
    }, cartResumeId)
    assert.equal(seededResume, 200)
    assert.ok((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE))

    await p.route('**/account/api/cart/bind', (route) =>
      route.fulfill({
        status: 403,
        json: { code: 'CART_OWNERSHIP_CONFLICT', message: 'Bag belongs to another account.' },
      })
    )
    await p.route('**/shop', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html><body><h1>Shop</h1></body></html>' })
    )
    await p.goto('/account/checkout-resume', { waitUntil: 'networkidle' })
    await p.getByTestId('start-fresh-bag-button').waitFor({ state: 'visible' })
    const deleteCartResp = p.waitForResponse(
      (r) => new URL(r.url()).pathname === '/account/api/cart' && r.request().method() === 'DELETE'
    )
    await p.getByTestId('start-fresh-bag-button').click()
    assert.equal((await deleteCartResp).status(), 200)
    await p.waitForURL((u) => u.pathname === '/shop')
    assert.equal((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE), false)
    assert.equal(await p.evaluate(() => sessionStorage.getItem('d4u_checkout_draft_v1')), null)
  })

  it('Path 6 (Codex R2 Browser Counterexamples): delayed leave-page save vs real logout (card + deposit), 2.85s timeout switch, same-cart cart_revision race, unchecked Order Note in-flight reload, 1000-CJK/Emoji round-trip, cart DELETE & old receipt isolation, legacy index fallback, paid-card 1x clear, and Pay re-click TTL immutability', async () => {
    const p = page!
    const host = new URL(origin).hostname

    // === 1. P0-1: Real leave-page delayed save (card + deposit) vs Tab B real POST /account/api/auth/logout ===
    for (const flow of ['card', 'deposit'] as const) {
      sessionCustomerEmail = 'leavepage.p0@example.test'
      await context!.addCookies([
        { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
        { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
        { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      ])
      const targetPath = flow === 'card' ? `/pay/${CARD_TOKEN_A}` : `/pay/deposit/${DEPOSIT_HANDLE}`
      const holdSaveReached = gate()
      const releaseHeldSave = gate()
      let holdNextSave = false

      await p.route('**/pay/api/checkout-draft', async (route) => {
        const body = route.request().postDataJSON() as { action?: string } | null
        if (holdNextSave && body?.action === 'save') {
          holdNextSave = false
          const resp = await route.fetch()
          holdSaveReached.release()
          await releaseHeldSave.wait
          await route.fulfill({ response: resp })
          return
        }
        await route.continue()
      })
      await p.route(origin + '/leave-blank-' + flow, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<html><body>Blank</body></html>' })
      )

      await p.goto(targetPath, { waitUntil: 'networkidle' })
      await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
      await p.locator('#card-email').fill(`leave.${flow}@example.test`)
      await p.locator('#card-shipping-first-name').fill('LeaveFirst')
      await p.locator('#card-shipping-address-1').fill('777 Leave Page Rd')
      await p.getByTestId('card-same-billing-address').uncheck()
      await p.locator('#card-billing-address-1').fill('888 Secret Billing Blvd')
      if (flow === 'deposit') {
        await p.locator('[data-testid="deposit-optional-brief"] summary').click()
        await p.locator('#deposit-brief-notes').fill('Secret deposit note before logout')
      }
      // Wait for initial debounce to settle, then make one final edit and IMMEDIATELY navigate away (<220ms)
      await p.waitForTimeout(300)
      holdNextSave = true
      await p.locator('#card-shipping-address-1').fill('777 Final Unsaved Leave Rd')
      // Navigate immediately before 220ms debounce -> triggers pagehide keepalive save whose 200 response is held!
      const navPromise = p.goto('/leave-blank-' + flow)
      await holdSaveReached.wait
      await navPromise

      // Tab B performs REAL POST /account/api/auth/logout + full cross-tab notifications
      const tabB = await context!.newPage()
      await installDefaultRoutes(tabB)
      await tabB.route(origin + '/logout-r3-' + flow, (route) =>
        route.fulfill({ contentType: 'text/html', body: 'Logout' })
      )
      await tabB.goto('/logout-r3-' + flow)
      const logoutJson = await tabB.evaluate(async () => {
        const res = await fetch('/account/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
        await fetch('/pay/api/checkout-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'clear' }),
        })
        localStorage.setItem(
          'd4u_auth_session_signal_v1',
          JSON.stringify({ senderId: 'tab-b', eventId: 'logout-evt-' + Date.now() })
        )
        return { status: res.status, body: await res.json() }
      })
      assert.equal(logoutJson.status, 200)
      assert.equal(logoutJson.body.local_cleared, true)
      assert.equal(logoutJson.body.remote_revoked, true)
      await tabB.close()

      // Release the delayed pre-logout save response (browser receives old gen cookie AFTER logout!)
      releaseHeldSave.release()
      await p.waitForTimeout(200)
      await p.unroute('**/pay/api/checkout-draft')

      // Tab A navigates fresh to original card/deposit page -> MUST show 0 old PII and destroy late cookie!
      const readStatuses: number[] = []
      await p.route('**/pay/api/checkout-draft', async (route) => {
        const body = route.request().postDataJSON() as { action?: string } | null
        const resp = await route.fetch()
        if (body?.action === 'read') readStatuses.push(resp.status())
        await route.fulfill({ response: resp })
      })
      await p.goto(targetPath, { waitUntil: 'networkidle' })
      await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
      assert.equal(await p.inputValue('#card-email'), '', `${flow}: old email must NOT resurrect after real logout`)
      assert.equal(await p.inputValue('#card-shipping-address-1'), '', `${flow}: old shipping must NOT resurrect`)
      assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true, `${flow}: old separate billing must NOT resurrect`)
      if (flow === 'deposit') {
        assert.equal(await p.inputValue('#deposit-brief-notes'), '', 'deposit: old design notes must NOT resurrect')
        assert.equal(await p.locator('[data-testid="deposit-optional-brief"]').getAttribute('open'), null)
      }
      assert.ok(
        readStatuses.every((s) => s === 204),
        `${flow}: any read against late pre-logout cookie must return 204`
      )
      assert.equal(
        (await context!.cookies()).some((c) => c.name.includes('checkout_draft')),
        false,
        `${flow}: late pre-logout cookie must be cleared`
      )
      await p.unroute('**/pay/api/checkout-draft')
    }

    // === 2. P0-2: Same cart ID item/price/cart_revision update via d4u_cart_signal_v1 while Klarna save is paused + 2.85s delayed timeout ===
    const cartRaceId = 'cart_item498_race'
    let raceCart: Record<string, unknown> = {
      id: cartRaceId,
      cart_revision: 'rev_race_1',
      currency_code: 'usd',
      email: null,
      shipping_address: null,
      billing_address: null,
      item_count: 1,
      promotions: [],
      items: [{ id: 'li_race_1', product_title: 'Original Gold Ring', quantity: 1, unit_price: '299.00', line_total: '299.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }],
      item_subtotal: '299.00',
      total: '299.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    await setSignedCartCookie(cartRaceId)
    let raceGatewayNavs = 0
    await p.route('https://secure.oceanpayment.com/**', async (route) => {
      raceGatewayNavs += 1
      await route.fulfill({ status: 200, contentType: 'text/html', body: 'Ocean' })
    })
    let lastRaceOrderNote: string | null = null
    await p.route('**/account/api/**', (route) => {
      const reqPath = new URL(route.request().url()).pathname
      if (reqPath === '/account/api/auth/session') return route.fulfill({ status: 200, json: { authenticated: false, customer: null } })
      if (reqPath === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      if (reqPath === '/account/api/cart') return route.fulfill({ json: { cart: raceCart } })
      if (reqPath === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: FULL_POLICY_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      if (reqPath === '/account/api/checkout/status') return route.fulfill({ status: 404, json: {} })
      if (reqPath === '/account/api/checkout/address' || reqPath === '/account/api/checkout/shipping') {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>
        if (typeof body.order_note === 'string') lastRaceOrderNote = body.order_note
        if (body.shipping_address) raceCart.shipping_address = body.shipping_address
        if (body.email) raceCart.email = body.email
        raceCart.shipping_methods = [{ shipping_option_id: 'std_free' }]
        return route.fulfill({
          json: {
            cart: raceCart,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/prepare') return route.fulfill({ json: { prepared: true } })
      if (reqPath === '/account/api/checkout/payment') {
        return route.fulfill({
          json: {
            attempt_ref: 'chk_race_klarna_' + String(raceCart.cart_revision),
            state: 'awaiting_provider',
            provider_id: 'pp_oceanpayment-klarna_oceanpayment',
            cart_id: cartRaceId,
            cart_revision: String(raceCart.cart_revision),
            action: {
              kind: 'ocean_redirect',
              method: 'Klarna',
              sandbox: false,
              approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-race',
            },
          },
        })
      }
      return route.fulfill({ status: 404, json: {} })
    })

    let pauseKlarnaSave = false
    const klarnaSavePaused = gate()
    const releaseKlarnaSave = gate()
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string } | null
      if (pauseKlarnaSave && body?.action === 'save') {
        pauseKlarnaSave = false
        const resp = await route.fetch()
        klarnaSavePaused.release()
        await releaseKlarnaSave.wait
        await route.fulfill({ response: resp })
        return
      }
      await route.continue()
    })

    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.locator('#checkout-email').fill('race@example.test')
    await p.locator('#shipping-first-name').fill('Sam')
    await p.locator('#shipping-last-name').fill('Lee')
    await p.locator('#shipping-address-1').fill('100 Race St')
    await p.locator('#shipping-city').fill('New York')
    await p.locator('#shipping-province').selectOption('NY')
    await p.locator('#shipping-postal-code').fill('10001')
    await p.locator('#shipping-phone').fill('+12125550191')
    await p.getByTestId('checkout-shipping-options').getByText('FREE', { exact: true }).waitFor({ state: 'visible' })
    await p.getByLabel('Add a note to your order').check()
    await p.getByLabel('Order note').fill('Retractable race note')
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    await p.waitForTimeout(350)

    pauseKlarnaSave = true
    await p.getByTestId('checkout-pay-button').click()
    await klarnaSavePaused.wait

    // Same cart ID updated with NEW item, NEW total, NEW cart_revision via d4u_cart_signal_v1!
    raceCart = {
      ...raceCart,
      cart_revision: 'rev_race_2',
      items: [{ id: 'li_race_2', product_title: 'Updated Platinum Band', quantity: 1, unit_price: '599.00', line_total: '599.00' }],
      item_subtotal: '599.00',
      total: '599.00',
    }
    await p.evaluate(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'd4u_cart_signal_v1',
          newValue: JSON.stringify({ senderId: 'other-tab-rev2', eventId: 'evt-rev2' }),
        })
      )
    })
    await p.getByText('Updated Platinum Band').waitFor({ state: 'visible' })
    releaseKlarnaSave.release()
    await p.waitForTimeout(300)
    assert.equal(raceGatewayNavs, 0, 'Same-cart cart_revision/price change during Klarna save MUST block old gateway navigation')
    assert.equal(new URL(p.url()).pathname, '/checkout')
    await p.unroute('**/pay/api/checkout-draft')

    // === 3. P1-6: Unchecking Order Note while save request is held BEFORE reaching BFF + immediate reload ===
    // Reload first to ensure restored checked note is active
    await p.reload({ waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    await p.waitForFunction(
      () => (document.getElementById('checkout-email') as HTMLInputElement | null)?.value === 'race@example.test'
    )
    assert.equal(await p.getByLabel('Add a note to your order').isChecked(), true)
    assert.equal(await p.getByLabel('Order note').inputValue(), 'Retractable race note')

    const heldUncheckSaves: Array<{ release: () => void }> = []
    const firstUncheckHeld = gate()
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string; meta?: { includeNote?: boolean } } | null
      if (body?.action === 'save' && body.meta?.includeNote === false) {
        const g = gate()
        heldUncheckSaves.push(g)
        firstUncheckHeld.release()
        await g.wait
        await route.continue()
        return
      }
      await route.continue()
    })

    // Uncheck Order Note -> immediate save (no 220ms wait!) is held BEFORE reaching BFF -> reload!
    await p.getByLabel('Add a note to your order').uncheck()
    await firstUncheckHeld.wait
    await p.reload({ waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    // Release held uncheck saves AFTER new document loaded
    for (const h of heldUncheckSaves) h.release()
    await p.waitForTimeout(250)
    assert.equal(
      await p.getByLabel('Add a note to your order').isChecked(),
      false,
      'Reload during held uncheck save MUST NOT re-check Order Note'
    )
    assert.equal(await p.getByLabel('Order note').count(), 0)
    // Click Pay -> submitted order_note MUST be "" (never the retracted note!)
    await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
    await p.getByTestId('checkout-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'secure.oceanpayment.com')
    assert.equal(lastRaceOrderNote, '', 'Retracted Order Note must submit empty order_note')
    await p.unroute('**/pay/api/checkout-draft')

    // === 4. P0-2: 2.85s delayed save (>2500ms timeout) during session switch leaves zero readable draft ===
    await p.goto('/checkout', { waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    let delay2850 = true
    let delayed2850Nonce = ''
    const delayed2850Started = gate()
    const delayed2850Finished = gate()
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string } | null
      if (delay2850 && body?.action === 'save') {
        delay2850 = false
        const resp = await route.fetch()
        try {
          const json = (await resp.json()) as { nonce?: string }
          if (typeof json.nonce === 'string') delayed2850Nonce = json.nonce
        } catch {
          // Ignore parse error
        }
        delayed2850Started.release()
        await new Promise((r) => setTimeout(r, 2850))
        try {
          await route.fulfill({ response: resp })
        } catch {
          // Client aborted at 2500ms
        }
        delayed2850Finished.release()
        return
      }
      await route.continue()
    })
    await p.locator('#checkout-email').fill('timeout2850@example.test')
    await delayed2850Started.wait
    await p.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('d4u-session-changed', {
          detail: { senderId: 'tab-timeout-switch', eventId: 'evt-timeout-2850' },
        })
      )
    })
    await delayed2850Finished.wait
    await p.waitForTimeout(200)
    await p.unroute('**/pay/api/checkout-draft')
    // Clear server cart fields to verify draft cookie is dead after reload
    raceCart.email = null
    raceCart.shipping_address = null
    await p.reload({ waitUntil: 'networkidle' })
    await p.locator('#checkout-email').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#checkout-email'), '', '2.85s delayed save after session switch must never restore')
    // Even if a client replays the exact pre-switch nonce against the late cookie,
    // __Secure-d4u_draft_gen_v1 mismatch immediately rejects with 204 and destroys the late cookie!
    assert.ok(delayed2850Nonce.length === 43, 'Should have captured pre-switch nonce')
    const lateReadProbe = await p.evaluate(
      async ({ cid, n }) => {
        const res = await fetch('/pay/api/checkout-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'read', kind: 'cart', target: cid, nonce: n }),
        })
        return { status: res.status, text: await res.text() }
      },
      { cid: cartRaceId, n: delayed2850Nonce }
    )
    assert.equal(lateReadProbe.status, 204, 'Late 2.85s cookie from old generation must return 204 on read')
    assert.equal(lateReadProbe.text, '')
    assert.equal((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE || c.name === DRAFT_COOKIE), false)
    await p.unroute('**/account/api/**')

    // === 5. P2-2: 1000 Chinese chars & 1000 Emoji full deposit form round-trip in Chromium ===
    const cjkNotes = Array.from({ length: 1000 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')
    const emojiNotes = Array.from({ length: 1000 }, (_, i) => String.fromCodePoint(0x1f300 + i)).join('')
    await p.goto(`/pay/deposit/${DEPOSIT_HANDLE}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.locator('#card-email').fill('unicode.buyer@example.test')
    await p.locator('#card-shipping-first-name').fill('Wei')
    await p.locator('#card-shipping-last-name').fill('Zhang')
    await p.locator('#card-shipping-address-1').fill('725 Fifth Avenue')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10022')
    await p.locator('#card-shipping-phone').fill('+12125550188')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-first-name').fill('Lin')
    await p.locator('#card-billing-last-name').fill('Mei')
    await p.locator('#card-billing-address-1').fill('350 Madison Ave')
    await p.locator('#card-billing-city').fill('New York')
    await p.locator('#card-billing-province').selectOption('NY')
    await p.locator('#card-billing-postal-code').fill('10017')
    await p.locator('#card-billing-phone').fill('+12125550189')
    await p.locator('[data-testid="deposit-optional-brief"] summary').click()
    for (const notesSample of [cjkNotes, emojiNotes]) {
      const saveUni = p.waitForResponse(
        (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
      )
      await p.locator('#deposit-brief-notes').fill(notesSample)
      assert.equal((await saveUni).status(), 200)
      await p.reload({ waitUntil: 'networkidle' })
      await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
      await p.waitForFunction(
        () => (document.getElementById('card-email') as HTMLInputElement | null)?.value === 'unicode.buyer@example.test'
      )
      assert.equal(await p.inputValue('#deposit-brief-notes'), notesSample)
      assert.equal(await p.inputValue('#card-shipping-address-1'), '725 Fifth Avenue')
      assert.equal(await p.inputValue('#card-billing-address-1'), '350 Madison Ave')
    }

    // === 6. P2-3: Real DELETE /account/api/cart must NOT delete an active Card draft + P2-1 Pay re-click exp unchanged ===
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    const saveCardForDel = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#card-email').fill('keep.card@example.test')
    await p.locator('#card-shipping-first-name').fill('Keep')
    await p.locator('#card-shipping-last-name').fill('Card')
    await p.locator('#card-shipping-address-1').fill('555 Keep Card Blvd')
    await p.locator('#card-shipping-city').fill('New York')
    await p.locator('#card-shipping-province').selectOption('NY')
    await p.locator('#card-shipping-postal-code').fill('10001')
    await p.locator('#card-shipping-phone').fill('+12125550177')
    assert.equal((await saveCardForDel).status(), 200)
    await p.waitForTimeout(300) // settle final edit save

    // Call real DELETE /account/api/cart -> Card draft cookie MUST survive!
    const delStatus = await p.evaluate(async () => {
      const res = await fetch('/account/api/cart', { method: 'DELETE' })
      return res.status
    })
    assert.equal(delStatus, 200)
    assert.ok((await context!.cookies()).some((c) => c.name.includes('checkout_draft')))
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), 'keep.card@example.test')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '555 Keep Card Blvd')

    // P2-1: Re-clicking Pay without editing any field MUST NOT extend draft exp!
    const cardKeyA = checkoutDraftStorageKey('card', CARD_TOKEN_A)
    const expBeforePayReclick = await p.evaluate(
      (k) => JSON.parse(sessionStorage.getItem(k) || 'null')?.exp ?? null,
      cardKeyA
    )
    assert.ok(typeof expBeforePayReclick === 'number')
    await p.waitForTimeout(150)
    await p.getByTestId('card-pay-button').click()
    await p.waitForURL((u) => u.hostname === 'www.sandbox.paypal.com')
    await p.goBack({ waitUntil: 'networkidle' })
    const expAfterPayReclick = await p.evaluate(
      (k) => JSON.parse(sessionStorage.getItem(k) || 'null')?.exp ?? null,
      cardKeyA
    )
    assert.equal(expAfterPayReclick, expBeforePayReclick, 'Clicking Pay without editing must NOT extend draft exp')

    // === 7. P1-5: Legacy-only d4u_checkout_draft_v1 index survives visiting Card B and still restores Card A ===
    await p.evaluate((k) => {
      sessionStorage.removeItem(k)
    }, cardKeyA)
    assert.ok(await p.evaluate(() => sessionStorage.getItem('d4u_checkout_draft_v1')))
    await p.goto(`/pay/${CARD_TOKEN_B}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '')
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), 'keep.card@example.test')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '555 Keep Card Blvd')

    // === 8. P2-3: Paid card emits strictly 1 `clear` (never 2!) ===
    cardStatuses[CARD_TOKEN_A] = 'paid'
    const paidCardClearActions: string[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string } | null
      if (body?.action === 'clear') paidCardClearActions.push('clear')
      await route.continue()
    })
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-paid-receipt').waitFor({ state: 'visible' })
    await p.waitForTimeout(300)
    assert.equal(paidCardClearActions.length, 1, 'Paid card must emit strictly 1 clear request (no duplicates)')
    await p.unroute('**/pay/api/checkout-draft')

    // === 9. P2-3: Old signed receipt (for another cart OR legacy receipt without cart_id) MUST NOT wipe a new unpaid cart's draft ===
    const newUnpaidCartId = 'cart_item498_unpaid_new'
    await setSignedCartCookie(newUnpaidCartId)
    await p.route(origin + '/seed-unpaid-cart', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Seed' })
    )
    await p.goto('/seed-unpaid-cart')
    const seededCartStatus = await p.evaluate(async (cid) => {
      const res = await fetch('/pay/api/checkout-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          kind: 'cart',
          target: cid,
          contact: {
            email: 'unpaid.new@example.test',
            shipping: {
              first_name: 'New', last_name: 'Bag', address_1: '10 New Bag Ave', address_2: '',
              city: 'New York', province: 'NY', country_code: 'US', postal_code: '10001', phone: '+12125550133',
            },
            sameAddress: true,
          },
        }),
      })
      const idx = await res.json()
      const k = 'd4u_draft_nonce_v2:cart:' + cid
      sessionStorage.setItem('d4u_checkout_draft_v1', JSON.stringify(idx))
      return { status: res.status, idx, k }
    }, newUnpaidCartId)
    assert.equal(seededCartStatus.status, 200)
    const newCartKey = checkoutDraftStorageKey('cart', newUnpaidCartId)
    await p.evaluate(
      ({ k, idx }) => sessionStorage.setItem(k, JSON.stringify(idx)),
      { k: newCartKey, idx: seededCartStatus.idx }
    )

    // Mint REAL signed d4u_web_rcpt_v1 for an OLDER order (other cart_id, AND legacy without cart_id)
    for (const receiptPayload of [
      {
        id: 'ord_old_other_cart',
        display_id: '200111',
        cart_id: 'cart_old_already_paid',
        total: '150.00',
        currency_code: 'usd',
        status: 'completed',
        completed_at: new Date(Date.now() - 120_000).toISOString(),
        ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS),
      },
      {
        id: 'ord_old_legacy_no_cart_id',
        display_id: '200112',
        total: '150.00',
        currency_code: 'usd',
        status: 'completed',
        completed_at: new Date(Date.now() - 120_000).toISOString(),
        ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS),
      },
    ]) {
      const signedReceipt = signStorefrontCookieValue(
        RECEIPT_COOKIE_NAME,
        receiptPayload,
        TEST_COOKIE_SECRET
      )
      await context!.addCookies([
        {
          name: RECEIPT_COOKIE_NAME,
          value: encodeURIComponent(signedReceipt),
          domain: host,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ])
      // Visit /checkout/success hitting the REAL local /account/api/checkout/receipt endpoint (200!)
      const rcptResp = p.waitForResponse((r) => new URL(r.url()).pathname === '/account/api/checkout/receipt')
      await p.goto('/checkout/success', { waitUntil: 'networkidle' })
      assert.equal((await rcptResp).status(), 200)
      await p.getByTestId('checkout-success-receipt').waitFor({ state: 'visible' })
      await p.waitForTimeout(200)
      assert.ok(
        (await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE),
        `Receipt ${receiptPayload.id} must NOT wipe unpaid new cart draft cookie`
      )
      assert.ok(
        await p.evaluate((k) => sessionStorage.getItem(k), newCartKey),
        `Receipt ${receiptPayload.id} must NOT wipe unpaid new cart sessionStorage index`
      )
    }

    // === 10. P1-4: Invoice background polling 404 matches manual refresh 404 (clears invoice, disables draft, shows error card, zero pagehide rewrite) ===
    await p.clock.install({ time: Date.now() })
    await p.goto(`/pay/${INVOICE_TOKEN_404}`, { waitUntil: 'networkidle' })
    await p.getByTestId('invoice-unpaid-checkout').waitFor({ state: 'visible' })
    const saveInvPoll = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#invoice-email').fill('poll404@example.test')
    await p.locator('#invoice-shipping-address-1').fill('404 Polling St')
    await p.clock.runFor(400)
    assert.equal((await saveInvPoll).status(), 200)

    invoiceStatuses[INVOICE_TOKEN_404] = '404'
    const clearPoll404 = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'clear'
    )
    // Advance past the 30s background poll interval -> polling hits 404!
    await p.clock.runFor(31_000)
    await clearPoll404
    await p.getByTestId('invoice-error-card').waitFor({ state: 'visible' })
    assert.equal(await p.getByTestId('invoice-unpaid-checkout').count(), 0, 'Polling 404 must clear stale invoice UI')
    assert.equal((await context!.cookies()).some((c) => c.name.includes('checkout_draft')), false)
  })

  it('Path 7 (Codex R3 Browser Counterexamples): pure-HTTP zero-notification logout blocks delayed read & save resurrection on card, blocks /checkout gateway jumps (pure-HTTP logout + in-flight cart signal + switched attempt), deduplicates pagehide/visibilitychange saves, and isolates delayed receipt clear(cart, A) from Tab B card/invoice drafts', async () => {
    const p = page!
    const host = new URL(origin).hostname

    const doPureHttpLogoutNoJsNotify = async (tag: string) => {
      const tab = await context!.newPage()
      await installDefaultRoutes(tab)
      await tab.route(origin + '/pure-http-logout-' + tag, (route) =>
        route.fulfill({ contentType: 'text/html', body: 'Pure HTTP Logout' })
      )
      await tab.goto('/pure-http-logout-' + tag)
      const res = await tab.evaluate(async () => {
        const r = await fetch('/account/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
        return { status: r.status, body: await r.json() }
      })
      await tab.close()
      assert.equal(res.status, 200)
      assert.equal(res.body.local_cleared, true)
      assert.equal(res.body.remote_revoked, true)
    }

    // === 1A. P0-1: Pure HTTP logout (ZERO JS notification!) while delayed `read` 200 is held -> 0 old fields restored! ===
    sessionCustomerEmail = 'pure.p01a@example.test'
    await context!.addCookies([
      { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
    ])
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    const saveInitialP01 = p.waitForResponse(
      (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
    )
    await p.locator('#card-email').fill('old.payer.p01@example.test')
    await p.locator('#card-shipping-address-1').fill('111 Old Payer Way')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-address-1').fill('222 Old Billing Ave')
    assert.equal((await saveInitialP01).status(), 200)
    await p.waitForTimeout(300)

    const heldReadReached = gate()
    const releaseHeldRead = gate()
    let holdOneRead = true
    const seenGenChangedHeaders: string[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string } | null
      if (holdOneRead && body?.action === 'read') {
        holdOneRead = false
        const resp = await route.fetch()
        assert.equal(resp.status(), 200)
        heldReadReached.release()
        await releaseHeldRead.wait
        await route.fulfill({ response: resp })
        return
      }
      const resp = await route.fetch()
      if (resp.headers()['x-d4u-draft-gen-changed'] === '1') {
        seenGenChangedHeaders.push(body?.action || 'unknown')
      }
      await route.fulfill({ response: resp })
    })

    const reloadP01 = p.reload({ waitUntil: 'networkidle' })
    await heldReadReached.wait
    await doPureHttpLogoutNoJsNotify('p01a')
    assert.equal((await context!.cookies()).some((c) => c.name === DRAFT_COOKIE), false)
    releaseHeldRead.release()
    await reloadP01
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '', 'Delayed read after pure-HTTP logout must NOT populate old email')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '', 'Delayed read after pure-HTTP logout must NOT populate old shipping')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true, 'Delayed read after pure-HTTP logout must NOT reopen separate billing')
    assert.ok(seenGenChangedHeaders.includes('verify_gen'), 'verify_gen must observe X-D4U-Draft-Gen-Changed: 1')
    await p.unroute('**/pay/api/checkout-draft')

    // === 1B. P0-1: Already-restored card form + pure HTTP logout (ZERO JS notification!) + user edits address_2 ->
    //         `save` blocked by X-D4U-Draft-Gen-Changed: 1 AND stale form immediately wiped (0 old fields enter new gen!) ===
    sessionCustomerEmail = 'pure.p01b@example.test'
    await context!.addCookies([
      { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
      { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
    ])
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.locator('#card-email').fill('prior.gen.payer@example.test')
    await p.locator('#card-shipping-address-1').fill('333 Prior Gen St')
    await p.getByTestId('card-same-billing-address').uncheck()
    await p.locator('#card-billing-address-1').fill('444 Prior Billing Rd')
    await p.waitForTimeout(350)
    await p.reload({ waitUntil: 'networkidle' })
    await p.waitForFunction(
      () => (document.getElementById('card-email') as HTMLInputElement | null)?.value === 'prior.gen.payer@example.test'
    )

    // Tab B performs pure HTTP logout with ZERO JS notification while Tab A still displays the old form!
    await doPureHttpLogoutNoJsNotify('p01b')
    const saveRejectedGen = p.waitForResponse(
      (r) =>
        r.url().endsWith('/pay/api/checkout-draft') &&
        r.request().postDataJSON()?.action === 'save' &&
        r.headers()['x-d4u-draft-gen-changed'] === '1'
    )
    // User edits just shipping address line 2 -> save MUST carry expected_gen_tag and be rejected!
    if ((await p.locator('#card-shipping-address-2').count()) === 0) {
      await p.getByRole('button', { name: '+ Add apartment, suite, etc.' }).first().click()
    }
    await p.locator('#card-shipping-address-2').fill('Apt 9B')
    const rejectedResp = await saveRejectedGen
    assert.equal(rejectedResp.status(), 204)
    assert.equal(rejectedResp.headers()['x-d4u-draft-gen-changed'], '1')
    // CardCheckoutClient immediately wipes the stale form!
    await p.waitForFunction(
      () => (document.getElementById('card-email') as HTMLInputElement | null)?.value === ''
    )
    assert.equal(await p.inputValue('#card-shipping-address-1'), '')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true)
    assert.equal((await context!.cookies()).some((c) => c.name === DRAFT_COOKIE), false)
    // Fresh reload proves 0 old fields entered the new generation!
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    assert.equal(await p.inputValue('#card-email'), '')
    assert.equal(await p.inputValue('#card-shipping-address-1'), '')
    assert.equal(await p.isChecked('[data-testid="card-same-billing-address"]'), true)

    // === 2. P0-2: Three remaining /checkout jump windows ALL yield 0 gateway navigations ===
    const p02CartId = 'cart_item498_r4_p02'
    let p02Cart: Record<string, unknown> = {
      id: p02CartId,
      cart_revision: 'rev_r4_same',
      currency_code: 'usd',
      email: null,
      shipping_address: null,
      billing_address: null,
      item_count: 1,
      promotions: [],
      items: [{ id: 'li_r4_1', product_title: 'R4 Gold Bracelet', quantity: 1, unit_price: '499.00', line_total: '499.00' }],
      shipping_methods: [{ shipping_option_id: 'std_free' }],
      item_subtotal: '499.00',
      total: '499.00',
      shipping_total: '0.00',
      discount_total: '0.00',
      tax_total: '0.00',
    }
    let p02GatewayNavs = 0
    let p02HoldCartGet = false
    let p02CartGetStarted = gate()
    let p02CartGetRelease = gate()
    let p02StatusAttemptRef: string | null = null

    await p.route('https://secure.oceanpayment.com/**', async (route) => {
      p02GatewayNavs += 1
      await route.fulfill({ status: 200, contentType: 'text/html', body: 'Old Gateway' })
    })
    await p.route('**/account/api/**', async (route) => {
      const reqPath = new URL(route.request().url()).pathname
      if (reqPath === '/account/api/auth/logout') return route.continue()
      if (reqPath === '/account/api/auth/session') return route.fulfill({ status: 200, json: { authenticated: false, customer: null } })
      if (reqPath === '/account/api/addresses') return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
      if (reqPath === '/account/api/cart') {
        if (p02HoldCartGet) {
          p02HoldCartGet = false
          p02CartGetStarted.release()
          await p02CartGetRelease.wait
        }
        return route.fulfill({ json: { cart: p02Cart } })
      }
      if (reqPath === '/account/api/checkout/payment-methods') {
        return route.fulfill({
          json: {
            methods: FULL_POLICY_METHODS,
            applepay_enabled: true,
            applepay_hosted: false,
            ocean_sandbox: false,
            ocean: { enabled: true, threshold: 1000 },
          },
        })
      }
      if (reqPath === '/account/api/checkout/status') {
        if (!p02StatusAttemptRef) return route.fulfill({ status: 404, json: {} })
        return route.fulfill({
          json: {
            attempt_ref: p02StatusAttemptRef,
            state: 'awaiting_provider',
            safe_to_retry: false,
            provider_id: 'pp_oceanpayment-klarna_oceanpayment',
            cart_id: p02CartId,
            cart_revision: String(p02Cart.cart_revision),
            amount: String(p02Cart.total),
            currency_code: 'usd',
          },
        })
      }
      if (reqPath === '/account/api/checkout/address' || reqPath === '/account/api/checkout/shipping') {
        const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>
        if (body.shipping_address) p02Cart.shipping_address = body.shipping_address
        if (body.email) p02Cart.email = body.email
        p02Cart.shipping_methods = [{ shipping_option_id: 'std_free' }]
        return route.fulfill({
          json: {
            cart: p02Cart,
            shipping_options: [{ id: 'std_free', name: 'Free shipping', amount: '0.00', is_free: true }],
          },
        })
      }
      if (reqPath === '/account/api/checkout/prepare') return route.fulfill({ json: { prepared: true } })
      if (reqPath === '/account/api/checkout/payment') {
        p02StatusAttemptRef = 'chk_p02_klarna'
        return route.fulfill({
          json: {
            attempt_ref: 'chk_p02_klarna',
            state: 'awaiting_provider',
            safe_to_retry: false,
            provider_id: 'pp_oceanpayment-klarna_oceanpayment',
            cart_id: p02CartId,
            cart_revision: String(p02Cart.cart_revision),
            action: {
              kind: 'ocean_redirect',
              method: 'Klarna',
              sandbox: false,
              approval_url: 'https://secure.oceanpayment.com/gateway/service/pay?method=klarna-p02-r4',
            },
          },
        })
      }
      return route.fulfill({ status: 404, json: {} })
    })

    for (const p02Mode of ['pure_http_logout', 'inflight_cart_signal', 'switched_attempt'] as const) {
      p02GatewayNavs = 0
      p02StatusAttemptRef = null
      p02HoldCartGet = false
      p02CartGetStarted = gate()
      p02CartGetRelease = gate()
      p02Cart = {
        id: p02CartId,
        cart_revision: 'rev_r4_same',
        currency_code: 'usd',
        email: null,
        shipping_address: null,
        billing_address: null,
        item_count: 1,
        promotions: [],
        items: [{ id: 'li_r4_1', product_title: 'R4 Gold Bracelet', quantity: 1, unit_price: '499.00', line_total: '499.00' }],
        shipping_methods: [{ shipping_option_id: 'std_free' }],
        item_subtotal: '499.00',
        total: '499.00',
        shipping_total: '0.00',
        discount_total: '0.00',
        tax_total: '0.00',
      }
      await setSignedCartCookie(p02CartId)
      if (p02Mode === 'pure_http_logout') {
        sessionCustomerEmail = 'p02.http.logout@example.test'
        await context!.addCookies([
          { name: ACCESS_COOKIE_NAME, value: 'at_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
          { name: REFRESH_COOKIE_NAME, value: 'rt_item498_valid', domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
          { name: DEVICE_ID_COOKIE_NAME, value: VALID_DEVICE_ID, domain: host, path: '/account', httpOnly: true, sameSite: 'Lax' },
        ])
      }

      let pauseOneSave = false
      const savePaused = gate()
      const saveRelease = gate()
      await p.route('**/pay/api/checkout-draft', async (route) => {
        const body = route.request().postDataJSON() as { action?: string } | null
        if (pauseOneSave && body?.action === 'save') {
          pauseOneSave = false
          const resp = await route.fetch()
          assert.equal(resp.status(), 200)
          savePaused.release()
          await saveRelease.wait
          await route.fulfill({ response: resp })
          return
        }
        await route.continue()
      })

      await p.goto('/checkout', { waitUntil: 'networkidle' })
      await p.locator('#checkout-email').fill(`p02.${p02Mode}@example.test`)
      await p.locator('#shipping-first-name').fill('Alex')
      await p.locator('#shipping-last-name').fill('Chen')
      await p.locator('#shipping-address-1').fill('500 Guard Ave')
      await p.locator('#shipping-city').fill('New York')
      await p.locator('#shipping-province').selectOption('NY')
      await p.locator('#shipping-postal-code').fill('10001')
      await p.locator('#shipping-phone').fill('+12125550144')
      await p.getByTestId('checkout-shipping-options').getByText('FREE', { exact: true }).waitFor({ state: 'visible' })
      await p.getByTestId('payment-method-pp_oceanpayment-klarna_oceanpayment').click()
      await p.waitForTimeout(300)

      pauseOneSave = true
      await p.getByTestId('checkout-pay-button').click()
      await savePaused.wait

      if (p02Mode === 'pure_http_logout') {
        await doPureHttpLogoutNoJsNotify('p02')
      } else if (p02Mode === 'inflight_cart_signal') {
        // Signal arrives and GET /account/api/cart starts, but is STILL IN FLIGHT when save releases!
        p02HoldCartGet = true
        await p.evaluate(() => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: 'd4u_cart_signal_v1',
              newValue: JSON.stringify({ senderId: 'other-tab-inflight', eventId: 'evt-inflight-' + Date.now() }),
            })
          )
        })
        await p02CartGetStarted.wait
      } else {
        // Same cart, same cart_revision, same total — ONLY server active attempt switched to chk_another!
        p02StatusAttemptRef = 'chk_another'
      }

      saveRelease.release()
      await p.waitForTimeout(350)
      if (p02Mode === 'inflight_cart_signal') {
        p02CartGetRelease.release()
        await p.waitForTimeout(100)
      }

      assert.equal(p02GatewayNavs, 0, `${p02Mode}: MUST have 0 navigations to old gateway`)
      assert.equal(new URL(p.url()).pathname, '/checkout', `${p02Mode}: must stay on /checkout`)
      const klarnaKeys = await p.evaluate(() =>
        Object.keys(sessionStorage).filter((k) => k.toLowerCase().includes('klarna'))
      )
      assert.deepEqual(klarnaKeys, [], `${p02Mode}: must NEVER write klarnaHandoff`)
      if (p02Mode === 'pure_http_logout') {
        assert.equal(
          (await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE || c.name === DRAFT_COOKIE),
          false,
          'pure_http_logout: late cart draft cookie must be immediately expired by verify_gen'
        )
      }
      await p.unroute('**/pay/api/checkout-draft')
    }
    await p.unroute('**/account/api/**')

    // === 3. P1-6: Leave-page pagehide + visibilitychange(hidden) emits strictly 1 keepalive save ===
    await p.goto(`/pay/${CARD_TOKEN_A}`, { waitUntil: 'networkidle' })
    await p.getByTestId('card-open-checkout').waitFor({ state: 'visible' })
    await p.locator('#card-email').fill('dedup.leave@example.test')
    await p.waitForTimeout(300)
    const leaveSaveRevs: number[] = []
    await p.route('**/pay/api/checkout-draft', async (route) => {
      const body = route.request().postDataJSON() as { action?: string; rev?: number } | null
      if (body?.action === 'save' && typeof body.rev === 'number') {
        leaveSaveRevs.push(body.rev)
      }
      await route.continue()
    })
    await p.route(origin + '/leave-dedup-blank', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html><body>Blank</body></html>' })
    )
    await p.locator('#card-shipping-address-1').fill('999 Dedup Leave Lane')
    await p.goto('/leave-dedup-blank')
    await p.waitForTimeout(200)
    assert.equal(leaveSaveRevs.length, 1, `Back-to-back visibilitychange+pagehide must emit strictly 1 keepalive save (got ${leaveSaveRevs.length})`)
    await p.unroute('**/pay/api/checkout-draft')

    // === 4. P2-3: Tab A delayed receipt clear(cart, A) released AFTER Tab B saves card / invoice ->
    //        Tab B's __Secure-d4u_checkout_draft_v1 is 100% UNTOUCHED and reloads cleanly! ===
    for (const tabBKind of ['card', 'invoice'] as const) {
      const cartClearId = `cart_item498_delay_clear_${tabBKind}`
      await setSignedCartCookie(cartClearId)
      await p.route(origin + `/seed-cart-clear-${tabBKind}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: 'Seed Cart' })
      )
      await p.goto(`/seed-cart-clear-${tabBKind}`)
      const seeded = await p.evaluate(async (cid) => {
        const res = await fetch('/pay/api/checkout-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save',
            kind: 'cart',
            target: cid,
            rev: 1,
            contact: {
              email: 'taba.cart@example.test',
              shipping: {
                first_name: 'Tab', last_name: 'A', address_1: '10 Cart St', address_2: '',
                city: 'New York', province: 'NY', country_code: 'US', postal_code: '10001', phone: '+12125550111',
              },
              sameAddress: true,
            },
          }),
        })
        return res.status
      }, cartClearId)
      assert.equal(seeded, 200)
      assert.ok((await context!.cookies()).some((c) => c.name === CART_DRAFT_COOKIE))

      // Mint real signed receipt matching cartClearId
      const signedReceiptA = signStorefrontCookieValue(
        RECEIPT_COOKIE_NAME,
        {
          id: `ord_delay_clear_${tabBKind}`,
          display_id: '300498',
          cart_id: cartClearId,
          total: '299.00',
          currency_code: 'usd',
          status: 'completed',
          completed_at: new Date().toISOString(),
          ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS),
        },
        TEST_COOKIE_SECRET
      )
      await context!.addCookies([
        {
          name: RECEIPT_COOKIE_NAME,
          value: encodeURIComponent(signedReceiptA),
          domain: host,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ])

      // Hold Tab A's completed clear(cart, cartClearId) 204 response!
      const clearHeld = gate()
      const clearRelease = gate()
      let clearSetCookieHeader = ''
      await p.route('**/pay/api/checkout-draft', async (route) => {
        const body = route.request().postDataJSON() as { action?: string; kind?: string; target?: string } | null
        if (body?.action === 'clear' && body.kind === 'cart' && body.target === cartClearId) {
          const resp = await route.fetch()
          assert.equal(resp.status(), 204)
          clearSetCookieHeader = resp.headers()['set-cookie'] || ''
          clearHeld.release()
          await clearRelease.wait
          await route.fulfill({ response: resp })
          return
        }
        await route.continue()
      })

      await p.goto('/checkout/success', { waitUntil: 'domcontentloaded' })
      await clearHeld.wait
      assert.ok(
        clearSetCookieHeader.includes(CART_DRAFT_COOKIE) && !clearSetCookieHeader.includes(DRAFT_COOKIE),
        `clear(cart) must ONLY expire ${CART_DRAFT_COOKIE}, NEVER ${DRAFT_COOKIE}`
      )

      // Tab B opens unpaid card/invoice and saves its draft (__Secure-d4u_checkout_draft_v1)!
      const tabB = await context!.newPage()
      await installDefaultRoutes(tabB)
      const tabBPath = tabBKind === 'card' ? `/pay/${CARD_TOKEN_A}` : `/pay/${INVOICE_TOKEN_A}`
      const emailSelector = tabBKind === 'card' ? '#card-email' : '#invoice-email'
      const streetSelector = tabBKind === 'card' ? '#card-shipping-address-1' : '#invoice-shipping-address-1'
      const readyTestId = tabBKind === 'card' ? 'card-open-checkout' : 'invoice-unpaid-checkout'
      await tabB.goto(tabBPath, { waitUntil: 'networkidle' })
      await tabB.getByTestId(readyTestId).waitFor({ state: 'visible' })
      const tabBSave = tabB.waitForResponse(
        (r) => r.url().endsWith('/pay/api/checkout-draft') && r.request().postDataJSON()?.action === 'save'
      )
      await tabB.locator(emailSelector).fill(`tabb.${tabBKind}@example.test`)
      await tabB.locator(streetSelector).fill(`777 Tab B ${tabBKind} Blvd`)
      assert.equal((await tabBSave).status(), 200)
      await tabB.waitForTimeout(300)
      assert.ok((await context!.cookies()).some((c) => c.name === DRAFT_COOKIE))

      // Release Tab A's delayed clear(cart, A) 204 response!
      clearRelease.release()
      await p.waitForTimeout(250)
      await p.unroute('**/pay/api/checkout-draft')

      // Verify CART_DRAFT_COOKIE is cleared AND DRAFT_COOKIE is 100% UNTOUCHED!
      const cookiesAfterRelease = await context!.cookies()
      assert.equal(
        cookiesAfterRelease.some((c) => c.name === CART_DRAFT_COOKIE),
        false,
        `Tab A clear(cart) must expire ${CART_DRAFT_COOKIE}`
      )
      assert.ok(
        cookiesAfterRelease.some((c) => c.name === DRAFT_COOKIE),
        `Tab A delayed clear(cart) MUST NOT delete Tab B's ${tabBKind} ${DRAFT_COOKIE}`
      )

      // Tab B reloads and recovers 100% of its form fields!
      await tabB.reload({ waitUntil: 'networkidle' })
      await tabB.getByTestId(readyTestId).waitFor({ state: 'visible' })
      await tabB.waitForFunction(
        ({ sel, expected }) => (document.querySelector(sel) as HTMLInputElement | null)?.value === expected,
        { sel: emailSelector, expected: `tabb.${tabBKind}@example.test` }
      )
      assert.equal(await tabB.inputValue(streetSelector), `777 Tab B ${tabBKind} Blvd`)
      await tabB.close()
    }
  })
})
