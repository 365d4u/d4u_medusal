import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'
import * as installments from '../src/lib/installments.ts'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import * as accountApi from '../src/lib/account-api.ts'
import { createAccountSessionController } from '../src/lib/account-session-guard.ts'
import {
  ACCESS_COOKIE_NAME,
  DEVICE_ID_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  handleAccountLogout,
  handleAccountSession,
  handleBffGoogleLogin,
  handlePublicAuthIssue,
  resetBffRefreshStateForTests,
} from '../src/lib/bff-auth.ts'
import * as cartApi from '../src/lib/cart-api.ts'
import {
  CART_COOKIE_NAME,
  CHECKOUT_COOKIE_NAME,
  buildCookieTimestamps,
  handleCartBind,
  handleCartGet,
  projectStorefrontCart,
  readSignedCartCookie,
  signStorefrontCookieValue,
} from '../src/lib/cart-checkout-bff.ts'
import * as format from '../src/lib/format.ts'
import * as googleAuthConfig from '../src/lib/google-auth-config.ts'
import * as googleAuthFlow from '../src/lib/google-auth-flow.ts'
import * as loginNotice from '../src/lib/login-notice.ts'
import * as otpCooldownState from '../src/lib/otp-cooldown-state.ts'
import * as pdpOptionSwatches from '../src/lib/pdp-option-swatches.ts'
import * as pdpReviewsQa from '../src/lib/pdp-reviews-qa.ts'
import * as pdpStickyBar from '../src/lib/pdp-sticky-bar.ts'
import * as pdpZoomMath from '../src/lib/pdp-zoom-math.ts'
import { createShelfTabController } from '../src/lib/shelf-tab-controller.ts'
import * as storeApi from '../src/lib/store-api.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import { buildUnifiedCheckoutHarnessImports } from './unified-harness-imports.ts'
import * as whatsHot from '../src/lib/whats-hot.ts'
import type { AccountShellContext } from '../src/components/account/AccountShell'
import type { CartContextValue } from '../src/components/cart/CartProvider'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const CART_SYNC_STORAGE_KEY = 'd4u_cart_signal_v1'
const FORBIDDEN_CONSUMER_JARGON =
  /\b(revocation|payload|httponly|bff|jwt)\b|byte limit|size limit|upstream/i

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeCustomer(
  id: string,
  email: string,
  firstName: string
): accountApi.AccountCustomerProfile {
  return {
    id,
    email,
    first_name: firstName,
    last_name: 'Client',
    phone: '+12125550100',
    has_password: true,
    linked_providers: [],
    active_session_count: 2,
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

interface MountedHarness {
  render: (props?: Record<string, unknown>) => any
  replayEffects: () => void
  unmount: () => void
}

/**
 * Deterministic TSX component harness supporting React 19 Strict Mode effect
 * replay (`replayEffects()` runs every cleanup then re-runs every effect while
 * preserving refs & state slots, identical to React 19 development double-mount).
 */
function mountHarness(
  t: TestContext,
  relComponentPath: string,
  modules: Record<string, unknown>,
  registerCleanup?: (fn: () => void) => void
): MountedHarness {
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
  const pendingEffects: (() => void)[] = []
  const effectSlots: Array<{
    slotIndex: number
    run: () => void | (() => void)
  }> = []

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
        slots[i] =
          typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      return [
        slots[i],
        (next: any) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next
        },
      ]
    },
    useId: () => memo(() => `hook-id-${index}`, []),
    useRef: (current: unknown) => memo(() => ({ current }), []),
    useMemo: memo,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index
      const old = slots[i]
      const recordIdx = effectSlots.findIndex((e) => e.slotIndex === i)
      if (recordIdx >= 0) {
        effectSlots[recordIdx] = { slotIndex: i, run }
      } else {
        effectSlots.push({ slotIndex: i, run })
      }
      memo(
        () =>
          pendingEffects.push(() => {
            old?.cleanup?.()
            slots[i].cleanup = run()
          }),
        deps
      )
    },
  }

  let unmounted = false
  const unmount = () => {
    if (unmounted) return
    unmounted = true
    for (const slot of slots) slot?.cleanup?.()
  }
  if (registerCleanup) registerCleanup(unmount)
  else t.after(unmount)

  const imports: Record<string, unknown> = {
    react: hooks,
    '@/content/pages/contact-config': contactConfig,
    '@/lib/installments': installments,
    '@/lib/checkout-validation': checkoutValidation,
    './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
    './CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    './CheckoutLayout': { checkoutUI: {} },
    '@/lib/checkout-draft': {
      restoreCheckoutDraft: async () => null,
      saveCheckoutDraft: async () => true,
      saveCheckoutDraftKeepalive: () => {},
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
  const element = (type: unknown, props: any, ...children: any[]) => {
    if (props?.ref && typeof props.ref === 'object' && !props.ref.current) {
      props.ref.current = {
        clientWidth: 320,
        innerHTML: '',
        scrollLeft: 0,
        scrollWidth: 0,
        getBoundingClientRect: () => ({
          width: 320,
          height: 44,
          top: 0,
          left: 0,
          bottom: 44,
          right: 320,
        }),
        querySelector: () => null,
        scrollBy: () => {},
      }
    }
    if (typeof type === 'function') {
      return type({
        ...(props ?? {}),
        children: children.length === 1 ? children[0] : children,
      })
    }
    return {
      type,
      props: props ?? {},
      children,
    }
  }
  Object.assign(imports, buildUnifiedCheckoutHarnessImports(hooks, imports, element))
  new Function('require', 'exports', 'element', 'fragment', outputText)(
    (key: string) => imports[key] ?? {},
    exports,
    element,
    'fragment'
  )
  const exportName = path.basename(relComponentPath, '.tsx')

  return {
    render(props: Record<string, unknown> = {}) {
      index = 0
      const tree = exports[exportName](props)
      for (const run of pendingEffects.splice(0)) run()
      return tree
    },
    replayEffects() {
      for (const entry of effectSlots) {
        slots[entry.slotIndex]?.cleanup?.()
        slots[entry.slotIndex].cleanup = undefined
      }
      for (const entry of effectSlots) {
        slots[entry.slotIndex].cleanup = entry.run()
      }
    },
    unmount,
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

function collectText(tree: any): string {
  if (tree == null || typeof tree === 'boolean') return ''
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(collectText).join(' ')
  if (typeof tree === 'object' && Array.isArray(tree.children)) {
    return tree.children.map(collectText).join(' ')
  }
  return ''
}

function setupBrowserWindow(t: TestContext, pathname = '/account/addresses') {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
  const stored = new Map<string, string>()
  const sessionStorage = createMemoryStorage()
  const tab = Object.assign(new EventTarget(), {
    location: { pathname, origin: 'https://shop.example.test' },
    innerWidth: 1280,
    localStorage: {
      getItem: (k: string) => (stored.has(k) ? stored.get(k)! : null),
      setItem: (k: string, v: string) => stored.set(k, v),
      removeItem: (k: string) => stored.delete(k),
    },
    sessionStorage,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    querySelector: () => null,
    getElementById: () => null,
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })

  const cleanups: Array<() => void> = []
  t.after(() => {
    for (const fn of cleanups.reverse()) fn()
    accountApi.resetAccountAuthEpochForTests()
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (prevFetch) Object.defineProperty(globalThis, 'fetch', prevFetch)
    else Reflect.deleteProperty(globalThis, 'fetch')
  })

  return {
    tab,
    doc,
    stored,
    sessionStorage,
    registerCleanup: (fn: () => void) => cleanups.push(fn),
    dispatchStorage(key: string, payload: Record<string, string>) {
      tab.dispatchEvent(
        Object.assign(new Event('storage'), {
          key,
          newValue: JSON.stringify(payload),
        })
      )
    },
  }
}

class CookieJar {
  private cookies = new Map<string, string>()

  setRaw(name: string, value: string) {
    this.cookies.set(name, value)
  }

  get(name: string): string | undefined {
    return this.cookies.get(name)
  }

  applySetCookies(headers: Headers) {
    for (const header of headers.getSetCookie()) {
      const parts = header.split(';').map((s) => s.trim())
      const [pair, ...attrs] = parts
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq)
      const value = pair.slice(eq + 1)
      const clears = attrs.some((a) => /^Max-Age=0$/i.test(a))
      if (clears) {
        this.cookies.delete(name)
      } else {
        this.cookies.set(name, value)
      }
    }
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
}

describe('Item 175 Wave 2b · P1-1: AccountShell sign-out hides A immediately and honors cross-tab switches during slow/failed sign-out', () => {
  for (const reverifyOutcome of ['switch_to_b', 'reverify_fails'] as const) {
    it(`never exposes A during slow sign-out, remote switch, logout network failure, and final reverify (${reverifyOutcome})`, async (t) => {
      const env = setupBrowserWindow(t, '/account/addresses')
      const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
      const customerB = makeCustomer('cust_b', 'bob@example.test', 'Bob')

      const initialRead = deferred<accountApi.AccountSessionResponse>()
      const finalRead = deferred<accountApi.AccountSessionResponse>()
      const logoutPending = deferred<accountApi.AccountLogoutResponse>()
      const reads = [initialRead, finalRead]
      let sessionFetchCount = 0

      const shell = mountHarness(
        t,
        'account/AccountShell.tsx',
        {
          'next/navigation': {
            useRouter: () => ({ replace: () => {} }),
            usePathname: () => '/account/addresses',
          },
          'next/link': 'Link',
          '@/components/cart/CartProvider': {
            useCart: () => ({ clearCartLocal: () => {} }),
          },
          '@/lib/account-api': {
            describeAccountError: accountApi.describeAccountError,
            fetchAccountSession: () => {
              sessionFetchCount += 1
              return reads.shift()!.promise
            },
            logoutAccount: () => logoutPending.promise,
            shouldClearCartOnAccountLoginRedirect:
              accountApi.shouldClearCartOnAccountLoginRedirect,
          },
          '@/lib/account-session-guard': { createAccountSessionController },
          '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
          '@/components/ui/Alert': { Alert: 'Alert' },
          '@/components/ui/Button': { Button: 'Button' },
          '@/components/ui/Card': { Card: 'Card' },
        },
        env.registerCleanup
      )

      const childFn = (ctx: AccountShellContext) => ({
        type: 'PrivateAddressBook',
        props: { customerId: ctx.customer.id, email: ctx.customer.email },
        children: [],
      })

      // 1. Mount as A
      shell.render({ activeTab: 'addresses', children: childFn })
      initialRead.resolve({ authenticated: true, customer: customerA })
      await tick()
      const treeA = shell.render({ activeTab: 'addresses', children: childFn })
      assert.ok(
        findNode(treeA, (n) => n.type === 'PrivateAddressBook' && n.props.customerId === 'cust_a')
      )
      assert.equal(sessionFetchCount, 1)

      // 2. Click Sign out -> private content MUST be hidden IMMEDIATELY while request is pending!
      const signOutBtn = findNode(
        treeA,
        (n) => n.type === 'button' && collectText(n).includes('Sign out')
      )
      assert.ok(signOutBtn, 'Sign out button must exist')
      const signOutPromise = signOutBtn.props.onClick()

      const treeSigningOut = shell.render({ activeTab: 'addresses', children: childFn })
      assert.equal(
        findNode(treeSigningOut, (n) => n.type === 'PrivateAddressBook'),
        undefined,
        'Customer A private content must be hidden immediately when Sign out starts'
      )
      assert.equal(
        collectText(treeSigningOut).includes('alice@example.test'),
        false,
        'Customer A email must not remain visible while signing out'
      )
      assert.ok(
        findNode(treeSigningOut, (n) => n.props['data-testid'] === 'account-session-signing-out')
      )

      // 3. While Sign out is pending, deliver two real storage signals (logout + login_b) + focus
      env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, {
        senderId: 'tab-2',
        eventId: 'evt-logout-a',
      })
      env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, {
        senderId: 'tab-2',
        eventId: 'evt-login-b',
      })
      env.tab.dispatchEvent(new Event('focus'))
      assert.equal(
        sessionFetchCount,
        1,
        'Deferred reverify waits until local sign-out settles to avoid racing logout redirect reason'
      )

      // 4. Local sign-out fails with network disconnect -> MUST NOT revert to A; MUST auto-trigger authoritative reverify!
      logoutPending.reject(new TypeError('Failed to fetch'))
      await signOutPromise
      await tick()

      assert.equal(
        sessionFetchCount,
        2,
        'Failed sign-out after cross-tab signals must automatically trigger final authoritative session read'
      )
      const treeAfterFail = shell.render({ activeTab: 'addresses', children: childFn })
      assert.equal(
        findNode(treeAfterFail, (n) => n.type === 'PrivateAddressBook'),
        undefined,
        'Customer A must NEVER reappear after failed sign-out'
      )
      assert.ok(
        findNode(treeAfterFail, (n) => n.props['data-testid'] === 'account-session-verifying')
      )

      // 5. Final authoritative read resolves with B OR fails -> A is NEVER shown in either case
      if (reverifyOutcome === 'switch_to_b') {
        finalRead.resolve({ authenticated: true, customer: customerB })
        await tick()
        const treeB = shell.render({ activeTab: 'addresses', children: childFn })
        assert.ok(
          findNode(treeB, (n) => n.type === 'PrivateAddressBook' && n.props.customerId === 'cust_b'),
          'Must transition cleanly to customer B'
        )
        assert.equal(collectText(treeB).includes('alice@example.test'), false)
      } else {
        finalRead.reject(new Error('Network offline'))
        await tick()
        const treeErr = shell.render({ activeTab: 'addresses', children: childFn })
        assert.equal(
          findNode(treeErr, (n) => n.type === 'PrivateAddressBook'),
          undefined,
          'Customer A must NEVER reappear when final reverify fails'
        )
        assert.ok(
          findNode(treeErr, (n) => n.type === 'Alert' && n.props.title === 'Unable to verify your session'),
          'Must render session error retry alert with customer=null'
        )
      }
    })
  }
})

describe('Item 175 Wave 2b · P1-2: Stale profile PATCH before React commit cannot re-mount A after B verification failure', () => {
  it('silently drops A PATCH callback arriving before unmount cleanup and keeps customer=null on B session failure', async (t) => {
    const env = setupBrowserWindow(t, '/account/profile')
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const updatedA = { ...customerA, first_name: 'Alice Secret Edit' }
    const customerB = makeCustomer('cust_b', 'bob@example.test', 'Bob')

    const read1 = deferred<accountApi.AccountSessionResponse>()
    const read2Fail = deferred<accountApi.AccountSessionResponse>()
    const read3Success = deferred<accountApi.AccountSessionResponse>()
    const reads = [read1, read2Fail, read3Success]

    const shell = mountHarness(
      t,
      'account/AccountShell.tsx',
      {
        'next/navigation': {
          useRouter: () => ({ replace: () => {} }),
          usePathname: () => '/account/profile',
        },
        'next/link': 'Link',
        '@/components/cart/CartProvider': {
          useCart: () => ({ clearCartLocal: () => {} }),
        },
        '@/lib/account-api': {
          describeAccountError: accountApi.describeAccountError,
          fetchAccountSession: () => reads.shift()!.promise,
          logoutAccount: async () => ({
            ok: true,
            status: 200,
            local_cleared: true,
            remote_revoked: true,
            revoked_count: 1,
          }),
          shouldClearCartOnAccountLoginRedirect:
            accountApi.shouldClearCartOnAccountLoginRedirect,
        },
        '@/lib/account-session-guard': { createAccountSessionController },
        '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
      },
      env.registerCleanup
    )

    const captured: { ctxA: AccountShellContext | null } = { ctxA: null }
    const childFn = (ctx: AccountShellContext) => {
      if (ctx.customer.id === 'cust_a') {
        captured.ctxA = ctx
      }
      return {
        type: 'ProfileStub',
        props: { customerId: ctx.customer.id, firstName: ctx.customer.first_name },
        children: [],
      }
    }

    // 1. Mount as A and capture A's shell context (including setCustomer bound to A's version)
    shell.render({ activeTab: 'profile', children: childFn })
    read1.resolve({ authenticated: true, customer: customerA })
    await tick()
    const treeA = shell.render({ activeTab: 'profile', children: childFn })
    assert.ok(findNode(treeA, (n) => n.type === 'ProfileStub' && n.props.customerId === 'cust_a'))
    assert.ok(captured.ctxA)

    // 2. Cross-tab switch to B fires synchronously
    env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, {
      senderId: 'tab-2',
      eventId: 'evt-switch-b-p1-2',
    })

    // 3. BEFORE React commits the hidden state or unmounts A's child, A's PATCH resolves and calls setCustomer(updatedA)!
    captured.ctxA.setCustomer(updatedA)

    // 4. B's authoritative session read fails
    read2Fail.reject(new Error('Upstream timeout'))
    await tick()

    const treeAfterFailure = shell.render({ activeTab: 'profile', children: childFn })
    assert.equal(
      findNode(treeAfterFailure, (n) => n.type === 'ProfileStub'),
      undefined,
      'Stale PATCH callback from A must NEVER re-mount customer A after verification failure'
    )
    assert.equal(
      collectText(treeAfterFailure).includes('Alice Secret Edit'),
      false,
      'A modified name must never appear on error screen'
    )
    const retryAlert = findNode(
      treeAfterFailure,
      (n) => n.type === 'Alert' && n.props.title === 'Unable to verify your session'
    )
    assert.ok(retryAlert, 'Must stay on error retry screen with customer=null')

    // 5. Retry succeeds with B -> mounts B cleanly and still ignores A's old callback
    const retryBtn = findNode(retryAlert.props.action, (n) => n.type === 'Button')
    retryBtn.props.onClick()
    read3Success.resolve({ authenticated: true, customer: customerB })
    await tick()
    captured.ctxA.setCustomer(updatedA)
    const treeB = shell.render({ activeTab: 'profile', children: childFn })
    assert.ok(
      findNode(treeB, (n) => n.type === 'ProfileStub' && n.props.customerId === 'cust_b'),
      'After retry succeeds, must display customer B'
    )
  })
})

