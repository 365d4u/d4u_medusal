import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'
import * as installments from '../src/lib/installments.ts'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import {
  describeAccountError,
  executePdpWishlistClick,
  peekPendingWishlistIntent,
  replayPendingWishlistSave,
  resolvePdpWishlistClickAction,
  savePendingWishlistIntent,
  type AccountCustomerProfile,
  type AccountSessionResponse,
} from '../src/lib/account-api.ts'
import { createAccountSessionController } from '../src/lib/account-session-guard.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import {
  buildUnifiedCheckoutHarnessImports,
  expandHarnessElement,
} from './unified-harness-imports.ts'
import { projectStorefrontCart } from '../src/lib/cart-checkout-bff.ts'
import {
  describeProductDetailError,
  fetchProductDetailByHandle,
} from '../src/lib/catalog-api.ts'
import * as format from '../src/lib/format.ts'
import {
  createGoogleAuthAttemptGuard,
  resolveGoogleSubmissionTransition,
} from '../src/lib/google-auth-flow.ts'
import { resolveLoginNotice } from '../src/lib/login-notice.ts'
import {
  createOtpCooldownState,
  getOtpStatus,
  recordOtpRateLimited,
  recordOtpSent,
  resolveContinueEmailOtpAction,
  resolveSwitchToOtpAction,
  resolveSwitchToResetBanner,
} from '../src/lib/otp-cooldown-state.ts'
import { createShelfTabController } from '../src/lib/shelf-tab-controller.ts'
import * as storeApi from '../src/lib/store-api.ts'
import type { CartContextValue } from '../src/components/cart/CartProvider'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const FORBIDDEN_CONSUMER_JARGON =
  /\b(revocation|payload|httponly|bff|jwt)\b|byte limit|upstream/i

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeCustomer(id: string, email: string, firstName: string): AccountCustomerProfile {
  return {
    id,
    email,
    first_name: firstName,
    last_name: 'Client',
    phone: '+12125550100',
    has_password: true,
    linked_providers: [],
    active_session_count: 1,
    custom_orders_summary: {
      active_count: 0,
      pending_review_count: 0,
      unpaid_balance_cents: 0,
    },
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

// Lightweight deterministic TSX component harness (mirrors tests/cart-session.test.ts)
function mountComponent(
  t: TestContext,
  relComponentPath: string,
  modules: Record<string, unknown>,
  registerCleanup?: (fn: () => void) => void
) {
  const source = readFileSync(
    path.join(WEB_ROOT, 'src/components', relComponentPath),
    'utf8'
  )
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'element',
      jsxFragmentFactory: 'fragment',
    },
  })
  let index = 0
  const slots: any[] = []
  const effects: (() => void)[] = []
  const memo = (create: () => unknown, deps: unknown[]) => {
    const i = index++
    if (!slots[i] || deps.some((value, j) => slots[i].deps[j] !== value)) {
      slots[i] = { deps, value: create() }
    }
    return slots[i].value
  }
  const hooks = {
    Fragment: 'fragment',
    createContext: () => ({ Provider: 'Provider' }),
    useState(initial: unknown) {
      const i = index++
      if (!(i in slots)) {
        slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      return [
        slots[i],
        (next: any) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next
        },
      ]
    },
    useRef: (current: unknown) => memo(() => ({ current }), []),
    useMemo: memo,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index
      const old = slots[i]
      memo(
        () =>
          effects.push(() => {
            old?.cleanup?.()
            slots[i].cleanup = run()
          }),
        deps
      )
    },
  }
  const teardown = () => {
    for (const slot of slots) slot?.cleanup?.()
  }
  if (registerCleanup) registerCleanup(teardown)
  else t.after(teardown)
  const imports: Record<string, unknown> = {
    react: hooks,
    '@/content/pages/contact-config': contactConfig,
    '@/lib/installments': installments,
    '@/lib/checkout-validation': checkoutValidation,
    './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
    './CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutMobileStickyBar: 'CheckoutMobileStickyBar',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    './CheckoutLayout': { checkoutUI: {} },
    '@/lib/checkout-draft': {
      restoreCheckoutDraft: async () => null,
      saveCheckoutDraft: async () => true,
      saveCheckoutDraftKeepalive: () => true,
      clearCheckoutDraft: () => {},
      clearCheckoutDraftsByKind: () => {},
    },
    '@/lib/store-api': storeApi,
    '@/lib/format': format,
    '@/lib/countries': { COUNTRY_OPTIONS: [{ code: 'US', name: 'United States' }] },
    '@/lib/attribution': {
      isPrivateAttributionPath: () => true,
      readBrowserAttribution: () => null,
    },
    ...modules,
  }
  const exports: Record<string, Function> = {}
  const element = (type: unknown, props: any, ...children: any[]) =>
    expandHarnessElement(type, props, ...children)
  Object.assign(imports, buildUnifiedCheckoutHarnessImports(hooks, imports, element))
  new Function('require', 'exports', 'element', 'fragment', outputText)(
    (key: string) => imports[key] ?? {},
    exports,
    element,
    'fragment'
  )
  const exportName = path.basename(relComponentPath, '.tsx')
  return (props: Record<string, unknown> = {}) => {
    index = 0
    const tree = exports[exportName](props)
    for (const run of effects.splice(0)) run()
    return tree
  }
}

