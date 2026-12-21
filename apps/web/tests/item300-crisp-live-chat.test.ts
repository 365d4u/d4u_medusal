import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import {
  fetchAccountSession,
  loginWithAccountPassword,
  logoutAccount,
  resetAccountAuthEpochForTests,
  updateAccountProfile,
} from '../src/lib/account-api.ts'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
} from '../src/lib/contact-channels.ts'
import {
  CRISP_AUTH_MARKER_STORAGE_KEY,
  CRISP_MAX_SCRIPT_LOAD_ATTEMPTS,
  CRISP_SCRIPT_ATTR,
  CRISP_SCRIPT_ID,
  CRISP_SCRIPT_URL,
  CRISP_SESSION_STATE_STORAGE_KEY,
  bootstrapCrisp,
  computeCrispAccountFingerprint,
  formatCrispCustomerEmail,
  formatCrispCustomerNickname,
  getCrispUiSnapshot,
  handleCrispExternalSessionInvalidation,
  handleCrispSessionProbeFailure,
  hideCrispForExcludedRoute,
  injectCrispScript,
  isCrispConfigured,
  isCrispEnabledForPath,
  isCrispExcludedRoute,
  isValidCrispWebsiteId,
  openCrispChat,
  parseCrispWebsiteId,
  readPersistedCrispSessionState,
  resetCrispRuntimeForTests,
  resolveCrispWebsiteId,
  shouldProbeCustomerSessionForCrisp,
  subscribeCrispUiState,
  syncCrispCustomerIdentity,
  type CrispBrowserWindow,
  type CrispCommandTuple,
  type CrispDocumentLike,
  type CrispScriptElementLike,
} from '../src/lib/crisp.ts'
import { createFirstPartyStoreAdapter } from '../src/lib/tracking/adapters.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const SYNTHETIC_CRISP_WEBSITE_ID = '11111111-2222-4333-8444-555555555555'

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx|js|jsx|mjs|css)$/.test(entry)) {
      results.push(full)
    }
  }
  return results
}

interface FakeCrispScriptElement extends CrispScriptElementLike {
  attrs: Record<string, string>
}

function createFakeCrispDom(
  initialPathname = '/',
  sharedStorage?: Map<string, string>
) {
  const scripts: FakeCrispScriptElement[] = []
  const storage = sharedStorage ?? new Map<string, string>()

  const win: CrispBrowserWindow = {
    location: { pathname: initialPathname },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, val) => {
        storage.set(key, String(val))
      },
      removeItem: (key) => {
        storage.delete(key)
      },
    },
  }

  const doc: CrispDocumentLike = {
    head: {
      appendChild(node: unknown) {
        scripts.push(node as FakeCrispScriptElement)
        return node
      },
    },
    documentElement: null,
    getElementById(id: string) {
      return scripts.find((s) => s.id === id) ?? null
    },
    querySelector(selector: string) {
      if (selector === `script[${CRISP_SCRIPT_ATTR}="true"]`) {
        return scripts.find((s) => s.attrs[CRISP_SCRIPT_ATTR] === 'true') ?? null
      }
      return null
    },
    createElement(tag: string) {
      assert.equal(tag.toLowerCase(), 'script')
      const attrs: Record<string, string> = {}
      const el: FakeCrispScriptElement = {
        id: '',
        src: '',
        async: false,
        referrerPolicy: '',
        onload: null,
        onerror: null,
        attrs,
        setAttribute(name: string, value: string) {
          attrs[name] = value
        },
        remove() {
          const idx = scripts.indexOf(el)
          if (idx >= 0) scripts.splice(idx, 1)
        },
      }
      return el
    },
  }

  const getQueue = (): CrispCommandTuple[] =>
    Array.isArray(win.$crisp) ? (win.$crisp as unknown as CrispCommandTuple[]) : []

  const emitCrispEvent = (
    eventName: 'session:loaded' | 'chat:opened' | 'chat:closed' | 'message:received'
  ) => {
    const queue = getQueue()
    for (const cmd of [...queue]) {
      if (cmd[0] === 'on' && cmd[1] === eventName && typeof cmd[2] === 'function') {
        cmd[2]()
      }
    }
  }

  const triggerLastScriptLoad = () => {
    const script = scripts[scripts.length - 1]
    script?.onload?.({})
  }

  const triggerSdkReady = () => {
    triggerLastScriptLoad()
    emitCrispEvent('session:loaded')
  }

  const triggerLastScriptError = () => {
    const script = scripts[scripts.length - 1]
    script?.onerror?.({})
  }

  return {
    win,
    doc,
    scripts,
    storage,
    getQueue,
    emitCrispEvent,
    triggerLastScriptLoad,
    triggerSdkReady,
    triggerLastScriptError,
  }
}

/**
 * Deterministic mock for `https://client.crisp.chat/l.js` in Playwright E2E tests.
 * Faithfully processes pre-queued `window.$crisp` tuples, records commands to
 * `window.__crispLog`, stores registered event callbacks in `window.__crispHandlers`,
 * and exposes `window.__crispEmit(eventName)` to simulate Crisp SDK lifecycle events.
 */
const MOCK_CRISP_LJS_SCRIPT = `
(() => {
  const existingQueue = Array.isArray(window.$crisp) ? window.$crisp.slice() : [];
  const log = [];
  const handlers = {
    'session:loaded': [],
    'chat:opened': [],
    'chat:closed': [],
    'message:received': [],
  };

  function serializeCommand(cmd) {
    if (!Array.isArray(cmd)) return cmd;
    if (cmd[0] === 'on' && typeof cmd[2] === 'function') {
      return [cmd[0], cmd[1], '[fn]'];
    }
    return cmd;
  }

  function processCommand(cmd) {
    if (!Array.isArray(cmd)) return;
    log.push(serializeCommand(cmd));
    if (cmd[0] === 'on' && typeof cmd[1] === 'string' && typeof cmd[2] === 'function') {
      if (!handlers[cmd[1]]) handlers[cmd[1]] = [];
      handlers[cmd[1]].push(cmd[2]);
    }
  }

  window.__crispLog = log;
  window.__crispHandlers = handlers;
  window.__crispLoadedCount = (window.__crispLoadedCount || 0) + 1;
  window.__crispWebsiteIdAtBoot = window.CRISP_WEBSITE_ID || null;
  window.__crispEmit = function (eventName) {
    const list = handlers[eventName] || [];
    for (const fn of list.slice()) {
      fn();
    }
  };

  window.$crisp = {
    push: function () {
      for (let i = 0; i < arguments.length; i += 1) {
        processCommand(arguments[i]);
      }
      return log.length;
    },
  };

  for (const item of existingQueue) {
    processCommand(item);
  }

  queueMicrotask(() => {
    window.__crispEmit('session:loaded');
  });
})();
`

function makeCustomer(
  id: string,
  email: string,
  firstName: string | null,
  lastName: string | null
) {
  return {
    id,
    email,
    first_name: firstName,
    last_name: lastName,
    phone: null,
    has_password: true,
    linked_providers: [],
    active_session_count: 1,
    custom_orders_summary: { total: 0, pending_review_count: 0 },
  }
}