describe('Item 175 Wave 2b · P1-3 & P2-3: Checkout cross-tab switch preserves restored member cart cookie and displays live free shipping', () => {
  it('never sends an early old-cart GET during peer handleCartBind, preserves d4u_web_cart_v1=cart_member and waits for confirmed delivery', async (t) => {
    const env = setupBrowserWindow(t, '/checkout')
    resetBffRefreshStateForTests()

    const now = Date.parse('2026-12-13T09:00:00Z')
    const secret = 'test-wave2b-cookie-secret-local-only'
    const origin = 'https://shop.example.test'
    const bffEnv = {
      NODE_ENV: 'production',
      APP_ORIGIN: origin,
      STOREFRONT_COOKIE_SECRET: secret,
      MEDUSA_BACKEND_URL: 'http://localhost:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_fake',
    }

    const addrA = {
      first_name: 'Alice',
      last_name: 'First',
      address_1: '725 Fifth Ave',
      city: 'New York',
      province: 'NY',
      postal_code: '10022',
      country_code: 'US',
      phone: '+12125550101',
    }
    const addrB = {
      first_name: 'Bob',
      last_name: 'Member',
      address_1: '100 Market St',
      city: 'San Francisco',
      province: 'CA',
      postal_code: '94105',
      country_code: 'US',
      phone: '+14155550102',
    }

    const rawCartOld = {
      id: 'cart_old',
      sales_channel_id: 'sc_main',
      email: 'alice@example.test',
      currency_code: 'usd',
      total: 120,
      shipping_address: addrA,
      items: [{ id: 'li_a', variant_id: 'var_a', title: 'Alice Ring', quantity: 1, unit_price: 120, total: 120 }],
      shipping_methods: [],
    }
    const rawCartMember = {
      id: 'cart_member',
      sales_channel_id: 'sc_main',
      email: 'bob@example.test',
      currency_code: 'usd',
      total: 250,
      shipping_address: addrB,
      items: [{ id: 'li_b', variant_id: 'var_b', title: 'Bob Bracelet', quantity: 1, unit_price: 250, total: 250 }],
      shipping_methods: [],
    }

    const cookieJar = new CookieJar()
    cookieJar.setRaw(ACCESS_COOKIE_NAME, 'access_b')
    cookieJar.setRaw(REFRESH_COOKIE_NAME, 'refresh_b')
    cookieJar.setRaw(DEVICE_ID_COOKIE_NAME, 'dev_1234567890abcdef123456')
    cookieJar.setRaw(
      CART_COOKIE_NAME,
      signStorefrontCookieValue(
        CART_COOKIE_NAME,
        {
          cart_id: 'cart_old',
          sales_channel_id: 'sc_main',
          updated_at: new Date(now).toISOString(),
          ...buildCookieTimestamps(3600, now),
        },
        secret
      )
    )

    let cartOldExpired = false
    const activeCartLookupPaused = deferred<Response>()
    const bffCartGetLog: string[] = []
    let shippingFetchCount = 0

    const upstreamFetch: typeof fetch = async (input, init) => {
      const pathname = new URL(String(input)).pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      if (pathname === '/store/carts/cart_old' && method === 'GET') {
        if (cartOldExpired) {
          return Response.json({ code: 'CART_NOT_FOUND' }, { status: 404 })
        }
        return Response.json({ cart: rawCartOld }, { status: 200 })
      }
      if (pathname === '/store/carts/cart_old/customer' && method === 'POST') {
        if (cartOldExpired) {
          return Response.json({ code: 'CART_NOT_FOUND' }, { status: 404 })
        }
        return Response.json({ cart_id: 'cart_old', cart: rawCartOld, merged: false }, { status: 200 })
      }
      if (pathname === '/store/customers/me/active-cart') {
        return activeCartLookupPaused.promise
      }
      if (pathname === '/store/carts/cart_member') {
        return Response.json({ cart: rawCartMember }, { status: 200 })
      }
      return Response.json({ code: 'UNEXPECTED', method, pathname }, { status: 500 })
    }

    const bffOptions = { env: bffEnv, fetchImpl: upstreamFetch, nowMs: () => now }

    const runBrowserCartGet = async (): Promise<{ cart: cartApi.StorefrontCartView | null }> => {
      const req = new Request(`${origin}/account/api/cart`, {
        method: 'GET',
        headers: { Origin: origin, Cookie: cookieJar.toHeader() },
      })
      bffCartGetLog.push(cookieJar.get(CART_COOKIE_NAME) ? 'with_cookie' : 'no_cookie')
      const res = await handleCartGet(req, bffOptions)
      cookieJar.applySetCookies(res.headers)
      return (await res.json()) as { cart: cartApi.StorefrontCartView | null }
    }

    const runPeerLoginBind = async () => {
      const req = new Request(`${origin}/account/api/cart/bind`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: cookieJar.toHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      })
      const res = await handleCartBind(req, bffOptions)
      cookieJar.applySetCookies(res.headers)
      return (await res.json()) as { cart: cartApi.StorefrontCartView | null; bound: boolean }
    }

    const cartProvider = mountHarness(
      t,
      'cart/CartProvider.tsx',
      {
        'next/navigation': { usePathname: () => '/checkout' },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCart: runBrowserCartGet,
        },
        './CartDrawer': { CartDrawer: 'CartDrawer' },
      },
      env.registerCleanup
    )
    const getCartCtx = (): CartContextValue => cartProvider.render().props.value
    getCartCtx()

    let addressCalls = 0
    const checkout = mountHarness(
      t,
      'checkout/CheckoutPageClient.tsx',
      {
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
            addressCalls += 1
            return { addresses: [] }
          },
          createAccountAddress: async () => ({ address: addrB }),
        },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutPaymentMethods: async () => ({
            methods: [{ id: 'pp_paypal_paypal', enabled: true }],
            ocean: { enabled: false, threshold: 1000 },
          }),
          fetchCheckoutShippingOptions: async () => {
            shippingFetchCount += 1
            return {
              shipping_options: [
                {
                  id: shippingFetchCount === 1 ? 'so_a' : 'so_b',
                  name: shippingFetchCount === 1 ? 'Alice Delivery' : 'Bob Insured Express',
                  amount: '0.00',
                  currency_code: 'usd',
                  is_free: true,
                },
              ],
            }
          },
          bindCartToAccount: async () => ({ cart: getCartCtx().cart }),
        },
      },
      env.registerCleanup
    )

    // 1. Initial mount as A on cart_old
    checkout.render()
    await tick()
    checkout.render()
    await tick()
    const treeA = checkout.render()
    assert.equal(findNode(treeA, (n) => n.props.id === 'checkout-email')?.props.value, 'alice@example.test')
    assert.equal(shippingFetchCount, 0)
    const getsAfterMount = bffCartGetLog.length

    // 2. Peer login tab signs in B: cart_old is now expired (404 CART_NOT_FOUND),
    //    peer starts handleCartBind (pauses at active-cart lookup), and broadcasts session change!
    cartOldExpired = true
    const bindPromise = runPeerLoginBind()
    await tick()
    env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, {
      senderId: 'login-tab',
      eventId: 'evt-login-b-cookie-race',
    })
    checkout.render()
    await tick()

    // CRITICAL P1-3 ASSERTION: ZERO premature handleCartGet calls during bind window!
    assert.equal(
      bffCartGetLog.length,
      getsAfterMount,
      'Checkout tab must NOT issue an early cart GET during peer login bind window'
    )
    assert.equal(addressCalls, 2, 'Checkout tab must re-fetch addresses for B')
    assert.equal(getCartCtx().cart, null, 'Checkout cart must be cleared while awaiting post-bind sync')

    // 3. Peer login tab completes handleCartBind -> restores cart_member cookie & broadcasts notifyCartSynced!
    activeCartLookupPaused.resolve(
      Response.json({ cart_id: 'cart_member', cart: rawCartMember, merged: false }, { status: 200 })
    )
    const boundRes = await bindPromise
    assert.equal(boundRes.cart?.id, 'cart_member')

    env.dispatchStorage(CART_SYNC_STORAGE_KEY, {
      senderId: 'login-tab',
      eventId: 'evt-cart-synced-member',
    })
    await tick()
    checkout.render()
    await tick()
    const treeB = checkout.render()

    // 4. Verify cookie jar STILL holds cart_member AND the next real handleCartGet STILL returns cart_member!
    const rawSignedCookie = cookieJar.get(CART_COOKIE_NAME)
    assert.ok(rawSignedCookie, 'd4u_web_cart_v1 cookie must remain present (not cleared)')
    const decodedCookie = readSignedCartCookie(
      new Request(origin, { headers: { Cookie: `${CART_COOKIE_NAME}=${rawSignedCookie}` } }),
      secret,
      now
    )
    assert.equal(
      decodedCookie.payload?.cart_id,
      'cart_member',
      'Signed d4u_web_cart_v1 cookie must still point to cart_member'
    )
    assert.equal(cookieJar.get(CHECKOUT_COOKIE_NAME), undefined)

    const nextGet = await runBrowserCartGet()
    assert.equal(
      nextGet.cart?.id,
      'cart_member',
      'Subsequent real handleCartGet MUST still return cart_member (not null!)'
    )

    // The new cart has not confirmed a delivery method yet.
    assert.equal(findNode(treeB, n => n.props.id === 'checkout-email')?.props.value, 'bob@example.test')
    assert.equal(shippingFetchCount, 0)
    assert.ok(findNode(treeB, n => n.props['aria-label'] === 'Free shipping' && !n.props.checked))
    assert.equal(findNode(treeB, n => n.props.kind === 'shipping').props.value.address_1, addrB.address_1)
  })

  it('resets resettingBag and selectedProvider on session switch and ignores stale Start Fresh Bag and restores the new address (P2-3)', async (t) => {
    const env = setupBrowserWindow(t, '/checkout')
    const addrA = {
      first_name: 'Alice',
      last_name: 'A',
      address_1: '1 Main St',
      city: 'NYC',
      province: 'NY',
      postal_code: '10001',
      country_code: 'US',
      phone: '+12125550111',
    }
    const addrB = {
      first_name: 'Bob',
      last_name: 'B',
      address_1: '2 Oak Ave',
      city: 'LA',
      province: 'CA',
      postal_code: '90001',
      country_code: 'US',
      phone: '+13105550122',
    }
    const cartA = projectStorefrontCart({
      id: 'cart_a',
      email: 'alice@example.test',
      currency_code: 'usd',
      total: 100,
      shipping_address: addrA,
      items: [{ id: 'li_a', variant_id: 'v_a', title: 'Ring A', quantity: 1, unit_price: 100, total: 100 }],
      shipping_methods: [],
    })
    const cartB = projectStorefrontCart({
      id: 'cart_b',
      email: 'bob@example.test',
      currency_code: 'usd',
      total: 150,
      shipping_address: addrB,
      items: [{ id: 'li_b', variant_id: 'v_b', title: 'Ring B', quantity: 1, unit_price: 150, total: 150 }],
      shipping_methods: [],
    })

    let currentCart: typeof cartA | null = cartA
    const slowClearA = deferred<void>()
    let accountLoads = 0
    const pushedPaths: string[] = []

    const cartProvider = mountHarness(
      t,
      'cart/CartProvider.tsx',
      {
        'next/navigation': { usePathname: () => '/checkout' },
        '@/lib/cart-api': { ...cartApi, fetchCart: async () => ({ cart: currentCart }) },
        './CartDrawer': { CartDrawer: 'CartDrawer' },
      },
      env.registerCleanup
    )
    const getCartCtx = (): CartContextValue => cartProvider.render().props.value
    getCartCtx()

    const checkout = mountHarness(
      t,
      'checkout/CheckoutPageClient.tsx',
      {
        '@/components/cart/CartProvider': { useCart: getCartCtx },
        'next/navigation': {
          useRouter: () => ({ replace: () => {}, push: (p: string) => pushedPaths.push(p) }),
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
          fetchAccountAddresses: async () => ({ addresses: ++accountLoads === 1 ? [] : [addrB] }),
        },
        '@/lib/cart-api': {
          ...cartApi,
          clearCart: () => slowClearA.promise,
          fetchCheckoutPaymentMethods: async () => ({
            methods: [
              { id: 'pp_paypal_paypal', enabled: true },
              { id: 'pp_oceanpayment-card_oceanpayment', enabled: true },
            ],
            ocean: { enabled: true, threshold: 1000 },
          }),
          bindCartToAccount: async () => {
            if (currentCart?.id === 'cart_a') {
              throw new storeApi.StoreApiError(409, 'CART_OWNERSHIP_CONFLICT', 'conflict')
            }
            return { cart: currentCart }
          },
        },
      },
      env.registerCleanup
    )

    // 1. Mount A (conflict banner shows Start Fresh Bag)
    checkout.render()
    await tick()
    checkout.render()
    await tick()
    const treeA = checkout.render()
    const startFreshBtn = findNode(treeA, (n) => n.props['data-testid'] === 'checkout-start-fresh-bag')
    assert.ok(startFreshBtn, 'Ownership conflict Start Fresh Bag button should render for A')
    const resetPromise = startFreshBtn.props.onClick()

    // 2. Switch to B while A's clearCart() is in flight
    currentCart = cartB
    env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, {
      senderId: 'tab-2',
      eventId: 'evt-switch-b-reset',
    })
    env.dispatchStorage(CART_SYNC_STORAGE_KEY, {
      senderId: 'tab-2',
      eventId: 'evt-cart-b-reset',
    })
    await tick()
    checkout.render()
    await tick()

    // A late clear must leave the new account and its delivery information intact.
    slowClearA.resolve()
    await resetPromise
    await tick()
    const treeB = checkout.render()

    assert.deepEqual(pushedPaths, [], 'Stale A Start Fresh Bag must NOT redirect B to /shop')
    assert.equal(getCartCtx().cart?.id, 'cart_b', 'Stale A clearCart must NOT clear B cart')
    assert.equal(findNode(treeB, n => n.props.kind === 'shipping').props.value.address_1, addrB.address_1)
    assert.ok(findNode(treeB, n => n.props['aria-label'] === 'Free shipping' && !n.props.checked))
    assert.equal(findNode(treeB, n => n.props['data-testid'] === 'checkout-start-fresh-bag'), undefined)
    assert.equal(findNode(treeB, n => n.props['data-testid'] === 'checkout-pay-button').props.loading, false)
  })
})