function findNode(tree: any, predicate: (node: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return undefined
  if (!Array.isArray(tree) && predicate(tree)) return tree
  const list = Array.isArray(tree) ? tree : tree.children ?? []
  for (const child of list) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return undefined
}

function setupBrowserWindow(t: TestContext) {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const stored = new Map<string, string>()
  const tab = Object.assign(new EventTarget(), {
    location: { pathname: '/account/addresses' },
    localStorage: {
      setItem: (k: string, v: string) => stored.set(k, v),
    },
  })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  const restoreGlobals = () => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else Reflect.deleteProperty(globalThis, 'document')
  }
  const cleanups: Array<() => void> = []
  t.after(() => {
    for (const fn of cleanups.reverse()) fn()
    restoreGlobals()
  })
  return {
    tab,
    doc,
    stored,
    registerCleanup: (fn: () => void) => cleanups.push(fn),
  }
}

describe('Item 175 Wave 2 · P1-01: Cross-tab account switch (A -> B) private data isolation', () => {
  it('immediately hides private content, invalidates in-flight read, queues pendingReverify during slow refresh, and switches cleanly from A to B', async () => {
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const customerB = makeCustomer('cust_b', 'bob@example.test', 'Bob')

    const initialRead = deferred<AccountSessionResponse>()
    const slowMidRead = deferred<AccountSessionResponse>()
    const finalRead = deferred<AccountSessionResponse>()
    const reads = [initialRead, slowMidRead, finalRead]
    let fetchCalls = 0

    const ui = {
      customer: null as AccountCustomerProfile | null,
      loading: true,
      verifying: false,
      sessionError: null as string | null,
      clearedTransientCount: 0,
    }
    const redirects: Array<string | undefined> = []

    const controller = createAccountSessionController({
      fetchSession: () => {
        fetchCalls += 1
        return reads.shift()!.promise
      },
      describeError: describeAccountError,
      isMounted: () => true,
      isRedirecting: () => redirects.length > 0,
      onCustomerChange: (c) => {
        ui.customer = c
      },
      onLoadingChange: (v) => {
        ui.loading = v
      },
      onVerifyingChange: (v) => {
        ui.verifying = v
      },
      onSessionErrorChange: (e) => {
        ui.sessionError = e
      },
      onClearTransientUi: () => {
        ui.clearedTransientCount += 1
      },
      onUnauthenticated: (reason) => {
        redirects.push(reason)
      },
    })

    // 1. Initial load resolves to A
    const p1 = controller.refresh()
    initialRead.resolve({ authenticated: true, customer: customerA })
    await p1
    assert.equal(ui.customer?.id, 'cust_a')
    assert.equal(ui.loading, false)
    assert.equal(ui.verifying, false)
    assert.equal(fetchCalls, 1)

    // 2. Slow passive refresh starts (e.g. tab focus)
    const slowRefreshPromise = controller.refresh()
    assert.equal(fetchCalls, 2)
    assert.equal(controller.getState().refreshing, true)

    // 3. While slow refresh is in flight, Tab 2 signs out A and signs in B (2 rapid signals)
    void controller.handleSessionChanged()
    // Private content MUST be hidden IMMEDIATELY before any network read settles!
    assert.equal(ui.customer, null)
    assert.equal(ui.verifying, true)
    assert.equal(ui.clearedTransientCount, 1)
    assert.equal(controller.getState().pendingReverify, true)

    // Second signal arrives while still refreshing
    void controller.handleSessionChanged()
    assert.equal(ui.customer, null)
    assert.equal(ui.verifying, true)
    assert.equal(ui.clearedTransientCount, 2)
    assert.equal(controller.getState().pendingReverify, true)

    // 4. Slow in-flight read resolves with stale A -> MUST be ignored and MUST trigger final authoritative read!
    slowMidRead.resolve({ authenticated: true, customer: customerA })
    await tick()
    assert.equal(ui.customer, null, 'Stale customer A must never re-appear')
    assert.equal(ui.verifying, true, 'Must remain in verifying state until final read completes')
    assert.equal(fetchCalls, 3, 'Must execute queued final re-verification read')

    // 5. Final authoritative read returns B
    finalRead.resolve({ authenticated: true, customer: customerB })
    await slowRefreshPromise
    assert.equal((ui.customer as AccountCustomerProfile | null)?.id, 'cust_b')
    assert.equal(ui.verifying, false)
    assert.equal(ui.sessionError, null)
    assert.equal(redirects.length, 0)
  })

  it('AccountShell renders verifying state immediately on cross-tab signal and keys child subtree by customer.id for full remount on A -> B', async (t) => {
    const env = setupBrowserWindow(t)
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const customerB = makeCustomer('cust_b', 'bob@example.test', 'Bob')

    const read1 = deferred<AccountSessionResponse>()
    const read2 = deferred<AccountSessionResponse>()
    const read3 = deferred<AccountSessionResponse>()
    const queue = [read1, read2, read3]

    const renderShell = mountComponent(t, 'account/AccountShell.tsx', {
      'next/navigation': {
        useRouter: () => ({ replace: () => {} }),
        usePathname: () => '/account/addresses',
      },
      'next/link': 'Link',
      '@/components/cart/CartProvider': {
        useCart: () => ({ clearCartLocal: () => {} }),
      },
      '@/lib/account-api': {
        describeAccountError,
        fetchAccountSession: () => queue.shift()!.promise,
        logoutAccount: async () => ({ ok: true, local_cleared: true, remote_revoked: true, revoked_count: 1 }),
        shouldClearCartOnAccountLoginRedirect: () => false,
      },
      '@/lib/account-session-guard': { createAccountSessionController },
      '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
      '@/components/ui/Alert': { Alert: 'Alert' },
      '@/components/ui/Button': { Button: 'Button' },
      '@/components/ui/Card': { Card: 'Card' },
    }, env.registerCleanup)

    const childFn = (ctx: { customer: AccountCustomerProfile }) => ({
      type: 'PrivateContent',
      props: { customerId: ctx.customer.id },
      children: [],
    })

    // Initial mount -> A
    renderShell({ activeTab: 'addresses', children: childFn })
    read1.resolve({ authenticated: true, customer: customerA })
    await tick()

    const treeA = renderShell({ activeTab: 'addresses', children: childFn })
    const keyedFragmentA = findNode(treeA, (n) => n.type === 'fragment' && n.props.key === 'cust_a')
    assert.ok(keyedFragmentA, 'Authenticated account subtree must be keyed by customer A id')
    assert.ok(findNode(treeA, (n) => n.type === 'PrivateContent' && n.props.customerId === 'cust_a'))

    // Start slow refresh (focus) and fire logout + login B signals while in flight
    globalThis.window.dispatchEvent(new Event('focus'))
    storeApi.notifySessionChanged('logout')
    storeApi.notifySessionChanged('login_b')

    // Immediately hides A's private content and shows verifying state
    const treeVerifying = renderShell({ activeTab: 'addresses', children: childFn })
    assert.equal(findNode(treeVerifying, (n) => n.type === 'PrivateContent'), undefined)
    assert.ok(
      findNode(treeVerifying, (n) => n.props['data-testid'] === 'account-session-verifying'),
      'Verifying state must be shown immediately after session change signal'
    )

    // Slow in-flight read returns stale A -> ignored, triggers final read3
    read2.resolve({ authenticated: true, customer: customerA })
    await tick()
    const treeStillVerifying = renderShell({ activeTab: 'addresses', children: childFn })
    assert.equal(findNode(treeStillVerifying, (n) => n.type === 'PrivateContent'), undefined)

    // Final read resolves with B -> subtree remounted with key='cust_b'
    read3.resolve({ authenticated: true, customer: customerB })
    await tick()
    const treeB = renderShell({ activeTab: 'addresses', children: childFn })
    const keyedFragmentB = findNode(treeB, (n) => n.type === 'fragment' && n.props.key === 'cust_b')
    assert.ok(keyedFragmentB, 'Authenticated account subtree must remount with key=cust_b')
    assert.ok(findNode(treeB, (n) => n.type === 'PrivateContent' && n.props.customerId === 'cust_b'))
  })

  it('CheckoutPageClient immediately wipes A form drafts & saved addresses on cross-tab switch to B (whose cart lacks shipping info) and ignores stale A responses', async (t) => {
    const env = setupBrowserWindow(t)

    const addrA = {
      id: 'addr_a1',
      first_name: 'Alice',
      last_name: 'Secret',
      address_1: '725 Fifth Avenue',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+12125550199',
    }
    const addrB = {
      id: 'addr_b1',
      first_name: 'Bob',
      last_name: 'Buyer',
      address_1: '100 Market Street',
      city: 'San Francisco',
      province: 'CA',
      postal_code: '94105',
      country_code: 'US',
      phone: '+14155550111',
    }

    const cartA = projectStorefrontCart({
      id: 'cart_a',
      email: 'alice@example.test',
      currency_code: 'usd',
      total: 120,
      shipping_address: addrA,
      items: [{ id: 'li_a', variant_id: 'var_a', title: 'Alice Ring', quantity: 1, unit_price: 120, total: 120 }],
      shipping_methods: [{ id: 'method', shipping_option_id: 'free', name: 'Free', amount: 0 }],
    })
    // B's cart has NO email and NO shipping address!
    const cartB = projectStorefrontCart({
      id: 'cart_b',
      email: null,
      currency_code: 'usd',
      total: 80,
      shipping_address: null,
      items: [{ id: 'li_b', variant_id: 'var_b', title: 'Bob Chain', quantity: 1, unit_price: 80, total: 80 }],
      shipping_methods: [],
    })

    let activeCart: typeof cartA | null = cartA
    let cartFetchCount = 0
    let addressFetchCount = 0
    const slowStaleAddrSave = deferred<{ cart: typeof cartA; shipping_options: any[] }>()

    const renderCartProvider = mountComponent(t, 'cart/CartProvider.tsx', {
      'next/navigation': { usePathname: () => '/checkout' },
      '@/lib/cart-api': {
        ...cartApi,
        fetchCart: async () => {
          cartFetchCount += 1
          return { cart: activeCart }
        },
      },
      './CartDrawer': { CartDrawer: 'CartDrawer' },
    }, env.registerCleanup)
    const getCartCtx = (): CartContextValue => renderCartProvider().props.value
    getCartCtx()

    const renderCheckout = mountComponent(t, 'checkout/CheckoutPageClient.tsx', {
      '@/components/cart/CartProvider': { useCart: getCartCtx },
      'next/navigation': {
        useRouter: () => ({ replace: () => {}, push: () => {} }),
        useSearchParams: () => new URLSearchParams(),
      },
      'next/link': 'Link',
      'lucide-react': new Proxy({}, { get: () => 'Icon' }),
      '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
      '@/components/storefront/SafeMediaImage': { SafeMediaImage: 'SafeMediaImage' },
      '@/components/ui/Alert': { Alert: 'Alert' },
      '@/components/ui/Badge': { Badge: 'Badge' },
      '@/components/ui/Button': { Button: 'Button', ButtonLink: 'ButtonLink' },
      '@/components/ui/Card': { Card: 'Card' },
      '@/components/ui/Input': { Input: 'Input', Select: 'Select' },
      './OceanEmbeddedPanel': { OceanEmbeddedPanel: 'OceanEmbeddedPanel' },
      '@/lib/account-api': {
        fetchAccountSession: async () => ({ authenticated: true }),
        fetchAccountAddresses: async () => {
          addressFetchCount += 1
          return { addresses: addressFetchCount === 1 ? [addrA] : [addrB] }
        },
        createAccountAddress: async () => ({ address: addrA }),
      },
      '@/lib/cart-api': {
        ...cartApi,
        fetchCheckoutPaymentMethods: async () => ({
          methods: [{ id: 'pp_paypal_paypal', enabled: true }],
          ocean: { enabled: false, threshold: 1000 },
        }),
        bindCartToAccount: async () => ({ cart: activeCart }),
        saveCheckoutAddress: () => slowStaleAddrSave.promise,
      },
    }, env.registerCleanup)

    // 1. Mount as A -> form populates A's email & shipping address + A's saved address
    renderCheckout()
    await tick()
    renderCheckout()
    await tick()
    const treeA = renderCheckout()
    const emailInputA = findNode(treeA, (n) => n.props.id === 'checkout-email')
    const line1InputA = findNode(treeA, (n) => n.props.kind === 'shipping')
    assert.equal(emailInputA?.props.value, 'alice@example.test')
    assert.equal(line1InputA?.props.value.address_1, '725 Fifth Avenue')
    const fetchesBeforeSwitch = cartFetchCount

    // Start an in-flight address save for A
    const formA = findNode(treeA, (n) => n.type === 'form')
    const savePromise = formA.props.onSubmit({ preventDefault() {} })

    // 2. Another tab switches A -> B! Checkout wipes state immediately and does NOT issue an early cart GET.
    activeCart = cartB
    storeApi.notifySessionChanged('switch_to_b')
    renderCheckout()
    await tick()
    assert.equal(
      cartFetchCount,
      fetchesBeforeSwitch,
      'Cross-tab session change must NOT trigger an early cart GET before peer bind completes'
    )
    assert.equal(getCartCtx().cart, null, 'A cart must be cleared immediately on session switch')
    assert.equal(addressFetchCount, 2, 'Must re-fetch saved addresses for B')

    // 3. Peer login tab completes bind and publishes remote cart sync -> B cart loads cleanly with empty drafts!
    env.tab.dispatchEvent(
      Object.assign(new Event('storage'), {
        key: 'd4u_cart_signal_v1',
        newValue: JSON.stringify({ senderId: 'peer-login-tab', eventId: 'evt-cart-b-1' }),
      })
    )
    await tick()
    const treeB = renderCheckout()

    const emailInputB = findNode(treeB, (n) => n.props.id === 'checkout-email')
    const line1InputB = findNode(treeB, (n) => n.props.kind === 'shipping')
    assert.equal(emailInputB?.props.value, '', 'A email draft must NEVER leak to B')
    assert.equal(line1InputB?.props.value.address_1, '', 'A street address draft must NEVER leak to B')

    // 4. Stale in-flight saveCheckoutAddress from A settles late -> MUST be rejected!
    slowStaleAddrSave.resolve({
      cart: cartA,
      shipping_options: [{ id: 'so_stale', name: 'Stale A Option', amount: '0.00', currency_code: 'usd' }],
    })
    await savePromise
    await tick()

    const treeBAfterStale = renderCheckout()
    assert.equal(getCartCtx().cart?.id, 'cart_b', 'Stale A cart write must not overwrite B cart')
    assert.equal(
      findNode(treeBAfterStale, (n) => n.props.id === 'checkout-email')?.props.value,
      '',
      'Stale A response must not repopulate email in B checkout'
    )
  })

  it('wires customer.id and request-sequence guards across account subpages', () => {
    const subpages = [
      'src/components/account/AccountAddressesClient.tsx',
      'src/components/account/AccountStandardOrdersClient.tsx',
      'src/components/account/AccountProfileClient.tsx',
      'src/components/account/AccountWishlistClient.tsx',
      'src/components/AccountOrdersClient.tsx',
    ]
    for (const rel of subpages) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.match(src, /activeCustomerIdRef/, `${rel} must guard async writes by customer ID`)
    }
  })
})

