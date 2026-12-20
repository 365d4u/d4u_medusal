import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { logoutAccount } from '../src/lib/account-api.ts'
import {
  CRISP_AUTH_MARKER_STORAGE_KEY,
  CRISP_SCRIPT_ATTR,
  CRISP_SCRIPT_ID,
  CRISP_SCRIPT_URL,
  bootstrapCrisp,
  formatCrispCustomerEmail,
  formatCrispCustomerNickname,
  getCrispUiSnapshot,
  hideCrispForExcludedRoute,
  injectCrispScript,
  isCrispConfigured,
  isCrispEnabledForPath,
  isCrispExcludedRoute,
  isValidCrispWebsiteId,
  openCrispChat,
  parseCrispWebsiteId,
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

function createFakeCrispDom(initialPathname = '/') {
  const scripts: Array<CrispScriptElementLike & { attrs: Record<string, string> }> = []
  const storage = new Map<string, string>()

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
        scripts.push(node as CrispScriptElementLike & { attrs: Record<string, string> })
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
      return {
        id: '',
        src: '',
        async: false,
        referrerPolicy: '',
        attrs,
        setAttribute(name: string, value: string) {
          attrs[name] = value
        },
      }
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

  return { win, doc, scripts, storage, getQueue, emitCrispEvent }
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

describe('Item 300: Crisp Live Chat unit logic, route scope, identity sync & source guards', () => {
  it('validates strict 36-char UUID NEXT_PUBLIC_CRISP_WEBSITE_ID and fails closed when blank/invalid', () => {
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
  })

  it('enforces exact route scope (enabled on public, /checkout, /account/*, /pay/[token]; skipped on /pay/callback, /pay/return, /payit/*)', () => {
    const enabledEnv = { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID }
    const disabledEnv = { NEXT_PUBLIC_CRISP_WEBSITE_ID: '' }

    const allowedRoutes = [
      '/',
      '/shop',
      '/product-category/chain',
      '/product/custom-diamond-pendant',
      '/blog',
      '/contact',
      '/faqs',
      '/shipping-policy',
      '/checkout',
      '/checkout/success',
      '/account',
      '/account/orders',
      '/account/custom-orders',
      '/account/login',
      '/pay/inv_abc123',
      '/pay/card_xyz789',
    ]
    for (const route of allowedRoutes) {
      assert.equal(isCrispExcludedRoute(route), false, `Route should be allowed: ${route}`)
      assert.equal(isCrispEnabledForPath(route, enabledEnv), true, `Enabled on ${route}`)
      assert.equal(isCrispEnabledForPath(route, disabledEnv), false, `Disabled without env on ${route}`)
    }

    const excludedRoutes = [
      '/pay/callback',
      '/pay/callback/',
      '/pay/callback?token=abc',
      '/pay/callback/ocean',
      '/pay/return',
      '/pay/return/',
      '/pay/return?card_token=ct_1&code=123',
      '/payit',
      '/payit/legacy-token',
      '/checkout/callback',
      '/checkout/return',
    ]
    for (const route of excludedRoutes) {
      assert.equal(isCrispExcludedRoute(route), true, `Route must be excluded: ${route}`)
      assert.equal(isCrispEnabledForPath(route, enabledEnv), false, `Must stay disabled on ${route}`)
    }

    // Anonymous payment routes NEVER probe /account/api/auth/session
    assert.equal(shouldProbeCustomerSessionForCrisp('/pay/inv_abc123'), false)
    assert.equal(shouldProbeCustomerSessionForCrisp('/pay'), false)
    assert.equal(shouldProbeCustomerSessionForCrisp('/pay/return'), false)
    assert.equal(shouldProbeCustomerSessionForCrisp('/pay/callback'), false)
    assert.equal(shouldProbeCustomerSessionForCrisp('/payit/legacy'), false)
    assert.equal(shouldProbeCustomerSessionForCrisp('/checkout/return'), false)

    // Storefront, checkout, and account routes MAY sync signed-in customer session
    assert.equal(shouldProbeCustomerSessionForCrisp('/'), true)
    assert.equal(shouldProbeCustomerSessionForCrisp('/product/custom-diamond-pendant'), true)
    assert.equal(shouldProbeCustomerSessionForCrisp('/checkout'), true)
    assert.equal(shouldProbeCustomerSessionForCrisp('/account/orders'), true)
  })

  it('bootstraps Scheme A bubble suppression, deduplicates script injection, handles unread badges, and queues pre-load open', () => {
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

    const initialCmds = dom.getQueue()
    assert.deepEqual(initialCmds[0], ['safe', true])
    assert.deepEqual(initialCmds[1], ['do', 'chat:hide'])
    assert.deepEqual(
      initialCmds.filter((c) => c[0] === 'on').map((c) => c[1]),
      ['session:loaded', 'chat:opened', 'chat:closed', 'message:received']
    )

    // session:loaded while closed reinforces chat:hide
    const lenBeforeLoaded = dom.getQueue().length
    dom.emitCrispEvent('session:loaded')
    assert.deepEqual(dom.getQueue().slice(lenBeforeLoaded), [['do', 'chat:hide']])

    // Incoming message while closed increments unread count & notifies subscribers
    let notifications = 0
    const unsub = subscribeCrispUiState(() => {
      notifications += 1
    })
    dom.emitCrispEvent('message:received')
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 1)
    assert.equal(notifications, 1)
    dom.emitCrispEvent('message:received')
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 2)
    assert.equal(notifications, 2)

    // openCrispChat() clears unread count and queues chat:show + chat:open
    const lenBeforeOpen = dom.getQueue().length
    assert.equal(openCrispChat(overrides), true)
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 0)
    assert.deepEqual(dom.getQueue().slice(lenBeforeOpen), [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])

    // Firing chat:opened prevents incoming messages from incrementing unread count
    dom.emitCrispEvent('chat:opened')
    assert.equal(getCrispUiSnapshot(overrides).chatOpen, true)
    dom.emitCrispEvent('message:received')
    assert.equal(getCrispUiSnapshot(overrides).unreadCount, 0)

    // Firing chat:closed re-queues chat:hide so native bubble stays suppressed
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

    // Pre-load openCrispChat(): session:loaded MUST NOT re-hide pending open chat
    const preLoadDom = createFakeCrispDom('/shop')
    const preLoadOverrides = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => preLoadDom.win,
      getDocument: () => preLoadDom.doc,
    }
    assert.equal(openCrispChat(preLoadOverrides), true)
    const lenAfterPreOpen = preLoadDom.getQueue().length
    preLoadDom.emitCrispEvent('session:loaded')
    assert.equal(
      preLoadDom.getQueue().length,
      lenAfterPreOpen,
      'session:loaded must not push chat:hide when user already clicked Live Chat before l.js finished loading'
    )
    resetCrispRuntimeForTests(preLoadOverrides)
  })

  it('syncs customer email & nickname with deduplication, account-switch isolation, and logout reset', async () => {
    assert.equal(formatCrispCustomerEmail('  Alice@Example.COM '), 'alice@example.com')
    assert.equal(formatCrispCustomerEmail('not-an-email'), null)
    assert.equal(
      formatCrispCustomerNickname({ first_name: '  Alice ', last_name: ' Wonder ' }),
      'Alice Wonder'
    )
    assert.equal(
      formatCrispCustomerNickname({ first_name: null, last_name: '' }),
      null
    )

    const dom = createFakeCrispDom('/account')
    const overrides = {
      env: { NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID },
      getWindow: () => dom.win,
      getDocument: () => dom.doc,
    }

    bootstrapCrisp(SYNTHETIC_CRISP_WEBSITE_ID, overrides)

    // Anonymous visitor (never authenticated): sync(null) must NOT wipe anonymous chat
    const lenBeforeAnon = dom.getQueue().length
    assert.equal(syncCrispCustomerIdentity(null, overrides), false)
    assert.equal(dom.getQueue().length, lenBeforeAnon)

    // User A signs in -> pushes email & nickname
    const lenBeforeUserA = dom.getQueue().length
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'Alice@Example.test', first_name: 'Alice', last_name: 'Wonder' },
        overrides
      ),
      true
    )
    assert.deepEqual(dom.getQueue().slice(lenBeforeUserA), [
      ['set', 'user:email', ['alice@example.test']],
      ['set', 'user:nickname', ['Alice Wonder']],
    ])
    assert.equal(dom.storage.get(CRISP_AUTH_MARKER_STORAGE_KEY), '1')

    // Re-render / identical repeat sync -> 0 duplicate $crisp.push calls
    const lenAfterUserA = dom.getQueue().length
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'alice@example.test', first_name: 'Alice', last_name: 'Wonder' },
        overrides
      ),
      false
    )
    assert.equal(dom.getQueue().length, lenAfterUserA)

    // Profile name update for same customer -> updates nickname only, NO session:reset
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'alice@example.test', first_name: 'Alice', last_name: 'Smith' },
        overrides
      ),
      true
    )
    assert.deepEqual(dom.getQueue().slice(lenAfterUserA), [
      ['set', 'user:nickname', ['Alice Smith']],
    ])

    // Direct User A -> User B switch on shared browser -> resets User A first, then binds User B
    const lenBeforeSwitch = dom.getQueue().length
    assert.equal(
      syncCrispCustomerIdentity(
        { email: 'bob@example.test', first_name: null, last_name: null },
        overrides
      ),
      true
    )
    assert.deepEqual(dom.getQueue().slice(lenBeforeSwitch), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
      ['set', 'user:email', ['bob@example.test']],
    ])

    // Sign out -> session:reset without reload + chat:hide + marker cleared
    const lenBeforeLogout = dom.getQueue().length
    assert.equal(syncCrispCustomerIdentity(null, overrides), true)
    assert.deepEqual(dom.getQueue().slice(lenBeforeLogout), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
    ])
    assert.equal(dom.storage.get(CRISP_AUTH_MARKER_STORAGE_KEY), undefined)

    // Second logout / unauthenticated probe -> no redundant session:reset
    const lenAfterLogout = dom.getQueue().length
    assert.equal(syncCrispCustomerIdentity(null, overrides), false)
    assert.equal(dom.getQueue().length, lenAfterLogout)

    // Cross-reload logout recovery: persisted auth marker triggers session:reset on fresh page
    resetCrispRuntimeForTests(overrides)
    dom.storage.set(CRISP_AUTH_MARKER_STORAGE_KEY, '1')
    bootstrapCrisp(SYNTHETIC_CRISP_WEBSITE_ID, overrides)
    const lenBeforeReloadReset = dom.getQueue().length
    assert.equal(syncCrispCustomerIdentity(null, overrides), true)
    assert.deepEqual(dom.getQueue().slice(lenBeforeReloadReset), [
      ['do', 'session:reset', [false]],
      ['do', 'chat:hide'],
    ])
    assert.equal(dom.storage.get(CRISP_AUTH_MARKER_STORAGE_KEY), undefined)

    // Verify logoutAccount() in account-api.ts synchronously triggers Crisp reset when bootstrapped
    const prevGlobalWin = (globalThis as { window?: unknown }).window
    try {
      const globalDom = createFakeCrispDom('/account/profile')
      ;(globalThis as { window?: unknown }).window = globalDom.win
      bootstrapCrisp(SYNTHETIC_CRISP_WEBSITE_ID)
      syncCrispCustomerIdentity({ email: 'carol@example.test', first_name: 'Carol', last_name: null })
      const lenBeforeApiLogout = globalDom.getQueue().length

      const fakeFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({ ok: true, local_cleared: true, remote_revoked: true, revoked_count: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )

      const res = await logoutAccount({ all_devices: false }, fakeFetch)
      assert.equal(res.ok, true)
      assert.deepEqual(globalDom.getQueue().slice(lenBeforeApiLogout), [
        ['do', 'session:reset', [false]],
        ['do', 'chat:hide'],
      ])
      resetCrispRuntimeForTests()
    } finally {
      if (prevGlobalWin === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevGlobalWin
      }
    }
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

      // CRITICAL GUARDRAIL: never write session:segments anywhere in apps/web/src
      assert.equal(
        src.includes('session:segments'),
        false,
        `Forbidden Crisp session:segments reference found in ${rel}`
      )
      // Never push session:data anywhere in apps/web/src
      assert.equal(
        src.includes('session:data'),
        false,
        `Forbidden Crisp session:data reference found in ${rel}`
      )
    }

    // Crisp & contact files: zero hardcoded UUIDs, zero backdrop-blur/backdrop-filter, zero location.href/search reads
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
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never introduce backdrop-blur or backdrop-filter`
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

    // Customer-facing UI components must not leak internal dev jargon ("Crisp", "Scheme A", "SDK")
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

describe('Item 300: Production Next.js & Playwright Chromium Crisp Live Chat E2E', () => {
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
    const pathname = url.split('?', 1)[0] ?? '/'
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

  async function openConfiguredPage(
    t: TestContext,
    origin: string,
    viewport: { width: number; height: number } = { width: 1440, height: 900 },
    options: {
      delayCrispGate?: Promise<void>
      sessionHandler?: () => { authenticated: boolean; customer: Record<string, unknown> | null }
      onCrispRequest?: (url: string) => void
      onSessionProbe?: (path: string) => void
    } = {}
  ): Promise<{ page: Page; pageErrors: string[] }> {
    const context = await browser.newContext({
      baseURL: origin,
      viewport,
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (url.startsWith('https://client.crisp.chat/')) {
        options.onCrispRequest?.(url)
        if (options.delayCrispGate) {
          await options.delayCrispGate
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: MOCK_CRISP_LJS_SCRIPT,
        })
        return
      }
      if (url.startsWith(origin)) {
        const parsed = new URL(url)
        if (parsed.pathname === '/account/api/auth/session') {
          options.onSessionProbe?.(parsed.pathname)
          if (options.sessionHandler) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(options.sessionHandler()),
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
        await route.continue()
        return
      }
      await route.abort()
    })

    t.after(async () => {
      await context.close()
    })

    return { page, pageErrors }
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

    // Home page
    await page.goto('/', { waitUntil: 'load' })
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor({ state: 'visible' })
    await trigger.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-channel-live-chat').count(), 0)
    assert.equal(await page.getByTestId('floating-contact-channel-sms').count(), 1)
    assert.equal(await page.getByTestId('floating-contact-channel-whatsapp').count(), 1)
    assert.equal(await page.getByTestId('floating-contact-channel-phone').count(), 1)

    // Custom PDP anchored quote menu
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-live-chat').count(), 0)
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-sms').count(), 1)

    // /contact page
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

  it('configured Crisp loads once, suppresses native bubble, places Live Chat #1 in floating menu & custom PDP quote menu & /contact, and handles chat:closed + message:received unread indicator', async (t) => {
    const crispRequests: string[] = []
    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ authenticated: false, customer: null }),
        onCrispRequest: (u) => crispRequests.push(u),
      }
    )

    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)

    assert.deepEqual(crispRequests, [CRISP_SCRIPT_URL])
    const bootCheck = await page.evaluate(() => {
      const w = window as unknown as {
        __crispWebsiteIdAtBoot?: string
        __crispLog?: unknown[]
      }
      const script = document.getElementById('d4u-crisp-script') as HTMLScriptElement | null
      return {
        websiteId: w.__crispWebsiteIdAtBoot,
        log: w.__crispLog ?? [],
        referrerPolicy: script?.referrerPolicy,
      }
    })
    assert.equal(bootCheck.websiteId, SYNTHETIC_CRISP_WEBSITE_ID)
    assert.equal(bootCheck.referrerPolicy, 'no-referrer')
    assert.deepEqual(bootCheck.log[0], ['safe', true])
    assert.deepEqual(bootCheck.log[1], ['do', 'chat:hide'])
    assert.equal(JSON.stringify(bootCheck.log).includes('session:segments'), false)
    assert.equal(JSON.stringify(bootCheck.log).includes('session:data'), false)

    // Floating contact menu: Live Chat at #1 slot strictly above SMS / WhatsApp / Call
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor({ state: 'visible' })
    await trigger.click()
    const floatingPanel = page.getByTestId('floating-contact-panel')
    await floatingPanel.waitFor({ state: 'visible' })
    const floatingPanelText = (await floatingPanel.innerText()) || ''
    assert.ok(floatingPanelText.includes('Live Chat'))
    assert.ok(floatingPanelText.includes('Instant concierge reply'))
    assert.equal(/\b(?:crisp|scheme\s*a|sdk)\b/i.test(floatingPanelText), false)

    const liveChatBtn = page.getByTestId('floating-contact-channel-live-chat')
    const smsLink = page.getByTestId('floating-contact-channel-sms')
    await liveChatBtn.waitFor({ state: 'visible' })
    const liveChatBox = await liveChatBtn.boundingBox()
    const smsBox = await smsLink.boundingBox()
    assert.ok(liveChatBox && smsBox)
    assert.ok(
      liveChatBox.y + liveChatBox.height <= smsBox.y + 2,
      `Live Chat must appear above SMS: liveChat=${JSON.stringify(liveChatBox)}, sms=${JSON.stringify(smsBox)}`
    )

    // Clicking Live Chat closes floating popover and queues chat:show + chat:open
    const logLenBeforeOpen = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await liveChatBtn.click()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    const openDelta = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenBeforeOpen
    )
    assert.deepEqual(openDelta, [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])

    // chat:opened -> chat:closed re-queues chat:hide
    const logLenBeforeClose = await page.evaluate(() => {
      const w = window as unknown as {
        __crispEmit: (ev: string) => void
        __crispLog: unknown[]
      }
      w.__crispEmit('chat:opened')
      const beforeClose = w.__crispLog.length
      w.__crispEmit('chat:closed')
      return w.__crispLog.slice(beforeClose)
    })
    assert.deepEqual(logLenBeforeClose, [['do', 'chat:hide']])

    // Incoming message while closed shows unread indicator on floating trigger AND inside menu
    assert.equal(await page.getByTestId('floating-contact-unread-dot').count(), 0)
    await page.evaluate(() => {
      ;(window as unknown as { __crispEmit: (ev: string) => void }).__crispEmit('message:received')
    })
    const unreadDot = page.getByTestId('floating-contact-unread-dot')
    await unreadDot.waitFor({ state: 'visible' })
    assert.equal(await unreadDot.textContent(), '1')

    await trigger.click()
    await page.getByTestId('floating-contact-live-chat-unread').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-live-chat-unread').textContent(), '1')

    // Clicking Live Chat clears unread dot
    await page.getByTestId('floating-contact-channel-live-chat').click()
    assert.equal(await page.getByTestId('floating-contact-unread-dot').count(), 0)

    // SPA-navigate to /contact -> script still loaded only once, Start Live Chat card works
    await trigger.click()
    await page.getByTestId('floating-contact-more-options').click()
    await page.waitForURL((u) => u.pathname === '/contact')
    const contactLiveCard = page.getByTestId('contact-live-chat-card')
    await contactLiveCard.waitFor({ state: 'visible' })
    const logLenBeforeContactClick = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await contactLiveCard.click()
    const contactDelta = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenBeforeContactClick
    )
    assert.deepEqual(contactDelta, [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])
    assert.equal(crispRequests.length, 1, 'Crisp script must never double-load on SPA navigation')

    // Custom PDP: Request a Custom Quote anchored popover ALSO displays Live Chat at #1
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })

    const pdpLiveChat = page.getByTestId('pdp-custom-quote-channel-live-chat')
    const pdpSms = page.getByTestId('pdp-custom-quote-channel-sms')
    await pdpLiveChat.waitFor({ state: 'visible' })
    const pdpLiveBox = await pdpLiveChat.boundingBox()
    const pdpSmsBox = await pdpSms.boundingBox()
    assert.ok(pdpLiveBox && pdpSmsBox)
    assert.ok(pdpLiveBox.y + pdpLiveBox.height <= pdpSmsBox.y + 2)

    const logLenBeforePdpClick = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    await pdpLiveChat.click()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )
    const pdpDelta = await page.evaluate(
      (start) => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start),
      logLenBeforePdpClick
    )
    assert.deepEqual(pdpDelta, [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])
    assert.deepEqual(pageErrors, [])
  })

  it('queues openCrispChat() before l.js finishes loading and keeps chat open on session:loaded', async (t) => {
    let releaseCrisp!: () => void
    const delayCrispGate = new Promise<void>((resolve) => {
      releaseCrisp = resolve
    })

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        delayCrispGate,
        sessionHandler: () => ({ authenticated: false, customer: null }),
      }
    )

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor({ state: 'visible' })
    await trigger.click()
    await page.getByTestId('floating-contact-channel-live-chat').click()

    // Before l.js arrives, chat:show + chat:open are already queued in window.$crisp
    const preLoadQueue = await page.evaluate(() => {
      const q = (window as unknown as { $crisp?: unknown[] }).$crisp
      return Array.isArray(q)
        ? q.map((item) => (Array.isArray(item) && item[0] === 'on' ? [item[0], item[1], '[fn]'] : item))
        : []
    })
    assert.ok(
      preLoadQueue.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:show'])) &&
        preLoadQueue.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:open'])),
      `Expected chat:show + chat:open queued pre-load, got ${JSON.stringify(preLoadQueue)}`
    )

    // Now release l.js -> replays queued open commands and session:loaded does NOT re-hide
    releaseCrisp()
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.waitForTimeout(50)
    const finalLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    assert.deepEqual(finalLog.slice(-2), [
      ['do', 'chat:show'],
      ['do', 'chat:open'],
    ])
    assert.deepEqual(pageErrors, [])
  })

  it('loads on /checkout and /pay/[token] with zero token leaks & zero session probes on /pay/[token], and skips /pay/return, /pay/callback, /payit/*', async (t) => {
    const crispRequests: string[] = []
    const sessionProbes: string[] = []

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => ({ authenticated: false, customer: null }),
        onCrispRequest: (u) => crispRequests.push(u),
        onSessionProbe: (p) => sessionProbes.push(p),
      }
    )

    // 1. /checkout loads Crisp once and immediately hides native bubble
    await page.goto('/checkout', { waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    assert.equal(crispRequests.length, 1)

    // 2. /pay/[token] with sensitive tokens in URL: loads Crisp with chat:hide, 0 session probes, 0 leaked tokens
    crispRequests.length = 0
    sessionProbes.length = 0
    await page.goto(
      '/pay/card_secret_tok_300?card_token=ct_leak_999&token=tok_leak_888&rt_=rt_leak_777&code=code_666&state=st_555&sig=sig_444',
      { waitUntil: 'load' }
    )
    await page.waitForFunction(() => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1)
    await page.waitForTimeout(100)
    assert.equal(crispRequests.length, 1)
    assert.equal(sessionProbes.length, 0, '/pay/[token] must never probe /account/api/auth/session')
    const payLogStr = await page.evaluate(() =>
      JSON.stringify((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? [])
    )
    for (const secret of [
      'card_secret_tok_300',
      'ct_leak_999',
      'tok_leak_888',
      'rt_leak_777',
      'code_666',
      'st_555',
      'sig_444',
      'session:segments',
      'session:data',
    ]) {
      assert.equal(payLogStr.includes(secret), false, `Crisp log must never leak ${secret}`)
    }

    // 3. /pay/return -> 0 Crisp requests, no window.$crisp
    crispRequests.length = 0
    await page.goto('/pay/return?token=tok_return_1&code=ok', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    assert.equal(crispRequests.length, 0, '/pay/return must never load Crisp')
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )

    // 4. /pay/callback -> 303 redirect to /pay/return -> 0 Crisp requests
    crispRequests.length = 0
    await page.goto('/pay/callback?token=tok_cb_1', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    assert.equal(crispRequests.length, 0, '/pay/callback must never load Crisp')
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )

    // 5. /payit/legacy-token -> 0 Crisp requests
    crispRequests.length = 0
    await page.goto('/payit/legacy-token-300', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    assert.equal(crispRequests.length, 0, '/payit/* must never load Crisp')
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )
    assert.deepEqual(pageErrors, [])
  })

  it('syncs signed-in customer user:email & user:nickname on load and resets Crisp session on logout in AccountShell', async (t) => {
    let currentSession: { authenticated: boolean; customer: Record<string, unknown> | null } = {
      authenticated: true,
      customer: {
        id: 'cust_alice_300',
        email: 'alice.concierge@example.test',
        first_name: 'Alice',
        last_name: 'Sterling',
        phone: null,
        has_password: true,
        linked_providers: [],
        active_session_count: 1,
        custom_orders_summary: { total: 0, pending_review_count: 0 },
      },
    }

    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 1440, height: 900 },
      {
        sessionHandler: () => currentSession,
      }
    )

    // Visit /account while signed in as Alice -> Crisp receives user:email + user:nickname
    await page.goto('/account', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return (
        log.some((c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.concierge@example.test']])) &&
        log.some((c) => JSON.stringify(c) === JSON.stringify(['set', 'user:nickname', ['Alice Sterling']]))
      )
    })

    // Click Sign out button in AccountShell -> triggers session:reset + chat:hide on shared device
    currentSession = { authenticated: false, customer: null }
    const logLenBeforeSignOut = await page.evaluate(
      () => ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).length
    )
    const signOutBtn = page.getByRole('button', { name: /sign out/i }).first()
    await signOutBtn.waitFor({ state: 'visible' })
    await signOutBtn.click()

    await page.waitForFunction(
      (start) => {
        const log = ((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []).slice(start)
        const hasReset = log.some(
          (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
        )
        const hasHide = log.some((c) => JSON.stringify(c) === JSON.stringify(['do', 'chat:hide']))
        return hasReset && hasHide
      },
      logLenBeforeSignOut
    )
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem('d4u_crisp_authed_v1')),
      null
    )

    // User B signs in on the same shared browser -> binds Bob cleanly with zero Alice data
    currentSession = {
      authenticated: true,
      customer: {
        id: 'cust_bob_300',
        email: 'bob.atelier@example.test',
        first_name: 'Bob',
        last_name: 'Mercer',
        phone: null,
        has_password: true,
        linked_providers: [],
        active_session_count: 1,
        custom_orders_summary: { total: 0, pending_review_count: 0 },
      },
    }
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return (
        log.some((c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['bob.atelier@example.test']])) &&
        log.some((c) => JSON.stringify(c) === JSON.stringify(['set', 'user:nickname', ['Bob Mercer']]))
      )
    })
    const bobLogStr = await page.evaluate(() =>
      JSON.stringify((window as unknown as { __crispLog?: unknown[] }).__crispLog ?? [])
    )
    assert.equal(bobLogStr.includes('alice.concierge@example.test'), false)
    assert.deepEqual(pageErrors, [])
  })

  it('renders Live Chat at #1 cleanly on 390x844 mobile (floating contact menu + unread badge + custom PDP anchored menu) with zero horizontal overflow', async (t) => {
    const { page, pageErrors } = await openConfiguredPage(
      t,
      enabledApp.origin,
      { width: 390, height: 844 },
      {
        sessionHandler: () => ({ authenticated: false, customer: null }),
      }
    )

    // Home 390px mobile: unread badge on medallion + Live Chat at #1 with zero overflow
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

    // Custom PDP 390px mobile: Request a Custom Quote anchored popover shows Live Chat at #1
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