describe('Item 175 Wave 2b · P2-1: Google verify cancel disabled while submitting and always resets submitting safely', () => {
  it('disables Use a different sign-in method during Google verify submission and never locks email input if cancelled', async (t) => {
    const env = setupBrowserWindow(t, '/account/login')
    const pendingVerify = deferred<googleAuthFlow.GoogleSubmissionOutcome>()
    const gisState: { callback: ((credential: string, challengeToken: string) => void) | null } = {
      callback: null,
    }
    ;(env.tab as any).google = {
      accounts: {
        id: {
          initialize: () => {},
          renderButton: () => {},
        },
      },
    }

    const card = mountHarness(
      t,
      'account/EmailFirstAuthCard.tsx',
      {
        'next/link': 'Link',
        '@/lib/account-api': accountApi,
        '@/lib/google-auth-config': googleAuthConfig,
        '@/lib/login-notice': loginNotice,
        '@/lib/otp-cooldown-state': otpCooldownState,
        '@/lib/google-auth-flow': {
          ...googleAuthFlow,
          initializeGoogleGisWithChallenge: async (opts: any) => {
            gisState.callback = opts.onCredential
            opts.initialize({ client_id: opts.clientId, callback: () => {} })
            return { challengeToken: 'ch_tok_1' }
          },
          submitGoogleCredentialWithChallenge: async (params: any) => {
            if (!params.code) {
              return {
                kind: 'verification_required',
                pending: {
                  idToken: params.idToken,
                  challengeToken: params.challengeToken,
                  email: 'alice@example.test',
                },
              }
            }
            return pendingVerify.promise
          },
        },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
      },
      env.registerCleanup
    )

    // 1. Mount & trigger initial Google callback -> 409 verification_required -> google_verify step
    card.render({
      googleClientId: '123456.apps.googleusercontent.com',
      onAuthenticated: () => {},
    })
    await tick()
    assert.ok(gisState.callback, 'GIS callback should be registered')
    gisState.callback('id_tok_1', 'ch_tok_1')
    await tick()

    // 2. Enter 6-digit code & submit Google verify
    const treeVerify = card.render({
      googleClientId: '123456.apps.googleusercontent.com',
      onAuthenticated: () => {},
    })
    const otpInput = findNode(treeVerify, (n) => n.props.id === 'google-verify-otp')
    assert.ok(otpInput, 'Must enter google_verify step')
    otpInput.props.onChange({ target: { value: '123456' } })

    const treeReady = card.render({
      googleClientId: '123456.apps.googleusercontent.com',
      onAuthenticated: () => {},
    })
    const verifyForm = findNode(treeReady, (n) => n.type === 'form')
    const submitPromise = verifyForm.props.onSubmit({ preventDefault() {} })

    // 3. While submitting: cancel button MUST be disabled!
    const treeSubmitting = card.render({
      googleClientId: '123456.apps.googleusercontent.com',
      onAuthenticated: () => {},
    })
    const cancelBtn = findNode(
      treeSubmitting,
      (n) => n.props['data-testid'] === 'google-verify-cancel'
    )
    assert.ok(cancelBtn)
    assert.equal(
      cancelBtn.props.disabled,
      true,
      'Use a different sign-in method MUST be disabled while Google verification is submitting'
    )

    // 4. Even if cancel handler is triggered programmatically mid-submit and late 401 arrives, email input MUST NOT lock!
    cancelBtn.props.onClick()
    pendingVerify.resolve({ kind: 'challenge_invalid', message: 'Expired' })
    await submitPromise
    await tick()

    const treeEmail = card.render({
      googleClientId: '123456.apps.googleusercontent.com',
      onAuthenticated: () => {},
    })
    const emailInput = findNode(treeEmail, (n) => n.props.id === 'account-email')
    const continueBtn = findNode(treeEmail, (n) => n.type === 'Button' && n.props.type === 'submit')
    assert.ok(emailInput, 'Must be back on email step')
    assert.equal(emailInput.props.disabled, false, 'Email input must NOT be locked after cancel + late 401')
    assert.equal(continueBtn.props.loading, false, 'Continue button must NOT stay stuck loading')
    assert.equal(collectText(continueBtn).includes('Sending code'), false)
  })
})