describe('Item 175 Wave 2 · P2-02: Google GIS callback mutex & 409/401 out-of-order protection', () => {
  it('blocks synchronous duplicate callbacks on same challenge and prevents post-409 replay', () => {
    const guard = createGoogleAuthAttemptGuard()

    // First initial callback acquires mutex
    const t1 = guard.beginInitialSubmit('challenge_1')
    assert.ok(t1)
    assert.equal(guard.isInFlight(), true)

    // Synchronous re-entrant callback on same or another challenge while in flight -> BLOCKED
    assert.equal(guard.beginInitialSubmit('challenge_1'), null)
    assert.equal(guard.beginInitialSubmit('challenge_2'), null)

    // First callback finishes with 409 verification_required
    guard.finishAttempt(t1.attemptId)
    assert.equal(guard.isInFlight(), false)

    // Duplicate initial callback for the ALREADY-SUBMITTED challenge_1 after 409 -> BLOCKED!
    assert.equal(guard.beginInitialSubmit('challenge_1'), null)

    // Explicit follow-up OTP verification submit for challenge_1 -> ALLOWED!
    const tVerify = guard.beginVerifySubmit('challenge_1')
    assert.ok(tVerify)
    assert.equal(tVerify.attemptId > t1.attemptId, true)
    assert.equal(guard.isCurrentAttempt(t1.attemptId), false)
    assert.equal(guard.isCurrentAttempt(tVerify.attemptId), true)
  })

  it('handles in-order 409 -> 401 and out-of-order 409 + 401 cleanly without stranding user on google_verify', () => {
    const guard = createGoogleAuthAttemptGuard()
    const pending = { idToken: 'id_tok_1', challengeToken: 'ch_1' }

    // 1. In-order: initial gets 409 -> enters google_verify -> verify gets 401 -> resets to email + 1 fresh challenge
    const initialTicket = guard.beginInitialSubmit('ch_1')!
    const d409 = resolveGoogleSubmissionTransition({
      phase: 'initial',
      outcome: { kind: 'verification_required', pending },
      isCurrentAttempt: guard.isCurrentAttempt(initialTicket.attemptId),
    })
    assert.deepEqual(d409, { kind: 'enter_verify', pending })
    guard.finishAttempt(initialTicket.attemptId)

    const verifyTicket = guard.beginVerifySubmit('ch_1')!
    const d401InOrder = resolveGoogleSubmissionTransition({
      phase: 'verify',
      outcome: {
        kind: 'challenge_invalid',
        message: 'Your Google sign-in attempt expired. Please click Continue with Google to try again.',
      },
      isCurrentAttempt: guard.isCurrentAttempt(verifyTicket.attemptId),
    })
    assert.equal(d401InOrder.kind, 'reset_to_email_with_fresh_challenge')
    guard.finishAttempt(verifyTicket.attemptId)

    // 2. Out-of-order (409 from attempt 2 arrives first, stale 401 from attempt 1 arrives late):
    const staleAttempt = guard.beginInitialSubmit('ch_old')!
    // User invalidates / starts newer attempt with fresh challenge ch_new
    guard.invalidate()
    const freshAttempt = guard.beginInitialSubmit('ch_new')!

    const fresh409 = resolveGoogleSubmissionTransition({
      phase: 'initial',
      outcome: {
        kind: 'verification_required',
        pending: { idToken: 'id_tok_new', challengeToken: 'ch_new' },
      },
      isCurrentAttempt: guard.isCurrentAttempt(freshAttempt.attemptId),
    })
    assert.equal(fresh409.kind, 'enter_verify')

    // Late 401 from superseded staleAttempt MUST be ignored!
    const late401 = resolveGoogleSubmissionTransition({
      phase: 'initial',
      outcome: { kind: 'challenge_invalid', message: 'Expired' },
      isCurrentAttempt: guard.isCurrentAttempt(staleAttempt.attemptId),
    })
    assert.deepEqual(late401, { kind: 'ignore' })

    // 3. Out-of-order reverse (401 on freshAttempt arrives first, stale 409 from staleAttempt arrives late):
    const fresh401 = resolveGoogleSubmissionTransition({
      phase: 'initial',
      outcome: { kind: 'challenge_invalid', message: 'Expired' },
      isCurrentAttempt: guard.isCurrentAttempt(freshAttempt.attemptId),
    })
    assert.equal(fresh401.kind, 'reset_to_email_with_fresh_challenge')

    const late409 = resolveGoogleSubmissionTransition({
      phase: 'initial',
      outcome: { kind: 'verification_required', pending },
      isCurrentAttempt: guard.isCurrentAttempt(staleAttempt.attemptId),
    })
    assert.deepEqual(late409, { kind: 'ignore' })
  })

  it('wires mutex and non-interactive submitting state on GIS container in EmailFirstAuthCard', () => {
    const src = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )
    assert.match(src, /createGoogleAuthAttemptGuard/)
    assert.match(src, /resolveGoogleSubmissionTransition/)
    assert.match(src, /beginInitialSubmit\(challengeToken\)/)
    assert.match(src, /beginVerifySubmit\(pendingGoogleChallengeToken\)/)
    assert.match(src, /pointer-events-none/)
    assert.match(src, /aria-disabled=\{googleSubmitting\}/)
  })
})