describe('Item 300: Crisp Live Chat unit logic, R2 hardening, route scope, identity sync & source guards', () => {
  it('validates strict 36-char UUID NEXT_PUBLIC_CRISP_WEBSITE_ID and computes deterministic non-PII SHA-256 account fingerprints', () => {
    assert.equal(
      parseCrispWebsiteId(`  ${SYNTHETIC_CRISP_WEBSITE_ID.toUpperCase()}  `),
      SYNTHETIC_CRISP_WEBSITE_ID
    )
    assert.equal(isValidCrispWebsiteId(SYNTHETIC_CRISP_WEBSITE_ID), true)
    assert.equal(
      resolveCrispWebsiteId({ NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID }),
      SYNTHETIC_CRISP_WEBSITE_ID
    )
    assert.equal(
      isCrispConfigured({ NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID }),
      true
    )

    const invalidValues = [
      '',
      '   ',
      undefined,
      null,
      12345,
      'your-crisp-website-id',
      '11111111-2222-4333-8444-55555555555g',
      '11111111-2222-4333-8444-55555555555',
      '11111111-2222-4333-8444-5555555555555',
      '11111111222243338444555555555555',
      `${SYNTHETIC_CRISP_WEBSITE_ID};alert(1)`,
    ]
    for (const val of invalidValues) {
      assert.equal(parseCrispWebsiteId(val), null, `Expected invalid Crisp ID: ${String(val)}`)
      assert.equal(isValidCrispWebsiteId(val), false)
    }
    assert.equal(isCrispConfigured({ NEXT_PUBLIC_CRISP_WEBSITE_ID: '' }), false)
    assert.equal(isCrispConfigured({}), false)

    // Non-PII SHA-256 fingerprint matches node:crypto exactly and never contains email
    const expectedAliceFp =
      'fp_' +
      createHash('sha256')
        .update('d4u:crisp:v1:alice@example.test')
        .digest('hex')
        .slice(0, 32)
    const aliceFp = computeCrispAccountFingerprint('  Alice@Example.TEST  ')
    const bobFp = computeCrispAccountFingerprint('bob@example.test')
    assert.equal(aliceFp, expectedAliceFp)
    assert.ok(aliceFp && bobFp && aliceFp !== bobFp)
    assert.equal(aliceFp.includes('alice'), false)
    assert.equal(computeCrispAccountFingerprint('not-an-email'), null)
  })

  it('enforces hard isolation on /pay*, /payit*, /checkout*, /account/checkout-resume, and /tracking* while allowing storefront, /cart, and ordinary /account/*', () => {
    const enabledEnv = { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID }
    const disabledEnv = { NEXT_PUBLIC_CRISP_WEBSITE_ID: '' }

    const allowedRoutes = [
      '/',
      '/shop',
      '/product-category/chain',
      '/product/custom-diamond-pendant',
      '/cart',
      '/blog',
      '/contact',
      '/faqs',
      '/shipping-policy',
      '/account',
      '/account/orders',
      '/account/custom-orders',
      '/account/login',
    ]
    for (const route of allowedRoutes) {
      assert.equal(isCrispExcludedRoute(route), false, `Route should be allowed: ${route}`)
      assert.equal(isCrispEnabledForPath(route, enabledEnv), true, `Enabled on ${route}`)
      assert.equal(isCrispEnabledForPath(route, disabledEnv), false, `Disabled without env on ${route}`)
      assert.equal(shouldProbeCustomerSessionForCrisp(route), true, `Session probe allowed on ${route}`)
    }

    const excludedRoutes = [
      '/pay',
      '/pay/',
      '/pay/inv_abc123',
      '/pay/card_xyz789?card_token=secret',
      '/pay/callback',
      '/pay/callback/',
      '/pay/callback?token=abc',
      '/pay/callback/ocean',
      '/pay/return',
      '/pay/return/',
      '/pay/return?card_token=ct_1&code=123',
      '/payit',
      '/payit/legacy-token',
      '/checkout',
      '/checkout/',
      '/CHECKOUT/SUCCESS/',
      '/checkout/success',
      '/checkout/callback',
      '/checkout/return',
      '/checkout/order-pay/inv_123',
      '/account/checkout-resume',
      '/account/checkout-resume/',
      '/tracking',
      '/tracking/meta-payment',
    ]
    for (const route of excludedRoutes) {
      assert.equal(isCrispExcludedRoute(route), true, `Route must be excluded: ${route}`)
      assert.equal(isCrispEnabledForPath(route, enabledEnv), false, `Must stay disabled on ${route}`)
      assert.equal(shouldProbeCustomerSessionForCrisp(route), false, `Must never probe session on ${route}`)
    }
  })

  it('bootstraps Scheme A, clears unread ONLY on chat:opened, handles P2-2 script error recovery & bounded retry without open pileup', () => {
    const dom = createFakeCrispDom('/')
    const overrides = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => dom.win,
      getDocument: () => dom.doc,
    }

    // Invalid website ID produces 0 scripts and 0 globals
    assert.equal(injectCrispScript('invalid-id', overrides), false)
    assert.equal(dom.scripts.length, 0)
    assert.equal(dom.win.$crisp, undefined)

    // Inject script twice -> strictly 1 script element with async + no-referrer
    assert.equal(injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, overrides), true)
    assert.equal(injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, overrides), true)
    assert.equal(dom.scripts.length, 1)
    assert.equal(dom.scripts[0]?.id, CRISP_SCRIPT_ID)
    assert.equal(dom.scripts[0]?.src, CRISP_SCRIPT_URL)
    assert.equal(dom.scripts[0]?.async, true)
    assert.equal(dom.scripts[0]?.referrerPolicy, 'no-referrer')
    assert.equal(dom.scripts[0]?.attrs[CRISP_SCRIPT_ATTR], 'true')
    assert.equal(dom.win.CRISP_WEBSITE_ID, SYNTHETIC_CRISP_WEBSITE_ID)

    dom.triggerSdkReady()
    const initialCmds = dom.getQueue()
    assert.deepEqual(initialCmds[0], ['safe', true])
    assert.deepEqual(initialCmds[1], ['do', 'chat:hide'])
    assert.deepEqual(
      initialCmds.filter((c) => c[0] === 'on').map((c) => c[1]),
      ['session:loaded', 'chat:opened', 'chat:closed', 'message:received']
    )

    // Incoming message while closed increments unread count
    let notifications = 0
    const unsub = subscribeCrispUiState(() => {
      notifications += 1
    })
    dom.emitCrispEvent('message:received')
    dom.emitCrispEvent('message:received')
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 2)
    assert.equal(notifications, 2)

    // P2-2: openCrispChat() does NOT clear unread count before chat:opened actually fires!
    const lenBeforeOpen = dom.getQueue().length
    assert.equal(openCrispChat(overrides), true)
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 2)
    assert.deepEqual(dom.getQueue().slice(lenBeforeOpen), [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])

    // chat:opened clears unread count to 0 and prevents incoming messages while open from incrementing
    dom.emitCrispEvent('chat:opened')
    assert.equal(getCrispUiSnapshot(overrides).chatOpen, true)
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 0)
    dom.emitCrispEvent('message:received')
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 0)

    // chat:closed re-queues chat:hide
    const lenBeforeClose = dom.getQueue().length
    dom.emitCrispEvent('chat:closed')
    assert.equal(getCrispUiSnapshot(overrides).chatOpen, false)
    assert.deepEqual(dom.getQueue().slice(lenBeforeClose), [['do', 'chat:hide']])

    // Navigating onto excluded route closes + hides already-bootstrapped Crisp
    const lenBeforeExclude = dom.getQueue().length
    hideCrispForExcludedRoute(overrides)
    assert.deepEqual(dom.getQueue().slice(lenBeforeExclude), [
      ['do', 'chat:close'],
      ['do', 'chat:hide'],
    ])

    unsub()
    resetCrispRuntimeForTests(overrides)

    // P2-2: Script error recovery, bounded retries (max 3), and zero duplicate open pileup
    const retryDom = createFakeCrispDom('/contact')
    const retryOverrides = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => retryDom.win,
      getDocument: () => retryDom.doc,
    }
    assert.equal(injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, retryOverrides), true)
    assert.equal(retryDom.scripts.length, 1)

    // Attempt 1 fails -> removes dead script, marks loadFailed=true, canRetryLoad=true
    retryDom.triggerLastScriptError()
    assert.equal(retryDom.scripts.length, 0)
    assert.equal(getCrispUiSnapshot(retryOverrides).loadFailed, true)
    assert.equal(getCrispUiSnapshot(retryOverrides).canRetryLoad, true)

    // Click Live Chat -> Attempt 2 injected; clicking again while in-flight does NOT stack duplicate open
    assert.equal(openCrispChat(retryOverrides), true)
    assert.equal(retryDom.scripts.length, 1)
    assert.equal(openCrispChat(retryOverrides), true)
    const openCountAttempt2 = retryDom
      .getQueue()
      .filter((c) => c[0] === 'do' && c[1] === 'chat:open').length
    assert.equal(openCountAttempt2, 1, 'Must not stack duplicate chat:open commands while l.js is loading')

    // Attempt 2 fails -> Attempt 3 injected on next click, still no duplicate chat:open
    retryDom.triggerLastScriptError()
    assert.equal(getCrispUiSnapshot(retryOverrides).loadFailed, true)
    assert.equal(openCrispChat(retryOverrides), true)
    assert.equal(retryDom.scripts.length, 1)
    const openCountAttempt3 = retryDom
      .getQueue()
      .filter((c) => c[0] === 'do' && c[1] === 'chat:open').length
    assert.equal(openCountAttempt3, 1, 'Must not stack duplicate chat:open commands across failed retries')

    // Attempt 3 fails -> bounded retry limit reached (CRISP_MAX_SCRIPT_LOAD_ATTEMPTS = 3)
    retryDom.triggerLastScriptError()
    assert.equal(CRISP_MAX_SCRIPT_LOAD_ATTEMPTS, 3)
    assert.equal(getCrispUiSnapshot(retryOverrides).loadFailed, true)
    assert.equal(getCrispUiSnapshot(retryOverrides).canRetryLoad, false)
    assert.equal(openCrispChat(retryOverrides), false)
    assert.equal(retryDom.scripts.length, 0)
    resetCrispRuntimeForTests(retryOverrides)
  })

  it('P1-2: enforces cross-document A->B reset, slow anonymous deferred open, probe-failure fail-closed, and l.js-failure logout recovery while preserving fresh guests', () => {
    assert.equal(formatCrispCustomerEmail('  Alice@Example.COM '), 'alice@example.com')
    assert.equal(
      formatCrispCustomerNickname({ first_name: '  Alice ', last_name: ' Wonder ' }),
      'Alice Wonder'
    )

    // Shared browser localStorage across simulated full-page document reloads
    const sharedStorage = new Map<string, string>()

    // 1. Fresh never-signed-in guest: probe failure preserves anonymous chat (ZERO session:reset) and opens immediately
    const guestDom = createFakeCrispDom('/', sharedStorage)
    const guestOv = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => guestDom.win,
      getDocument: () => guestDom.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, guestOv)
    guestDom.triggerSdkReady()
    assert.equal(openCrispChat(guestOv), true)
    assert.equal(handleCrispSessionProbeFailure(guestOv), false)
    assert.equal(
      guestDom.getQueue().some((c) => c[0] === 'do' && c[1] === 'session:reset'),
      false,
      'Fresh never-signed-in guest must never get spurious session:reset'
    )
    assert.equal(
      guestDom.getQueue().some((c) => c[0] === 'do' && c[1] === 'chat:open'),
      true
    )

    // 2. Document 1 binds User A -> stores ONLY non-PII fingerprint (no plaintext email)
    const doc1 = createFakeCrispDom('/account', sharedStorage)
    const ov1 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc1.win,
      getDocument: () => doc1.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov1)
    doc1.triggerSdkReady()
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'alice@example.test', first_name: 'Alice', last_name: 'Wonder' },
        ov1
      ),
      true
    )
    const storedAfterA = sharedStorage.get(CRISP_SESSION_STATE_STORAGE_KEY) ?? ''
    assert.ok(storedAfterA.length > 0)
    assert.equal(storedAfterA.includes('alice@example.test'), false)
    assert.deepEqual(readPersistedCrispSessionState(ov1), {
      fp: computeCrispAccountFingerprint('alice@example.test'),
      pr: false,
    })

    // 3. Cross-document A -> B (full reload where first session is User B): MUST reset before binding B!
    const doc2 = createFakeCrispDom('/contact', sharedStorage)
    const ov2 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc2.win,
      getDocument: () => doc2.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov2)
    doc2.triggerSdkReady()
    const lenBeforeB = doc2.getQueue().length
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'bob@example.test', first_name: 'Bob', last_name: 'Mercer' },
        ov2
      ),
      true
    )
    assert.deepEqual(doc2.getQueue().slice(lenBeforeB), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
      ['set', 'user:email', ['bob@example.test']],
      ['set', 'user:nickname', ['Bob Mercer']],
    ])
    assert.deepEqual(readPersistedCrispSessionState(ov2), {
      fp: computeCrispAccountFingerprint('bob@example.test'),
      pr: false,
    })

    // 4. Slow anonymous probe with prior B marker + user clicks Live Chat while probe is pending:
    //    MUST defer chat:show/open until reset completes -> strict order reset -> hide -> show -> open!
    const doc3 = createFakeCrispDom('/contact', sharedStorage)
    const ov3 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc3.win,
      getDocument: () => doc3.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov3)
    doc3.triggerSdkReady()
    const lenBeforeDeferredClick = doc3.getQueue().length
    assert.equal(openCrispChat(ov3), true)
    assert.equal(
      doc3.getQueue().length,
      lenBeforeDeferredClick,
      'Must defer chat:show + chat:open while prior-account ownership is unverified'
    )
    assert.equal(syncCrispCustomerIdentity(null, ov3), true)
    assert.deepEqual(doc3.getQueue().slice(lenBeforeDeferredClick), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])

    // 5. Probe FAILURE with prior A marker -> fails closed with session:reset + chat:hide before deferred open!
    sharedStorage.set(
      CRISP_SESSION_STATE_STORAGE_KEY,
      JSON.stringify({ fp: computeCrispAccountFingerprint('alice@example.test'), pr: false })
    )
    const doc4 = createFakeCrispDom('/contact', sharedStorage)
    const ov4 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc4.win,
      getDocument: () => doc4.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov4)
    doc4.triggerSdkReady()
    const lenBeforeFailClosed = doc4.getQueue().length
    openCrispChat(ov4)
    assert.equal(doc4.getQueue().length, lenBeforeFailClosed)
    assert.equal(handleCrispSessionProbeFailure(ov4), true)
    assert.deepEqual(doc4.getQueue().slice(lenBeforeFailClosed), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])

    // 6. l.js load failure on logout -> pendingReset (pr:true) persists across reload until l.js actually loads!
    sharedStorage.set(
      CRISP_SESSION_STATE_STORAGE_KEY,
      JSON.stringify({ fp: computeCrispAccountFingerprint('alice@example.test'), pr: false })
    )
    const doc5 = createFakeCrispDom('/account', sharedStorage)
    const ov5 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc5.win,
      getDocument: () => doc5.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov5)
    doc5.triggerLastScriptError() // l.js failed!
    syncCrispCustomerIdentity(null, ov5) // User logs out while l.js failed
    assert.deepEqual(
      readPersistedCrispSessionState(ov5),
      { fp: null, pr: true },
      'pendingReset MUST stay pr:true when l.js was not loaded during logout'
    )

    // Next document reload with l.js working: queues session:reset immediately before l.js loads, clears pr ONLY on load!
    const doc6 = createFakeCrispDom('/', sharedStorage)
    const ov6 = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => doc6.win,
      getDocument: () => doc6.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, ov6)
    assert.deepEqual(doc6.getQueue().slice(0, 4), [
      ['safe', true],
      ['do', 'chat:hide'],
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
    ])
    assert.equal(readPersistedCrispSessionState(ov6).pr, true, 'pr must remain true before script onload')
    // R2-3: script.onload ALONE (before Crisp drains queue & emits session:loaded) MUST NOT clear pr!
    doc6.triggerLastScriptLoad()
    assert.deepEqual(
      readPersistedCrispSessionState(ov6),
      { fp: null, pr: true },
      'pr MUST remain true after script.onload until Crisp SDK actually consumes the queue'
    )
    doc6.emitCrispEvent('session:loaded')
    assert.deepEqual(
      readPersistedCrispSessionState(ov6),
      { fp: null, pr: false },
      'pr clears ONLY once Crisp SDK drains the queue and emits session:loaded'
    )

    // 7. Cross-tab external invalidation preserves another tab's newer fpB when Tab 1 resets A
    const tab1 = createFakeCrispDom('/pay/inv_1', sharedStorage)
    const tab1Ov = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => tab1.win,
      getDocument: () => tab1.doc,
    }
    injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, tab1Ov)
    tab1.triggerSdkReady()
    syncCrispCustomerIdentity(
      { email: 'alice@example.test', first_name: 'Alice', last_name: null },
      tab1Ov
    )
    // Simulate Tab 2 already switched to Bob and wrote fpB
    const bobFp = computeCrispAccountFingerprint('bob@example.test')!
    sharedStorage.set(
      CRISP_SESSION_STATE_STORAGE_KEY,
      JSON.stringify({ fp: bobFp, pr: false })
    )
    const lenBeforeExtInv = tab1.getQueue().length
    handleCrispExternalSessionInvalidation(tab1Ov)
    assert.deepEqual(tab1.getQueue().slice(lenBeforeExtInv), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
    ])
    assert.deepEqual(readPersistedCrispSessionState(tab1Ov), { fp: bobFp, pr: false })
  })

  it('P1-1: prevents delayed updateAccountProfile PATCH from re-binding old customer after sign-out or account switch', async () => {
    const prevGlobalWin = (globalThis as { window?: unknown }).window
    try {
      // Subcase A: Delayed PATCH + Sign out
      resetAccountAuthEpochForTests()
      const domA = createFakeCrispDom('/account/profile')
      ;(globalThis as { window?: unknown }).window = domA.win
      injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, {
        getWindow: () => domA.win,
        getDocument: () => domA.doc,
      })
      domA.triggerSdkReady()

      const alice = makeCustomer('cust_alice', 'alice@example.test', 'Alice', 'Wonder')
      await fetchAccountSession(async () =>
        new Response(JSON.stringify({ authenticated: true, customer: alice }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      syncCrispCustomerIdentity(alice)

      let resolveDelayedPatchA!: (res: Response) => void
      const patchPromiseA = updateAccountProfile(
        { first_name: 'AliceNew' },
        () =>
          new Promise<Response>((resolve) => {
            resolveDelayedPatchA = resolve
          })
      )

      // Sign out completes BEFORE delayed PATCH returns
      const lenBeforeLogout = domA.getQueue().length
      await logoutAccount({ all_devices: false }, async () =>
        new Response(
          JSON.stringify({ ok: true, local_cleared: true, remote_revoked: true, revoked_count: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      assert.deepEqual(domA.getQueue().slice(lenBeforeLogout), [
        ['do', 'session:reset', [false]],
        ['do', 'chat:hide'],
      ])
      assert.deepEqual(readPersistedCrispSessionState(), { fp: null, pr: false })

      // Release delayed PATCH for Alice -> MUST emit ZERO Crisp commands & MUST NOT restore storage marker!
      const lenAfterLogout = domA.getQueue().length
      resolveDelayedPatchA(
        new Response(
          JSON.stringify({ ...alice, first_name: 'AliceNew' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      await patchPromiseA
      assert.equal(
        domA.getQueue().length,
        lenAfterLogout,
        'Stale PATCH resolving after logout must emit ZERO Crisp commands'
      )
      assert.deepEqual(readPersistedCrispSessionState(), { fp: null, pr: false })
      resetCrispRuntimeForTests()

      // Subcase B: Delayed PATCH + Switch to User B (via password login AND via session refresh)
      resetAccountAuthEpochForTests()
      const domB = createFakeCrispDom('/account/profile')
      ;(globalThis as { window?: unknown }).window = domB.win
      injectCrispScript(SYNTHETIC_CRISP_WEBSITE_ID, {
        getWindow: () => domB.win,
        getDocument: () => domB.doc,
      })
      domB.triggerSdkReady()

      await fetchAccountSession(async () =>
        new Response(JSON.stringify({ authenticated: true, customer: alice }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      syncCrispCustomerIdentity(alice)

      let resolveDelayedPatchB!: (res: Response) => void
      const patchPromiseB = updateAccountProfile(
        { last_name: 'StaleLast' },
        () =>
          new Promise<Response>((resolve) => {
            resolveDelayedPatchB = resolve
          })
      )

      const bob = makeCustomer('cust_bob', 'bob@example.test', 'Bob', 'Mercer')
      await loginWithAccountPassword(
        { email: 'bob@example.test', password: 'Password123!' },
        async () =>
          new Response(JSON.stringify({ customer: bob }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
      const lenAfterSwitchToB = domB.getQueue().length
      assert.deepEqual(domB.getQueue().slice(lenAfterSwitchToB - 4), [
        ['do', 'session:reset', [false]],
        ['do', 'chat:hide'],
        ['set', 'user:email', ['bob@example.test']],
        ['set', 'user:nickname', ['Bob Mercer']],
      ])

      // Release stale PATCH for Alice -> MUST NOT overwrite Bob!
      resolveDelayedPatchB(
        new Response(
          JSON.stringify({ ...alice, last_name: 'StaleLast' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      await patchPromiseB
      assert.equal(
        domB.getQueue().length,
        lenAfterSwitchToB,
        'Stale PATCH resolving after switching to Bob must emit ZERO Crisp commands'
      )
      assert.deepEqual(readPersistedCrispSessionState(), {
        fp: computeCrispAccountFingerprint('bob@example.test'),
        pr: false,
      })

      // Subcase C: Non-stale PATCH while signed in as Bob updates Bob's nickname cleanly
      await updateAccountProfile(
        { last_name: 'Updated' },
        async () =>
          new Response(JSON.stringify({ ...bob, last_name: 'Updated' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
      assert.deepEqual(domB.getQueue().slice(lenAfterSwitchToB), [
        ['set', 'user:nickname', ['Bob Updated']],
      ])

      resetCrispRuntimeForTests()
      resetAccountAuthEpochForTests()
    } finally {
      if (prevGlobalWin === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevGlobalWin
      }
    }
  })

  it('P1-4: sets referrerPolicy="no-referrer" on first-party POST /api/tracking/events requests', async () => {
    let capturedInit: RequestInit | undefined
    let capturedUrl: string | undefined
    const adapter = createFirstPartyStoreAdapter({
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedInit = init
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })

    await adapter.track({
      event_id: 'evt_test_p1_4',
      event_name: 'lead',
      event_time: '2026-12-20T00:00:00.000Z',
      source: 'web',
      items: [],
      attribution: {},
      metadata: { page_type: 'contact' },
      properties: { channel: 'live_chat' },
    })

    assert.equal(capturedUrl, '/api/tracking/events')
    assert.equal(capturedInit?.referrerPolicy, 'no-referrer')
    assert.equal(capturedInit?.credentials, 'same-origin')
  })

  it('enforces hard security, guardrail, style, and env documentation source guards', () => {
    const envExample = readFileSync(path.join(WEB_ROOT, '.env.example'), 'utf8')
    assert.match(envExample, /^NEXT_PUBLIC_CRISP_WEBSITE_ID=\s*$/m)

    const allSrcFiles = collectSourceFiles(SRC_ROOT)
    assert.ok(allSrcFiles.length > 50)
    const uuidPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

    for (const file of allSrcFiles) {
      const src = readFileSync(file, 'utf8')
      const rel = path.relative(WEB_ROOT, file)

      // CRITICAL GUARDRAIL: never write Crisp segment command anywhere in apps/web/src
      assert.equal(
        src.includes(['session', 'segments'].join(':')),
        false,
        `Forbidden Crisp Crisp segment command reference found in ${rel}`
      )
      // Never push session:data anywhere in apps/web/src
      assert.equal(
        src.includes('session:data'),
        false,
        `Forbidden Crisp session:data reference found in ${rel}`
      )
    }

    const guardedCrispFiles = [
      'src/lib/crisp.ts',
      'src/components/chat/CrispChatProvider.tsx',
      'src/components/chat/ContactLiveChatCard.tsx',
      'src/components/storefront/ContactChannelMenuPanel.tsx',
      'src/components/storefront/FloatingContactWidget.tsx',
      'src/app/contact/page.tsx',
    ]
    for (const rel of guardedCrispFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-(?:blur|filter)/i.test(src),
        false,
        `${rel} must never introduce backdrop effects`
      )
      assert.equal(
        uuidPattern.test(src),
        false,
        `${rel} must never hardcode a UUID website ID`
      )
    }

    const crispCoreFiles = [
      'src/lib/crisp.ts',
      'src/components/chat/CrispChatProvider.tsx',
      'src/components/chat/ContactLiveChatCard.tsx',
    ]
    for (const rel of crispCoreFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        src.includes('location.href') || src.includes('location.search'),
        false,
        `${rel} must never read or forward location.href or location.search`
      )
    }

    const customerUiFiles = [
      'src/components/storefront/ContactChannelMenuPanel.tsx',
      'src/components/chat/ContactLiveChatCard.tsx',
    ]
    for (const rel of customerUiFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      const withoutComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      const literalTextSegments = Array.from(
        withoutComments.matchAll(/>([^<>{}=]+)</g),
        (m) => m[1]?.trim() ?? ''
      ).filter(Boolean)
      for (const segment of literalTextSegments) {
        assert.equal(
          /\b(?:crisp|scheme\s*a|sdk)\b/i.test(segment),
          false,
          `${rel} must not render internal dev jargon in customer-facing text: "${segment}"`
        )
      }
    }
  })
})

interface NextRuntimeHandle {
  origin: string
  close: () => Promise<void>
}

async function startIsolatedNextBuild(
  backendUrl: string,
  crispWebsiteId: string
): Promise<NextRuntimeHandle> {
  const host = '127.0.0.1'
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    APP_ORIGIN: `http://${host}`,
    NEXT_PUBLIC_SITE_URL: `http://${host}`,
    ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    MEDUSA_BACKEND_URL: backendUrl,
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_item300',
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item300',
    STOREFRONT_COOKIE_SECRET: 'local-item300-crisp-browser-tests-cookie-secret',
    GOOGLE_OAUTH_CLIENT_ID: '',
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    NEXT_PUBLIC_GA4_MEASUREMENT_ID: '',
    NEXT_PUBLIC_CLARITY_PROJECT_ID: '',
    NEXT_PUBLIC_CRISP_WEBSITE_ID: crispWebsiteId,
  }

  const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
  const workspace = await mkdtemp(path.join(WEB_ROOT, '.item300-'))
  const cwd = path.join(workspace, 'apps/web')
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

  const nextProc: ChildProcess = spawn(
    process.execPath,
    [cli, 'start', '-H', host, '-p', '0'],
    { cwd, env }
  )

  const origin = await new Promise<string>((resolve, reject) => {
    let log = ''
    const fail = () => {
      clearTimeout(timeout)
      reject(new Error(`Next server failed to start:\n${log}`))
    }
    const timeout = setTimeout(fail, 25_000)
    nextProc.once('error', fail)
    nextProc.once('exit', fail)
    nextProc.stderr?.on('data', (chunk) => {
      log += chunk
    })
    nextProc.stdout?.on('data', (chunk) => {
      log += chunk
      const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (url && log.includes('Ready in')) {
        clearTimeout(timeout)
        resolve(url)
      }
    })
  })

  return {
    origin,
    async close() {
      if (
        nextProc.pid &&
        nextProc.exitCode === null &&
        nextProc.signalCode === null
      ) {
        const stopped = once(nextProc, 'exit')
        nextProc.kill('SIGTERM')
        const force = setTimeout(() => nextProc.kill('SIGKILL'), 5000)
        await stopped
        clearTimeout(force)
      }
      await rm(workspace, { recursive: true, force: true })
    },
  }
}

describe('Item 300: Production Next.js & Playwright Chromium Crisp Live Chat E2E (R1 + R2 Remediation)', () => {
  const host = '127.0.0.1'
  const validImgBase = 'https://media.example.invalid/item300'

  const customQuoteProductDetail = {
    product: {
      id: 'prod_item300_custom',
      handle: 'custom-diamond-pendant',
      title: 'Bespoke Diamond Lion Medallion',
      subtitle: 'Custom 14K Gold & VVS Moissanite',
      description:
        'Individually sculpted custom medallion handcrafted in solid 14K gold with hand-set VVS stones tailored to your reference artwork and proportions.',
      from_price: null,
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        estimated_price_min_cents: 95000,
        estimated_price_max_cents: 150000,
        deposit_amount_cents: 10000,
        estimated_price_note:
          'Final quote depends on metal karat, dimensions, and stone coverage.',
        self_serve_deposit_enabled: false,
      },
      sales_channel_id: 'sc_item300',
      region_id: 'reg_item300_usd',
      currency_code: 'usd',
      is_ready_to_ship: false,
      thumbnail: `${validImgBase}/custom-pdp-1.jpg`,
      images: [`${validImgBase}/custom-pdp-1.jpg`],
      categories: [{ id: 'cat_hc', handle: 'high-custom', name: 'Custom' }],
      tags: [],
      options: [],
      variants: [],
    },
    region: {
      id: 'reg_item300_usd',
      currency_code: 'usd',
    },
  }

  const medusa = createServer((req, res) => {
    const url = req.url ?? '/'
    const [pathname = '/', rawQuery = ''] = url.split('?', 2)
    if (pathname === '/store/contact-channels') {
      const base = buildFallbackContactChannelsResponse()
      const payload = {
        schema_version: 1 as const,
        crisp_enabled: true,
        channels: base.channels,
        surfaces: filterSurfacesByAvailability(
          {
            ...base.surfaces,
            quick: ['live_chat', 'sms', 'whatsapp', 'phone'],
            contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
          },
          base.channels,
          true
        ),
        support: base.support,
      }
      res
        .writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        })
        .end(JSON.stringify(payload))
      return
    }
    if (pathname === '/store/legacy') {
      const params = new URLSearchParams(rawQuery)
      if (params.get('action') === 'homepage_settings') {
        res
          .writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          })
          .end(
            JSON.stringify({
              status: 200,
              msg: 'success',
              data: {
                top_ads: [],
                crisp_enabled: true,
              },
            })
          )
        return
      }
    }
    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_item300_usd',
          sales_channel_id: 'sc_item300',
          currency_code: 'usd',
        })
      )
      return
    }
    if (pathname === '/store/catalog/products/custom-diamond-pendant') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(customQuoteProductDetail))
      return
    }
    if (pathname === '/store/catalog/products' || pathname.startsWith('/store/products')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          products: [customQuoteProductDetail.product],
          count: 1,
          region: customQuoteProductDetail.region,
        })
      )
      return
    }
    if (pathname.startsWith('/store/product-categories')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ product_categories: [], count: 0 }))
      return
    }
    if (pathname.startsWith('/store/payment-cards/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          card_no: 'CARD-ITEM300',
          status: 'open',
          currency_code: 'usd',
          total_amount_cents: 10000,
          remaining_amount_cents: 10000,
          orders: [],
          payment_methods: [],
        })
      )
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({}))
  })

  let browser: Browser
  let disabledApp: NextRuntimeHandle
  let enabledApp: NextRuntimeHandle

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const backendUrl = `http://${host}:${addr.port}`

    // Build sequentially to avoid parallel webpack/tsc CPU contention
    disabledApp = await startIsolatedNextBuild(backendUrl, '')
    enabledApp = await startIsolatedNextBuild(backendUrl, SYNTHETIC_CRISP_WEBSITE_ID)

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    await Promise.all([disabledApp?.close(), enabledApp?.close()])
    medusa.closeAllConnections()
    medusa.close()
  })

  interface PageRoutingOptions {
    delayCrispGate?: () => Promise<void> | undefined
    delayNavigationDocMs?: (pathname: string) => number
    failCrispScript?: () => boolean
    crispScriptBody?: () => string
    sessionHandler?: () => Promise<{
      status?: number
      body: Record<string, unknown>
    }> | { status?: number; body: Record<string, unknown> }
    profilePatchHandler?: (
      body: Record<string, unknown>
    ) => Promise<{ status?: number; body: Record<string, unknown> }>
    onCrispRequest?: (url: string) => void
    onRuntimeConfigRequest?: (path: string) => void
    onSessionProbe?: (path: string) => void
    onTrackingEvent?: (req: {
      url: string
      headers: Record<string, string>
      bodyText: string
    }) => void
  }

  async function installPageRoutes(
    page: Page,
    origin: string,
    options: PageRoutingOptions = {}
  ): Promise<void> {
    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (url.startsWith('https://client.crisp.chat/')) {
        options.onCrispRequest?.(url)
        const gate = options.delayCrispGate?.()
        if (gate) await gate
        if (options.failCrispScript?.()) {
          await route.abort('failed')
          return
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: options.crispScriptBody ? options.crispScriptBody() : MOCK_CRISP_LJS_SCRIPT,
        })
        return
      }
      if (url.startsWith(origin)) {
        const parsed = new URL(url)
        if (
          parsed.pathname === '/shop/api/contact-channels' ||
          parsed.pathname === '/shop/api/runtime-config'
        ) {
          options.onRuntimeConfigRequest?.(parsed.pathname)
          await route.continue()
          return
        }
        if (parsed.pathname === '/api/tracking/events' && route.request().method() === 'POST') {
          options.onTrackingEvent?.({
            url,
            headers: route.request().headers(),
            bodyText: route.request().postData() ?? '',
          })
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ event_id: 'evt_ok', queued: true }),
          })
          return
        }
        if (parsed.pathname === '/account/api/auth/session') {
          options.onSessionProbe?.(parsed.pathname)
          if (options.sessionHandler) {
            const result = await options.sessionHandler()
            await route.fulfill({
              status: result.status ?? 200,
              contentType: 'application/json',
              body: JSON.stringify(result.body),
            })
            return
          }
        }
        if (parsed.pathname === '/account/api/profile' && route.request().method() === 'PATCH') {
          if (options.profilePatchHandler) {
            let parsedBody: Record<string, unknown> = {}
            try {
              parsedBody = (route.request().postDataJSON() ?? {}) as Record<string, unknown>
            } catch {
              parsedBody = {}
            }
            const result = await options.profilePatchHandler(parsedBody)
            await route.fulfill({
              status: result.status ?? 200,
              contentType: 'application/json',
              body: JSON.stringify(result.body),
            })
            return
          }
        }
        if (parsed.pathname === '/account/api/order-center/orders') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              orders: [],
              count: 0,
              total: 0,
              limit: 5,
              offset: 0,
            }),
          })
          return
        }
        if (parsed.pathname === '/account/api/auth/logout') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              local_cleared: true,
              remote_revoked: true,
              revoked_count: 1,
            }),
          })
          return
        }
        if (options.delayNavigationDocMs && route.request().isNavigationRequest()) {
          const delayMs = options.delayNavigationDocMs(parsed.pathname)
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs))
          }
        }
        await route.continue()
        return
      }
      await route.abort()
    })
  }

  // A second navigation can supersede a provisional request. Check the actual
  // destination document and keep the privacy assertions on that document.
  async function pushAcrossPaymentBoundary(page: Page, path: string) {
    await page.evaluate((dest) => {
      document.documentElement.dataset.beforePaymentBoundary = 'true'
      window.history.pushState(null, '', dest)
    }, path)
    await page.waitForFunction(
      (dest) =>
        window.location.pathname === dest &&
        document.readyState === 'complete' &&
        !document.documentElement.dataset.beforePaymentBoundary,
      path
    )
  }

  async function openConfiguredPage(
    t: TestContext,
    origin: string,
    viewport: { width: number; height: number } = { width: 1440, height: 900 },
    options: PageRoutingOptions = {}
  ): Promise<{ context: BrowserContext; page: Page; pageErrors: string[] }> {
    const context = await browser.newContext({
      baseURL: origin,
      viewport,
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))
    await installPageRoutes(page, origin, options)

    t.after(async () => {
      await context.close()
    })

    return { context, page, pageErrors }
  }

  it('unconfigured NEXT_PUBLIC_CRISP_WEBSITE_ID makes 0 client.crisp.chat requests and omits Live Chat cleanly across floating widget, custom PDP, and /contact', async (t) => {
    const crispRequests: string[] = []
    const sessionProbes: string[] = []
    const { page, pageErrors } = await openConfiguredPage(
      t,
      disabledApp.origin,
      { width: 1440, height: 900 },
      {
        onCrispRequest: (u) => crispRequests.push(u),
        onSessionProbe: (p) => sessionProbes.push(p),
      }
    )

    await page.goto('/', { waitUntil: 'load' })
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor({ state: 'visible' })
    await trigger.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-channel-live-chat').count(), 0)
    assert.equal(await page.getByTestId('floating-contact-channel-sms').count(), 1)
    assert.equal(await page.getByTestId('floating-contact-channel-whatsapp').count(), 1)
    assert.equal(await page.getByTestId('floating-contact-channel-phone').count(), 1)

    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-live-chat').count(), 0)
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-sms').count(), 1)

    await page.goto('/contact', { waitUntil: 'load' })
    assert.equal(await page.getByTestId('contact-live-chat-card').count(), 0)

    const crispRuntimeState = await page.evaluate(() => ({
      hasCrispGlobal: typeof (window as unknown as { $crisp?: unknown }).$crisp !== 'undefined',
      scriptCount: document.querySelectorAll('script[data-d4u-crisp]').length,
    }))
    assert.equal(crispRuntimeState.hasCrispGlobal, false)
    assert.equal(crispRuntimeState.scriptCount, 0)
    assert.equal(crispRequests.length, 0)
    assert.equal(sessionProbes.length, 0)
    assert.deepEqual(pageErrors, [])
  })

  it('configured Scheme A: Live Chat #1 in floating menu & custom PDP (P2-1 Enter focus!), unread clears ONLY on chat:opened, P1-4 strips Referer query strings', async (t) => {
    const crispRequests: string[] = []
    const trackingEvents: Array<{
      url: string
      headers: Record<string, string>
      bodyText: string
    }> = []

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
        onCrispRequest: (u) => crispRequests.push(u),
        onTrackingEvent: (ev) => trackingEvents.push(ev),
      }
    )

    // 1. Floating widget with sensitive query params on URL -> P1-4 verifies zero Referer leak
    await page.goto('/?card_token=FAKE_HOME&rt_=rt_HOME', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    assert.deepEqual(crispRequests, [CRISP_SCRIPT_URL])

    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor({ state: 'visible' })
    await trigger.click()
    const floatingPanel = page.getByTestId('floating-contact-panel')
    await floatingPanel.waitFor({ state: 'visible' })
    const floatingPanelText = (await floatingPanel.innerText()) || ''
    assert.ok(floatingPanelText.includes('Live Chat'))
    assert.ok(floatingPanelText.includes('Instant concierge reply'))
    assert.equal(/\b(?:crisp|scheme\s*a|sdk)\b/i.test(floatingPanelText), false)

    // Unread message badge appears while closed, stays visible after click UNTIL chat:opened fires!
    await page.evaluate(() => {
      ;(window as unknown as { __crispEmit: (ev: string) => void }).__crispEmit('message:received')
    })
    await page.getByTestId('floating-contact-unread-dot').waitFor({ state: 'visible' })
    await page.getByTestId('floating-contact-live-chat-unread').waitFor({ state: 'visible' })

    const liveChatBtn = page.getByTestId('floating-contact-channel-live-chat')
    const smsLink = page.getByTestId('floating-contact-channel-sms')
    const liveChatBox = await liveChatBtn.boundingBox()
    const smsBox = await smsLink.boundingBox()
    assert.ok(liveChatBox && smsBox && liveChatBox.y + liveChatBox.height <= smsBox.y + 2)

    await liveChatBtn.click()
    await page.waitForFunction(() => document.querySelector('[data-testid="floating-contact-panel"]') === null)
    // P2-2: Unread dot MUST still remain until Crisp actually emits chat:opened
    assert.equal(await page.getByTestId('floating-contact-unread-dot').count(), 1)
    await page.evaluate(() => {
      ;(window as unknown as { __crispEmit: (ev: string) => void }).__crispEmit('chat:opened')
    })
    await page.waitForFunction(() => document.querySelector('[data-testid="floating-contact-unread-dot"]') === null)

    // chat:closed re-queues chat:hide
    const closeDelta = await page.evaluate(() => {
      const w = window as unknown as { __crispEmit: (ev: string) => void; __crispLog: unknown[] }
      const before = w.__crispLog.length
      w.__crispEmit('chat:closed')
      return w.__crispLog.slice(before)
    })
    assert.deepEqual(closeDelta, [['do', 'chat:hide']])

    // 2. P1-4 on /contact?card_token=FAKE_QUERY&rt_=rt_FAKE
    await page.goto('/contact?card_token=FAKE_QUERY&rt_=rt_FAKE', { waitUntil: 'load' })
    const contactLiveCard = page.getByTestId('contact-live-chat-card')
    await contactLiveCard.waitFor({ state: 'visible' })
    await contactLiveCard.click()

    // 3. P2-1 + P1-4 on Custom PDP: keyboard Enter focuses Live Chat (#1), NOT SMS!
    await page.goto('/product/custom-diamond-pendant?card_token=FAKE_PDP&rt_=rt_PDP', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-channel-live-chat'
    )
    await page.getByTestId('pdp-custom-quote-channel-live-chat').click()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )

    // Verify P1-4 across floating widget, /contact, and PDP tracking requests
    await page.waitForTimeout(100)
    assert.ok(trackingEvents.length >= 3, `Expected >=3 lead tracking requests, got ${trackingEvents.length}`)
    for (const ev of trackingEvents) {
      const referer = ev.headers['referer'] ?? ''
      assert.equal(referer, '', `POST /api/tracking/events must omit Referer header, got "${referer}"`)
      for (const secret of ['FAKE_HOME', 'rt_HOME', 'FAKE_QUERY', 'rt_FAKE', 'FAKE_PDP', 'rt_PDP']) {
        assert.equal(ev.bodyText.includes(secret), false, `Tracking body must not leak ${secret}`)
        assert.equal(ev.url.includes(secret), false, `Tracking URL must not leak ${secret}`)
      }
    }
    assert.deepEqual(pageErrors, [])
  })

  it('Hard privacy boundary: excludes ALL /pay*, /payit*, /checkout*, /account/checkout-resume, and /tracking* routes (cold load & SPA transition) while allowing /cart', async (t) => {
    const crispRequests: string[] = []
    const runtimeConfigRequests: string[] = []
    const sessionProbes: string[] = []

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
        onCrispRequest: (u) => crispRequests.push(u),
        onRuntimeConfigRequest: (p) => runtimeConfigRequests.push(p),
        onSessionProbe: (p) => sessionProbes.push(p),
      }
    )

    // 1. /cart loads Crisp once and immediately hides native bubble
    await page.goto('/cart', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    assert.equal(crispRequests.length, 1)

    // 2. Cold loads on /pay/*, /payit/*, /checkout*, /account/checkout-resume, /tracking/* -> ZERO contact-channels, ZERO Crisp scripts, ZERO session probes!
    for (const payUrl of [
      '/pay/card_secret_tok_300?card_token=ct_leak_999&rt_=rt_777',
      '/pay/return?token=tok_return_1&code=ok',
      '/pay/callback?token=tok_cb_1',
      '/payit/legacy-token-300',
      '/checkout',
      '/checkout/success',
      '/checkout/callback',
      '/checkout/return',
      '/account/checkout-resume',
    ]) {
      crispRequests.length = 0
      runtimeConfigRequests.length = 0
      sessionProbes.length = 0
      await page.goto(payUrl, { waitUntil: 'load' })
      await page.waitForTimeout(150)
      assert.equal(runtimeConfigRequests.length, 0, `${payUrl} must NEVER request /shop/api/contact-channels`)
      assert.equal(crispRequests.length, 0, `${payUrl} must NEVER load client.crisp.chat/l.js`)
      assert.equal(sessionProbes.length, 0, `${payUrl} must NEVER probe /account/api/auth/session`)
      assert.equal(
        await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
        'undefined',
        `${payUrl} must never initialize window.$crisp`
      )
    }

    // 3. Programmatic pushState & anchor clicks from public route -> /pay/* cross a clean full-document boundary
    crispRequests.length = 0
    sessionProbes.length = 0
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.getByTestId('contact-live-chat-card').click()

    crispRequests.length = 0
    sessionProbes.length = 0
    await pushAcrossPaymentBoundary(page, '/pay/inv_spa_300')
    await page.waitForTimeout(150)
    assert.equal(crispRequests.length, 0, 'Hard boundary reload onto /pay/inv_spa_300 must load 0 Crisp scripts')
    assert.equal(sessionProbes.length, 0, '/pay/inv_spa_300 must probe 0 sessions')
    assert.equal(
      await page.evaluate(() => ({
        hasCrisp: typeof (window as unknown as { $crisp?: unknown }).$crisp !== 'undefined',
        hasWebsiteId:
          typeof (window as unknown as { CRISP_WEBSITE_ID?: unknown }).CRISP_WEBSITE_ID !==
          'undefined',
        scripts: document.querySelectorAll('script[data-d4u-crisp]').length,
      })).then((r) => JSON.stringify(r)),
      JSON.stringify({ hasCrisp: false, hasWebsiteId: false, scripts: 0 })
    )

    // 4. Same-origin <a href="/pay/link_tok_300"> click while Crisp is active forces clean full-document boundary
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    crispRequests.length = 0
    sessionProbes.length = 0
    await page.evaluate(() => {
      const link = document.createElement('a')
      link.id = 'test-pay-boundary-link'
      link.href = '/pay/link_tok_300'
      link.textContent = 'Pay Invoice'
      document.body.appendChild(link)
    })
    await Promise.all([
      page.waitForURL((u) => u.pathname === '/pay/link_tok_300'),
      page.locator('#test-pay-boundary-link').click(),
    ])
    await page.waitForLoadState('load')
    await page.waitForTimeout(150)
    assert.equal(crispRequests.length, 0)
    assert.equal(sessionProbes.length, 0)
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )
    assert.deepEqual(pageErrors, [])
  })

  it('R2-1 E2E: in-flight l.js on /contact NEVER executes on /pay/TEST_PENDING or /payit/TEST_PENDING after pushState', async (t) => {
    const executedOnPaths: string[] = []
    let releaseDelayedCrisp!: () => void
    let crispRequestedResolve!: () => void
    let delayGate: Promise<void> | undefined
    let crispRequestedPromise: Promise<void>

    const INSTRUMENTED_LJS = `
      console.info('[crisp-exec]', window.location.pathname, String(window.CRISP_WEBSITE_ID || ''));
      ${MOCK_CRISP_LJS_SCRIPT}
    `

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        delayCrispGate: () => delayGate,
        crispScriptBody: () => INSTRUMENTED_LJS,
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
        onCrispRequest: () => crispRequestedResolve?.(),
      }
    )

    page.on('console', (msg) => {
      const text = msg.text()
      if (text.startsWith('[crisp-exec]')) {
        executedOnPaths.push(text)
      }
    })

    for (const targetPayPath of ['/pay/TEST_PENDING', '/payit/TEST_PENDING']) {
      executedOnPaths.length = 0
      delayGate = new Promise<void>((r) => {
        releaseDelayedCrisp = r
      })
      crispRequestedPromise = new Promise<void>((r) => {
        crispRequestedResolve = r
      })

      await page.goto('/contact', { waitUntil: 'domcontentloaded' })
      await crispRequestedPromise

      // Trigger history.pushState into payment path while l.js is STILL in-flight!
      await pushAcrossPaymentBoundary(page, targetPayPath)

      // Release delayed l.js after transition -> must NEVER execute with targetPayPath!
      releaseDelayedCrisp()
      delayGate = undefined
      await page.waitForTimeout(200)

      assert.equal(
        executedOnPaths.some((line) => line.includes(targetPayPath)),
        false,
        `In-flight l.js MUST NEVER execute on ${targetPayPath}, saw: ${JSON.stringify(executedOnPaths)}`
      )
      const payDocState = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hasCrisp: typeof (window as unknown as { $crisp?: unknown }).$crisp !== 'undefined',
        hasWebsiteId:
          typeof (window as unknown as { CRISP_WEBSITE_ID?: unknown }).CRISP_WEBSITE_ID !==
          'undefined',
        scriptCount: document.querySelectorAll('script[data-d4u-crisp]').length,
      }))
      assert.deepEqual(payDocState, {
        pathname: targetPayPath,
        hasCrisp: false,
        hasWebsiteId: false,
        scriptCount: 0,
      })
    }

    assert.deepEqual(pageErrors, [])
  })

  it('R3-1 E2E: leaving /pay/TEST_PENDING or /payit/TEST_PENDING to /contact crosses a full-document boundary so browser Back with delayed l.js + 210ms doc delay NEVER executes l.js on payment URL', async (t) => {
    const executedOnPaths: string[] = []
    let releaseDelayedCrisp!: () => void
    let crispRequestedResolve!: () => void
    let delayGate: Promise<void> | undefined
    let crispRequestedPromise: Promise<void>
    let delayedBackPath: string | null = null

    const INSTRUMENTED_LJS = `
      console.info('[crisp-exec]', window.location.pathname, String(window.CRISP_WEBSITE_ID || ''));
      ${MOCK_CRISP_LJS_SCRIPT}
    `

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        delayCrispGate: () => delayGate,
        delayNavigationDocMs: (pathname) => (delayedBackPath && pathname === delayedBackPath ? 210 : 0),
        crispScriptBody: () => INSTRUMENTED_LJS,
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
        onCrispRequest: () => crispRequestedResolve?.(),
      }
    )

    page.on('console', (msg) => {
      const text = msg.text()
      if (text.startsWith('[crisp-exec]')) {
        executedOnPaths.push(text)
      }
    })

    for (const payPath of ['/pay/TEST_PENDING', '/payit/TEST_PENDING']) {
      executedOnPaths.length = 0
      delayedBackPath = null
      delayGate = new Promise<void>((r) => {
        releaseDelayedCrisp = r
      })
      crispRequestedPromise = new Promise<void>((r) => {
        crispRequestedResolve = r
      })

      // 1. Directly visit payment path -> 0 Crisp scripts, plant document identity sentinel
      await page.goto(payPath, { waitUntil: 'load' })
      await page.evaluate(() => {
        ;(window as unknown as { __paymentDocMarker?: string }).__paymentDocMarker = 'pay_doc_1'
      })
      assert.equal(
        await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
        'undefined'
      )

      // 2. Click footer Contact link -> MUST cross full-document boundary into a fresh /contact document
      //    (waitUntil: 'domcontentloaded' because l.js is intentionally held in-flight so window.load stays pending!)
      const contactLink = page.locator('footer a[href="/contact"]').first()
      await contactLink.waitFor({ state: 'visible' })
      await Promise.all([
        page.waitForURL((u) => u.pathname === '/contact', { waitUntil: 'domcontentloaded' }),
        contactLink.click(),
      ])
      await crispRequestedPromise

      // Confirm /contact is a fresh separate document (payment doc marker gone!)
      assert.equal(
        await page.evaluate(
          () => (window as unknown as { __paymentDocMarker?: string }).__paymentDocMarker
        ),
        undefined,
        `Leaving ${payPath} via footer Contact link MUST perform a full-document navigation`
      )

      // 3. Delay Back target document response by 210ms, trigger browser Back, and release in-flight l.js during the 210ms window!
      delayedBackPath = payPath
      const backUrlDone = page.waitForURL((u) => u.pathname === payPath, { waitUntil: 'load' })
      const backPromise = page.goBack({ waitUntil: 'load' })
      await page.waitForTimeout(50)
      releaseDelayedCrisp()
      delayGate = undefined
      await Promise.all([backPromise, backUrlDone])
      delayedBackPath = null
      await page.waitForTimeout(150)

      assert.equal(
        executedOnPaths.some((line) => line.includes(payPath)),
        false,
        `In-flight l.js MUST NEVER execute on ${payPath} during browser Back, saw: ${JSON.stringify(executedOnPaths)}`
      )
      const backDocState = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hasCrisp: typeof (window as unknown as { $crisp?: unknown }).$crisp !== 'undefined',
        hasWebsiteId:
          typeof (window as unknown as { CRISP_WEBSITE_ID?: unknown }).CRISP_WEBSITE_ID !==
          'undefined',
        scriptCount: document.querySelectorAll('script[data-d4u-crisp]').length,
      }))
      assert.deepEqual(backDocState, {
        pathname: payPath,
        hasCrisp: false,
        hasWebsiteId: false,
        scriptCount: 0,
      })

      // 4. Also verify programmatic pushState / replaceState leaving payment path forces a full-document transition
      await page.evaluate(() => {
        ;(window as unknown as { __paymentDocMarker?: string }).__paymentDocMarker = 'pay_doc_push'
      })
      await pushAcrossPaymentBoundary(page, '/contact')
      assert.equal(
        await page.evaluate(
          () => (window as unknown as { __paymentDocMarker?: string }).__paymentDocMarker
        ),
        undefined,
        `history.pushState leaving ${payPath} MUST cross a full-document boundary`
      )
    }

    assert.deepEqual(pageErrors, [])
  })

  it('R2-2 E2E: delayed pre-logout Provider GET /account/api/auth/session resolving or failing after Sign out NEVER re-binds User A or restores fingerprint', async (t) => {
    const alice = makeCustomer('cust_alice_r22', 'alice.r22@example.test', 'Alice', 'DelayedGet')
    let sessionCallCount = 0
    let activeSession: { authenticated: boolean; customer: Record<string, unknown> | null } = {
      authenticated: true,
      customer: alice,
    }
    let releaseFirstProviderGet!: () => void
    let firstProviderGetStarted!: () => void
    const firstProviderGetStartedPromise = new Promise<void>((r) => {
      firstProviderGetStarted = r
    })
    const firstProviderGetGate = new Promise<void>((r) => {
      releaseFirstProviderGet = r
    })

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: async () => {
          sessionCallCount += 1
          // Call #1 is on /. On /account/profile, AccountShell's GET fires first (#2)
          // and renders Alice + Sign out button; CrispChatProvider's GET fires after
          // /shop/api/runtime-config resolves (#3) -> hold #3 until after Sign out!
          if (sessionCallCount === 3) {
            firstProviderGetStarted()
            await firstProviderGetGate
            return { body: { authenticated: true, customer: alice } }
          }
          return { body: activeSession }
        },
      }
    )

    // Pre-seed Alice's persisted session via / so Crisp knows Alice was signed in
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.r22@example.test']])
      )
    })

    // Navigate to /account/profile: Provider GET (#2) is delayed while AccountShell GET (#3) renders Alice!
    await page.goto('/account/profile', { waitUntil: 'load' })
    await firstProviderGetStartedPromise
    const signOutBtn = page.getByRole('button', { name: /sign out/i }).first()
    await signOutBtn.waitFor({ state: 'visible' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)

    // Click Sign out while Provider's pre-logout GET is STILL in-flight!
    activeSession = { authenticated: false, customer: null }
    const logLenBeforeSignOut = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await signOutBtn.click()

    await page.waitForFunction(
      (start) => {
        const tail = ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start)
        return (
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])) &&
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:hide']))
        )
      },
      logLenBeforeSignOut
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1')),
      null
    )
    const logLenAfterSignOut = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )

    // Now release the delayed pre-logout GET returning Alice -> MUST be dropped completely!
    releaseFirstProviderGet()
    await page.waitForTimeout(200)
    const tailAfterStaleGet = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenAfterSignOut
    )
    assert.equal(
      tailAfterStaleGet.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.r22@example.test']])
      ),
      false,
      `Stale pre-logout GET must NEVER re-bind Alice: ${JSON.stringify(tailAfterStaleGet)}`
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1')),
      null,
      'Stale pre-logout GET must NEVER restore Alice fingerprint in localStorage'
    )
    assert.deepEqual(pageErrors, [])
  })

  it('R2-3 E2E: two-phase loader firing onload before draining $crisp keeps pr:true across immediate reload until SDK consumes session:reset', async (t) => {
    const alice = makeCustomer('cust_alice_r23', 'alice.r23@example.test', 'Alice', 'TwoPhase')
    let sessionMode: 'alice' | 'anon' = 'alice'
    let crispMode: 'normal' | 'fail' | 'two_phase_onload_only' = 'normal'

    const TWO_PHASE_ONLOAD_ONLY_SCRIPT = `
      (() => {
        // Simulates Crisp loader downloading & firing script.onload immediately while
        // deferring queue drain & session:loaded by 5s (never reached before reload).
        window.__crispTwoPhaseOnloadFired = true;
      })();
    `

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        failCrispScript: () => crispMode === 'fail',
        crispScriptBody: () =>
          crispMode === 'two_phase_onload_only'
            ? TWO_PHASE_ONLOAD_ONLY_SCRIPT
            : MOCK_CRISP_LJS_SCRIPT,
        sessionHandler: () =>
          sessionMode === 'alice'
            ? { body: { authenticated: true, customer: alice } }
            : { body: { authenticated: false, customer: null } },
      }
    )

    // 1. Bind Alice normally
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.r23@example.test']])
      )
    })

    // 2. Logout while l.js fails -> persists pr:true
    crispMode = 'fail'
    await page.goto('/account', { waitUntil: 'load' })
    await page.getByRole('button', { name: /sign out/i }).first().waitFor({ state: 'visible' })
    await page.waitForTimeout(100)
    sessionMode = 'anon'
    await page.getByRole('button', { name: /sign out/i }).first().click()
    await page.waitForURL((u) => u.pathname === '/account/login')
    assert.deepEqual(
      JSON.parse((await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1'))) ?? '{}'),
      { fp: null, pr: true }
    )

    // 3. Visit /contact with 2-phase loader: script.onload fires, queue NOT drained yet -> pr MUST STAY true!
    crispMode = 'two_phase_onload_only'
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(
      () => (window as unknown as { __crispTwoPhaseOnloadFired?: boolean }).__crispTwoPhaseOnloadFired === true
    )
    await page.waitForTimeout(100)
    assert.deepEqual(
      JSON.parse((await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1'))) ?? '{}'),
      { fp: null, pr: true },
      'script.onload alone MUST NOT clear pr:true before Crisp SDK actually consumes session:reset'
    )

    // 4. Reload immediately with real queue-draining SDK -> session:reset MUST STILL run before open, then pr clears!
    crispMode = 'normal'
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.getByTestId('contact-live-chat-card').click()
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open']))
    })
    const finalLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    const resetIdx = finalLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
    )
    const openIdx = finalLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open'])
    )
    assert.ok(
      resetIdx >= 0 && openIdx > resetIdx,
      `Reload after onload-only 2-phase load MUST still execute session:reset before chat:open: ${JSON.stringify(finalLog)}`
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1')),
      null,
      'pr clears cleanly once SDK drains queue and emits session:loaded'
    )
    assert.deepEqual(pageErrors, [])
  })

  it('P1-1 E2E: delayed /account/profile PATCH resolving after Sign out or switch to User B never re-binds User A or restores storage marker', async (t) => {
    const alice = makeCustomer('cust_alice_p11', 'alice.p11@example.test', 'Alice', 'Original')
    const bob = makeCustomer('cust_bob_p11', 'bob.p11@example.test', 'Bob', 'NewUser')
    let activeSession: { authenticated: boolean; customer: Record<string, unknown> | null } = {
      authenticated: true,
      customer: alice,
    }
    let releasePatch!: () => void
    let patchStarted!: () => void
    let patchStartedPromise = new Promise<void>((r) => {
      patchStarted = r
    })
    let patchGate = new Promise<void>((r) => {
      releasePatch = r
    })

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ body: activeSession }),
        profilePatchHandler: async (body) => {
          patchStarted()
          await patchGate
          return {
            status: 200,
            body: {
              ...alice,
              first_name: typeof body.first_name === 'string' ? body.first_name : alice.first_name,
            },
          }
        },
      }
    )

    // Case 1: Delayed PATCH + Sign out
    await page.goto('/account/profile', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.p11@example.test']])
      )
    })

    const firstNameInput = page.locator('input#profile-first-name, input[name="first_name"], input[value="Alice"]').first()
    await firstNameInput.waitFor({ state: 'visible' })
    await firstNameInput.fill('AliceDelayed')
    await page.getByRole('button', { name: /save changes|save profile/i }).first().click()
    await patchStartedPromise

    // Click Sign out while PATCH is still in-flight
    activeSession = { authenticated: false, customer: null }
    const logLenBeforeSignOut = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await page.getByRole('button', { name: /sign out/i }).first().click()
    await page.waitForFunction(
      (start) => {
        const tail = ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start)
        return (
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])) &&
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:hide']))
        )
      },
      logLenBeforeSignOut
    )
    const logLenAfterSignOut = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )

    // Release delayed PATCH for Alice -> ZERO new Crisp commands & storage remains clean!
    releasePatch()
    await page.waitForTimeout(150)
    const tailAfterLatePatch = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenAfterSignOut
    )
    assert.deepEqual(
      tailAfterLatePatch,
      [],
      `Delayed PATCH after logout must emit ZERO Crisp commands, got ${JSON.stringify(tailAfterLatePatch)}`
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1')),
      null
    )

    // Case 2: Delayed PATCH + Account switch to Bob
    activeSession = { authenticated: true, customer: alice }
    patchStartedPromise = new Promise<void>((r) => {
      patchStarted = r
    })
    patchGate = new Promise<void>((r) => {
      releasePatch = r
    })

    await page.goto('/account/profile', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.p11@example.test']])
      )
    })
    const firstNameInput2 = page.locator('input#profile-first-name, input[name="first_name"], input[value="Alice"]').first()
    await firstNameInput2.fill('AliceStaleSwitch')
    await page.getByRole('button', { name: /save changes|save profile/i }).first().click()
    await patchStartedPromise

    // Simulate external session switch to Bob while PATCH is still in-flight
    activeSession = { authenticated: true, customer: bob }
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('d4u-session-changed', {
          detail: { senderId: 'other-tab', eventId: 'evt-switch-to-bob' },
        })
      )
    })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['bob.p11@example.test']])
      )
    })
    const logLenAfterBob = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )

    // Release delayed PATCH for Alice -> MUST NOT emit Alice commands or overwrite Bob!
    releasePatch()
    await page.waitForTimeout(150)
    const tailAfterLatePatchB = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenAfterBob
    )
    assert.deepEqual(
      tailAfterLatePatchB,
      [],
      `Delayed PATCH after switch to Bob must emit ZERO Crisp commands, got ${JSON.stringify(tailAfterLatePatchB)}`
    )
    assert.deepEqual(pageErrors, [])
  })

  it('P1-2 E2E: cross-document A->B reset, slow anonymous deferred open, probe failure fail-closed, and l.js failure on logout + reload recovery', async (t) => {
    const alice = makeCustomer('cust_alice_p12', 'alice.p12@example.test', 'Alice', 'Sterling')
    const bob = makeCustomer('cust_bob_p12', 'bob.p12@example.test', 'Bob', 'Mercer')

    let failCrisp = false
    let sessionGate: Promise<void> | undefined
    let sessionMode: 'alice' | 'bob' | 'anon' | 'error' = 'alice'

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        failCrispScript: () => failCrisp,
        sessionHandler: async () => {
          if (sessionGate) await sessionGate
          if (sessionMode === 'error') {
            return { status: 500, body: { code: 'SERVER_ERROR' } }
          }
          if (sessionMode === 'alice') {
            return { body: { authenticated: true, customer: alice } }
          }
          if (sessionMode === 'bob') {
            return { body: { authenticated: true, customer: bob } }
          }
          return { body: { authenticated: false, customer: null } }
        },
      }
    )

    // 1. Sync Alice on /
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.p12@example.test']])
      )
    })

    // 2. Cross-document A -> B: full page navigation directly to /contact returning Bob -> MUST reset BEFORE binding Bob!
    sessionMode = 'bob'
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['bob.p12@example.test']])
      )
    })
    const crossDocBobLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    const resetIdx = crossDocBobLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
    )
    const bobEmailIdx = crossDocBobLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['bob.p12@example.test']])
    )
    assert.ok(
      resetIdx >= 0 && bobEmailIdx > resetIdx,
      `Cross-document A->B must run session:reset before binding Bob: ${JSON.stringify(crossDocBobLog)}`
    )

    // 3. Slow anonymous probe with prior Bob marker + click Live Chat -> strict order: reset -> hide -> show -> open!
    let releaseSlowAnon!: () => void
    sessionGate = new Promise<void>((r) => {
      releaseSlowAnon = r
    })
    sessionMode = 'anon'
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.getByTestId('contact-live-chat-card').click()
    await page.waitForTimeout(80)
    // While probe is still in-flight, chat:open MUST NOT have been pushed yet!
    const beforeReleaseLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    assert.equal(
      beforeReleaseLog.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open'])),
      false,
      'Must not open prior customer chat before anonymous session probe settles'
    )
    releaseSlowAnon()
    sessionGate = undefined
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open']))
    })
    const slowAnonLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    assert.deepEqual(
      slowAnonLog.slice(-4),
      [
        ['do', 'session:reset', [false]],
        ['do', 'chat:hide'],
        ['do', 'chat:show'],
        ['do', 'chat:open'],
      ],
      `Expected strict reset->hide->show->open order, got ${JSON.stringify(slowAnonLog)}`
    )

    // 4. Probe 500 failure with prior Alice marker -> fails closed with session:reset + chat:hide!
    sessionMode = 'alice'
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.p12@example.test']])
      )
    })
    sessionMode = 'error'
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
      )
    })

    // 5. l.js fails on /account before Sign out -> next anonymous reload restores l.js and STILL runs session:reset!
    sessionMode = 'alice'
    failCrisp = false
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.p12@example.test']])
      )
    })

    failCrisp = true
    await page.goto('/account', { waitUntil: 'load' })
    await page.getByRole('button', { name: /sign out/i }).first().waitFor({ state: 'visible' })
    await page.waitForTimeout(100)
    sessionMode = 'anon'
    await page.getByRole('button', { name: /sign out/i }).first().click()
    await page.waitForURL((u) => u.pathname === '/account/login')

    const persistedAfterFailedScriptLogout = await page.evaluate(() =>
      window.localStorage.getItem('d4u_crisp_session_v1')
    )
    assert.deepEqual(
      JSON.parse(persistedAfterFailedScriptLogout ?? '{}'),
      { fp: null, pr: true },
      'pendingReset must survive when l.js failed during logout'
    )

    // Next anonymous full-page visit with l.js restored -> runs session:reset before open and clears pr!
    failCrisp = false
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.getByTestId('contact-live-chat-card').click()
    const recoveredLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    const recResetIdx = recoveredLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
    )
    const recOpenIdx = recoveredLog.findIndex(
      (c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open'])
    )
    assert.ok(
      recResetIdx >= 0 && recOpenIdx > recResetIdx,
      `Reload after failed-script logout must run session:reset before opening chat: ${JSON.stringify(recoveredLog)}`
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_session_v1')),
      null
    )
    assert.deepEqual(pageErrors, [])
  })

  it('P1-3 E2E (2-Tab / 3-Tab): cross-tab logout isolates active Crisp tab immediately and keeps /pay* tab clean with 0 probes before re-verifying on /contact', async (t) => {
    const alice = makeCustomer('cust_alice_2tab', 'alice.2tab@example.test', 'Alice', 'TwoTab')
    let activeSession: { authenticated: boolean; customer: Record<string, unknown> | null } = {
      authenticated: true,
      customer: alice,
    }
    const tab1SessionProbes: string[] = []

    const { context, page: tab1, pageErrors: tab1Errors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ body: activeSession }),
        onSessionProbe: (p) => tab1SessionProbes.push(p),
      }
    )

    const tab2 = await context.newPage()
    const tab2Errors: string[] = []
    tab2.on('pageerror', (err) => tab2Errors.push(err.message))
    await installPageRoutes(tab2, enabledApp.origin, {
      sessionHandler: () => ({ body: activeSession }),
    })

    const tab3 = await context.newPage()
    const tab3Errors: string[] = []
    tab3.on('pageerror', (err) => tab3Errors.push(err.message))
    await installPageRoutes(tab3, enabledApp.origin, {
      sessionHandler: () => ({ body: activeSession }),
    })

    // 1. Tab 1 syncs Alice on /contact and crosses hard boundary onto clean Crisp-free /pay/inv_2tab
    await tab1.goto('/contact', { waitUntil: 'load' })
    await tab1.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.2tab@example.test']])
      )
    })
    await pushAcrossPaymentBoundary(tab1, '/pay/inv_2tab')
    assert.equal(
      await tab1.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )

    // 2. Tab 3 sits on /cart (allowed route with active Crisp synced to Alice)
    await tab3.goto('/cart', { waitUntil: 'load' })
    await tab3.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.2tab@example.test']])
      )
    })
    const tab3LogBeforeSignOut = await tab3.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    const probesBeforeSignOut = tab1SessionProbes.length

    // 3. Tab 2 opens /account and clicks Sign out
    await tab2.goto('/account', { waitUntil: 'load' })
    await tab2.getByRole('button', { name: /sign out/i }).first().waitFor({ state: 'visible' })
    activeSession = { authenticated: false, customer: null }
    await tab2.getByRole('button', { name: /sign out/i }).first().click()
    await tab2.waitForURL((u) => u.pathname === '/account/login')

    // 4. Tab 3 (active Crisp tab) immediately resets & hides Crisp; Tab 1 on /pay/* makes 0 session probes!
    await tab3.waitForFunction(
      (start) => {
        const tail = ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start)
        return (
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])) &&
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:hide']))
        )
      },
      tab3LogBeforeSignOut
    )
    assert.equal(
      tab1SessionProbes.length,
      probesBeforeSignOut,
      'Tab 1 on /pay/* must make ZERO network session probes when cross-tab sign-out arrives'
    )

    // 5. Tab 1 returns via /pay/return -> /contact -> probes /account/api/auth/session cleanly as anonymous!
    await tab1.evaluate(() => {
      window.history.pushState(null, '', '/pay/return')
    })
    await tab1.waitForTimeout(60)
    assert.equal(tab1SessionProbes.length, probesBeforeSignOut)

    await tab1.goto('/contact', { waitUntil: 'load' })
    await tab1.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    assert.ok(
      tab1SessionProbes.length > probesBeforeSignOut,
      'Returning from /pay/* to /contact after cross-tab logout MUST re-probe /account/api/auth/session'
    )
    const beforeContactOpen = await tab1.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await tab1.getByTestId('contact-live-chat-card').click()
    await tab1.waitForFunction(
      (start) => {
        const tail = ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start)
        return (
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:show'])) &&
          tail.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open']))
        )
      },
      beforeContactOpen
    )

    assert.deepEqual(tab1Errors, [])
    assert.deepEqual(tab2Errors, [])
    assert.deepEqual(tab3Errors, [])
  })

  it('P2-2 E2E: l.js load failure shows fallback hint, performs bounded retries (max 3), and keeps contact menu open on SMS/WhatsApp/Call when exhausted', async (t) => {
    const crispRequests: string[] = []
    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        failCrispScript: () => true,
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
        onCrispRequest: (u) => crispRequests.push(u),
      }
    )

    await page.goto('/contact', { waitUntil: 'load' })
    await page.getByTestId('contact-live-chat-fallback').waitFor({ state: 'visible' })
    assert.equal(crispRequests.length, 1)

    // Open floating contact menu -> sees fallback hint, clicking retries attempt #2
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-live-chat-fallback').waitFor({ state: 'visible' })
    await page.getByTestId('floating-contact-channel-live-chat').click()
    await page.waitForTimeout(100)
    assert.equal(crispRequests.length, 2)

    // Re-open menu -> retry attempt #3 (final allowed attempt)
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-channel-live-chat').click()
    await page.waitForTimeout(100)
    assert.equal(crispRequests.length, 3)

    // Re-open menu -> retries exhausted: clicking Live Chat keeps popover OPEN with fallback hint & SMS/WhatsApp/Call accessible!
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-live-chat-fallback').waitFor({ state: 'visible' })
    await page.getByTestId('floating-contact-channel-live-chat').click()
    await page.waitForTimeout(100)
    assert.equal(crispRequests.length, 3, 'Must cap script retries at 3 attempts')
    assert.equal(
      await page.getByTestId('floating-contact-panel').isVisible(),
      true,
      'Contact panel must remain open on SMS/WhatsApp/Call once Live Chat retries are exhausted'
    )
    assert.deepEqual(pageErrors, [])
  })

  it('renders Live Chat at #1 cleanly on 390x844 mobile (floating contact menu + unread badge + custom PDP anchored menu) with zero horizontal overflow', async (t) => {
    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 390, height: 844 },
      {
        sessionHandler: () => ({ body: { authenticated: false, customer: null } }),
      }
    )

    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.evaluate(() => {
      ;(window as unknown as { __crispEmit: (ev: string) => void }).__crispEmit('message:received')
    })
    const unreadDot = page.getByTestId('floating-contact-unread-dot')
    await unreadDot.waitFor({ state: 'visible' })
    assert.equal(await unreadDot.textContent(), '1')

    await page.getByTestId('floating-contact-trigger').click()
    const mobilePanel = page.getByTestId('floating-contact-panel')
    await mobilePanel.waitFor({ state: 'visible' })
    const liveBox = await page.getByTestId('floating-contact-channel-live-chat').boundingBox()
    const smsBox = await page.getByTestId('floating-contact-channel-sms').boundingBox()
    const panelBox = await mobilePanel.boundingBox()
    assert.ok(liveBox && smsBox && panelBox)
    assert.ok(liveBox.y + liveBox.height <= smsBox.y + 2)
    assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= 390)
    const homeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
    assert.ok(homeOverflow <= 1, `Expected zero overflow on 390px home, got ${homeOverflow}px`)

    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    const pdpPanel = page.getByTestId('pdp-custom-quote-panel')
    await pdpPanel.waitFor({ state: 'visible' })
    const pdpLiveBox = await page.getByTestId('pdp-custom-quote-channel-live-chat').boundingBox()
    const pdpSmsBox = await page.getByTestId('pdp-custom-quote-channel-sms').boundingBox()
    const pdpPanelBox = await pdpPanel.boundingBox()
    assert.ok(pdpLiveBox && pdpSmsBox && pdpPanelBox)
    assert.ok(pdpLiveBox.y + pdpLiveBox.height <= pdpSmsBox.y + 2)
    assert.ok(pdpPanelBox.x >= 0 && pdpPanelBox.x + pdpPanelBox.width <= 390)
    const pdpOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
    assert.ok(pdpOverflow <= 1, `Expected zero overflow on 390px custom PDP, got ${pdpOverflow}px`)
    assert.deepEqual(pageErrors, [])
  })
})