describe('Item 175 Wave 2b · P2-2: AccountProfileClient isolates profile PATCH and password update sequence counters', () => {
  it('completes password update cleanly even when profile save is submitted concurrently, while invalidating both on customer switch', async (t) => {
    const env = setupBrowserWindow(t, '/account/profile')
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const passwordPending = deferred<{ ok: true; revoked_count: number }>()
    const profilePending = deferred<accountApi.AccountCustomerProfile>()
    let refreshCount = 0
    const customerUpdates: accountApi.AccountCustomerProfile[] = []

    const ctxA: AccountShellContext = {
      customer: customerA,
      setCustomer: (next) => customerUpdates.push(next),
      refreshSession: async () => {
        refreshCount += 1
        return customerA
      },
      redirectToLogin: () => {},
    }

    const profile = mountHarness(
      t,
      'account/AccountProfileClient.tsx',
      {
        './AccountShell': {
          AccountShell: ({ children }: { children: (ctx: AccountShellContext) => any }) =>
            children(ctxA),
        },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
        '@/components/cart/CartProvider': { useCart: () => ({ clearCartLocal: () => {} }) },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Badge': { Badge: 'Badge' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        '@/lib/account-api': {
          ...accountApi,
          updateAccountPassword: () => passwordPending.promise,
          updateAccountProfile: () => profilePending.promise,
        },
      },
      env.registerCleanup
    )

    // 1. Fill password fields and submit password change
    let tree = profile.render()
    findNode(tree, (n) => n.props.id === 'current-password').props.onChange({
      target: { value: 'OldPass123!' },
    })
    findNode(tree, (n) => n.props.id === 'new-password').props.onChange({
      target: { value: 'NewStrong99!' },
    })
    findNode(tree, (n) => n.props.id === 'confirm-new-password').props.onChange({
      target: { value: 'NewStrong99!' },
    })
    findNode(tree, (n) => n.props.id === 'profile-first-name').props.onChange({
      target: { value: 'Alicia' },
    })
    tree = profile.render()

    const forms: any[] = []
    const walk = (node: any) => {
      if (!node || typeof node !== 'object') return
      if (node.type === 'form') forms.push(node)
      for (const c of Array.isArray(node) ? node : node.children ?? []) walk(c)
    }
    walk(tree)
    assert.equal(forms.length, 2, 'Expected profile form and password form')
    const [profileForm, passwordForm] = forms

    const pwPromise = passwordForm.props.onSubmit({ preventDefault() {} })
    const profPromise = profileForm.props.onSubmit({ preventDefault() {} })

    // 2. Profile save resolves while password update is still in flight
    profilePending.resolve({ ...customerA, first_name: 'Alicia' })
    await profPromise
    await tick()
    assert.equal(customerUpdates.length, 1)
    assert.equal(customerUpdates[0].first_name, 'Alicia')

    // 3. Password update resolves -> MUST NOT be invalidated by profile save!
    passwordPending.resolve({ ok: true, revoked_count: 1 })
    await pwPromise
    await tick()

    const finalTree = profile.render()
    assert.equal(refreshCount, 1, 'Password update must still call refreshSession()')
    assert.equal(
      findNode(finalTree, (n) => n.props.id === 'current-password').props.value,
      '',
      'Current password input must be cleared after successful update'
    )
    assert.equal(
      findNode(finalTree, (n) => n.props.id === 'new-password').props.value,
      '',
      'New password input must be cleared after successful update'
    )
    assert.ok(
      collectText(finalTree).includes('Password updated.'),
      'Password success message must render'
    )
  })
})