describe('Item 175 Wave 2 · P2-03: Separate 429 rate-limit cooldown from confirmed OTP delivery', () => {
  it('never claims a code was sent or switches to OTP on first-hit 429 -> Continue during cooldown', () => {
    const t0 = 1_700_000_000_000
    let state = createOtpCooldownState()

    // First-ever attempt for brand-new email hits IP rate limit (429, Retry-After: 45s)
    state = recordOtpRateLimited(state, 'new-shopper@example.test', 'login', 45, t0)

    const statusDuring429 = getOtpStatus(state, 'new-shopper@example.test', 'login', t0 + 10_000)
    assert.equal(statusDuring429.hasSent, false, '429 must NEVER mark OTP as sent')
    assert.equal(statusDuring429.sentCooldownSeconds, 0)
    assert.equal(statusDuring429.rateLimitSeconds, 35)

    // Clicking Continue during 429 cooldown must stay on email with honest wait countdown
    const continueDecision = resolveContinueEmailOtpAction(
      state,
      'new-shopper@example.test',
      t0 + 10_000
    )
    assert.equal(continueDecision.action, 'rate_limited')
    if (continueDecision.action === 'rate_limited') {
      assert.equal(continueDecision.waitSeconds, 35)
      assert.match(continueDecision.errorMessage, /35s/)
      assert.match(continueDecision.errorMessage, /Already have a code\?/i)
      assert.doesNotMatch(continueDecision.errorMessage, /recently sent|code was sent/i)
    }

    // Switching to OTP from password/reset during 429 still allows manual code entry without claiming sent
    const switchOtp = resolveSwitchToOtpAction(
      state,
      'new-shopper@example.test',
      t0 + 10_000
    )
    assert.equal(switchOtp.action, 'show_rate_limited_otp')
    if (switchOtp.action === 'show_rate_limited_otp') {
      assert.doesNotMatch(switchOtp.errorMessage, /recently sent|code was sent/i)
    }

    // Reset rate limit likewise never claims a reset code was sent
    state = recordOtpRateLimited(state, 'new-shopper@example.test', 'password_reset', 30, t0)
    const resetBanner = resolveSwitchToResetBanner(
      state,
      'new-shopper@example.test',
      t0 + 5_000
    )
    assert.equal(resetBanner.infoBanner, null)
    assert.ok(resetBanner.error)
    assert.match(resetBanner.error!, /25s/)
    assert.doesNotMatch(resetBanner.error!, /recently sent/i)

    // Once 429 expires and backend confirms send success (200 OK), THEN resume_sent_otp applies
    const tAfter = t0 + 50_000
    assert.equal(
      resolveContinueEmailOtpAction(state, 'new-shopper@example.test', tAfter).action,
      'send_otp'
    )
    state = recordOtpSent(state, 'new-shopper@example.test', 'login', 60, tAfter)
    const afterSend = resolveContinueEmailOtpAction(
      state,
      'new-shopper@example.test',
      tAfter + 5_000
    )
    assert.equal(afterSend.action, 'resume_sent_otp')
    if (afterSend.action === 'resume_sent_otp') {
      assert.equal(afterSend.waitSeconds, 55)
      assert.match(afterSend.infoMessage, /recently sent/i)
    }
  })
})

