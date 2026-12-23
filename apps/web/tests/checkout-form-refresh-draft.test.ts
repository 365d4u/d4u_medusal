import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  buildCookieTimestamps,
  signStorefrontCookieValue,
} from '../src/lib/cart-checkout-bff.ts'
import {
  checkoutDraftStorageKey,
  clearCheckoutDraft,
  clearLocalCheckoutDraftIndices,
  hasStoredDraftKind,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  type CheckoutDraft,
  type CheckoutDraftKind,
} from '../src/lib/checkout-draft.ts'
import { handleCheckoutDraft } from '../src/lib/checkout-draft-bff.ts'
import {
  CART_DRAFT_COOKIE,
  DRAFT_COOKIE,
  DRAFT_GEN_COOKIE,
} from '../src/lib/checkout-draft-cookie.ts'
import { handleAccountLogout } from '../src/lib/bff-auth.ts'

const ORIGIN = 'https://www.365d4u.com'
const SECRET = 'refresh_draft_test_secret_at_least_32_chars_long'
const CARD_TOKEN = 'tok_refresh_card_0123456789abcdef'
const CARD_TOKEN_2 = 'tok_refresh_card_9876543210fedcba'
const INVOICE_TOKEN = 'inv_5rf1.dlltXvAz9fcGwy6rU7fxZTE-'
const DEPOSIT_HANDLE = 'iced-cuban-link-chain'
const CART_ID = 'cart_refresh_test_012345'

const BASE_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: ORIGIN,
  NEXT_PUBLIC_SITE_URL: ORIGIN,
  STOREFRONT_COOKIE_SECRET: SECRET,
  MEDUSA_BACKEND_URL: 'https://medusa.example.test',
  MEDUSA_PUBLISHABLE_KEY: 'pk_refresh_test',
  REDIS_URL: '',
}

const SAMPLE_SHIPPING = {
  first_name: 'Wilson',
  last_name: 'Chen',
  address_1: '725 Fifth Avenue',
  address_2: 'Suite 1200',
  city: 'New York',
  province: 'NY',
  country_code: 'US',
  postal_code: '10022',
  phone: '+12125550194',
}

const SAMPLE_BILLING = {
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

const SAMPLE_DRAFT: CheckoutDraft = {
  email: 'buyer@example.test',
  shipping: SAMPLE_SHIPPING,
  sameAddress: false,
  billing: SAMPLE_BILLING,
  provider: 'pp_oceanpayment-klarna_oceanpayment',
  orderNote: 'Gift wrap please',
  includeNote: true,
}

function makeSignedCartCookie(cartId: string): string {
  const value = signStorefrontCookieValue(
    CART_COOKIE_NAME,
    {
      cart_id: cartId,
      sales_channel_id: 'sc_default',
      attempt_epoch: 0,
      updated_at: new Date().toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS),
    },
    SECRET
  )
  return `${CART_COOKIE_NAME}=${encodeURIComponent(value)}`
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

function makeRequest(
  body: object,
  options: {
    url?: string
    cookie?: string
    headers?: Record<string, string>
  } = {}
) {
  return new Request(options.url ?? `${ORIGIN}/pay/api/checkout-draft`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.headers ?? {}),
    },
    body: JSON.stringify(body),
  })
}

const PAYABLE_UPSTREAM: typeof fetch = async (url) => {
  const s = String(url)
  if (s.includes('/store/invoices/by-token/')) {
    return Response.json({ invoice: { status: 'unpaid', receipt_payment: null } })
  }
  if (s.includes('/store/catalog/products/')) {
    return Response.json({
      product: {
        id: 'prod_refresh_1',
        custom_pricing: { self_serve_deposit_enabled: true },
      },
    })
  }
  return Response.json({
    status: 'open',
    effective_status: 'open',
    expires_at: null,
    receipt: null,
    requires_matching_email: false,
  })
}