describe('Item 175 Wave 2b · P2-4: ProductDetailClient 401 on wishlist remove never writes pending save intent', () => {
  it('does not write pending save intent or ?wishlist=pending on 401 during remove, while still writing it on 401 during save', async (t) => {
    const env = setupBrowserWindow(t, '/product/diamond-ring')
    const pushedUrls: string[] = []
    let fail401 = false

    const product = {
      id: 'prod_ring_401',
      legacyId: null,
      handle: 'diamond-ring',
      title: 'Diamond Ring',
      subtitle: null,
      salesChannelId: 'sc_main',
      regionId: 'reg_us',
      descriptionBlocks: [],
      shortDescriptionBlocks: [],
      specificationBlocks: [],
      media: [{ type: 'image', url: 'https://cdn.example.test/ring.jpg', alt: 'Ring' }],
      categories: [],
      tags: [],
      isCustomQuote: false,
      isReadyToShip: true,
      isSemiCustom: false,
      isFlashSale: false,
      saleLabel: null,
      currencyCode: 'usd',
      minPrice: '1200.00',
      maxPrice: '1200.00',
      optionGroups: [],
      defaultSelection: {},
      variants: [
        {
          id: 'var_1',
          title: 'Default',
          sku: 'RING-1',
          inStock: true,
          price: '1200.00',
          originalPrice: null,
          isOnSale: false,
          options: {},
          image: null,
        },
      ],
    }

    const pdp = mountHarness(
      t,
      'pdp/ProductDetailClient.tsx',
      {
        'next/link': 'Link',
        'next/navigation': {
          useRouter: () => ({
            push: (u: string) => pushedUrls.push(u),
            replace: () => {},
          }),
        },
        'lucide-react': new Proxy({}, { get: () => 'Icon' }),
        '@/components/cart/CartProvider': {
          useCart: () => ({ addItem: async () => ({ ok: true }) }),
        },
        '@/components/pdp/ProductGalleryLightbox': { ProductGalleryLightbox: 'Lightbox' },
        '@/components/pdp/ProductStickyActionBar': { ProductStickyActionBar: 'StickyBar' },
        '@/components/storefront/SafeMediaImage': { SafeMediaImage: 'SafeMediaImage' },
        '@/components/storefront/StructuredBlocksView': { StructuredBlocksView: 'Blocks' },
        '@/lib/tracking': { registerProductContext: () => () => {} },
        '@/lib/pdp-option-swatches': pdpOptionSwatches,
        '@/lib/pdp-reviews-qa': pdpReviewsQa,
        '@/lib/pdp-sticky-bar': pdpStickyBar,
        '@/lib/pdp-zoom-math': pdpZoomMath,
        '@/lib/account-api': {
          ...accountApi,
          executePdpWishlistClick: async (params: any) => {
            if (fail401) {
              throw new storeApi.StoreApiError(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized')
            }
            return {
              action: params.savedInWishlist ? 'remove' : 'toggle',
              saved: !params.savedInWishlist,
              ids: params.savedInWishlist ? [] : [params.productId],
              confirmedSaveClearedIntent: !params.savedInWishlist,
              shouldStripPendingUrl: false,
            }
          },
        },
      },
      env.registerCleanup
    )

    const findWishlistButton = (tree: any) =>
      findNode(
        tree,
        (n) =>
          n.type === 'button' &&
          typeof n.props['aria-label'] === 'string' &&
          /wishlist/i.test(n.props['aria-label'])
      )

    // Case 1: Save while logged out (401) -> MUST write pending save intent and redirect with ?wishlist=pending
    fail401 = true
    let tree = pdp.render({ product, wishlistPending: false })
    await findWishlistButton(tree).props.onClick()
    assert.ok(
      accountApi.peekPendingWishlistIntent(product.id, env.sessionStorage),
      '401 on save MUST write pending wishlist save intent'
    )
    assert.match(pushedUrls[0], /wishlist%3Dpending/)

    // Clear intent & save while logged in so savedInWishlist becomes true
    accountApi.clearPendingWishlistIntent(product.id, env.sessionStorage)
    fail401 = false
    tree = pdp.render({ product, wishlistPending: false })
    await findWishlistButton(tree).props.onClick()
    tree = pdp.render({ product, wishlistPending: false })

    // Case 2: Remove while savedInWishlist===true hits 401 -> MUST NOT write pending save intent!
    fail401 = true
    await findWishlistButton(tree).props.onClick()
    assert.equal(
      accountApi.peekPendingWishlistIntent(product.id, env.sessionStorage),
      null,
      '401 on remove MUST NEVER write pending save intent (prevents reverse re-save after re-login)'
    )
    assert.equal(pushedUrls.length, 2)
    assert.doesNotMatch(
      pushedUrls[1],
      /wishlist%3Dpending/,
      '401 on remove redirect URL must NOT carry wishlist=pending'
    )
    assert.match(pushedUrls[1], /reason=expired/)
  })
})

describe('Item 175 Wave 2b · P2-5: Sanitized all-devices logout errors and preserved local_only notice from Profile', () => {
  it('never leaks Upstream response exceeded size limit from BFF or Profile Alert on oversized all-devices logout response', async (t) => {
    const env = setupBrowserWindow(t, '/account/profile')
    resetBffRefreshStateForTests()

    const bffEnv = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: 'https://api.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    }
    const req = new Request('https://www.365d4u.com/account/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: `${ACCESS_COOKIE_NAME}=at_1; ${REFRESH_COOKIE_NAME}=rt_1; ${DEVICE_ID_COOKIE_NAME}=did_1234567890abcdef`,
      },
      body: JSON.stringify({ all_devices: true }),
    })

    // Oversized upstream body (>256 KiB) triggers UpstreamResponseTooLargeError inside real handleAccountLogout
    const bffRes = await handleAccountLogout(req, {
      env: bffEnv,
      fetchImpl: async () =>
        new Response('x'.repeat(300 * 1024), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(bffRes.status, 502)
    const clonedForCheck = await bffRes.clone().json() as Record<string, unknown>
    assert.equal(clonedForCheck.ok, false)
    assert.equal(clonedForCheck.local_cleared, false)
    assert.doesNotMatch(
      String(clonedForCheck.message ?? ''),
      FORBIDDEN_CONSUMER_JARGON,
      `BFF all-devices logout message must not leak technical jargon: "${clonedForCheck.message}"`
    )

    // Feed the real BFF response through logoutAccount into real AccountProfileClient
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const ctxA: AccountShellContext = {
      customer: customerA,
      setCustomer: () => {},
      refreshSession: async () => customerA,
      redirectToLogin: () => {},
    }

    const profile = mountHarness(
      t,
      'account/AccountProfileClient.tsx',
      {
        './AccountShell': {
          AccountShell: ({ children }: { children: (ctx: AccountShellContext) => any }) =>
            children(ctxA),
        },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
        '@/components/cart/CartProvider': { useCart: () => ({ clearCartLocal: () => {} }) },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Badge': { Badge: 'Badge' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        '@/lib/account-api': {
          ...accountApi,
          logoutAccount: (opts: { all_devices?: boolean }) =>
            accountApi.logoutAccount(opts, async () => bffRes.clone()),
        },
      },
      env.registerCleanup
    )

    let tree = profile.render()
    const openAllBtn = findNode(
      tree,
      (n) => n.type === 'Button' && collectText(n).includes('Sign out of all devices')
    )
    openAllBtn.props.onClick()
    tree = profile.render()

    const confirmAllBtn = findNode(
      tree,
      (n) => n.type === 'Button' && collectText(n).includes('Confirm Sign Out All')
    )
    confirmAllBtn.props.onClick()
    await tick()
    await tick()
    const treeAfter = profile.render()
    const alertText = collectText(findNode(treeAfter, (n) => n.type === 'Alert'))
    assert.ok(alertText.length > 0, 'Danger alert must be shown')
    assert.doesNotMatch(
      alertText,
      FORBIDDEN_CONSUMER_JARGON,
      `Profile Alert must not display upstream jargon: "${alertText}"`
    )
  })

  it('preserves reason=local_only when Profile single-device sign-out returns local_cleared=true && remote_revoked=false', async (t) => {
    const env = setupBrowserWindow(t, '/account/profile')
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const redirects: string[] = []
    let sessionReads = 0

    // Real AccountShell wrapping Profile's signOutThisDevice call using real logoutAccount (which broadcasts notifySessionChanged!)
    const shell = mountHarness(
      t,
      'account/AccountShell.tsx',
      {
        'next/navigation': {
          useRouter: () => ({ replace: (url: string) => redirects.push(url) }),
          usePathname: () => '/account/profile',
        },
        'next/link': 'Link',
        '@/components/cart/CartProvider': { useCart: () => ({ clearCartLocal: () => {} }) },
        '@/lib/account-api': {
          describeAccountError: accountApi.describeAccountError,
          fetchAccountSession: async () => {
            sessionReads += 1
            return sessionReads === 1
              ? { authenticated: true, customer: customerA }
              : { authenticated: false, customer: null }
          },
          logoutAccount: (opts: { all_devices?: boolean }) =>
            accountApi.logoutAccount(opts, async () =>
              Response.json(
                {
                  ok: false,
                  local_cleared: true,
                  remote_revoked: false,
                  revoked_count: 0,
                  code: 'LOGOUT_REMOTE_FAILED',
                },
                { status: 503 }
              )
            ),
          shouldClearCartOnAccountLoginRedirect:
            accountApi.shouldClearCartOnAccountLoginRedirect,
        },
        '@/lib/account-session-guard': { createAccountSessionController },
        '@/components/layout/PageContainer': { PageContainer: 'PageContainer' },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
      },
      env.registerCleanup
    )

    const shellHolder: { ctx: AccountShellContext | null } = { ctx: null }
    const renderProfileInsideShell = () =>
      shell.render({
        activeTab: 'profile',
        children: (ctx: AccountShellContext) => {
          shellHolder.ctx = ctx
          return { type: 'ProfileInsideShell', props: {}, children: [] }
        },
      })

    renderProfileInsideShell()
    await tick()
    renderProfileInsideShell()
    assert.ok(shellHolder.ctx?.signOutThisDevice, 'AccountShell must provide unified signOutThisDevice')

    // Mount real AccountProfileClient wired to AccountShell's context and click "Sign out of this device"
    const profile = mountHarness(
      t,
      'account/AccountProfileClient.tsx',
      {
        './AccountShell': {
          AccountShell: ({ children }: { children: (ctx: AccountShellContext) => any }) =>
            children(shellHolder.ctx!),
        },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
        '@/components/cart/CartProvider': { useCart: () => ({ clearCartLocal: () => {} }) },
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Badge': { Badge: 'Badge' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        '@/lib/account-api': accountApi,
      },
      env.registerCleanup
    )

    const profileTree = profile.render()
    const signOutThisBtn = findNode(
      profileTree,
      (n) => n.type === 'Button' && collectText(n).includes('Sign out of this device')
    )
    assert.ok(signOutThisBtn)
    await signOutThisBtn.props.onClick()
    await tick()

    assert.deepEqual(
      redirects,
      ['/account/login?next=%2Faccount%2Fprofile&reason=local_only'],
      'AccountShell must preserve reason=local_only instead of racing to reason=signed_out'
    )
    assert.equal(sessionReads, 1, 'Shell must not fire a competing session read during own sign-out')
  })
})

describe('Item 175 Wave 2b · P2-6: React 19 Strict Mode double-mount replay keeps both storefront carousels switchable', () => {
  const tabs = [
    { id: 't1', key: 'tab-a', label: 'Tab A', moreHref: '/shop?tag=tab-a' },
    { id: 't2', key: 'tab-b', label: 'Tab B', moreHref: '/shop?tag=tab-b' },
  ]
  const productsA = [{ id: 'p_a1', title: 'Ring A', handle: 'ring-a' }]
  const productsB = [{ id: 'p_b1', title: 'Ring B', handle: 'ring-b' }]

  it('ProductShelfCarousel switches to Tab B and fetches once after Strict Mode effect replay', async (t) => {
    const env = setupBrowserWindow(t, '/')
    const fetchedUrls: string[] = []
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async (input: unknown) => {
        fetchedUrls.push(String(input))
        return Response.json({ products: productsB }, { status: 200 })
      },
    })

    const shelf = mountHarness(
      t,
      'storefront/ProductShelfCarousel.tsx',
      {
        '@/lib/shelf-tab-controller': { createShelfTabController },
        '@/lib/whats-hot': whatsHot,
        './EditorialCarouselEdgeNav': { EditorialCarouselEdgeNav: 'EdgeNav' },
        './EditorialSectionHeader': { EditorialSectionHeader: 'Header' },
        './EditorialTabRail': { EditorialTabRail: 'TabRail' },
        './EditorialShowcaseCard': {
          EDITORIAL_TRACK_GAP_CLASSES: 'gap',
          EditorialShowcaseCard: 'Card',
          EditorialShowcaseCardSkeleton: 'Skeleton',
        },
      },
      env.registerCleanup
    )

    const props = {
      sectionKey: 'collections',
      eyebrow: 'COLLECTIONS',
      title: 'Collections',
      defaultMoreHref: '/shop',
      initialProducts: productsA,
      tabs,
      shelfKind: 'collection',
    }

    // Mount 1 -> Strict Mode cleanup + remount replay (preserving refs!)
    shelf.render(props)
    shelf.replayEffects()

    const treeAfterReplay = shelf.render(props)
    const rail = findNode(treeAfterReplay, (n) => n.type === 'TabRail')
    assert.equal(rail.props.activeTabKey, 'tab-a')

    await rail.props.onSelect(tabs[1])
    await tick()

    const treeB = shelf.render(props)
    assert.equal(fetchedUrls.length, 1, 'Clicking Tab B after Strict Mode replay must trigger 1 fetch')
    assert.match(fetchedUrls[0], /kind=collection&key=tab-b/)
    assert.equal(findNode(treeB, (n) => n.type === 'TabRail').props.activeTabKey, 'tab-b')
    assert.ok(
      findNode(treeB, (n) => n.type === 'Card' && n.props.product?.id === 'p_b1'),
      'ProductShelfCarousel must render Tab B products after Strict Mode replay'
    )
  })

  it('WhatsHotShowcase switches to Tab B and fetches once after Strict Mode effect replay', async (t) => {
    const env = setupBrowserWindow(t, '/')
    const fetchedUrls: string[] = []
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async (input: unknown) => {
        fetchedUrls.push(String(input))
        return Response.json({ products: productsB }, { status: 200 })
      },
    })

    const showcase = mountHarness(
      t,
      'storefront/WhatsHotShowcase.tsx',
      {
        '@/content/pages/hot': {
          toDailyStoryPlayerItem: (story: Record<string, unknown>) => story,
        },
        '@/components/hot/HotStoryPlayer': { HotStoryPlayer: 'HotStoryPlayer' },
        '@/lib/shelf-tab-controller': { createShelfTabController },
        '@/lib/whats-hot': whatsHot,
        './EditorialCarouselEdgeNav': { EditorialCarouselEdgeNav: 'EdgeNav' },
        './EditorialDailyStoryCard': { EditorialDailyStoryCard: 'DailyStoryCard' },
        './EditorialSectionHeader': { EditorialSectionHeader: 'Header' },
        './EditorialTabRail': { EditorialTabRail: 'TabRail' },
        './EditorialShowcaseCard': {
          EDITORIAL_TRACK_GAP_CLASSES: 'gap',
          EditorialShowcaseCard: 'Card',
          EditorialShowcaseCardSkeleton: 'Skeleton',
        },
      },
      env.registerCleanup
    )

    const props = {
      tabs,
      initialProducts: productsA,
      defaultMoreHref: '/shop',
    }

    // Mount 1 -> Strict Mode cleanup + remount replay (preserving refs!)
    showcase.render(props)
    showcase.replayEffects()

    const treeAfterReplay = showcase.render(props)
    const rail = findNode(treeAfterReplay, (n) => n.type === 'TabRail')
    assert.equal(rail.props.activeTabKey, 'tab-a')

    await rail.props.onSelect(tabs[1])
    await tick()

    const treeB = showcase.render(props)
    assert.equal(fetchedUrls.length, 1, 'Clicking Tab B after Strict Mode replay must trigger 1 fetch')
    assert.match(fetchedUrls[0], /kind=tag&key=tab-b/)
    assert.equal(findNode(treeB, (n) => n.type === 'TabRail').props.activeTabKey, 'tab-b')
    assert.ok(
      findNode(treeB, (n) => n.type === 'Card' && n.props.product?.id === 'p_b1'),
      'WhatsHotShowcase must render Tab B products after Strict Mode replay'
    )
  })
})