describe('Item 175 Wave 2 · P2-04: Wishlist retry after lost auto-save receipt stays idempotent save', () => {
  it('keeps action:"save" on manual retry after network drop (never toggles off saved item) and clears intent only after confirmed saved===true', async () => {
    const storage = createMemoryStorage()
    const productId = 'prod_diamond_ring_01'
    savePendingWishlistIntent(
      { productId, returnTo: `/product/diamond-ring?wishlist=pending` },
      storage
    )

    // Step 1: Auto-replay after login sends action:"save", server persists it, but response drops!
    const serverWishlist = new Set<string>()
    const autoReplay = await replayPendingWishlistSave(productId, {
      storage,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          product_id: string
          action?: string
        }
        assert.equal(body.action, 'save')
        serverWishlist.add(body.product_id) // Backend already persisted!
        throw new Error('Connection reset before response received')
      },
    })
    assert.equal(autoReplay.replayed, true)
    assert.equal(autoReplay.ok, false)
    assert.equal(serverWishlist.has(productId), true, 'Server already saved the piece')
    assert.ok(
      peekPendingWishlistIntent(productId, storage),
      'Pending intent MUST remain in sessionStorage after dropped receipt'
    )

    // Step 2: Anomalous server response with saved:false & empty ids must ALSO retain pending intent
    const unconfirmedReplay = await replayPendingWishlistSave(productId, {
      storage,
      fetchImpl: async () => jsonResp({ ids: [], saved: false }),
    })
    assert.equal(unconfirmedReplay.replayed, true)
    assert.equal(unconfirmedReplay.ok, false)
    assert.ok(
      peekPendingWishlistIntent(productId, storage),
      'Unconfirmed saved:false response must NOT clear pending intent'
    )

    // Step 3: User taps heart icon manually to retry -> MUST send idempotent action:"save" (NEVER toggle!)
    let retryBody: Record<string, unknown> | null = null
    const manualRetry = await executePdpWishlistClick({
      productId,
      savedInWishlist: false,
      wishlistPending: true,
      storage,
      fetchImpl: async (_url, init) => {
        retryBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (retryBody.action === 'toggle') {
          // If toggle had been sent, server would have REMOVED the already-saved item!
          serverWishlist.delete(productId)
          return jsonResp({ ids: Array.from(serverWishlist), saved: false })
        }
        serverWishlist.add(productId)
        return jsonResp({ ids: Array.from(serverWishlist), saved: true })
      },
    })
    assert.deepEqual(retryBody, { product_id: productId, action: 'save' })
    assert.equal(manualRetry.saved, true)
    assert.equal(manualRetry.confirmedSaveClearedIntent, true)
    assert.equal(manualRetry.shouldStripPendingUrl, true)
    assert.equal(serverWishlist.has(productId), true, 'Already-saved item must stay saved')
    assert.equal(
      peekPendingWishlistIntent(productId, storage),
      null,
      'Pending intent is cleared ONLY after confirmed saved===true'
    )

    // Step 4: Subsequent explicit click while savedInWishlist===true sends action:"remove"
    assert.equal(
      resolvePdpWishlistClickAction({
        productId,
        savedInWishlist: true,
        wishlistPending: false,
        storage,
      }).action,
      'remove'
    )
    let removeBody: Record<string, unknown> | null = null
    const removed = await executePdpWishlistClick({
      productId,
      savedInWishlist: true,
      wishlistPending: false,
      storage,
      fetchImpl: async (_url, init) => {
        removeBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        serverWishlist.delete(productId)
        return jsonResp({ ids: [], saved: false })
      },
    })
    assert.deepEqual(removeBody, { product_id: productId, action: 'remove' })
    assert.equal(removed.saved, false)
  })
})