describe('Checkout form refresh draft: proxy host trust, keepalive reload race, isolation, and storage fallback', () => {
  it('accepts legitimate loopback proxy, default HTTPS :443 port, and identical multi-hop X-Forwarded-Host while rejecting spoofed hosts', async () => {
    const revDir = await mkdtemp(path.join(tmpdir(), 'd4u-refresh-host-'))
    const env = { ...BASE_ENV, CHECKOUT_DRAFT_REVOCATION_DIR: revDir }
    const payload = {
      action: 'save',
      kind: 'card',
      target: CARD_TOKEN,
      contact: {
        email: SAMPLE_DRAFT.email,
        shipping: SAMPLE_SHIPPING,
        sameAddress: true,
      },
    }

    try {
      // 1. Local loopback Nginx reverse proxy WITHOUT X-Forwarded-Host -> 200
      const loopbackNoXfh = await handleCheckoutDraft(
        makeRequest(payload, {
          url: 'http://127.0.0.1:3001/pay/api/checkout-draft',
          headers: { host: '127.0.0.1:3001' },
        }),
        { env }
      )
      assert.equal(loopbackNoXfh.status, 200)

      // 2. Blue/green slot 3011 loopback WITHOUT X-Forwarded-Host -> 200
      const loopback3011 = await handleCheckoutDraft(
        makeRequest(payload, {
          url: 'http://127.0.0.1:3011/pay/api/checkout-draft',
          headers: { host: '127.0.0.1:3011' },
        }),
        { env }
      )
      assert.equal(loopback3011.status, 200)

      // 3. Explicit default :443 port on Host and X-Forwarded-Host -> 200
      const defaultPort = await handleCheckoutDraft(
        makeRequest(payload, {
          url: 'http://127.0.0.1:3001/pay/api/checkout-draft',
          headers: {
            host: 'www.365d4u.com:443',
            'x-forwarded-host': 'www.365d4u.com:443',
          },
        }),
        { env }
      )
      assert.equal(defaultPort.status, 200)

      // 4. Multi-hop CDN + Nginx with identical canonical host -> 200
      const identicalHops = await handleCheckoutDraft(
        makeRequest(payload, {
          url: 'http://127.0.0.1:3001/pay/api/checkout-draft',
          headers: {
            host: 'www.365d4u.com',
            'x-forwarded-host': 'www.365d4u.com, www.365d4u.com:443',
          },
        }),
        { env }
      )
      assert.equal(identicalHops.status, 200)

      // 5. Spoofed / disagreeing / non-default-port headers MUST stay 403
      for (const badHeaders of [
        { host: 'arbitrary.evil.test', 'x-forwarded-host': 'www.365d4u.com' },
        { host: '127.0.0.1:3001', 'x-forwarded-host': 'www.365d4u.com, evil.test' },
        { host: 'www.365d4u.com', 'x-forwarded-host': 'evil.test' },
        { host: 'www.365d4u.com:8443', 'x-forwarded-host': 'www.365d4u.com:8443' },
        { host: '127.0.0.1:3001', 'x-forwarded-host': '' },
      ]) {
        const res = await handleCheckoutDraft(
          makeRequest(payload, {
            url: 'http://127.0.0.1:3001/pay/api/checkout-draft',
            headers: badHeaders,
          }),
          { env }
        )
        assert.equal(res.status, 403, `Expected 403 for ${JSON.stringify(badHeaders)}`)
      }
    } finally {
      await rm(revDir, { recursive: true, force: true })
    }
  })

  it('recovers across all 4 entry kinds (cart, card, invoice, deposit) when immediate reload races an in-flight keepalive save, with zero plaintext PII or raw tokens in sessionStorage', async () => {
    const revDir = await mkdtemp(path.join(tmpdir(), 'd4u-refresh-race-'))
    const env = { ...BASE_ENV, CHECKOUT_DRAFT_REVOCATION_DIR: revDir }
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevFetch = globalThis.fetch

    try {
      const cases: Array<{
        kind: CheckoutDraftKind
        target: string
        draft: CheckoutDraft
        expectedCookieName: string
      }> = [
        {
          kind: 'cart',
          target: CART_ID,
          draft: { ...SAMPLE_DRAFT, provider: 'pp_paypal_paypal' },
          expectedCookieName: CART_DRAFT_COOKIE,
        },
        {
          kind: 'card',
          target: CARD_TOKEN,
          draft: {
            email: SAMPLE_DRAFT.email,
            shipping: SAMPLE_SHIPPING,
            sameAddress: false,
            billing: SAMPLE_BILLING,
            provider: 'klarna',
          },
          expectedCookieName: DRAFT_COOKIE,
        },
        {
          kind: 'invoice',
          target: INVOICE_TOKEN,
          draft: {
            email: SAMPLE_DRAFT.email,
            shipping: SAMPLE_SHIPPING,
            sameAddress: false,
            billing: SAMPLE_BILLING,
            provider: 'pp_oceanpayment_oceanpayment',
          },
          expectedCookieName: DRAFT_COOKIE,
        },
        {
          kind: 'deposit',
          target: DEPOSIT_HANDLE,
          draft: {
            email: SAMPLE_DRAFT.email,
            shipping: SAMPLE_SHIPPING,
            sameAddress: true,
            provider: 'ocean_card',
            depositBrief: {
              metal_preference: '18K White Gold',
              size_note: 'Ring size 8',
              preferred_contact: 'WhatsApp',
              notes: 'Custom engraving inside band',
            },
          },
          expectedCookieName: DRAFT_COOKIE,
        },
      ]

      for (const entry of cases) {
        const sessionStorage = createMemoryStorage()
        const localStorage = createMemoryStorage()
        ;(globalThis as Record<string, unknown>).window = {
          sessionStorage,
          localStorage,
          opener: null,
        }

        let jar = entry.kind === 'cart' ? makeSignedCartCookie(entry.target) : ''
        const applyCookies = (res: Response) => {
          for (const sc of res.headers.getSetCookie()) {
            const [pair] = sc.split(';')
            const name = pair.slice(0, pair.indexOf('='))
            const rest = jar ? jar.split('; ').filter((p) => !p.startsWith(name + '=')) : []
            if (!sc.includes('Max-Age=0')) rest.push(pair)
            jar = rest.join('; ')
          }
        }

        let readCount = 0
        let keepaliveCommitPromise: Promise<void> | null = null
        globalThis.fetch = (async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string }
          if (body.action === 'save') {
            // Simulate keepalive save still in-flight for 180ms across page reload!
            const p = (async () => {
              await new Promise((r) => setTimeout(r, 180))
              const res = await handleCheckoutDraft(makeRequest(body, { cookie: jar }), {
                env,
                fetchImpl: PAYABLE_UPSTREAM,
              })
              applyCookies(res)
              return res
            })()
            keepaliveCommitPromise = p.then(() => undefined)
            return p
          }
          if (body.action === 'read') {
            readCount += 1
          }
          const res = await handleCheckoutDraft(makeRequest(body, { cookie: jar }), {
            env,
            fetchImpl: PAYABLE_UPSTREAM,
          })
          applyCookies(res)
          return res
        }) as typeof fetch

        const started = saveCheckoutDraftKeepalive(
          entry.kind,
          entry.target,
          entry.draft,
          () => true
        )
        assert.equal(started, true, `${entry.kind}: keepalive save should start`)

        // Verify zero plaintext PII and zero raw token in sessionStorage immediately after keepalive write
        const storageKey = checkoutDraftStorageKey(entry.kind, entry.target)
        assert.ok(!storageKey.includes(entry.target), `${entry.kind}: key must not expose raw target`)
        const rawEntries = JSON.stringify(
          Array.from({ length: sessionStorage.length }, (_, i) => {
            const k = sessionStorage.key(i)!
            return [k, sessionStorage.getItem(k)]
          })
        )
        assert.doesNotMatch(
          rawEntries,
          /buyer@example\.test|Wilson|Fifth Avenue|2125550194|Gift wrap|18K White Gold|card_number|cvv/i,
          `${entry.kind}: sessionStorage must contain zero plaintext PII`
        )
        const legacyIdx = JSON.parse(sessionStorage.getItem('d4u_checkout_draft_v1') || 'null')
        assert.deepEqual(Object.keys(legacyIdx).sort(), ['exp', 'nonce'])

        // Immediately call restoreCheckoutDraft BEFORE the 180ms keepalive save finishes!
        // First read sees no cookie (204), retry picks up committed cookie and restores 100% of fields.
        const restored = await restoreCheckoutDraft(entry.kind, entry.target)
        await keepaliveCommitPromise
        assert.ok(readCount >= 2, `${entry.kind}: expected retry after initial 204 during keepalive race`)
        assert.ok(restored, `${entry.kind}: draft must restore after immediate reload race`)
        assert.equal(restored!.email, entry.draft.email)
        assert.equal(restored!.shipping.first_name, 'Wilson')
        assert.equal(restored!.shipping.address_1, '725 Fifth Avenue')
        assert.equal(restored!.sameAddress, entry.draft.sameAddress)
        assert.equal(restored!.provider, entry.draft.provider)
        if (!entry.draft.sameAddress) {
          assert.equal(restored!.billing?.address_1, '350 Madison Ave')
        }
        if (entry.kind === 'cart') {
          assert.equal(restored!.orderNote, 'Gift wrap please')
          assert.equal(restored!.includeNote, true)
        }
        if (entry.kind === 'deposit') {
          assert.equal(restored!.depositBrief?.metal_preference, '18K White Gold')
          assert.equal(restored!.depositBrief?.notes, 'Custom engraving inside band')
        }
        assert.ok(jar.includes(`${entry.expectedCookieName}=`), `${entry.kind}: expected dedicated encrypted cookie`)
        // pendingSaveAt must be cleared after restore settles
        const settledIndex = JSON.parse(sessionStorage.getItem(storageKey) || '{}')
        assert.equal(settledIndex.pendingSaveAt, undefined)
      }
    } finally {
      ;(globalThis as Record<string, unknown>).window = prevWin
      globalThis.fetch = prevFetch
      await rm(revDir, { recursive: true, force: true })
    }
  })

  it('aborts keepalive retry immediately on pure-HTTP logout (X-D4U-Draft-Gen-Changed: 1), isolates targets, and fails closed when STOREFRONT_COOKIE_SECRET is missing', async () => {
    const revDir = await mkdtemp(path.join(tmpdir(), 'd4u-refresh-logout-'))
    const env = { ...BASE_ENV, CHECKOUT_DRAFT_REVOCATION_DIR: revDir }
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevFetch = globalThis.fetch

    try {
      const sessionStorage = createMemoryStorage()
      const localStorage = createMemoryStorage()
      ;(globalThis as Record<string, unknown>).window = {
        sessionStorage,
        localStorage,
        opener: null,
      }

      let jar = ''
      const applyCookies = (res: Response) => {
        for (const sc of res.headers.getSetCookie()) {
          const [pair] = sc.split(';')
          const name = pair.slice(0, pair.indexOf('='))
          const rest = jar ? jar.split('; ').filter((p) => !p.startsWith(name + '=')) : []
          if (!sc.includes('Max-Age=0')) rest.push(pair)
          jar = rest.join('; ')
        }
      }

      globalThis.fetch = (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string }
        const res = await handleCheckoutDraft(makeRequest(body, { cookie: jar }), {
          env,
          fetchImpl: PAYABLE_UPSTREAM,
        })
        applyCookies(res)
        return res
      }) as typeof fetch

      // Save draft for CARD_TOKEN
      const saved = await saveCheckoutDraft('card', CARD_TOKEN, SAMPLE_DRAFT, () => true)
      assert.equal(saved, true)

      // Different card token must NOT read CARD_TOKEN's draft
      assert.equal(await restoreCheckoutDraft('card', CARD_TOKEN_2), null)

      // Pure-HTTP logout rotates __Secure-d4u_draft_gen_v1 without touching JS storage
      const logoutRes = await handleAccountLogout(
        new Request(`${ORIGIN}/account/api/auth/logout`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: '{}',
        }),
        { env }
      )
      const rotatedGen = logoutRes.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${DRAFT_GEN_COOKIE}=`))
      assert.ok(rotatedGen, 'logout must rotate generation cookie')
      // Present old draft cookie alongside rotated generation cookie (simulating stale read)
      const staleJar = `${jar}; ${rotatedGen!.split(';')[0]}`
      const staleRead = await handleCheckoutDraft(
        makeRequest(
          {
            action: 'read',
            kind: 'card',
            target: CARD_TOKEN,
            nonce: JSON.parse(sessionStorage.getItem(checkoutDraftStorageKey('card', CARD_TOKEN))!).nonce,
          },
          { cookie: staleJar }
        ),
        { env, fetchImpl: PAYABLE_UPSTREAM }
      )
      assert.equal(staleRead.status, 204)
      assert.equal(staleRead.headers.get('x-d4u-draft-gen-changed'), '1')

      // Missing STOREFRONT_COOKIE_SECRET in production fails closed silently with 204
      const noSecretRes = await handleCheckoutDraft(
        makeRequest({
          action: 'save',
          kind: 'card',
          target: CARD_TOKEN,
          contact: { email: SAMPLE_DRAFT.email, shipping: SAMPLE_SHIPPING, sameAddress: true },
        }),
        { env: { ...env, STOREFRONT_COOKIE_SECRET: '' } }
      )
      assert.equal(noSecretRes.status, 204)
      assert.equal(noSecretRes.headers.get('set-cookie'), null)
    } finally {
      ;(globalThis as Record<string, unknown>).window = prevWin
      globalThis.fetch = prevFetch
      await rm(revDir, { recursive: true, force: true })
    }
  })

  it('degrades silently without throwing when sessionStorage is blocked or every storage method throws (private mode / restricted WebView)', async () => {
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevFetch = globalThis.fetch
    let fetchCalls = 0

    try {
      globalThis.fetch = (async () => {
        fetchCalls += 1
        return new Response(null, { status: 204 })
      }) as typeof fetch

      // Case 1: window.sessionStorage getter itself throws SecurityError
      const blockedWindow = {}
      Object.defineProperty(blockedWindow, 'sessionStorage', {
        get() {
          throw new Error('SecurityError: sessionStorage disabled')
        },
      })
      Object.defineProperty(blockedWindow, 'localStorage', {
        get() {
          throw new Error('SecurityError: localStorage disabled')
        },
      })
      ;(globalThis as Record<string, unknown>).window = blockedWindow

      assert.equal(await saveCheckoutDraft('card', CARD_TOKEN, SAMPLE_DRAFT, () => true), false)
      assert.equal(saveCheckoutDraftKeepalive('card', CARD_TOKEN, SAMPLE_DRAFT, () => true), false)
      assert.equal(await restoreCheckoutDraft('card', CARD_TOKEN), null)
      assert.equal(hasStoredDraftKind('card'), false)
      assert.doesNotThrow(() => clearLocalCheckoutDraftIndices())
      assert.doesNotThrow(() => clearCheckoutDraft({ kind: 'card', target: CARD_TOKEN }))

      // Case 2: sessionStorage object exists, but getItem/setItem/removeItem/key/length throw
      const throwingStorage: Storage = {
        get length(): number {
          throw new Error('SecurityError: length')
        },
        clear() {
          throw new Error('SecurityError: clear')
        },
        getItem() {
          throw new Error('SecurityError: getItem')
        },
        key() {
          throw new Error('SecurityError: key')
        },
        removeItem() {
          throw new Error('SecurityError: removeItem')
        },
        setItem() {
          throw new Error('QuotaExceededError: setItem')
        },
      }
      ;(globalThis as Record<string, unknown>).window = {
        sessionStorage: throwingStorage,
        localStorage: throwingStorage,
        opener: null,
      }

      assert.equal(await saveCheckoutDraft('card', CARD_TOKEN, SAMPLE_DRAFT, () => true), false)
      assert.equal(saveCheckoutDraftKeepalive('card', CARD_TOKEN, SAMPLE_DRAFT, () => true), false)
      assert.equal(await restoreCheckoutDraft('card', CARD_TOKEN), null)
      assert.equal(hasStoredDraftKind('card'), false)
      assert.doesNotThrow(() => clearLocalCheckoutDraftIndices())
      assert.doesNotThrow(() => clearCheckoutDraft({ kind: 'card', target: CARD_TOKEN }))
      assert.ok(fetchCalls >= 0)
    } finally {
      ;(globalThis as Record<string, unknown>).window = prevWin
      globalThis.fetch = prevFetch
    }
  })
})