describe('Item 175 Wave 2c · New P1-1: Non-Google auth submissions block Change and step switching until completion', () => {
  it('blocks Change and concurrent account B password login while slow account A password login is in flight (real BFF + CookieJar)', async (t) => {
    const env = setupBrowserWindow(t, '/account/login')
    resetBffRefreshStateForTests()

    const origin = 'https://www.365d4u.com'
    const bffEnv = {
      NODE_ENV: 'production',
      APP_ORIGIN: origin,
      MEDUSA_BACKEND_URL: 'https://api.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    }
    const cookieJar = new CookieJar()
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const customerB = makeCustomer('cust_b', 'bob@example.test', 'Bob')
    const tokenToCustomer = new Map<string, accountApi.AccountCustomerProfile>([
      ['at_alice', customerA],
      ['at_bob', customerB],
    ])
    const slowLoginA = deferred<Response>()
    const loginEmails: string[] = []
    let sessionChangeNotifications = 0
    const unsub = storeApi.subscribeSessionChanges(() => {
      sessionChangeNotifications += 1
    })
    env.registerCleanup(unsub)

    const upstreamFetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('/store/account/auth/password/login')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { email?: string }
        loginEmails.push(String(body.email ?? ''))
        if (body.email === 'alice@example.test') {
          return slowLoginA.promise
        }
        return Response.json(
          {
            access_token: 'at_bob',
            refresh_token: 'rt_bob',
            refresh_expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            customer: customerB,
          },
          { status: 200 }
        )
      }
      if (url.endsWith('/store/account/profile')) {
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        const token = auth.replace(/^Bearer\s+/i, '').trim()
        const customer = tokenToCustomer.get(token)
        if (!customer) {
          return Response.json({ code: 'SESSION_REVOKED' }, { status: 401 })
        }
        return Response.json(customer, { status: 200 })
      }
      throw new Error(`Unexpected upstream URL: ${url}`)
    }

    const browserFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === '/account/api/auth/password/login') {
        const req = new Request(`${origin}${url}`, {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...(cookieJar.toHeader() ? { Cookie: cookieJar.toHeader() } : {}),
          },
          body: init?.body,
        })
        const res = await handlePublicAuthIssue(
          req,
          '/store/account/auth/password/login',
          ['email', 'password', 'device_label'],
          { env: bffEnv, fetchImpl: upstreamFetch }
        )
        cookieJar.applySetCookies(res.headers)
        return res
      }
      throw new Error(`Unexpected browser fetch URL: ${url}`)
    }

    const authenticatedCustomers: accountApi.AccountCustomerProfile[] = []
    const card = mountHarness(
      t,
      'account/EmailFirstAuthCard.tsx',
      {
        'next/link': 'Link',
        '@/lib/account-api': {
          ...accountApi,
          loginWithAccountPassword: (payload: { email: string; password: string }) =>
            accountApi.loginWithAccountPassword(payload, browserFetch),
        },
        '@/lib/google-auth-config': googleAuthConfig,
        '@/lib/google-auth-flow': googleAuthFlow,
        '@/lib/login-notice': loginNotice,
        '@/lib/otp-cooldown-state': otpCooldownState,
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
      },
      env.registerCleanup
    )

    const props = {
      googleClientId: '',
      onAuthenticated: (c: accountApi.AccountCustomerProfile) => authenticatedCustomers.push(c),
    }

    // 1. Enter A email -> switch to password -> submit slow password login A
    let tree = card.render(props)
    findNode(tree, (n) => n.props.id === 'account-email').props.onChange({
      target: { value: 'alice@example.test' },
    })
    tree = card.render(props)
    const signInWithPasswordBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Sign in with password')
    )
    signInWithPasswordBtn.props.onClick()
    tree = card.render(props)

    findNode(tree, (n) => n.props.id === 'account-password').props.onChange({
      target: { value: 'AlicePass123!' },
    })
    tree = card.render(props)
    const loginPromiseA = findNode(tree, (n) => n.type === 'form').props.onSubmit({
      preventDefault() {},
    })
    await tick()
    tree = card.render(props)

    // 2. While A login is in flight: Change and all method switch controls MUST be disabled & inert
    const changeBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).trim() === 'Change'
    )
    const switchOtpBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Use a 6-digit email code instead')
    )
    const forgotBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Forgot password?')
    )
    assert.ok(changeBtn, 'Change button should render on password step')
    assert.equal(changeBtn.props.disabled, true, 'Change MUST be disabled while password login submits')
    assert.equal(switchOtpBtn.props.disabled, true, 'Switch to OTP MUST be disabled while submitting')
    assert.equal(forgotBtn.props.disabled, true, 'Forgot password MUST be disabled while submitting')

    // Even programmatic invocation of Change or re-submit MUST NOT switch step or start a second login!
    changeBtn.props.onClick()
    tree = card.render(props)
    assert.equal(
      findNode(tree, (n) => n.props.id === 'account-email'),
      undefined,
      'Must NOT navigate back to email step while password login is in flight'
    )
    const passwordInputDuringSubmit = findNode(tree, (n) => n.props.id === 'account-password')
    assert.ok(passwordInputDuringSubmit)
    assert.equal(passwordInputDuringSubmit.props.disabled, true)
    await findNode(tree, (n) => n.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.deepEqual(loginEmails, ['alice@example.test'])

    // 3. Resolve A login -> exactly 1 login request, 1 session notification, session reads as A
    slowLoginA.resolve(
      Response.json(
        {
          access_token: 'at_alice',
          refresh_token: 'rt_alice',
          refresh_expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          customer: customerA,
        },
        { status: 200 }
      )
    )
    await loginPromiseA
    await tick()

    assert.deepEqual(loginEmails, ['alice@example.test'], 'Exactly 1 password login request must be issued')
    assert.equal(sessionChangeNotifications, 1, 'Exactly 1 session change notification must fire')
    assert.deepEqual(
      authenticatedCustomers.map((c) => c.id),
      ['cust_a']
    )

    const sessionRes = await handleAccountSession(
      new Request(`${origin}/account/api/session`, {
        method: 'GET',
        headers: { Cookie: cookieJar.toHeader() },
      }),
      { env: bffEnv, fetchImpl: upstreamFetch }
    )
    const sessionBody = (await sessionRes.json()) as {
      authenticated: boolean
      customer: { id: string } | null
    }
    assert.equal(sessionBody.authenticated, true)
    assert.equal(sessionBody.customer?.id, 'cust_a')
  })

  it('blocks Change, Back to sign in, and method switches during slow OTP verify and password reset submissions', async (t) => {
    const env = setupBrowserWindow(t, '/account/login')
    const customerA = makeCustomer('cust_a', 'alice@example.test', 'Alice')
    const slowOtp = deferred<{ customer: accountApi.AccountCustomerProfile }>()
    const slowReset = deferred<{ customer: accountApi.AccountCustomerProfile }>()
    let otpCalls = 0
    let resetCalls = 0
    const authIds: string[] = []

    const card = mountHarness(
      t,
      'account/EmailFirstAuthCard.tsx',
      {
        'next/link': 'Link',
        '@/lib/account-api': {
          ...accountApi,
          verifyAccountOtp: () => {
            otpCalls += 1
            return slowOtp.promise
          },
          resetAccountPassword: () => {
            resetCalls += 1
            return slowReset.promise
          },
        },
        '@/lib/google-auth-config': googleAuthConfig,
        '@/lib/google-auth-flow': googleAuthFlow,
        '@/lib/login-notice': loginNotice,
        '@/lib/otp-cooldown-state': otpCooldownState,
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
      },
      env.registerCleanup
    )

    const props = {
      googleClientId: '',
      onAuthenticated: (c: accountApi.AccountCustomerProfile) => authIds.push(c.id),
    }

    // --- OTP Verify ---
    let tree = card.render(props)
    findNode(tree, (n) => n.props.id === 'account-email').props.onChange({
      target: { value: 'alice@example.test' },
    })
    tree = card.render(props)
    findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Already have a code?')
    ).props.onClick()
    tree = card.render(props)
    findNode(tree, (n) => n.props.id === 'account-otp').props.onChange({
      target: { value: '654321' },
    })
    tree = card.render(props)
    const otpPromise = findNode(tree, (n) => n.type === 'form').props.onSubmit({
      preventDefault() {},
    })
    tree = card.render(props)

    const otpChangeBtn = findNode(tree, (n) => n.type === 'button' && collectText(n).trim() === 'Change')
    const otpToPasswordBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Sign in with password instead')
    )
    const otpForgotBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Forgot password?')
    )
    assert.equal(otpChangeBtn.props.disabled, true)
    assert.equal(otpToPasswordBtn.props.disabled, true)
    assert.equal(otpForgotBtn.props.disabled, true)

    otpChangeBtn.props.onClick()
    otpToPasswordBtn.props.onClick()
    tree = card.render(props)
    assert.ok(findNode(tree, (n) => n.props.id === 'account-otp'), 'Must stay on OTP step while submitting')

    slowOtp.resolve({ customer: customerA })
    await otpPromise
    await tick()
    assert.equal(otpCalls, 1)

    // --- Password Reset ---
    tree = card.render(props)
    findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Forgot password?')
    ).props.onClick()
    tree = card.render(props)
    findNode(tree, (n) => n.props.id === 'reset-otp').props.onChange({
      target: { value: '123456' },
    })
    findNode(tree, (n) => n.props.id === 'reset-new-password').props.onChange({
      target: { value: 'NewStrong99!' },
    })
    findNode(tree, (n) => n.props.id === 'reset-confirm-password').props.onChange({
      target: { value: 'NewStrong99!' },
    })
    tree = card.render(props)
    const resetPromise = findNode(tree, (n) => n.type === 'form').props.onSubmit({
      preventDefault() {},
    })
    tree = card.render(props)

    const resetChangeBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).trim() === 'Change'
    )
    const backToSignInBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Back to sign in')
    )
    const resetToOtpBtn = findNode(
      tree,
      (n) => n.type === 'button' && collectText(n).includes('Use a 6-digit sign-in code instead')
    )
    assert.equal(resetChangeBtn.props.disabled, true)
    assert.equal(backToSignInBtn.props.disabled, true)
    assert.equal(resetToOtpBtn.props.disabled, true)

    resetChangeBtn.props.onClick()
    backToSignInBtn.props.onClick()
    tree = card.render(props)
    assert.ok(findNode(tree, (n) => n.props.id === 'reset-otp'), 'Must stay on reset step while submitting')

    slowReset.resolve({ customer: customerA })
    await resetPromise
    await tick()
    assert.equal(resetCalls, 1)
    assert.deepEqual(authIds, ['cust_a', 'cust_a'])
  })
})