describe('Item 175 Wave 2 · P2-07: Zero consumer-facing technical jargon in login notices and PDP error pages', () => {
  it('uses natural consumer copy across all login notice reasons and logout error messages', () => {
    const notices = [
      resolveLoginNotice('signed_out')?.message ?? '',
      resolveLoginNotice('expired')?.message ?? '',
      resolveLoginNotice('local_only')?.message ?? '',
      resolveLoginNotice('already_signed_out')?.message ?? '',
      describeAccountError(new storeApi.StoreApiError(503, 'LOGOUT_REMOTE_FAILED', 'internal')),
    ]
    for (const msg of notices) {
      assert.ok(msg.length > 0)
      assert.doesNotMatch(
        msg,
        FORBIDDEN_CONSUMER_JARGON,
        `Forbidden technical jargon leaked in consumer copy: "${msg}"`
      )
    }

    const profileSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountProfileClient.tsx'),
      'utf8'
    )
    assert.doesNotMatch(profileSrc, /remote session revocation|remote revocation/i)

    const bffAuthSrc = readFileSync(
      path.join(WEB_ROOT, 'src/lib/bff-auth.ts'),
      'utf8'
    )
    assert.doesNotMatch(bffAuthSrc, /remote session revocation/i)
  })

  it('maps PDP error categories to friendly fixed English copy without leaking upstream payload/byte-limit messages', async () => {
    const pdpPageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/product/[handle]/page.tsx'),
      'utf8'
    )
    assert.match(pdpPageSrc, /describeProductDetailError\(resolution\)/)
    assert.equal(
      pdpPageSrc.includes('{resolution.message}'),
      false,
      'PDP error page must NEVER render raw resolution.message to shoppers'
    )

    // Simulate upstream returning raw technical message containing forbidden terms
    const res502 = await fetchProductDetailByHandle('ring-broken', {
      env: {
        MEDUSA_BACKEND_URL: 'https://api.example.test',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
      },
      fetchImpl: async () =>
        jsonResp(
          {
            code: 'INTERNAL_ERROR',
            message: 'BFF JWT HttpOnly payload exceeded byte limit during upstream revocation',
          },
          502
        ),
    })
    assert.equal(res502.kind, 'error')
    const friendly502 = describeProductDetailError(res502)
    assert.doesNotMatch(friendly502, FORBIDDEN_CONSUMER_JARGON)

    const friendlyTimeout = describeProductDetailError({
      status: 504,
      errorCategory: 'timeout',
    })
    const friendlyUnavailable = describeProductDetailError({
      status: 503,
      errorCategory: 'unavailable',
    })
    for (const copy of [friendly502, friendlyTimeout, friendlyUnavailable]) {
      assert.ok(copy.length > 15)
      assert.doesNotMatch(copy, FORBIDDEN_CONSUMER_JARGON)
    }
  })
})

