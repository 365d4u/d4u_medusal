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
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
} from '../src/lib/contact-channels.ts'
import {
  CRISP_SCRIPT_URL,
  getActiveCrispRuntimeConfig,
  openCrispChat,
  parseCrispRuntimeConfig,
  resetCrispRuntimeForTests,
  setCrispRuntimeConfig,
  type CrispBrowserWindow,
  type CrispDocumentLike,
  type CrispScriptElementLike,
} from '../src/lib/crisp.ts'
import {
  MAX_RUNTIME_CONFIG_UPSTREAM_BYTES,
  extractCrispEnabledFromHomepageSettings,
  handleRuntimeConfigQuery,
  resolveRuntimeCrispWebsiteId,
} from '../src/lib/runtime-config-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SYNTHETIC_CRISP_WEBSITE_ID = '11111111-2222-4333-8444-555555555555'
const ALT_CRISP_WEBSITE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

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

function createFakeDom(pathname = '/') {
  const scripts: CrispScriptElementLike[] = []
  const storage = new Map<string, string>()
  const win: CrispBrowserWindow = {
    location: { pathname },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => {
        storage.set(k, String(v))
      },
      removeItem: (k) => {
        storage.delete(k)
      },
    },
  }
  const doc: CrispDocumentLike = {
    head: {
      appendChild(node: unknown) {
        scripts.push(node as CrispScriptElementLike)
        return node
      },
    },
    documentElement: null,
    getElementById(id: string) {
      return scripts.find((s) => s.id === id) ?? null
    },
    querySelector() {
      return null
    },
    createElement() {
      const el: CrispScriptElementLike = {
        id: '',
        src: '',
        async: false,
        referrerPolicy: '',
        onload: null,
        onerror: null,
        setAttribute() {},
        remove() {
          const i = scripts.indexOf(el)
          if (i >= 0) scripts.splice(i, 1)
        },
      }
      return el
    },
  }
  return { win, doc, scripts }
}