describe('Item 175 Wave 2d · An OTP receipt cannot release a session-writing submission', () => {
  for (const method of ['google', 'otp/verify', 'password/login', 'password/reset'] as const) {
    it(`keeps ${method} locked until its own response and issues one session`, async (t) => {
      const env = setupBrowserWindow(t, '/account/login')
      const customer = makeCustomer('cust_a', 'alice@example.test', 'Alice')
      const other = makeCustomer('cust_b', 'bob@example.test', 'Bob')
      const jar = new CookieJar()
      const origin = env.tab.location.origin
      const receipt = deferred<void>()
      const login = deferred<void>()
      const writes: string[] = []
      const authenticated: string[] = []
      let notifications = 0
      let sends = 0
      env.registerCleanup(storeApi.subscribeSessionChanges(() => { notifications++ }))
      const runtime = {
        env: {
          NODE_ENV: 'production', APP_ORIGIN: origin,
          MEDUSA_BACKEND_URL: 'https://api.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_test',
        },
        fetchImpl: async (input: unknown, init?: RequestInit) => {
          if (String(input).endsWith('/store/account/profile')) {
            const auth = new Headers(init?.headers).get('authorization')
            return Response.json(auth === 'Bearer cust_a' ? customer : other)
          }
          const body = JSON.parse(String(init?.body))
          if (String(input).endsWith('/google') && !body.code) {
            return Response.json({ code: 'GOOGLE_EMAIL_VERIFICATION_REQUIRED' }, { status: 409 })
          }
          const signedIn = body.email === other.email ? other : customer
          return Response.json({
            access_token: signedIn.id, refresh_token: 'refresh_test',
            refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
            customer: signedIn,
          })
        },
      }
      globalThis.fetch = async (input, init) => {
        // Post-login draft cleanup and guest wishlist sync do not issue sessions.
        if (input === '/pay/api/checkout-draft' || input === '/account/api/wishlist/merge-guest') {
          return new Response(null, { status: 204 })
        }
        const route = String(input).replace('/account/api/auth/', '')
        if (route === 'google/challenge') {
          return Response.json({ nonce: 'nonce', challenge_token: 'challenge', expires_in_seconds: 60 })
        }
        const body = JSON.parse(String(init?.body))
        if (route === 'otp/request') {
          sends++
          await receipt.promise
          return Response.json({ cooldown_seconds: 60 })
        }
        if (route !== 'google' || body.code) {
          writes.push(route)
          if (body.email !== other.email) await login.promise
        }
        const request = new Request(origin + input, {
          method: 'POST', body: init?.body,
          headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: jar.toHeader() },
        })
        const response = route === 'google'
          ? await handleBffGoogleLogin(request, runtime)
          : await handlePublicAuthIssue(request, '/store/account/auth/' + route, Object.keys(body), runtime)
        jar.applySetCookies(response.headers)
        return response
      }

      let gis!: googleAuthFlow.GsiInitializeConfig
      Object.assign(env.tab, { google: { accounts: { id: {
        initialize: (config: googleAuthFlow.GsiInitializeConfig) => { gis = config },
        renderButton() {},
      } } } })
      const card = mountHarness(t, 'account/EmailFirstAuthCard.tsx', {
        'next/link': 'Link',
        '@/lib/account-api': accountApi,
        '@/lib/google-auth-config': googleAuthConfig,
        '@/lib/google-auth-flow': googleAuthFlow,
        '@/lib/login-notice': loginNotice,
        '@/lib/otp-cooldown-state': otpCooldownState,
        '@/components/ui/Alert': { Alert: 'Alert' },
        '@/components/ui/Button': { Button: 'Button' },
        '@/components/ui/Card': { Card: 'Card' },
        '@/components/ui/Input': { Input: 'Input' },
        './PasswordRequirementsChecklist': { PasswordRequirementsChecklist: 'Checklist' },
      }, env.registerCleanup)
      const render = () => card.render({
        googleClientId: '123456.apps.googleusercontent.com',
        onAuthenticated: (c: accountApi.AccountCustomerProfile) => authenticated.push(c.id),
      })
      const input = (id: string) => findNode(render(), n => n.props.id === id)
      const fill = (id: string, value: string) => input(id).props.onChange({ target: { value } })
      const button = (label: string) => findNode(render(), n =>
        (n.type === 'button' || n.type === 'Button') && collectText(n).trim() === label)
      const submit = () => findNode(render(), n => n.type === 'form').props.onSubmit
      const event = { preventDefault() {} }

      // Retain a valid callback from B to exercise the synchronous lock before React re-renders.
      fill('account-email', other.email)
      button('Sign in with password').props.onClick()
      fill('account-password', 'BobPass123!')
      const submitOther = submit()
      button('Change').props.onClick()
      fill('account-email', customer.email)
      if (method === 'google') {
        await tick()
        const switchStep = button('Sign in with password')
        const hint = Buffer.from(JSON.stringify({ email: customer.email })).toString('base64url')
        gis.callback({ credential: `test.${hint}.token` })
        switchStep.props.onClick()
        void submitOther(event)
        assert.ok(input('account-email')?.props.disabled, 'initial Google submission must own the form')
        await tick()
        assert.equal(button('Send 6-digit code').props.disabled, false)
        button('Send 6-digit code').props.onClick()
        fill('google-verify-otp', '123456')
      } else if (method === 'password/reset') {
        button('Forgot password?').props.onClick()
        button('Send reset code').props.onClick()
        fill('reset-otp', '123456')
        fill('reset-new-password', 'NewStrong99!')
        fill('reset-confirm-password', 'NewStrong99!')
      } else {
        button('Already have a code?').props.onClick()
        button('Send code').props.onClick()
        if (method === 'password/login') {
          button('Sign in with password instead').props.onClick()
          fill('account-password', 'AlicePass123!')
        } else {
          fill('account-otp', '123456')
        }
      }

      const back = method === 'google' ? 'Use a different sign-in method' : 'Change'
      const field = {
        google: 'google-verify-otp', 'otp/verify': 'account-otp',
        'password/login': 'account-password', 'password/reset': 'reset-otp',
      }[method]
      const beforeSubmit = submit()
      const beforeBack = button(back)
      const pending = beforeSubmit(event)
      assert.equal(sends, 1)
      assert.equal(button(back).props.disabled, true)
      receipt.resolve()
      await tick()
      assert.equal(button(back).props.disabled, true)
      assert.equal(input(field).props.disabled, true)
      assert.equal(findNode(render(), n => n.props.type === 'submit').props.loading, true)
      if (method !== 'google') {
        const changeMethod = method === 'password/reset' ? 'Back to sign in' : 'Forgot password?'
        assert.equal(button(changeMethod).props.disabled, true)
      }
      beforeBack.props.onClick()
      void beforeSubmit(event)
      void submitOther(event)
      assert.ok(input(field)?.props.disabled, 'stale callbacks cannot cancel or switch methods')
      assert.deepEqual(writes, [method])
      assert.equal(notifications, 0)
      login.resolve()
      await pending
      await tick()
      assert.deepEqual(authenticated, [customer.id])
      assert.equal(notifications, 1)
      assert.deepEqual(writes, [method])
      const session = await handleAccountSession(new Request(origin + '/account/api/auth/session', {
        headers: { Cookie: jar.toHeader() },
      }), runtime)
      assert.equal((await session.json()).customer.id, customer.id)
    })
  }
})