describe('Item 175 Wave 2 · P2-08: Storefront carousel tab-switch race protection (A -> slow B -> A)', () => {
  it('prevents slow B success or failure from overwriting cached tab A after switching A -> slow B -> A', async () => {
    const productsA = [{ id: 'a1' }, { id: 'a2' }]
    const productsB = [{ id: 'b1' }, { id: 'b2' }]

    const slowB = deferred<Array<{ id: string }>>()
    const abortedSignals: boolean[] = []
    let latestState = {
      activeTabKey: 'tab-a',
      products: productsA,
      loading: false,
    }

    const controller = createShelfTabController({
      initialTabKey: 'tab-a',
      initialProducts: productsA,
      fetchTabProducts: (tabKey, signal) => {
        signal.addEventListener('abort', () => {
          abortedSignals.push(true)
        })
        if (tabKey === 'tab-b') return slowB.promise
        return Promise.resolve([])
      },
      onStateChange: (next) => {
        latestState = next
      },
    })

    // 1. Switch A -> slow B
    const bPromise = controller.selectTab('tab-b')
    assert.equal(latestState.activeTabKey, 'tab-b')
    assert.equal(latestState.loading, true)

    // 2. Immediately switch back to cached A before B resolves
    await controller.selectTab('tab-a')
    assert.equal(latestState.activeTabKey, 'tab-a')
    assert.deepEqual(latestState.products, productsA)
    assert.equal(latestState.loading, false)
    assert.equal(abortedSignals.length, 1, 'Switching back to cached A must abort slow B')

    // 3. Slow B finally resolves with B's products -> MUST NOT overwrite tab A!
    slowB.resolve(productsB)
    await bPromise
    assert.equal(latestState.activeTabKey, 'tab-a')
    assert.deepEqual(latestState.products, productsA)
    assert.equal(latestState.loading, false)
  })

  it('prevents slow B network failure from clearing cached tab A or active tab C loading state', async () => {
    const productsA = [{ id: 'a1' }]
    const productsC = [{ id: 'c1' }]
    const slowB = deferred<Array<{ id: string }>>()
    const slowC = deferred<Array<{ id: string }>>()

    let latestState = {
      activeTabKey: 'tab-a',
      products: productsA,
      loading: false,
    }

    const controller = createShelfTabController({
      initialTabKey: 'tab-a',
      initialProducts: productsA,
      fetchTabProducts: (tabKey) => {
        if (tabKey === 'tab-b') return slowB.promise
        if (tabKey === 'tab-c') return slowC.promise
        return Promise.resolve([])
      },
      onStateChange: (next) => {
        latestState = next
      },
    })

    // A -> slow B -> A, then slow B rejects
    const bPromise = controller.selectTab('tab-b')
    await controller.selectTab('tab-a')
    slowB.reject(new Error('Network timeout'))
    await bPromise
    assert.equal(latestState.activeTabKey, 'tab-a')
    assert.deepEqual(latestState.products, productsA)
    assert.equal(latestState.loading, false)

    // Now test A -> slow B2 (new controller) -> slow C, B2 fails while C is in flight
    const slowB2 = deferred<Array<{ id: string }>>()
    let state2 = { activeTabKey: 'tab-a', products: productsA, loading: false }
    const c2 = createShelfTabController({
      initialTabKey: 'tab-a',
      initialProducts: productsA,
      fetchTabProducts: (tabKey) =>
        tabKey === 'tab-b' ? slowB2.promise : slowC.promise,
      onStateChange: (next) => {
        state2 = next
      },
    })
    const b2Promise = c2.selectTab('tab-b')
    const cPromise = c2.selectTab('tab-c')
    assert.equal(state2.activeTabKey, 'tab-c')
    assert.equal(state2.loading, true)

    slowB2.reject(new Error('Old B failed'))
    await b2Promise
    assert.equal(state2.activeTabKey, 'tab-c')
    assert.equal(state2.loading, true, 'Old B failure must not clear active tab C loading state')

    slowC.resolve(productsC)
    await cPromise
    assert.equal(state2.activeTabKey, 'tab-c')
    assert.deepEqual(state2.products, productsC)
    assert.equal(state2.loading, false)
  })

  it('wires createShelfTabController with AbortSignal in both ProductShelfCarousel and WhatsHotShowcase with zero backdrop-blur', () => {
    for (const rel of [
      'src/components/storefront/ProductShelfCarousel.tsx',
      'src/components/storefront/WhatsHotShowcase.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.match(src, /createShelfTabController/)
      assert.match(src, /signal\b/)
      assert.doesNotMatch(src, /className=[^\n]*backdrop-blur/)
    }
  })
})