describe('Item 314: GET /shop/api/runtime-config BFF & runtime Crisp config unit tests', () => {
  const baseEnv = {
    MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_item314',
    CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
  }

  it('extracts crisp_enabled strictly from enveloped data.crisp_enabled and legacy flat root crisp_enabled', () => {
    assert.equal(
      extractCrispEnabledFromHomepageSettings({
        status: 200,
        msg: 'success',
        data: { top_ads: [], crisp_enabled: true },
      }),
      true
    )
    assert.equal(
      extractCrispEnabledFromHomepageSettings({
        status: 200,
        msg: 'success',
        data: { top_ads: [], crisp_enabled: false },
      }),
      false
    )
    assert.equal(extractCrispEnabledFromHomepageSettings({ crisp_enabled: true }), true)
    assert.equal(extractCrispEnabledFromHomepageSettings({ crisp_enabled: false }), false)
    // Enveloped `data` takes precedence over stray root crisp_enabled
    assert.equal(
      extractCrispEnabledFromHomepageSettings({
        data: { crisp_enabled: false },
        crisp_enabled: true,
      }),
      false
    )
    // Non-booleans & malformed values fail closed
    for (const invalid of [
      null,
      undefined,
      'true',
      1,
      [],
      {},
      { data: null, crisp_enabled: true },
      { data: { crisp_enabled: 'true' } },
      { data: { crisp_enabled: 1 } },
      { data: { crisp_enabled: null } },
      { crisp_enabled: 'true' },
      { crisp_enabled: 1 },
    ]) {
      assert.equal(
        extractCrispEnabledFromHomepageSettings(invalid),
        false,
        `Expected fail-closed false for ${JSON.stringify(invalid)}`
      )
    }
  })

  it('resolves CRISP_WEBSITE_ID with fallback to NEXT_PUBLIC_CRISP_WEBSITE_ID and respects CRISP_ENABLED=false hard kill switch', () => {
    assert.equal(
      resolveRuntimeCrispWebsiteId({
        CRISP_WEBSITE_ID: ALT_CRISP_WEBSITE_ID.toUpperCase(),
        NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
      }),
      ALT_CRISP_WEBSITE_ID
    )
    assert.equal(
      resolveRuntimeCrispWebsiteId({
        NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
      }),
      SYNTHETIC_CRISP_WEBSITE_ID
    )
    assert.equal(
      resolveRuntimeCrispWebsiteId({
        CRISP_WEBSITE_ID: 'not-a-uuid',
        NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
      }),
      null
    )
    assert.equal(
      resolveRuntimeCrispWebsiteId({
        CRISP_ENABLED: 'false',
        CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
      }),
      null
    )
    assert.equal(
      resolveRuntimeCrispWebsiteId({
        CRISP_ENABLED: 'FALSE',
        NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
      }),
      null
    )
  })

  it('returns exact payloads and security/no-store headers across true, false, non-boolean, 500, timeout, and kill-switch cases', async () => {
    const req = new Request('https://www.365d4u.com/shop/api/runtime-config')
    const makeUpstreamContactChannels = (crispEnabled: unknown) => {
      const base = buildFallbackContactChannelsResponse()
      return {
        schema_version: 1,
        crisp_enabled: crispEnabled,
        channels: base.channels,
        surfaces: filterSurfacesByAvailability(
          {
            ...base.surfaces,
            quick: ['live_chat', 'sms', 'whatsapp', 'phone'],
            contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
          },
          base.channels,
          crispEnabled === true
        ),
        support: base.support,
      }
    }

    // 1. Backend /store/contact-channels returns crisp_enabled === true
    let capturedUrl = ''
    let capturedInit: RequestInit | undefined
    const resTrue = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input)
        capturedInit = init
        return new Response(
          JSON.stringify(makeUpstreamContactChannels(true)),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      },
    })
    assert.equal(resTrue.status, 200)
    assert.equal(resTrue.headers.get('cache-control'), 'no-store')
    assert.equal(resTrue.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(capturedUrl, 'http://127.0.0.1:9000/store/contact-channels')
    assert.equal(capturedInit?.cache, 'no-store')
    assert.equal(
      new Headers(capturedInit?.headers).get('x-publishable-api-key'),
      'pk_test_item314'
    )
    assert.deepEqual(await resTrue.json(), {
      crisp_enabled: true,
      crisp_website_id: SYNTHETIC_CRISP_WEBSITE_ID,
    })

    // 2. Fallback NEXT_PUBLIC_CRISP_WEBSITE_ID works when CRISP_WEBSITE_ID is empty
    const resFallbackId = await handleRuntimeConfigQuery(req, {
      env: { ...baseEnv, CRISP_WEBSITE_ID: '', NEXT_PUBLIC_CRISP_WEBSITE_ID: ALT_CRISP_WEBSITE_ID },
      fetchImpl: async () =>
        new Response(JSON.stringify(makeUpstreamContactChannels(true)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resFallbackId.status, 200)
    assert.equal(resFallbackId.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await resFallbackId.json(), {
      crisp_enabled: true,
      crisp_website_id: ALT_CRISP_WEBSITE_ID,
    })

    // 3. Backend returns false -> crisp_website_id MUST be null (never exposed)
    const resFalse = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      fetchImpl: async () =>
        new Response(
          JSON.stringify(makeUpstreamContactChannels(false)),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    })
    assert.equal(resFalse.status, 200)
    assert.equal(resFalse.headers.get('cache-control'), 'no-store')
    assert.equal(resFalse.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(await resFalse.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    // 4. Backend returns non-boolean ("true", 1, null) -> fail-closed false
    for (const badVal of ['true', 1, null, '1']) {
      const resBad = await handleRuntimeConfigQuery(req, {
        env: baseEnv,
        fetchImpl: async () =>
          new Response(JSON.stringify(makeUpstreamContactChannels(badVal)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      })
      assert.equal(resBad.status, 200)
      assert.deepEqual(await resBad.json(), {
        crisp_enabled: false,
        crisp_website_id: null,
      })
    }

    // 5. Backend returns HTTP 500 -> fail-closed 200 disabled
    const res500 = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Internal Error' }), { status: 500 }),
    })
    assert.equal(res500.status, 200)
    assert.equal(res500.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await res500.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    // 6. Backend times out -> fail-closed 200 disabled
    const resTimeout = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      timeoutMs: 30,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    })
    assert.equal(resTimeout.status, 200)
    assert.equal(resTimeout.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await resTimeout.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    // 7. CRISP_ENABLED=false hard kill switch -> 0 backend calls!
    let backendCallsOnKillSwitch = 0
    const resKill = await handleRuntimeConfigQuery(req, {
      env: { ...baseEnv, CRISP_ENABLED: 'false' },
      fetchImpl: async () => {
        backendCallsOnKillSwitch += 1
        return new Response(JSON.stringify(makeUpstreamContactChannels(true)), { status: 200 })
      },
    })
    assert.equal(backendCallsOnKillSwitch, 0)
    assert.equal(resKill.status, 200)
    assert.equal(resKill.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await resKill.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    // 8. Missing/invalid website ID -> 0 backend calls!
    let backendCallsOnMissingId = 0
    const resMissingId = await handleRuntimeConfigQuery(req, {
      env: {
        MEDUSA_BACKEND_URL: baseEnv.MEDUSA_BACKEND_URL,
        MEDUSA_PUBLISHABLE_KEY: baseEnv.MEDUSA_PUBLISHABLE_KEY,
        CRISP_WEBSITE_ID: '',
        NEXT_PUBLIC_CRISP_WEBSITE_ID: 'invalid-uuid',
      },
      fetchImpl: async () => {
        backendCallsOnMissingId += 1
        return new Response(JSON.stringify(makeUpstreamContactChannels(true)), { status: 200 })
      },
    })
    assert.equal(backendCallsOnMissingId, 0)
    assert.equal(resMissingId.status, 200)
    assert.deepEqual(await resMissingId.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    // 9. P2-3: Large >265 KiB valid whitespace-padded payload within 1 MiB cap succeeds!
    assert.equal(MAX_RUNTIME_CONFIG_UPSTREAM_BYTES, 1024 * 1024)
    const largePayload = `${' '.repeat(275_000)}${JSON.stringify(makeUpstreamContactChannels(true))}`
    assert.ok(Buffer.byteLength(largePayload, 'utf8') > 265 * 1024)
    const resLarge = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      fetchImpl: async () =>
        new Response(largePayload, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resLarge.status, 200)
    assert.equal(resLarge.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await resLarge.json(), {
      crisp_enabled: true,
      crisp_website_id: SYNTHETIC_CRISP_WEBSITE_ID,
    })

    // 10. >1 MiB oversized upstream response still fails closed cleanly
    const hugePayload = `${' '.repeat(1024 * 1024 + 1024)}${JSON.stringify(makeUpstreamContactChannels(true))}`
    const resHuge = await handleRuntimeConfigQuery(req, {
      env: baseEnv,
      fetchImpl: async () =>
        new Response(hugePayload, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    })
    assert.equal(resHuge.status, 200)
    assert.deepEqual(await resHuge.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })
  })

  it('defaults openCrispChat() to disabled until setCrispRuntimeConfig enables a valid UUID', () => {
    const dom = createFakeDom('/contact')
    const overrides = {
      getWindow: () => dom.win,
      getDocument: () => dom.doc,
    }
    const prevPubId = process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID
    try {
      process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID = SYNTHETIC_CRISP_WEBSITE_ID

      // Even with NEXT_PUBLIC_CRISP_WEBSITE_ID set, default runtime state is OFF
      assert.deepEqual(getActiveCrispRuntimeConfig(overrides), {
        enabled: false,
        websiteId: null,
      })
      assert.equal(openCrispChat(overrides), false)
      assert.equal(dom.scripts.length, 0)

      // Strict parser rejects non-boolean or bad UUID
      assert.deepEqual(
        parseCrispRuntimeConfig({ crisp_enabled: 'true', crisp_website_id: SYNTHETIC_CRISP_WEBSITE_ID }),
        { enabled: false, websiteId: null }
      )
      assert.deepEqual(
        parseCrispRuntimeConfig({ crisp_enabled: true, crisp_website_id: 'bad-id' }),
        { enabled: false, websiteId: null }
      )

      const enabledCfg = parseCrispRuntimeConfig({
        crisp_enabled: true,
        crisp_website_id: SYNTHETIC_CRISP_WEBSITE_ID,
      })
      assert.deepEqual(enabledCfg, {
        enabled: true,
        websiteId: SYNTHETIC_CRISP_WEBSITE_ID,
      })
      setCrispRuntimeConfig(enabledCfg, overrides)
      assert.equal(openCrispChat(overrides), true)
      assert.equal(dom.scripts.length, 1)
      assert.equal(dom.win.CRISP_WEBSITE_ID, SYNTHETIC_CRISP_WEBSITE_ID)
    } finally {
      resetCrispRuntimeForTests(overrides)
      if (prevPubId === undefined) delete process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID
      else process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID = prevPubId
    }
  })

  it('enforces runtime-config route force-dynamic and no-referrer / no-backdrop / no-hardcoded-UUID source guards', () => {
    const routeSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/shop/api/runtime-config/route.ts'),
      'utf8'
    )
    assert.match(routeSrc, /export const dynamic = ['"]force-dynamic['"]/)

    const bffSrc = readFileSync(
      path.join(WEB_ROOT, 'src/lib/runtime-config-bff.ts'),
      'utf8'
    )
    const uuidPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
    assert.equal(uuidPattern.test(bffSrc), false)
    assert.equal(/backdrop-(?:blur|filter)/i.test(bffSrc), false)
    assert.equal(bffSrc.includes('location.href') || bffSrc.includes('location.search'), false)

    // P2-2: Client crisp.ts must never statically reference process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID
    const crispSrc = readFileSync(path.join(WEB_ROOT, 'src/lib/crisp.ts'), 'utf8')
    assert.equal(
      crispSrc.includes('process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID'),
      false,
      'apps/web/src/lib/crisp.ts must not reference process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID'
    )
  })
})

interface NextRuntimeHandle {
  origin: string
  chunksDir: string
  close: () => Promise<void>
}

function collectJsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...collectJsFiles(full))
    } else if (entry.endsWith('.js')) {
      out.push(full)
    }
  }
  return out
}

async function startBuiltWebApp(
  backendUrl: string,
  extraEnv: Record<string, string> = {}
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
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_item314',
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item314',
    STOREFRONT_COOKIE_SECRET: 'local-item314-runtime-toggle-cookie-secret-key',
    GOOGLE_OAUTH_CLIENT_ID: '',
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    NEXT_PUBLIC_GA4_MEASUREMENT_ID: '',
    NEXT_PUBLIC_CLARITY_PROJECT_ID: '',
    NEXT_PUBLIC_CRISP_WEBSITE_ID: SYNTHETIC_CRISP_WEBSITE_ID,
    ...extraEnv,
  }

  const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
  const workspace = await mkdtemp(path.join(WEB_ROOT, '.item314-'))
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
    chunksDir: path.join(cwd, '.next/static/chunks'),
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

describe('Item 314: Production Next.js & Playwright E2E — Zero-Rebuild Runtime Crisp Toggle', () => {
  const host = '127.0.0.1'
  let backendHomepageMode: 'false' | 'true' | 'flat_true' | 'string_true' | 'error_500' = 'false'

  const customProductDetail = {
    product: {
      id: 'prod_item314_custom',
      handle: 'custom-diamond-pendant',
      title: 'Bespoke Diamond Medallion',
      subtitle: 'Custom 14K Gold',
      description: 'Individually sculpted custom medallion.',
      from_price: null,
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        estimated_price_min_cents: 95000,
        estimated_price_max_cents: 150000,
        deposit_amount_cents: 10000,
        estimated_price_note: 'Final quote depends on metal karat and stone coverage.',
        self_serve_deposit_enabled: false,
      },
      sales_channel_id: 'sc_item314',
      region_id: 'reg_item314_usd',
      currency_code: 'usd',
      is_ready_to_ship: false,
      thumbnail: 'https://media.example.invalid/item314/pdp.jpg',
      images: ['https://media.example.invalid/item314/pdp.jpg'],
      categories: [{ id: 'cat_hc', handle: 'high-custom', name: 'Custom' }],
      tags: [],
      options: [],
      variants: [],
    },
    region: { id: 'reg_item314_usd', currency_code: 'usd' },
  }

  const medusa = createServer((req, res) => {
    const url = req.url ?? '/'
    const [pathname = '/', rawQuery = ''] = url.split('?', 2)
    if (pathname === '/store/contact-channels') {
      if (backendHomepageMode === 'error_500') {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ message: 'Upstream failure' })
        )
        return
      }
      const base = buildFallbackContactChannelsResponse()
      const crispVal =
        backendHomepageMode === 'true' || backendHomepageMode === 'flat_true'
          ? true
          : backendHomepageMode === 'string_true'
            ? 'true'
            : false
      const payload = {
        schema_version: 1,
        crisp_enabled: crispVal,
        channels: base.channels,
        surfaces: filterSurfacesByAvailability(
          {
            ...base.surfaces,
            quick: ['live_chat', 'sms', 'whatsapp', 'phone'],
            contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
          },
          base.channels,
          crispVal === true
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
        if (backendHomepageMode === 'error_500') {
          res.writeHead(500, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({ message: 'Upstream failure' })
          )
          return
        }
        const payload =
          backendHomepageMode === 'true'
            ? { status: 200, msg: 'success', data: { top_ads: [], crisp_enabled: true } }
            : backendHomepageMode === 'flat_true'
              ? { crisp_enabled: true }
              : backendHomepageMode === 'string_true'
                ? { status: 200, msg: 'success', data: { crisp_enabled: 'true' } }
                : { status: 200, msg: 'success', data: { top_ads: [], crisp_enabled: false } }
        res
          .writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          })
          .end(JSON.stringify(payload))
        return
      }
    }
    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_item314_usd',
          sales_channel_id: 'sc_item314',
          currency_code: 'usd',
        })
      )
      return
    }
    if (pathname === '/store/catalog/products/custom-diamond-pendant') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(customProductDetail))
      return
    }
    if (pathname === '/store/catalog/products' || pathname.startsWith('/store/products')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          products: [customProductDetail.product],
          count: 1,
          region: customProductDetail.region,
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
          card_no: 'CARD-ITEM314',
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
  let webApp: NextRuntimeHandle

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const backendUrl = `http://${host}:${addr.port}`

    // Single production build WITH synthetic NEXT_PUBLIC_CRISP_WEBSITE_ID baked in,
    // proving default-OFF and instant runtime toggling without rebuilding!
    webApp = await startBuiltWebApp(backendUrl)
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    await webApp?.close()
    medusa.closeAllConnections()
    medusa.close()
  })

  async function openPage(
    t: TestContext,
    handlers: {
      onCrispRequest?: (url: string) => void
      onRuntimeConfigRequest?: (url: string) => void
      onSessionProbe?: (path: string) => void
      delayRuntimeConfigGate?: () => Promise<void> | undefined
      delayCrispGate?: () => Promise<void> | undefined
      delayNavigationDocMs?: (pathname: string) => number
      crispScriptBody?: () => string
      sessionHandler?: () => { authenticated: boolean; customer: Record<string, unknown> | null }
    } = {}
  ): Promise<{ page: Page; pageErrors: string[] }> {
    const context = await browser.newContext({
      baseURL: webApp.origin,
      viewport: { width: 1440, height: 900 },
    })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (url.startsWith('https://client.crisp.chat/')) {
        handlers.onCrispRequest?.(url)
        const gate = handlers.delayCrispGate?.()
        if (gate) await gate
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: handlers.crispScriptBody ? handlers.crispScriptBody() : MOCK_CRISP_LJS_SCRIPT,
        })
        return
      }
      if (url.startsWith(webApp.origin)) {
        const parsed = new URL(url)
        if (
          parsed.pathname === '/shop/api/contact-channels' ||
          parsed.pathname === '/shop/api/runtime-config'
        ) {
          handlers.onRuntimeConfigRequest?.(parsed.pathname)
          const cfgGate = handlers.delayRuntimeConfigGate?.()
          if (cfgGate) await cfgGate
          await route.continue()
          return
        }
        if (parsed.pathname === '/account/api/auth/session') {
          handlers.onSessionProbe?.(parsed.pathname)
          const body = handlers.sessionHandler
            ? handlers.sessionHandler()
            : { authenticated: false, customer: null }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(body),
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
        if (parsed.pathname === '/account/api/order-center/orders') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ orders: [], count: 0, total: 0, limit: 5, offset: 0 }),
          })
          return
        }
        if (parsed.pathname === '/api/tracking/events') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ event_id: 'evt_314', queued: true }),
          })
          return
        }
        if (handlers.delayNavigationDocMs && route.request().isNavigationRequest()) {
          const delayMs = handlers.delayNavigationDocMs(parsed.pathname)
          if (delayMs > 0) {
            await new Promise((r) => setTimeout(r, delayMs))
          }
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

  it('P2-2: never leaks synthetic NEXT_PUBLIC_CRISP_WEBSITE_ID into any client .next/static/chunks/*.js bundle', () => {
    const chunkFiles = collectJsFiles(webApp.chunksDir)
    assert.ok(chunkFiles.length > 5, `Expected built client JS chunks, found ${chunkFiles.length}`)
    for (const file of chunkFiles) {
      const content = readFileSync(file, 'utf8').toLowerCase()
      assert.equal(
        content.includes(SYNTHETIC_CRISP_WEBSITE_ID.toLowerCase()),
        false,
        `Client bundle leaked NEXT_PUBLIC_CRISP_WEBSITE_ID in ${path.basename(file)}`
      )
    }
  })

  it('defaults to OFF even when NEXT_PUBLIC_CRISP_WEBSITE_ID was present at build time (0 client.crisp.chat requests, Live Chat hidden everywhere)', async (t) => {
    backendHomepageMode = 'false'
    const crispRequests: string[] = []
    const sessionProbes: string[] = []

    // Direct HTTP check of /shop/api/runtime-config
    const httpRes = await fetch(`${webApp.origin}/shop/api/runtime-config`)
    assert.equal(httpRes.status, 200)
    assert.equal(httpRes.headers.get('cache-control'), 'no-store')
    assert.equal(httpRes.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(await httpRes.json(), {
      crisp_enabled: false,
      crisp_website_id: null,
    })

    const { page, pageErrors } = await openPage(t, {
      onCrispRequest: (u) => crispRequests.push(u),
      onSessionProbe: (p) => sessionProbes.push(p),
    })

    await page.goto('/', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-channel-live-chat').count(), 0)
    assert.equal(await page.getByTestId('floating-contact-channel-sms').count(), 1)

    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-live-chat').count(), 0)

    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    assert.equal(await page.getByTestId('contact-live-chat-card').count(), 0)

    assert.equal(crispRequests.length, 0)
    assert.equal(sessionProbes.length, 0)
    assert.deepEqual(pageErrors, [])
  })

  it('toggles Crisp ON -> syncs/resets identity -> toggles back OFF at runtime with zero rebuilds, and fails closed on 500/non-boolean', async (t) => {
    const crispRequests: string[] = []
    let activeSession: { authenticated: boolean; customer: Record<string, unknown> | null } = {
      authenticated: true,
      customer: {
        id: 'cust_314',
        email: 'alice.314@example.test',
        first_name: 'Alice',
        last_name: 'Toggle',
        phone: null,
        has_password: true,
        linked_providers: [],
        active_session_count: 1,
        custom_orders_summary: { total: 0, pending_review_count: 0 },
      },
    }

    // 1. Toggle ON without rebuilding!
    backendHomepageMode = 'true'
    const resOn = await fetch(`${webApp.origin}/shop/api/runtime-config`)
    assert.equal(resOn.status, 200)
    assert.equal(resOn.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await resOn.json(), {
      crisp_enabled: true,
      crisp_website_id: SYNTHETIC_CRISP_WEBSITE_ID,
    })

    const { page, pageErrors } = await openPage(t, {
      onCrispRequest: (u) => crispRequests.push(u),
      sessionHandler: () => activeSession,
    })

    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(
      () => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1
    )
    assert.deepEqual(crispRequests, [CRISP_SCRIPT_URL])
    await page.waitForFunction(() => {
      const log = (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
      return log.some(
        (c) => JSON.stringify(c) === JSON.stringify(['set', 'user:email', ['alice.314@example.test']])
      )
    })

    // Live Chat is #1 in floating menu
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-channel-live-chat').waitFor({ state: 'visible' })

    // Live Chat is visible on /contact
    await page.goto('/contact', { waitUntil: 'load' })
    await page.getByTestId('contact-live-chat-card').waitFor({ state: 'visible' })

    // Logout resets Crisp session
    await page.goto('/account', { waitUntil: 'load' })
    await page.getByRole('button', { name: /sign out/i }).first().waitFor({ state: 'visible' })
    activeSession = { authenticated: false, customer: null }
    await page.getByRole('button', { name: /sign out/i }).first().click()
    await page.waitForURL((u) => u.pathname === '/account/login')
    const afterLogoutLog = await page.evaluate(
      () => (window as unknown as { __crispLog?: unknown[] }).__crispLog ?? []
    )
    assert.ok(
      afterLogoutLog.some(
        (c) => JSON.stringify(c) === JSON.stringify(['do', 'session:reset', [false]])
      )
    )

    // 2. Toggle OFF at runtime without rebuilding -> immediately disabled on next load!
    backendHomepageMode = 'false'
    crispRequests.length = 0
    await page.goto('/contact', { waitUntil: 'load' })
    await page.waitForTimeout(150)
    assert.equal(await page.getByTestId('contact-live-chat-card').count(), 0)
    assert.equal(crispRequests.length, 0)

    // 3. Backend 500 and string "true" fail closed
    for (const mode of ['error_500', 'string_true'] as const) {
      backendHomepageMode = mode
      const failRes = await fetch(`${webApp.origin}/shop/api/runtime-config`)
      assert.equal(failRes.status, 200)
      assert.equal(failRes.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await failRes.json(), {
        crisp_enabled: false,
        crisp_website_id: null,
      })
    }

    assert.deepEqual(pageErrors, [])
  })

  it('never requests /shop/api/runtime-config or loads Crisp on /pay* and /payit* even when enabled, and preserves bidirectional document isolation', async (t) => {
    backendHomepageMode = 'true'
    const crispRequests: string[] = []
    const runtimeConfigRequests: string[] = []
    const sessionProbes: string[] = []

    const { page, pageErrors } = await openPage(t, {
      onCrispRequest: (u) => crispRequests.push(u),
      onRuntimeConfigRequest: (p) => runtimeConfigRequests.push(p),
      onSessionProbe: (p) => sessionProbes.push(p),
    })

    for (const payPath of ['/pay/card_314?card_token=secret', '/payit/legacy_314']) {
      crispRequests.length = 0
      runtimeConfigRequests.length = 0
      sessionProbes.length = 0
      await page.goto(payPath, { waitUntil: 'load' })
      await page.waitForTimeout(150)
      assert.equal(runtimeConfigRequests.length, 0, `${payPath} must make 0 runtime-config calls`)
      assert.equal(crispRequests.length, 0, `${payPath} must make 0 Crisp script calls`)
      assert.equal(sessionProbes.length, 0, `${payPath} must make 0 session probes`)

      // Leaving /pay* -> /contact crosses a full-document boundary
      await page.evaluate(() => {
        ;(window as unknown as { __payDocSentinel?: string }).__payDocSentinel = 'alive'
      })
      const contactLink = page.locator('footer a[href="/contact"]').first()
      await contactLink.waitFor({ state: 'visible' })
      await Promise.all([
        page.waitForURL((u) => u.pathname === '/contact'),
        contactLink.click(),
      ])
      await page.waitForLoadState('load')
      assert.equal(
        await page.evaluate(
          () => (window as unknown as { __payDocSentinel?: string }).__payDocSentinel
        ),
        undefined,
        `Leaving ${payPath} must perform a full-document navigation`
      )
      await page.getByTestId('contact-live-chat-card').waitFor({ state: 'visible' })
      assert.equal(runtimeConfigRequests.length, 1)
      assert.equal(crispRequests.length, 1)

      // Entering /pay* from Crisp-bearing /contact tears down Crisp and reloads cleanly
      crispRequests.length = 0
      runtimeConfigRequests.length = 0
      sessionProbes.length = 0
      await Promise.all([
        page.waitForURL((u) => u.pathname === '/pay/inv_back_314'),
        page.evaluate(() => {
          window.history.pushState(null, '', '/pay/inv_back_314')
        }),
      ])
      await page.waitForLoadState('load')
      await page.waitForTimeout(150)
      assert.equal(runtimeConfigRequests.length, 0)
      assert.equal(crispRequests.length, 0)
      assert.equal(sessionProbes.length, 0)
      assert.equal(
        await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
        'undefined'
      )
    }

    assert.deepEqual(pageErrors, [])
  })

  it('P0 E2E: unconditionally forces cross-document boundary when entering /pay/DEMO or /payit/DEMO while first /shop/api/runtime-config is still pending, so Back+Forward with delayed l.js NEVER executes on payment URL', async (t) => {
    backendHomepageMode = 'true'
    const executedOnPaths: string[] = []
    let cfgGate: Promise<void> | undefined
    let releaseCfgGate!: () => void
    let cfgRequestedResolve!: () => void
    let cfgRequestedPromise!: Promise<void>
    let crispGate: Promise<void> | undefined
    let releaseCrispGate!: () => void
    let crispRequestedResolve!: () => void
    let crispRequestedPromise!: Promise<void>
    let delayedForwardPath: string | null = null

    const INSTRUMENTED_LJS = `
      console.info('[p0-crisp-exec]', window.location.pathname, String(window.CRISP_WEBSITE_ID || ''));
      ${MOCK_CRISP_LJS_SCRIPT}
    `

    const { page, pageErrors } = await openPage(t, {
      delayRuntimeConfigGate: () => cfgGate,
      delayCrispGate: () => crispGate,
      delayNavigationDocMs: (pathname) =>
        delayedForwardPath && pathname === delayedForwardPath ? 210 : 0,
      crispScriptBody: () => INSTRUMENTED_LJS,
      onRuntimeConfigRequest: () => cfgRequestedResolve?.(),
      onCrispRequest: () => crispRequestedResolve?.(),
    })

    page.on('console', (msg) => {
      const text = msg.text()
      if (text.startsWith('[p0-crisp-exec]')) {
        executedOnPaths.push(text)
      }
    })

    for (const payPath of ['/pay/DEMO', '/payit/DEMO']) {
      executedOnPaths.length = 0
      delayedForwardPath = null
      crispGate = undefined
      cfgGate = new Promise<void>((r) => {
        releaseCfgGate = r
      })
      cfgRequestedPromise = new Promise<void>((r) => {
        cfgRequestedResolve = r
      })

      // 1. Open /contact while first /shop/api/runtime-config is held pending (SDK NOT active!)
      await page.goto('/contact', { waitUntil: 'load' })
      await cfgRequestedPromise
      await page.evaluate(() => {
        ;(window as unknown as { __contactDocSentinel?: string }).__contactDocSentinel =
          'contact_pending_cfg'
      })

      // 2. Programmatic pushState into payment path MUST still force full-document transition!
      await Promise.all([
        page.waitForURL((u) => u.pathname === payPath, { waitUntil: 'load' }),
        page.evaluate((dest) => {
          window.history.pushState(null, '', dest)
        }, payPath),
      ])
      releaseCfgGate()
      cfgGate = undefined
      assert.equal(
        await page.evaluate(
          () => (window as unknown as { __contactDocSentinel?: string }).__contactDocSentinel
        ),
        undefined,
        `pushState to ${payPath} while runtime-config is pending MUST force cross-document navigation`
      )

      // 3. Anchor click <a href="${payPath}"> while first /shop/api/runtime-config is held pending
      //    forces a full-document transition AND creates a real Back/Forward history pair!
      cfgGate = new Promise<void>((r) => {
        releaseCfgGate = r
      })
      cfgRequestedPromise = new Promise<void>((r) => {
        cfgRequestedResolve = r
      })
      await page.goto('/contact', { waitUntil: 'load' })
      await cfgRequestedPromise
      await page.evaluate((dest) => {
        ;(window as unknown as { __contactDocSentinel?: string }).__contactDocSentinel =
          'contact_link_pending'
        const a = document.createElement('a')
        a.id = 'p0-pay-anchor'
        a.href = dest
        a.textContent = 'Pay Now'
        document.body.appendChild(a)
      }, payPath)
      await Promise.all([
        page.waitForURL((u) => u.pathname === payPath, { waitUntil: 'load' }),
        page.locator('#p0-pay-anchor').click(),
      ])
      assert.equal(
        await page.evaluate(
          () => (window as unknown as { __contactDocSentinel?: string }).__contactDocSentinel
        ),
        undefined,
        `Clicking <a href="${payPath}"> while runtime-config is pending MUST cross a full-document boundary`
      )

      // 4. Release pending runtime-config gate, hold l.js, go Back to /contact -> l.js starts loading!
      releaseCfgGate()
      cfgGate = undefined
      crispGate = new Promise<void>((r) => {
        releaseCrispGate = r
      })
      crispRequestedPromise = new Promise<void>((r) => {
        crispRequestedResolve = r
      })
      const backToContact = page.waitForURL((u) => u.pathname === '/contact', {
        waitUntil: 'domcontentloaded',
      })
      await Promise.all([page.goBack({ waitUntil: 'domcontentloaded' }), backToContact])
      await crispRequestedPromise

      // 5. Go Forward to payment path with 210ms doc delay, release delayed l.js at 50ms -> MUST NEVER execute on payment URL!
      delayedForwardPath = payPath
      const forwardUrlDone = page.waitForURL((u) => u.pathname === payPath, { waitUntil: 'load' })
      const forwardPromise = page.goForward({ waitUntil: 'load' })
      await page.waitForTimeout(50)
      releaseCrispGate()
      crispGate = undefined
      await Promise.all([forwardPromise, forwardUrlDone])
      delayedForwardPath = null
      await page.waitForTimeout(150)

      assert.equal(
        executedOnPaths.some((line) => line.includes(payPath)),
        false,
        `Delayed l.js MUST NEVER execute on ${payPath} after Back->Forward, saw: ${JSON.stringify(executedOnPaths)}`
      )
      const finalPayState = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hasCrisp: typeof (window as unknown as { $crisp?: unknown }).$crisp !== 'undefined',
        hasWebsiteId:
          typeof (window as unknown as { CRISP_WEBSITE_ID?: unknown }).CRISP_WEBSITE_ID !==
          'undefined',
        scriptCount: document.querySelectorAll('script[data-d4u-crisp]').length,
      }))
      assert.deepEqual(finalPayState, {
        pathname: payPath,
        hasCrisp: false,
        hasWebsiteId: false,
        scriptCount: 0,
      })
    }

    assert.deepEqual(pageErrors, [])
  })
})