describe('Item 175 Wave 2c · New P1-2: Live checkout delivery at form submission', () => {
  const baseAddr = {
    first_name: 'Alice',
    last_name: 'Atelier',
    address_1: '100 Old Ave',
    city: 'New York',
    province: 'NY',
    postal_code: '10001',
    country_code: 'US',
    phone: '+12125550101',
  }
  const updatedAddr = {
    ...baseAddr,
    address_1: '999 Madison Ave',
  }
  const makeCheckoutCart = (
    addr: typeof baseAddr,
    shippingOptionId: string | null = null,
    revision = 'rev_1'
  ) =>
    projectStorefrontCart({
      id: 'cart_addr_race',
      email: 'alice@example.test',
      currency_code: 'usd',
      total: shippingOptionId === 'so_exp' ? 225 : 200,
      shipping_address: addr,
      items: [
        {
          id: 'li_1',
          variant_id: 'v_1',
          title: 'Solitaire Ring',
          quantity: 1,
          unit_price: 200,
          total: 200,
        },
      ],
      shipping_methods: shippingOptionId
        ? [{ id: `sm_${shippingOptionId}`, shipping_option_id: shippingOptionId, name: 'Selected', amount: 0 }]
        : [],
      metadata: { cart_revision: revision },
    })

  describe('Item 175 Wave 2d · Session ownership, submission locks and delivery retry', () => {
    const options = (...ids: string[]) => ids.map(id => ({
      id, name: id, amount: '0.00', currency_code: 'usd', is_free: true,
    }))
    const unavailable = new storeApi.StoreApiError(409, 'SHIPPING_OPTION_UNAVAILABLE', 'Unavailable')

    async function mountDelivery(t: TestContext, api: {
      selectCheckoutShippingOption: typeof cartApi.selectCheckoutShippingOption
      quoteCheckoutDelivery?: typeof cartApi.quoteCheckoutDelivery
      bindCartToAccount?: () => Promise<{ cart: cartApi.StorefrontCartView }>
      saveCheckoutAddress?: typeof cartApi.saveCheckoutAddress
      createAccountAddress?: () => Promise<unknown>
    }) {
      const env = setupBrowserWindow(t, '/checkout')
      const initialCart = makeCheckoutCart(baseAddr, 'confirmed')
      const provider = mountHarness(t, 'cart/CartProvider.tsx', {
        'next/navigation': { usePathname: () => '/checkout' },
        '@/lib/cart-api': { ...cartApi, fetchCart: async () => ({ cart: initialCart }) },
        './CartDrawer': { CartDrawer: 'CartDrawer' },
      }, env.registerCleanup)
      const context = (): CartContextValue => provider.render().props.value
      const prepared: string[] = []
      const paid: string[] = []
      const { createAccountAddress, ...overrides } = api
      const { render } = mountHarness(t, 'checkout/CheckoutPageClient.tsx', {
        '@/components/cart/CartProvider': { useCart: context },
        'next/navigation': { useRouter: () => ({ replace() {} }), useSearchParams: () => new URLSearchParams() },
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
          fetchAccountAddresses: async () => ({ addresses: [] }),
          createAccountAddress,
        },
        '@/lib/cart-api': {
          ...cartApi,
          fetchCheckoutPaymentMethods: async () => ({
            methods: [{ id: 'pp_paypal_paypal', enabled: true }],
            ocean: { enabled: false, threshold: 1000 },
          }),
          bindCartToAccount: async () => ({ cart: context().cart }),
          prepareCheckoutPayment: async ({ cart_revision }: { cart_revision: string }) => {
            prepared.push(cart_revision)
          },
          createCheckoutPayment: async ({ cart_revision }: { cart_revision: string }) => {
            paid.push(cart_revision)
            return { state: 'completed', order: { id: 'ord' } }
          },
          ...overrides,
        },
      }, env.registerCleanup)
      render()
      await tick()
      render()
      await tick()
      const byTestId = (id: string) => findNode(render(), n => n.props['data-testid'] === id)
      const submit = (persist = false): Promise<void> => {
        const tree = render()
        if (persist) {
          const label = findNode(tree, n => n.type === 'label' && collectText(n).includes('Save this shipping address'))
          findNode(label, n => n.type === 'input').props.onChange({ target: { checked: true } })
        }
        const submitter = byTestId('checkout-pay-button').props
        return findNode(render(), n => n.props.id === submitter.form).props.onSubmit({
          preventDefault() {}, nativeEvent: { submitter },
        })
      }
      const busy = () => byTestId('checkout-pay-button').props.loading
      const retryDelivery = async () => {
        assert.equal(byTestId('checkout-pay-button').props.disabled, false)
        findNode(render(), n => n.type === 'button' && collectText(n) === 'Retry delivery').props.onClick()
        render()
        t.mock.timers.tick(500)
        await tick()
        assert.equal(byTestId('checkout-pay-button').props.disabled, false)
      }
      const edit = () => {
        const input = findNode(render(), n => n.props.kind === 'shipping').props
        input.onChange({ ...input.value, address_1: updatedAddr.address_1 })
      }
      const switchAccount = async (cart: cartApi.StorefrontCartView, beforeRestore?: () => void) => {
        env.dispatchStorage(storeApi.SESSION_SYNC_STORAGE_KEY, { senderId: 'peer', eventId: 'new-account' })
        render()
        assert.equal(context().cart, null)
        if (beforeRestore) {
          beforeRestore()
          await tick()
          assert.equal(context().cart, null)
        }
        context().setCartDirect(cart)
        await tick()
        render()
        await tick()
        assert.equal(findNode(render(), n => n.props.id === 'checkout-email').props.value, cart.email)
      }
      return { render, context, submit, busy, edit, switchAccount, prepared, paid, retryDelivery }
    }

    const delivery = (id: string, selected = false) => ({
      cart: makeCheckoutCart(updatedAddr, selected ? id : null),
      shipping_options: options(id),
    })
    const member = {
      ...makeCheckoutCart(updatedAddr, 'member'),
      id: 'cart_member',
      email: 'bob@example.test',
    }

    // The live form resolves options when the customer submits. Exercise the
    // identity boundary at each awaited step, including a delayed mount bind.
    for (const stage of ['bind', 'address', 'account', 'selection'] as const) {
      for (const timing of ['before member cart', 'after member cart'] as const) {
        for (const failure of [false, true]) {
          it(`discards the previous customer's ${stage} ${failure ? '401' : 'result'} ${timing}`, async t => {
            const old = deferred<void>()
            const reached: string[] = []
            const suspend = async (step: string) => {
              reached.push(step)
              if (stage !== step) return
              await old.promise
              if (failure) throw new storeApi.StoreApiError(401, 'SESSION_REVOKED', 'Expired')
            }
            const checkout = await mountDelivery(t, {
              bindCartToAccount: async () => {
                if (reached.length) return { cart: member }
                await suspend('bind')
                return { cart: makeCheckoutCart(baseAddr, 'confirmed') }
              },
              saveCheckoutAddress: async () => {
                await suspend('address')
                return delivery('old')
              },
              createAccountAddress: async () => {
                await suspend('account')
                return { address: updatedAddr }
              },
              selectCheckoutShippingOption: async id => {
                await suspend('selection')
                return delivery(id, true)
              },
            })
            const pending = stage === 'bind' ? undefined : checkout.submit(true)
            await tick()
            assert.equal(reached.at(-1), stage)
            const steps = [...reached]
            const restore = checkout.switchAccount(member, timing === 'before member cart' ? () => old.resolve() : undefined)
            await restore
            if (timing === 'after member cart') old.resolve()
            await pending
            await tick()
            const tree = checkout.render()
            assert.deepEqual(reached, steps, 'stale work must stop at the interrupted step')
            assert.equal(checkout.context().getSessionEpoch(), 1)
            assert.equal(checkout.context().cart?.id, member.id)
            assert.equal(findNode(tree, n => n.props.kind === 'shipping').props.value.address_1, updatedAddr.address_1)
            assert.equal(findNode(tree, n => n.props.id === 'checkout-email').props.value, member.email)
            assert.equal(checkout.busy(), false)
            assert.deepEqual(checkout.prepared, [])
            assert.deepEqual(checkout.paid, [])
          })
        }
      }
    }

    it('reloads delivery choices on resubmission after a 409 and uses only the fresh free option', async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const selected: string[] = []
      const checkout = await mountDelivery(t, {
        quoteCheckoutDelivery: async () => delivery('fresh'),
        saveCheckoutAddress: async () => selected.length ? delivery('fresh', true) : delivery('old'),
        selectCheckoutShippingOption: async id => {
          selected.push(id)
          if (id === 'old') throw unavailable
          return delivery(id, true)
        },
      })
      await checkout.submit()
      assert.equal(checkout.busy(), false)
      assert.ok(findNode(checkout.render(), n => n.props.title === 'Delivery Option'))
      assert.deepEqual(checkout.prepared, [])
      await checkout.retryDelivery()
      await checkout.submit()
      assert.deepEqual(selected, ['old', 'fresh'])
      assert.equal(checkout.context().cart?.shipping_methods[0].shipping_option_id, 'fresh')
      assert.deepEqual(checkout.paid, [checkout.context().cart?.cart_revision])
    })

    for (const status of [409, 401]) {
      it(`ignores a late ${status} during the new customer's shipping selection`, async t => {
        const old = deferred<void>()
        const fresh = deferred<void>()
        let saves = 0
        const selected: string[] = []
        const checkout = await mountDelivery(t, {
          saveCheckoutAddress: async () => {
            if (++saves === 1) return delivery('old')
            return { cart: { ...member, shipping_methods: [] }, shipping_options: options('member') }
          },
          selectCheckoutShippingOption: async id => {
            selected.push(id)
            if (id === 'old') {
              await old.promise
              throw status === 409 ? unavailable : new storeApi.StoreApiError(401, 'SESSION_REVOKED', 'Expired')
            }
            await fresh.promise
            return { cart: member, shipping_options: options(id) }
          },
        })
        const pendingA = checkout.submit()
        await tick()
        await checkout.switchAccount(member)
        const pendingB = checkout.submit()
        await tick()
        assert.deepEqual(selected, ['old', 'member'])
        old.resolve()
        await pendingA
        assert.equal(checkout.busy(), true)
        assert.deepEqual(checkout.prepared, [])
        fresh.resolve()
        await pendingB
        assert.equal(checkout.busy(), false)
        assert.equal(checkout.context().cart?.id, member.id)
        assert.deepEqual(checkout.paid, [member.cart_revision])
      })
    }

    for (const failFirst of [false, true]) {
      it(`serializes free shipping after account sync (${failFirst ? '503 and retry' : 'success'})`, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const sync = deferred<void>()
        const firstSelection = deferred<void>()
        const selected: string[] = []
        let syncs = 0
        const checkout = await mountDelivery(t, {
          quoteCheckoutDelivery: async () => delivery('only'),
          saveCheckoutAddress: async () => delivery('only', selected.length > 1),
          createAccountAddress: async () => {
            syncs++
            await sync.promise
            return { address: updatedAddr }
          },
          selectCheckoutShippingOption: async id => {
            selected.push(id)
            if (selected.length === 1) {
              await firstSelection.promise
              if (failFirst) throw new storeApi.StoreApiError(503, 'UPSTREAM_UNAVAILABLE', 'Temporary')
            }
            return delivery(id, true)
          },
        })
        checkout.edit()
        const pending = checkout.submit(true)
        await tick()
        assert.equal(syncs, 1)
        assert.equal(checkout.busy(), true)
        await checkout.submit()
        assert.deepEqual(selected, [])
        sync.resolve()
        await tick()
        assert.deepEqual(selected, ['only'])
        assert.equal(checkout.busy(), true)
        assert.deepEqual(checkout.prepared, [])
        firstSelection.resolve()
        await pending
        assert.equal(checkout.busy(), false)
        if (failFirst) {
          assert.deepEqual(checkout.prepared, [])
          assert.ok(findNode(checkout.render(), n => n.props.title === 'Delivery Option'))
          await checkout.retryDelivery()
          await checkout.submit()
        }
        assert.equal(syncs, 1)
        assert.equal(selected.length, failFirst ? 2 : 1)
        assert.deepEqual(checkout.paid, [checkout.context().cart?.cart_revision])
      })
    }

    for (const selected of [true, false]) {
      it(`submits an edited address and uses free delivery among multiple options (already selected ${selected})`, async t => {
        const writes: string[] = []
        const checkout = await mountDelivery(t, {
          saveCheckoutAddress: async payload => {
            writes.push(payload.shipping_address.address_1)
            return {
              cart: makeCheckoutCart(updatedAddr, selected ? 'free' : null),
              shipping_options: [
                { ...options('express')[0], amount: '25.00', is_free: false },
                ...options('free'),
              ],
            }
          },
          selectCheckoutShippingOption: async id => {
            writes.push(id)
            return delivery(id, true)
          },
        })
        checkout.edit()
        await tick()
        assert.deepEqual(writes, [])
        await checkout.submit()
        assert.deepEqual(writes, selected ? [updatedAddr.address_1] : [updatedAddr.address_1, 'free'])
        assert.deepEqual(checkout.prepared, [checkout.context().cart?.cart_revision])
        assert.deepEqual(checkout.paid, checkout.prepared)
      })
    }

    for (const change of ['shipping charge', 'changed total']) {
      it(`holds payment on a ${change} and releases the form for retry`, async t => {
        const checkout = await mountDelivery(t, {
          saveCheckoutAddress: async () => delivery('only'),
          selectCheckoutShippingOption: async id => {
            const result = delivery(id, true)
            if (change === 'shipping charge') result.cart.shipping_total = '5.00'
            else result.cart.total = '215.00'
            return result
          },
        })
        await checkout.submit()
        assert.deepEqual(checkout.prepared, [])
        assert.deepEqual(checkout.paid, [])
        assert.equal(checkout.busy(), false)
        assert.match(collectText(checkout.render()), change === 'shipping charge'
          ? /Free shipping is unavailable/ : /Your total has changed/)
      })
    }
  })
})
