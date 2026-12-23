import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { after, before, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import {
  CONTACT_CHANNELS_API_PATH,
  CONTACT_SURFACE_CHANNELS,
  DEFAULT_CONTACT_CHANNELS_VIEW,
  PRIMARY_SMS_CONTACT,
  SMS_PIN_COOKIE_NAME,
  SMS_SEED_COOKIE_NAME,
  WA_PIN_COOKIE_NAME,
  buildFallbackContactChannelsResponse,
  buildWhatsAppPinSetCookieHeader,
  contactWhatsAppUrl,
  filterSurfacesByAvailability,
  parseStorefrontContactChannelsResponse,
  resolveContactChannelsView,
  resolveStickySmsChannel,
  resolveStickyWhatsAppChannel,
  validatePublicContactChannelsSettings,
  type ContactChannelsPublicSettings,
} from '../src/lib/contact-channels.ts'
import {
  CRISP_REVOCATION_RELOAD_GUARD_KEY,
  CRISP_SCRIPT_URL,
  bootstrapCrisp,
  injectCrispScript,
  isCrispExcludedRoute,
  openCrispChat,
  resetCrispRuntimeForTests,
  revokeCrispRuntime,
  setCrispRuntimeConfig,
  type CrispBrowserWindow,
  type CrispDocumentLike,
  type CrispScriptElementLike,
} from '../src/lib/crisp.ts'
import {
  handleContactChannelsQuery,
  handleRuntimeConfigQuery,
  handleSmsRotationQuery,
} from '../src/lib/runtime-config-bff.ts'
import {
  SMS_ROTATION_API_PATH,
  shouldSetSmsSeedForRequest,
} from '../src/lib/sms-rotation.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

const CANARY_CRISP_ID = '11111111-2222-4333-8444-555555555555'
const ALT_CRISP_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

const MOCK_CRISP_SDK = `
(() => {
  const existing = Array.isArray(window.$crisp) ? window.$crisp.slice() : [];
  const log = [];
  const handlers = {};
  function pushCmd(cmd) {
    if (!Array.isArray(cmd)) return;
    log.push(cmd[0] === 'on' ? [cmd[0], cmd[1], '[fn]'] : cmd);
    if (cmd[0] === 'on' && typeof cmd[1] === 'string' && typeof cmd[2] === 'function') {
      (handlers[cmd[1]] ||= []).push(cmd[2]);
    }
  }
  window.__crispLog = log;
  window.__crispLoadedCount = (window.__crispLoadedCount || 0) + 1;
  window.__crispEmit = (ev) => { (handlers[ev] || []).slice().forEach((fn) => fn()); };
  window.$crisp = {
    push: function () {
      for (let i = 0; i < arguments.length; i++) pushCmd(arguments[i]);
      return log.length;
    },
  };
  existing.forEach(pushCmd);
  queueMicrotask(() => window.__crispEmit('session:loaded'));
})();
`

function makePublicSettings(
  overrides: Partial<ContactChannelsPublicSettings> = {}
): ContactChannelsPublicSettings {
  const base = buildFallbackContactChannelsResponse()
  const channels = overrides.channels ?? base.channels
  const crispEnabled = overrides.crisp_enabled ?? false
  const rawSurfaces = overrides.surfaces ?? {
    floating_enabled: true,
    quick: ['live_chat', 'sms', 'whatsapp', 'phone'],
    header: ['email', 'sms', 'phone'],
    footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
    contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
    custom365d: ['email', 'sms', 'whatsapp', 'phone'],
  }
  return {
    schema_version: 1,
    crisp_enabled: crispEnabled,
    channels,
    surfaces: filterSurfacesByAvailability(rawSurfaces, channels, crispEnabled),
    support: overrides.support ?? base.support,
  }
}

function createFakeCrispEnv(pathname = '/contact') {
  const scripts: CrispScriptElementLike[] = []
  const localStore = new Map<string, string>()
  const sessionStore = new Map<string, string>()
  let reloadCount = 0

  const win: CrispBrowserWindow = {
    location: {
      origin: 'https://www.365d4u.com',
      pathname,
      reload() {
        reloadCount += 1
      },
    },
    localStorage: {
      getItem: (k) => localStore.get(k) ?? null,
      setItem: (k, v) => {
        localStore.set(k, String(v))
      },
      removeItem: (k) => {
        localStore.delete(k)
      },
    },
    sessionStorage: {
      getItem: (k) => sessionStore.get(k) ?? null,
      setItem: (k, v) => {
        sessionStore.set(k, String(v))
      },
      removeItem: (k) => {
        sessionStore.delete(k)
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
      return scripts[0] ?? null
    },
    querySelectorAll() {
      return scripts.slice()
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
          const idx = scripts.indexOf(el)
          if (idx >= 0) scripts.splice(idx, 1)
        },
      }
      return el
    },
  }

  return {
    win,
    doc,
    scripts,
    sessionStore,
    getReloadCount: () => reloadCount,
  }
}

describe('Item 372 Unit: Public Validator, Unified BFF, Dual Sticky Pools, Revocation & Source Guards', () => {
  it('strictly validates narrow public contact-channels JSON and rejects corrupt/unknown/leaked fields', () => {
    const valid = makePublicSettings({ crisp_enabled: true })
    assert.deepEqual(validatePublicContactChannelsSettings(valid), valid)

    // Unknown root key rejected
    assert.equal(
      validatePublicContactChannelsSettings({ ...valid, extra: true }),
      null
    )

    // Leaked internal remark `label` on number row rejected
    assert.equal(
      validatePublicContactChannelsSettings({
        ...valid,
        channels: {
          ...valid.channels,
          sms: {
            public_label: 'iMessage / SMS',
            cookie_days: 30,
            numbers: [
              { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151', label: 'Staff Private' },
            ],
          },
        },
      }),
      null
    )

    // Empty numbers array rejected
    assert.equal(
      validatePublicContactChannelsSettings({
        ...valid,
        channels: {
          ...valid.channels,
          whatsapp: { public_label: 'WhatsApp', cookie_days: 30, greeting: '', numbers: [] },
        },
      }),
      null
    )

    // Mismatched / hijacked social URL rejected
    assert.equal(
      validatePublicContactChannelsSettings({
        ...valid,
        channels: {
          ...valid.channels,
          instagram: { handle: '@365d4u', url: 'https://evil.example/365d4u' },
        },
      }),
      null
    )

    // Client BFF parser fails closed on Crisp when website_id is invalid/missing
    const parsedFailClosed = parseStorefrontContactChannelsResponse({
      ...valid,
      crisp_enabled: true,
      crisp_website_id: 'not-a-uuid',
    })
    assert.ok(parsedFailClosed)
    assert.equal(parsedFailClosed.crisp_enabled, false)
    assert.equal(parsedFailClosed.crisp_website_id, null)
    assert.equal(parsedFailClosed.surfaces.quick.includes('live_chat'), false)
    assert.equal(parsedFailClosed.surfaces.contact.includes('live_chat'), false)

    // Item 419: Fallback/default surfaces keep quick.email and header.whatsapp OFF, while parser accepts both when opted in
    assert.deepEqual(CONTACT_SURFACE_CHANNELS.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
    assert.deepEqual(CONTACT_SURFACE_CHANNELS.header, ['email', 'sms', 'phone', 'whatsapp'])
    const fallback = buildFallbackContactChannelsResponse()
    assert.deepEqual(fallback.surfaces.quick, ['sms', 'whatsapp', 'phone'])
    assert.deepEqual(fallback.surfaces.header, ['email', 'sms', 'phone'])
    assert.deepEqual(DEFAULT_CONTACT_CHANNELS_VIEW.surfaces.quick, ['sms', 'whatsapp', 'phone'])
    assert.deepEqual(DEFAULT_CONTACT_CHANNELS_VIEW.surfaces.header, ['email', 'sms', 'phone'])

    const optedInPublic = makePublicSettings({
      crisp_enabled: true,
      surfaces: {
        floating_enabled: true,
        quick: ['email', 'live_chat', 'sms', 'whatsapp', 'phone'],
        header: ['whatsapp', 'phone', 'email', 'sms'],
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
        contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
        custom365d: ['email', 'sms', 'whatsapp', 'phone'],
      },
    })
    const validatedOptIn = validatePublicContactChannelsSettings(optedInPublic)
    assert.ok(validatedOptIn)
    assert.deepEqual(validatedOptIn.surfaces.quick, ['email', 'live_chat', 'sms', 'whatsapp', 'phone'])
    assert.deepEqual(validatedOptIn.surfaces.header, ['whatsapp', 'phone', 'email', 'sms'])

    const parsedOptIn = parseStorefrontContactChannelsResponse({
      ...optedInPublic,
      crisp_website_id: CANARY_CRISP_ID,
    })
    assert.ok(parsedOptIn)
    assert.deepEqual(parsedOptIn.surfaces.quick, ['email', 'live_chat', 'sms', 'whatsapp', 'phone'])
    assert.deepEqual(parsedOptIn.surfaces.header, ['whatsapp', 'phone', 'email', 'sms'])

    // Duplicates or unsupported IDs in quick/header are still strictly rejected
    assert.equal(
      validatePublicContactChannelsSettings({
        ...optedInPublic,
        surfaces: { ...optedInPublic.surfaces, quick: ['email', 'email'] },
      }),
      null
    )
    assert.equal(
      validatePublicContactChannelsSettings({
        ...optedInPublic,
        surfaces: { ...optedInPublic.surfaces, header: ['whatsapp', 'live_chat'] },
      }),
      null
    )

    // Hidden channels are automatically omitted from quick/header even when selected
    const channelsWithoutEmailOrWa = { ...optedInPublic.channels }
    delete channelsWithoutEmailOrWa.email
    delete channelsWithoutEmailOrWa.whatsapp
    const filteredOptIn = validatePublicContactChannelsSettings({
      ...optedInPublic,
      channels: channelsWithoutEmailOrWa,
    })
    assert.ok(filteredOptIn)
    assert.equal(filteredOptIn.surfaces.quick.includes('email'), false)
    assert.equal(filteredOptIn.surfaces.header.includes('whatsapp'), false)

    // Resolved view preserves order and sticky WhatsApp pin + greeting
    const resolvedView = resolveContactChannelsView({
      payload: {
        ...parsedOptIn,
        channels: {
          ...parsedOptIn.channels,
          whatsapp: {
            public_label: 'WhatsApp VIP',
            cookie_days: 30,
            greeting: 'Header hello!',
            numbers: [
              { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' },
              { id: 'wa_2', phone: '+13105550122', display: '+1 (310) 555-0122' },
            ],
          },
        },
      },
      loaded: true,
      waPinCookie: 'wa_2',
    })
    assert.deepEqual(resolvedView.surfaces.quick, ['email', 'live_chat', 'sms', 'whatsapp', 'phone'])
    assert.deepEqual(resolvedView.surfaces.header, ['whatsapp', 'phone', 'email', 'sms'])
    assert.equal(resolvedView.whatsapp?.href, 'https://wa.me/13105550122?text=Header%20hello!')
  })

  it('serves unified /shop/api/contact-channels with in-flight coalescing only, zero cross-request cache, kill switch, and degraded fallback', async () => {
    const env = {
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_372_unit',
      CRISP_WEBSITE_ID: CANARY_CRISP_ID,
    }
    const req = new Request('https://www.365d4u.com/shop/api/contact-channels')

    // 1. Concurrent in-flight requests coalesce into 1 upstream call; sequential call makes a fresh upstream call (NEVER caches Crisp ON!)
    let upstreamCalls = 0
    let crispToggle = true
    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    const controlledFetch: typeof fetch = async (input, init) => {
      upstreamCalls += 1
      assert.equal(String(input), 'http://127.0.0.1:9000/store/contact-channels')
      assert.equal(new Headers(init?.headers).get('x-publishable-api-key'), 'pk_372_unit')
      assert.equal(init?.cache, 'no-store')
      if (upstreamCalls === 1) {
        await batchGate
      }
      return Response.json(makePublicSettings({ crisp_enabled: crispToggle }), { status: 200 })
    }

    const p1 = handleContactChannelsQuery(req, { env, fetchImpl: controlledFetch })
    const p2 = handleContactChannelsQuery(req, { env, fetchImpl: controlledFetch })
    releaseBatch()
    const [r1, r2] = await Promise.all([p1, p2])
    assert.equal(upstreamCalls, 1, 'Concurrent in-flight requests must coalesce into 1 upstream call')
    assert.equal(r1.status, 200)
    assert.equal(r1.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(r1.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(r1.headers.getSetCookie().length, 0)
    const b1 = await r1.json()
    const b2 = await r2.json()
    assert.equal(b1.crisp_enabled, true)
    assert.equal(b1.crisp_website_id, CANARY_CRISP_ID)
    assert.equal(b2.crisp_website_id, CANARY_CRISP_ID)

    // Flip OFF -> next request MUST hit upstream immediately and return OFF!
    crispToggle = false
    const r3 = await handleContactChannelsQuery(req, { env, fetchImpl: controlledFetch })
    assert.equal(upstreamCalls, 2, 'Must NEVER cache a positive Crisp ON grant across sequential requests')
    const b3 = await r3.json()
    assert.equal(b3.crisp_enabled, false)
    assert.equal(b3.crisp_website_id, null)
    assert.equal(b3.surfaces.quick.includes('live_chat'), false)

    // 2. Trimmed case-insensitive CRISP_ENABLED=false kills Crisp while preserving operational channels
    const rKill = await handleContactChannelsQuery(req, {
      env: { ...env, CRISP_ENABLED: '  FaLsE  ' },
      fetchImpl: async () => Response.json(makePublicSettings({ crisp_enabled: true })),
    })
    const bKill = await rKill.json()
    assert.equal(bKill.crisp_enabled, false)
    assert.equal(bKill.crisp_website_id, null)
    assert.ok(bKill.channels.sms)
    assert.ok(bKill.channels.whatsapp)

    // 3. Nonempty invalid CRISP_WEBSITE_ID fails closed even if NEXT_PUBLIC_CRISP_WEBSITE_ID is valid
    const rBadId = await handleContactChannelsQuery(req, {
      env: { ...env, CRISP_WEBSITE_ID: 'invalid-uuid', NEXT_PUBLIC_CRISP_WEBSITE_ID: ALT_CRISP_ID },
      fetchImpl: async () => Response.json(makePublicSettings({ crisp_enabled: true })),
    })
    const bBadId = await rBadId.json()
    assert.equal(bBadId.crisp_enabled, false)
    assert.equal(bBadId.crisp_website_id, null)

    // 4. Backend 503 INVALID_CONTACT_CHANNELS -> HTTP 200 degraded fallback with Crisp OFF
    const r503 = await handleContactChannelsQuery(req, {
      env,
      fetchImpl: async () =>
        Response.json({ code: 'INVALID_CONTACT_CHANNELS' }, { status: 503 }),
    })
    assert.equal(r503.status, 200)
    assert.equal(r503.headers.get('cache-control'), 'no-store, max-age=0')
    const b503 = await r503.json()
    assert.equal(b503.degraded, true)
    assert.equal(b503.crisp_enabled, false)
    assert.equal(b503.crisp_website_id, null)
    assert.ok(b503.channels.email)

    // 5. Thin compat aliases: /shop/api/runtime-config & /shop/api/sms-rotation
    let killCalls = 0
    const rtKill = await handleRuntimeConfigQuery(req, {
      env: { ...env, CRISP_ENABLED: 'false' },
      fetchImpl: async () => {
        killCalls += 1
        return Response.json(makePublicSettings({ crisp_enabled: true }))
      },
    })
    assert.equal(killCalls, 0)
    assert.deepEqual(await rtKill.json(), { crisp_enabled: false, crisp_website_id: null })

    const smsHiddenRes = await handleSmsRotationQuery(req, {
      env,
      fetchImpl: async () => {
        const s = makePublicSettings()
        delete s.channels.sms
        return Response.json(s)
      },
    })
    assert.equal(smsHiddenRes.headers.get('cache-control'), 'no-store, max-age=0')
    assert.equal(smsHiddenRes.headers.get('referrer-policy'), 'no-referrer')
    assert.deepEqual(await smsHiddenRes.json(), {
      enabled: false,
      cookie_days: 30,
      numbers: [],
    })
  })

  it('resolves independent SMS & WhatsApp sticky pools across 0/1/2/10 rows, disable/remove failover, blocked cookies, and greetings', () => {
    // 0 rows / hidden -> returns null (never falls back to primary!)
    assert.equal(resolveStickySmsChannel({ channel: undefined }), null)
    assert.equal(resolveStickyWhatsAppChannel({ channel: undefined }), null)

    // 1 active WhatsApp row -> single mode, STILL pins so adding a 2nd row preserves affinity!
    const singleWa = resolveStickyWhatsAppChannel({
      channel: {
        public_label: 'WhatsApp',
        cookie_days: 45,
        greeting: 'Hello custom quote!',
        numbers: [{ id: 'wa_alpha', phone: '+16173097363', display: '+1 (617) 309-7363' }],
      },
      pinCookie: null,
    })
    assert.ok(singleWa)
    assert.equal(singleWa.id, 'wa_alpha')
    assert.equal(singleWa.shouldUpdatePin, true)
    assert.equal(
      singleWa.href,
      'https://wa.me/16173097363?text=Hello%20custom%20quote!'
    )
    assert.equal(
      buildWhatsAppPinSetCookieHeader('wa_alpha', 45, true),
      '_d4u_wa_pin=wa_alpha; Path=/; Max-Age=3888000; SameSite=Lax; Secure'
    )
    assert.equal(contactWhatsAppUrl('+16173097363', ''), 'https://wa.me/16173097363')

    // Adding 2nd row keeps existing visitor pinned to wa_alpha!
    const twoWa = resolveStickyWhatsAppChannel({
      channel: {
        public_label: 'WhatsApp',
        cookie_days: 45,
        greeting: '',
        numbers: [
          { id: 'wa_beta', phone: '+12125550101', display: '+1 (212) 555-0101' },
          { id: 'wa_alpha', phone: '+16173097363', display: '+1 (617) 309-7363' },
        ],
      },
      pinCookie: 'wa_alpha',
    })
    assert.ok(twoWa)
    assert.equal(twoWa.id, 'wa_alpha')
    assert.equal(twoWa.shouldUpdatePin, false)
    assert.equal(twoWa.href, 'https://wa.me/16173097363')

    // 10-row WhatsApp pool distribution + independent randomIndex (never correlated with SMS seed)
    const tenNumbers = Array.from({ length: 10 }, (_, idx) => ({
      id: `wa_${idx + 1}`,
      phone: `+121255501${String(idx).padStart(2, '0')}`,
      display: `+1 (212) 555-01${String(idx).padStart(2, '0')}`,
    }))
    const picked = resolveStickyWhatsAppChannel({
      channel: { public_label: 'WhatsApp', cookie_days: 30, greeting: '', numbers: tenNumbers },
      pinCookie: null,
      randomIndex: () => 7,
    })
    assert.equal(picked?.id, 'wa_8')
    assert.equal(picked?.shouldUpdatePin, true)

    // Disabled/removed pinned row auto re-pins cleanly
    const rePinned = resolveStickyWhatsAppChannel({
      channel: {
        public_label: 'WhatsApp',
        cookie_days: 30,
        greeting: '',
        numbers: tenNumbers.slice(0, 2),
      },
      pinCookie: 'wa_8',
      randomIndex: () => 1,
    })
    assert.equal(rePinned?.id, 'wa_2')
    assert.equal(rePinned?.shouldUpdatePin, true)

    // Blocked cookies -> memoryPin preserves stability until that row is removed
    const memStable = resolveStickyWhatsAppChannel({
      channel: {
        public_label: 'WhatsApp',
        cookie_days: 30,
        greeting: '',
        numbers: tenNumbers.slice(0, 3),
      },
      pinCookie: null,
      memoryPin: 'wa_3',
      randomIndex: () => 0,
    })
    assert.equal(memStable?.id, 'wa_3')

    // Legacy SMS primary-only mode preserves no-pin compatibility; managed 1-row SMS pool pins!
    const primaryOnlySms = resolveStickySmsChannel({
      channel: {
        public_label: 'iMessage / SMS',
        cookie_days: 30,
        numbers: [{ ...PRIMARY_SMS_CONTACT }],
      },
      pinCookie: null,
    })
    assert.equal(primaryOnlySms?.id, 'primary')
    assert.equal(primaryOnlySms?.shouldUpdatePin, false)

    const managedSingleSms = resolveStickySmsChannel({
      channel: {
        public_label: 'iMessage / SMS',
        cookie_days: 30,
        numbers: [{ id: 'sms_custom_1', phone: '+14155550199', display: '+1 (415) 555-0199' }],
      },
      pinCookie: null,
    })
    assert.equal(managedSingleSms?.id, 'sms_custom_1')
    assert.equal(managedSingleSms?.shouldUpdatePin, true)
  })

  it('enforces expanded hard-isolated route predicates, single guarded ON->OFF reload, and strict source guardrails', () => {
    for (const isolated of [
      '/pay',
      '/pay/inv_123',
      '/PAY/INV_123/',
      '/payit',
      '/payit/100/secret',
      '/checkout',
      '/checkout/',
      '//CHECKOUT//',
      '/checkout/success',
      '/checkout/callback',
      '/checkout/return',
      '/checkout/order-pay/99',
      '/account/checkout-resume',
      '/account/checkout-resume/',
      '/tracking',
      '/tracking/meta-payment',
    ]) {
      assert.equal(isCrispExcludedRoute(isolated), true, `Expected excluded: ${isolated}`)
      assert.equal(shouldSetSmsSeedForRequest(isolated, 'GET'), false, `Expected no seed: ${isolated}`)
    }

    // Revocation unit test: OFF doc does not reload; active SDK doc reloads ONCE and cooldown prevents loops
    const env = createFakeCrispEnv('/contact')
    const overrides = { getWindow: () => env.win, getDocument: () => env.doc }
    try {
      const noOp = revokeCrispRuntime({ nowMs: 1_000 }, overrides)
      assert.deepEqual(noOp, { wasSdkActive: false, triggeredReload: false })
      assert.equal(env.getReloadCount(), 0)

      setCrispRuntimeConfig({ enabled: true, websiteId: CANARY_CRISP_ID }, overrides)
      bootstrapCrisp(CANARY_CRISP_ID, overrides)
      injectCrispScript(CANARY_CRISP_ID, overrides)
      assert.equal(env.scripts.length, 1)

      const firstRevoke = revokeCrispRuntime({ nowMs: 2_000 }, overrides)
      assert.deepEqual(firstRevoke, { wasSdkActive: true, triggeredReload: true })
      assert.equal(env.getReloadCount(), 1)
      assert.equal(env.scripts.length, 0)
      assert.equal(env.win.CRISP_WEBSITE_ID, undefined)
      assert.equal(openCrispChat(overrides), false)
      assert.ok(env.sessionStore.get(CRISP_REVOCATION_RELOAD_GUARD_KEY))

      // Even if a fresh doc somehow bootstrapped and revoked 1s later, session cooldown stops reload loop!
      delete env.win[Symbol.for('d4u.web.crisp.boundaryNav.v1') as unknown as keyof CrispBrowserWindow]
      bootstrapCrisp(CANARY_CRISP_ID, overrides)
      const secondRevoke = revokeCrispRuntime({ nowMs: 3_000 }, overrides)
      assert.deepEqual(secondRevoke, { wasSdkActive: true, triggeredReload: false })
      assert.equal(env.getReloadCount(), 1)
    } finally {
      resetCrispRuntimeForTests(overrides)
    }

    // Source guardrails: zero backdrop-blur/filter, zero cookies()/headers()/force-dynamic in static pages, protected bindings intact
    for (const rel of [
      'lib/contact-channels.ts',
      'lib/runtime-config-bff.ts',
      'components/contact/ContactChannelsProvider.tsx',
      'components/contact/DynamicContactSurfaces.tsx',
      'components/contact/SmsContactProvider.tsx',
      'components/chat/CrispChatProvider.tsx',
      'components/chat/ContactLiveChatCard.tsx',
      'components/storefront/ContactChannelMenuPanel.tsx',
      'components/storefront/FloatingContactWidget.tsx',
      'app/custom365d/QuickContacts.tsx',
      'components/layout/SiteHeader.tsx',
      'components/layout/SiteFooter.tsx',
      'components/editorial/EditorialPageShell.tsx',
      'components/cart/CartDrawer.tsx',
      'components/storefront/OurServiceSection.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-(?:blur|filter)/i.test(src),
        false,
        `${rel} must contain zero backdrop-blur / backdrop-filter`
      )
    }

    for (const rel of [
      'app/layout.tsx',
      'app/contact/page.tsx',
      'app/custom365d/page.tsx',
      'app/faqs/page.tsx',
      'app/about/page.tsx',
      'app/custom-jewelry-process/page.tsx',
      'app/trade-in-program-for-returning-customers/page.tsx',
      'app/sms-consent/page.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(
        /\bcookies\s*\(|\bheaders\s*\(|unstable_noStore|force-dynamic/.test(src),
        false,
        `${rel} must remain static SSG`
      )
    }

    // Header raw anchors must be migrated to TrackedContactLink with ZERO manual trackContact calls
    const headerSrc = readFileSync(path.join(SRC_ROOT, 'components/layout/SiteHeader.tsx'), 'utf8')
    assert.equal(headerSrc.includes('trackContact('), false, 'SiteHeader.tsx must have zero manual trackContact() calls')

    // /sms-consent and legal.ts must bind strictly to PROTECTED_CONTACT_CONFIG
    const consentSrc = readFileSync(path.join(SRC_ROOT, 'app/sms-consent/page.tsx'), 'utf8')
    const legalSrc = readFileSync(path.join(SRC_ROOT, 'content/pages/legal.ts'), 'utf8')
    assert.ok(consentSrc.includes('PROTECTED_CONTACT_CONFIG'))
    assert.ok(legalSrc.includes('PROTECTED_CONTACT_CONFIG'))
  })
})

describe('Item 372 E2E: Production Storefront Unified Contact Channels, Dual Sticky Pools, Crisp Revocation, Isolation & Item 364 Parity', () => {
  const host = '127.0.0.1'
  let medusa: Server
  let nextProc: ChildProcess | null = null
  let browser: Browser
  let origin = ''
  let currentPublicSettings: ContactChannelsPublicSettings = makePublicSettings()

  before(async () => {
    assert.ok(
      existsSync(path.join(WEB_ROOT, '.next/BUILD_ID')),
      'Run `npm run build` in apps/web before running Item 372 E2E tests'
    )

    medusa = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)
      if (url.pathname === '/store/contact-channels') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(currentPublicSettings))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'top_ads') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ status: 200, data: { top_ads: [] } }))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'category_tree_all') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify([]))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'feishu_daily_shipments') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ items: [] }))
        return
      }
      if (url.pathname === '/store/legacy' && url.searchParams.get('action') === 'homepage_settings') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ status: 200, data: { crisp_enabled: currentPublicSettings.crisp_enabled } }))
        return
      }
      if (url.pathname === '/store/catalog/context') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ region_id: 'reg_372', sales_channel_id: 'sc_372', currency_code: 'usd' }))
        return
      }
      if (url.pathname === '/store/catalog/products/custom-diamond-pendant') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            product: {
              id: 'prod_item372_custom',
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
              sales_channel_id: 'sc_372',
              region_id: 'reg_372',
              currency_code: 'usd',
              is_ready_to_ship: false,
              thumbnail: 'https://media.example.invalid/item372/pdp.jpg',
              images: ['https://media.example.invalid/item372/pdp.jpg'],
              categories: [{ id: 'cat_hc', handle: 'high-custom', name: 'Custom' }],
              tags: [],
              options: [],
              variants: [],
            },
            region: { id: 'reg_372', currency_code: 'usd' },
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ products: [], items: [], reviews: [] }))
    })

    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const medusaUrl = `http://${host}:${addr.port}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: medusaUrl,
        MEDUSA_PUBLISHABLE_KEY: 'pk_item372_e2e',
        CRISP_WEBSITE_ID: CANARY_CRISP_ID,
      },
    })

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`next start failed:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const match = log.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode === null && nextProc.signalCode === null) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
  })

  it('single fetch per cycle, dual independent sticky SMS & WA pins + greeting, /faqs consistency, and 0 hydration errors (desktop + 390px mobile)', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({
      crisp_enabled: false,
      channels: {
        sms: {
          public_label: 'iMessage / SMS',
          cookie_days: 30,
          numbers: [
            { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' },
            { id: 'sms_2', phone: '+12125550111', display: '+1 (212) 555-0111' },
          ],
        },
        whatsapp: {
          public_label: 'WhatsApp',
          cookie_days: 45,
          greeting: 'Hello, I want a custom quote!',
          numbers: [
            { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' },
            { id: 'wa_2', phone: '+13105550122', display: '+1 (310) 555-0122' },
          ],
        },
        phone: { public_label: 'Call Us', phone: '+16173097891', display: '+1 (617) 309-7891' },
        email: { public_label: 'Email Support', address: 'support@365d4u.com' },
        instagram: { handle: '@365d4u_live', url: 'https://www.instagram.com/365d4u_live/' },
        tiktok: { handle: '@custom365d', url: 'https://www.tiktok.com/@custom365d' },
        facebook: { handle: 'p/Custom365d-100085503407078', url: 'https://www.facebook.com/p/Custom365d-100085503407078/' },
        youtube: { handle: '@custom365d', url: 'https://www.youtube.com/@custom365d' },
      },
    })

    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())

    // Pre-seed _d4u_sms_seed=1 (selects sms_2) and _d4u_wa_pin=wa_2 independently
    await context.addCookies([
      { name: SMS_SEED_COOKIE_NAME, value: '1', url: origin },
      { name: WA_PIN_COOKIE_NAME, value: 'wa_2', url: origin },
    ])

    const page = await context.newPage()
    const errors: string[] = []
    const apiHits: string[] = []
    page.on('pageerror', (e) => errors.push(`pageerror:${e.message}`))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console:${m.text()}`)
    })

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (
          u.pathname === CONTACT_CHANNELS_API_PATH ||
          u.pathname === '/shop/api/runtime-config' ||
          u.pathname === SMS_ROTATION_API_PATH
        ) {
          apiHits.push(u.pathname)
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    await page.goto('/contact', { waitUntil: 'networkidle' })
    const expectedWaHref = 'https://wa.me/13105550122?text=Hello%2C%20I%20want%20a%20custom%20quote!'
    await page.waitForFunction(
      (href) => Boolean(document.querySelector(`main a[href="${href}"]`)),
      expectedWaHref
    )
    assert.ok(await page.locator('main a[href="sms:+12125550111"]').count() >= 1)
    assert.ok(await page.locator('main a[href="https://www.instagram.com/365d4u_live/"]').count() >= 1)

    // Single fetch per mount cycle: ONLY /shop/api/contact-channels (0 runtime-config, 0 sms-rotation)
    assert.deepEqual(apiHits, [CONTACT_CHANNELS_API_PATH])

    const cookies = await context.cookies(origin)
    assert.equal(cookies.find((c) => c.name === SMS_PIN_COOKIE_NAME)?.value, 'sms_2')
    assert.equal(cookies.find((c) => c.name === WA_PIN_COOKIE_NAME)?.value, 'wa_2')

    // /faqs visible intro paragraph MUST match live pinned SMS, WA, and Instagram handle!
    await page.goto('/faqs', { waitUntil: 'networkidle' })
    await page.locator('#start-process summary').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="faq-start-process-intro"]')?.textContent ?? '').includes('+1 (212) 555-0111')
    )
    const faqIntro = (await page.getByTestId('faq-start-process-intro').textContent()) ?? ''
    assert.ok(faqIntro.includes('@365d4u_live'), `FAQ intro must show live handle, got: ${faqIntro}`)
    assert.ok(faqIntro.includes('+1 (212) 555-0111'), `FAQ intro must show pinned SMS, got: ${faqIntro}`)
    assert.ok(faqIntro.includes('+1 (310) 555-0122'), `FAQ intro must show pinned WA, got: ${faqIntro}`)
    assert.equal(faqIntro.includes('+1 (929) 872-7151'), false, 'FAQ intro must not contradict pinned SMS')
    assert.equal(
      await page.locator(`[data-testid="faq-start-process-links"] a[href="${expectedWaHref}"]`).count(),
      1
    )

    // Disable pinned wa_2 on backend -> focus revalidation seamlessly re-pins to wa_1!
    currentPublicSettings = {
      ...currentPublicSettings,
      channels: {
        ...currentPublicSettings.channels,
        whatsapp: {
          public_label: 'WhatsApp',
          cookie_days: 45,
          greeting: '',
          numbers: [{ id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' }],
        },
      },
    }
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(() =>
      Boolean(document.querySelector('[data-testid="faq-start-process-links"] a[href="https://wa.me/16173097363"]'))
    )
    const cookiesAfterFailover = await context.cookies(origin)
    assert.equal(cookiesAfterFailover.find((c) => c.name === WA_PIN_COOKIE_NAME)?.value, 'wa_1')

    // Mobile 390px viewport smoke with blocked cookies (in-memory sticky fallback)
    const mobileCtx = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    })
    t.after(() => mobileCtx.close())
    const mobilePage = await mobileCtx.newPage()
    mobilePage.on('pageerror', (e) => errors.push(`mobile-pageerror:${e.message}`))
    mobilePage.on('console', (m) => {
      if (m.type() === 'error') errors.push(`mobile-console:${m.text()}`)
    })
    await mobilePage.addInitScript(() => {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => '',
        set: () => {},
      })
    })
    await mobilePage.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })
    await mobilePage.goto('/contact', { waitUntil: 'networkidle' })
    const initialSmsHref = await mobilePage.locator('[data-testid="contact-page-card-sms"]').getAttribute('href')
    assert.ok(initialSmsHref === 'sms:+19298727151' || initialSmsHref === 'sms:+12125550111')
    // Revalidate on same document with blocked cookies -> in-memory pin preserves exact same SMS number!
    await mobilePage.evaluate(() => window.dispatchEvent(new Event('focus')))
    await mobilePage.waitForTimeout(200)
    assert.equal(
      await mobilePage.locator('[data-testid="contact-page-card-sms"]').getAttribute('href'),
      initialSmsHref
    )

    assert.deepEqual(errors, [], `Expected 0 hydration/console errors, got: ${errors.join('; ')}`)
  })

  it('hides disabled channels cleanly without primary fallback, honors floating_enabled=false & ordering, and keeps protected legal/10DLC/brand surfaces locked', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({
      crisp_enabled: false,
      channels: {
        // sms & whatsapp intentionally omitted (visible=false)
        phone: { public_label: 'Direct Concierge Line', phone: '+14155550188', display: '+1 (415) 555-0188' },
        email: { public_label: 'Concierge Email', address: 'concierge@365d4u.com' },
        instagram: { handle: '@365d4u_studio', url: 'https://www.instagram.com/365d4u_studio/' },
        youtube: { handle: '@365d4u_yt', url: 'https://www.youtube.com/@365d4u_yt' },
      },
      surfaces: {
        floating_enabled: false,
        quick: ['phone'],
        header: ['phone', 'email'],
        footer_social: ['youtube', 'instagram'],
        contact: ['phone', 'email', 'instagram'],
        custom365d: ['phone', 'email'],
      },
      support: {
        concierge_title: 'Atelier Concierge',
        hours_label: 'Studio Support Hours',
        hours_detail: 'Mon–Fri, 9:00 AM–6:00 PM EST.',
        response_time: 'Average response time: within 4 business hours.',
      },
    })

    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (u.pathname === '/api/tracking/events') {
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    // 1. /contact: SMS & WA completely hidden (NEVER fallback to +1 (929) 872-7151!), floating widget hidden, custom support hours shown
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="contact-support-hours-card"]')?.textContent ?? '').includes('Mon–Fri, 9:00 AM–6:00 PM EST.')
    )
    assert.equal(await page.getByTestId('floating-contact-widget').count(), 0)
    assert.equal(await page.locator('[data-testid="contact-page-card-sms"]').count(), 0)
    assert.equal(await page.locator('[data-testid="contact-page-card-whatsapp"]').count(), 0)
    assert.equal(await page.locator('main a[href^="sms:"]').count(), 0)
    assert.equal(await page.locator('main a[href*="wa.me"]').count(), 0)
    assert.equal(await page.locator('main a[href="mailto:concierge@365d4u.com"]').count(), 1)
    assert.equal(await page.locator('main a[href="tel:+14155550188"]').count(), 1)

    // Header popover order: phone first, email second, 0 SMS
    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    const headerLinks = await page
      .locator('header a[href^="tel:"], header a[href^="mailto:"], header a[href^="sms:"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('href')))
    assert.deepEqual(headerLinks, ['tel:+14155550188', 'mailto:concierge@365d4u.com'])

    // Footer social order: YouTube then Instagram; operational email updated; legal copyright LOCKED
    const footerSocials = await page
      .locator('footer a[target="_blank"]')
      .evaluateAll((els) => els.map((e) => e.textContent?.trim()))
    assert.deepEqual(footerSocials, ['YouTube', 'Instagram'])
    const footerText = (await page.locator('footer').textContent()) ?? ''
    assert.ok(footerText.includes('concierge@365d4u.com'))
    assert.ok(footerText.includes('© 2026 365D4U · Custom365D'))
    assert.ok(footerText.includes('Masterpiece Innovation Design Co., Limited.'))

    // 2. /custom365d: dynamic quick channels (phone only, zero SMS/WA) and Brand information & order FAQs <details> removed!
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      Boolean(document.querySelector('main #contact a[href="tel:+14155550188"]'))
    )
    const quickIds = await page
      .locator('main #contact a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(quickIds, ['phone'])
    assert.equal(await page.locator('main a[href^="sms:"]').count(), 0)
    assert.equal(await page.locator('main a[href*="wa.me"]').count(), 0)
    assert.equal(await page.locator('main details').count(), 0)
    assert.equal(await page.locator('[data-testid="custom365d-care-channels"]').count(), 0)
    const custom365dText = (await page.locator('main').textContent()) ?? ''
    assert.equal(custom365dText.includes('Brand information & order FAQs'), false)

    // 3. /faqs & /custom-jewelry-process & /about & EditorialPageShell strip reflect live config cleanly
    await page.goto('/faqs', { waitUntil: 'networkidle' })
    await page.locator('#start-process summary').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="faq-start-process-intro"]')?.textContent ?? '').includes('@365d4u_studio')
    )
    const faqHiddenIntro = (await page.getByTestId('faq-start-process-intro').textContent()) ?? ''
    assert.equal(faqHiddenIntro.includes('929'), false)
    assert.equal(faqHiddenIntro.includes('WhatsApp'), false)
    const helpStripText = (await page.getByTestId('editorial-concierge-help-strip').textContent()) ?? ''
    assert.ok(helpStripText.includes('Mon–Fri, 9:00 AM–6:00 PM EST.'))
    assert.ok(helpStripText.includes('concierge@365d4u.com'))

    // 3b. Home page OurServiceSection & CartDrawer reflect live email/support while keeping 1.5 Years Free Warranty locked!
    await page.goto('/', { waitUntil: 'networkidle' })
    const serviceSectionText = (await page.locator('section[aria-label="Our Service"]').textContent()) ?? ''
    assert.ok(serviceSectionText.includes('1.5 years of free warranty'))
    assert.ok(serviceSectionText.includes('Atelier Concierge'))
    await page.getByTestId('header-cart-button').click()
    await page.waitForFunction(() =>
      (document.body.textContent ?? '').includes('Questions? Email concierge@365d4u.com')
    )
    const bodyWithCart = (await page.locator('body').textContent()) ?? ''
    assert.ok(bodyWithCart.includes('Atelier Concierge · 1.5 Years Free Warranty'))
    assert.ok(bodyWithCart.includes('Questions? Email concierge@365d4u.com'))

    // 3c. Empty quick list & empty header fallback: header mail icon becomes direct /contact link, PDP menu shows /contact CTA & focuses cleanly!
    currentPublicSettings = makePublicSettings({
      crisp_enabled: false,
      channels: {
        email: { public_label: 'Concierge Email', address: 'concierge@365d4u.com' },
      },
      surfaces: {
        floating_enabled: true,
        quick: [],
        header: [],
        footer_social: [],
        contact: ['email'],
        custom365d: ['email'],
      },
    })
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'networkidle' })
    await page.waitForFunction(() =>
      Boolean(document.querySelector('header a[href="/contact"][aria-label="Contact 365D4U"]'))
    )
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-empty-fallback').waitFor({ state: 'visible' })
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-more-options'
    )

    // 4. Protected surfaces MUST remain strictly locked to immutable constants even when operational channels changed!
    await page.goto('/sms-consent', { waitUntil: 'networkidle' })
    const consentText = (await page.locator('main').textContent()) ?? ''
    assert.ok(consentText.includes('support@365d4u.com'))
    assert.ok(consentText.includes('+1 (929) 872-7151'))
    assert.ok(consentText.includes('+1 (617) 309-7363'))
    assert.equal(consentText.includes('concierge@365d4u.com'), false)

    for (const legalPath of [
      '/privacy-policy',
      '/terms-conditions',
      '/refund_returns',
      '/shipping-policy',
      '/intellectual-property-rights',
    ]) {
      await page.goto(legalPath, { waitUntil: 'networkidle' })
      // Policy body (excluding bottom operational help strip) keeps locked support@365d4u.com
      const policyBodyText = await page.evaluate(() => {
        const main = document.querySelector('main')
        if (!main) return ''
        const clone = main.cloneNode(true) as HTMLElement
        clone.querySelector('[data-testid="editorial-concierge-help-strip"]')?.remove()
        return clone.textContent ?? ''
      })
      assert.ok(
        policyBodyText.includes('support@365d4u.com'),
        `${legalPath} policy body must retain immutable support@365d4u.com`
      )
      assert.equal(
        policyBodyText.includes('concierge@365d4u.com'),
        false,
        `${legalPath} policy body must not mutate to operational email`
      )
    }

    assert.deepEqual(errors, [])
  })

  it('enforces active-tab Crisp OFF -> ON -> OFF revocation (single guarded reload) and /checkout + /pay + /tracking hard isolation', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({ crisp_enabled: false })

    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())
    const page = await context.newPage()
    const crispRequests: string[] = []
    const contactApiRequests: string[] = []
    const livestreamRequests: string[] = []
    const sessionProbes: string[] = []
    let docLoads = 0
    page.on('load', () => {
      docLoads += 1
    })

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.href.startsWith('https://client.crisp.chat/')) {
        crispRequests.push(u.href)
        return route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: MOCK_CRISP_SDK,
        })
      }
      if (u.origin === origin) {
        if (u.pathname === CONTACT_CHANNELS_API_PATH) contactApiRequests.push(u.pathname)
        if (u.pathname === '/shop/api/livestream') livestreamRequests.push(u.pathname)
        if (u.pathname === '/account/api/auth/session') {
          sessionProbes.push(u.pathname)
          return route.fulfill({ json: { authenticated: false, customer: null } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    // 1. Start OFF -> 0 Crisp requests, 0 scripts, 0 Live Chat buttons
    await page.goto('/contact', { waitUntil: 'networkidle' })
    assert.equal(crispRequests.length, 0)
    assert.equal(await page.getByTestId('contact-live-chat-card').count(), 0)
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )

    // 2. Flip ON without rebuilding -> focus triggers active-tab refresh -> Crisp boots!
    currentPublicSettings = makePublicSettings({ crisp_enabled: true })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(
      () => (window as unknown as { __crispLoadedCount?: number }).__crispLoadedCount === 1
    )
    await page.getByTestId('contact-live-chat-card').waitFor({ state: 'visible' })
    assert.deepEqual(crispRequests, [CRISP_SCRIPT_URL])

    // 3. Flip OFF on the SAME active tab -> focus triggers revocation + ONE clean full-document reload!
    currentPublicSettings = makePublicSettings({ crisp_enabled: false })
    crispRequests.length = 0
    const loadsBeforeRevoke = docLoads
    const reloadPromise = page.waitForEvent('load')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await reloadPromise
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(250)

    assert.equal(docLoads, loadsBeforeRevoke + 1, 'Same-tab ON->OFF revocation must reload exactly once (no reload loop)')
    assert.equal(crispRequests.length, 0, 'Reloaded OFF document must make 0 Crisp requests')
    assert.equal(await page.getByTestId('contact-live-chat-card').count(), 0)
    assert.equal(
      await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
      'undefined'
    )

    // 4. Hard isolation with backend Crisp ON across /checkout*, /account/checkout-resume, /pay*, /tracking*
    currentPublicSettings = makePublicSettings({ crisp_enabled: true })
    for (const isolatedPath of [
      '/checkout',
      '/checkout/success',
      '/checkout/callback',
      '/checkout/return',
      '/account/checkout-resume',
      '/pay/tok_item372',
      '/payit/100/secret',
    ]) {
      crispRequests.length = 0
      contactApiRequests.length = 0
      livestreamRequests.length = 0
      sessionProbes.length = 0
      const res = await fetch(`${origin}${isolatedPath}`, { redirect: 'manual' })
      assert.equal(
        res.headers.getSetCookie().some((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`)),
        false,
        `Middleware must not set _d4u_sms_seed on ${isolatedPath}`
      )
      await page.goto(isolatedPath, { waitUntil: 'load' })
      await page.waitForTimeout(150)
      assert.equal(contactApiRequests.length, 0, `${isolatedPath} must make 0 contact-channels fetches`)
      assert.equal(livestreamRequests.length, 0, `${isolatedPath} must make 0 livestream fetches`)
      assert.equal(crispRequests.length, 0, `${isolatedPath} must load 0 Crisp scripts`)
      assert.equal(sessionProbes.length, 0, `${isolatedPath} must make 0 Crisp session probes`)
      assert.equal(
        await page.evaluate(() => typeof (window as unknown as { $crisp?: unknown }).$crisp),
        'undefined'
      )
    }

    // /tracking/meta-payment stays untouched and gets 0 _d4u_sms_seed
    const metaPayRes = await fetch(`${origin}/tracking/meta-payment`, { redirect: 'manual' })
    assert.equal(
      metaPayRes.headers.getSetCookie().some((c) => c.startsWith(`${SMS_SEED_COOKIE_NAME}=`)),
      false
    )
  })

  it('Item 364 Meta Pixel & GA4 parity: EXACTLY ONE Contact event per allowed click across all surfaces (including migrated header anchors) with ZERO PII/destination metadata', async (t: TestContext) => {
    currentPublicSettings = makePublicSettings({
      crisp_enabled: true,
      channels: {
        sms: {
          public_label: 'iMessage / SMS',
          cookie_days: 30,
          numbers: [{ id: 'sms_2', phone: '+12125550111', display: '+1 (212) 555-0111' }],
        },
        whatsapp: {
          public_label: 'WhatsApp',
          cookie_days: 30,
          greeting: 'SECRET_GREETING_NEVER_TRACK',
          numbers: [{ id: 'wa_2', phone: '+13105550122', display: '+1 (310) 555-0122' }],
        },
        phone: { public_label: 'Call Us', phone: '+16173097891', display: '+1 (617) 309-7891' },
        email: { public_label: 'Email Support', address: 'support@365d4u.com' },
        instagram: { handle: '@365d4u', url: 'https://www.instagram.com/365d4u/' },
        tiktok: { handle: '@custom365d', url: 'https://www.tiktok.com/@custom365d' },
        facebook: { handle: 'p/Custom365d-100085503407078', url: 'https://www.facebook.com/p/Custom365d-100085503407078/' },
        youtube: { handle: '@custom365d', url: 'https://www.youtube.com/@custom365d' },
      },
    })

    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())
    const page = await context.newPage()
    const contactPosts: Array<Record<string, unknown>> = []

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.href.startsWith('https://client.crisp.chat/')) {
        return route.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK_CRISP_SDK })
      }
      if (u.origin === origin) {
        if (u.pathname === '/api/tracking/events' && route.request().method() === 'POST') {
          try {
            const payload = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>
            if (payload.event_name === 'contact') contactPosts.push(payload)
          } catch {
            // ignore
          }
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    const installPreventOutboundNav = async (targetPage: typeof page) => {
      await targetPage.evaluate(() => {
        document.addEventListener(
          'click',
          (event) => {
            const a = (event.target as Element | null)?.closest('a')
            if (!a) return
            const href = a.getAttribute('href') ?? ''
            if (/^(mailto:|sms:|tel:|https?:\/\/)/.test(href)) {
              event.preventDefault()
            }
          },
          false
        )
      })
    }

    const expectSingleContact = async (
      action: () => Promise<void>,
      expectedChannel: string,
      expectedPlacement: string
    ) => {
      const beforeCount = contactPosts.length
      await action()
      await page.waitForTimeout(120)
      const delta = contactPosts.slice(beforeCount)
      assert.equal(
        delta.length,
        1,
        `Expected EXACTLY 1 Contact event for ${expectedPlacement}/${expectedChannel}, got ${delta.length}: ${JSON.stringify(delta)}`
      )
      const ev = delta[0]!
      const meta = (ev.metadata ?? {}) as Record<string, unknown>
      assert.equal(meta.channel, expectedChannel)
      assert.equal(meta.placement, expectedPlacement)
      const serialized = JSON.stringify(ev)
      for (const forbidden of [
        '2125550111',
        '3105550122',
        '6173097891',
        'support@365d4u.com',
        'SECRET_GREETING_NEVER_TRACK',
        'sms_2',
        'wa_2',
        '_d4u_wa_pin',
        '_d4u_sms_pin',
      ]) {
        assert.equal(
          serialized.includes(forbidden),
          false,
          `Contact tracking payload leaked forbidden value "${forbidden}": ${serialized}`
        )
      }
    }

    // Load /contact -> 0 Contact events on render or menu open!
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await page.getByTestId('contact-live-chat-card').waitFor({ state: 'visible' })
    await installPreventOutboundNav(page)
    assert.equal(contactPosts.length, 0, 'Render must emit 0 Contact events')

    // Desktop header popover: Email, SMS, Phone MUST each fire EXACTLY 1 event (zero double-firing!)
    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    await page.locator('header a[href="mailto:support@365d4u.com"]').waitFor({ state: 'visible' })
    assert.equal(contactPosts.length, 0, 'Opening header popover must emit 0 Contact events')

    await expectSingleContact(
      () => page.locator('header a[href="mailto:support@365d4u.com"]').click(),
      'email',
      'header_footer'
    )
    await expectSingleContact(
      () => page.locator('header a[href="sms:+12125550111"]').click(),
      'sms',
      'header_footer'
    )
    await expectSingleContact(
      () => page.locator('header a[href="tel:+16173097891"]').click(),
      'phone',
      'header_footer'
    )

    // Floating widget: opening emits 0 events; clicking SMS, WhatsApp, Phone, Live Chat each emits 1 event
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(contactPosts.length, 3, 'Opening floating widget must emit 0 Contact events')

    await expectSingleContact(
      () => page.getByTestId('floating-contact-channel-sms').click(),
      'sms',
      'floating_contact_widget'
    )
    await expectSingleContact(
      () => page.getByTestId('floating-contact-channel-whatsapp').click(),
      'whatsapp',
      'floating_contact_widget'
    )
    await expectSingleContact(
      () => page.getByTestId('floating-contact-channel-phone').click(),
      'phone',
      'floating_contact_widget'
    )
    await expectSingleContact(
      () => page.getByTestId('floating-contact-channel-live-chat').click(),
      'live_chat',
      'floating_contact_widget'
    )

    // /contact page cards & Footer
    await expectSingleContact(
      () => page.getByTestId('contact-page-card-whatsapp').click(),
      'whatsapp',
      'contact_page'
    )
    await expectSingleContact(
      () => page.locator('footer a[href="mailto:support@365d4u.com"]').click(),
      'email',
      'header_footer'
    )
    await expectSingleContact(
      () => page.locator('footer a[aria-label="Instagram"]').click(),
      'social',
      'header_footer'
    )

    // /custom365d & /faqs
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    await installPreventOutboundNav(page)
    assert.equal(await page.locator('main details').count(), 0)
    assert.equal(await page.locator('[data-testid="custom365d-care-channels"]').count(), 0)
    for (const channel of ['sms', 'whatsapp', 'phone']) {
      await expectSingleContact(
        () => page.locator(`main #contact a[data-contact-channel-id="${channel}"]`).click(),
        channel,
        'custom365d_notice'
      )
    }

    await page.goto('/faqs', { waitUntil: 'networkidle' })
    await installPreventOutboundNav(page)
    await page.locator('#start-process summary').click()
    await expectSingleContact(
      () => page.locator('[data-testid="faq-start-process-links"] a[href^="sms:"]').click(),
      'sms',
      'faq'
    )

    // PDP custom quote click preserves productId, productHandle, pageType=product, placement=pdp_custom_cta
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'networkidle' })
    await installPreventOutboundNav(page)
    const pdpQuoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await pdpQuoteBtn.waitFor({ state: 'visible' })
    await pdpQuoteBtn.click()
    await page.getByTestId('pdp-custom-quote-channel-whatsapp').waitFor({ state: 'visible' })
    const beforePdp = contactPosts.length
    await page.getByTestId('pdp-custom-quote-channel-whatsapp').click()
    await page.waitForTimeout(120)
    const pdpDelta = contactPosts.slice(beforePdp)
    assert.equal(pdpDelta.length, 1)
    assert.deepEqual((pdpDelta[0] as { metadata: Record<string, unknown> }).metadata, {
      channel: 'whatsapp',
      placement: 'pdp_custom_cta',
      page_type: 'product', pricing_mode: 'custom_quote',
      product_id: 'prod_item372_custom',
      product_handle: 'custom-diamond-pendant',
    })

    // Mobile 390px header drawer: Email, SMS, Phone each fire EXACTLY 1 mobile_header_contact event!
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await installPreventOutboundNav(page)
    await page.locator('header button[aria-label="Menu"]').click()
    await page.locator('a[aria-label="Mail"][href="mailto:support@365d4u.com"]').waitFor({ state: 'visible' })
    await expectSingleContact(
      () => page.locator('a[aria-label="Mail"][href="mailto:support@365d4u.com"]').click(),
      'email',
      'header_footer'
    )
    await expectSingleContact(
      () => page.locator('a[aria-label="SMS"][href="sms:+12125550111"]').click(),
      'sms',
      'header_footer'
    )
    await expectSingleContact(
      () => page.locator('a[aria-label="Call us"][href="tel:+16173097891"]').click(),
      'phone',
      'header_footer'
    )
  })

  it('Item 419 E2E: default surfaces hide quick email & header WhatsApp; opting in renders email across quick surfaces & sticky WhatsApp alongside phone in desktop/mobile headers with exact tracking & 0 backdrop-blur', async (t: TestContext) => {
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 900 },
    })
    t.after(() => context.close())

    const page = await context.newPage()
    const errors: string[] = []
    const contactPosts: Array<Record<string, unknown>> = []
    page.on('pageerror', (e) => errors.push(`pageerror:${e.message}`))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console:${m.text()}`)
    })

    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === origin) {
        if (u.pathname === '/api/tracking/events' && route.request().method() === 'POST') {
          try {
            const payload = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>
            if (payload.event_name === 'contact') contactPosts.push(payload)
          } catch {
            // ignore
          }
          return route.fulfill({ status: 202, json: { ok: true } })
        }
        if (u.pathname.startsWith('/account/api/')) {
          return route.fulfill({ json: { authenticated: false, cart: null, items: [] } })
        }
        return route.continue()
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' })
    })

    const installPreventOutboundNav = async () => {
      await page.evaluate(() => {
        document.addEventListener(
          'click',
          (event) => {
            const a = (event.target as Element | null)?.closest('a')
            if (!a) return
            const href = a.getAttribute('href') ?? ''
            if (/^(mailto:|sms:|tel:|https?:\/\/)/.test(href)) {
              event.preventDefault()
            }
          },
          false
        )
      })
    }

    const assertZeroBackdropBlur = async (label: string, selector: string) => {
      const hits = await page.evaluate((sel) => {
        const root = document.querySelector(sel)
        if (!root) return [`MISSING:${sel}`]
        const found: string[] = []
        for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
          const bf = window.getComputedStyle(el).backdropFilter || ''
          if (bf && bf !== 'none') found.push(`${el.tagName}:${bf}`)
        }
        return found
      }, selector)
      assert.deepEqual(hits, [], `${label} (${selector}) must have 0 backdrop-filter styles, got: ${hits.join(', ')}`)
    }

    // 1. Default surfaces: quick omits email, header omits whatsapp (desktop & mobile)
    currentPublicSettings = makePublicSettings({ crisp_enabled: false })
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('floating-contact-channel-email').count(), 0)
    await page.keyboard.press('Escape')

    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    await page.getByTestId('header-contact-popover').waitFor({ state: 'visible' })
    const defaultDesktopHeaderIds = await page
      .locator('[data-testid="header-contact-popover"] a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(defaultDesktopHeaderIds, ['email', 'sms', 'phone'])
    assert.equal(await page.locator('[data-testid="header-contact-popover"] a[href*="wa.me"]').count(), 0)

    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    const defaultCustom365dIds = await page
      .locator('main #contact a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(defaultCustom365dIds, ['sms', 'whatsapp', 'phone'])

    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'networkidle' })
    const defaultQuoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await defaultQuoteBtn.waitFor({ state: 'visible' })
    await defaultQuoteBtn.click()
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('pdp-custom-quote-channel-email').count(), 0)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await page.locator('header button[aria-label="Menu"]').click()
    await page.getByTestId('mobile-header-contact-bar').waitFor({ state: 'visible' })
    const defaultMobileHeaderIds = await page
      .locator('[data-testid="mobile-header-contact-bar"] a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(defaultMobileHeaderIds, ['email', 'sms', 'phone'])

    // 2. Opt-in: quick includes email FIRST; header includes sticky WhatsApp + phone together
    await context.addCookies([
      { name: WA_PIN_COOKIE_NAME, value: 'wa_2', url: origin },
    ])
    await page.setViewportSize({ width: 1440, height: 900 })
    const expectedWaHref = 'https://wa.me/13105550122?text=Hello%20from%20header!'
    currentPublicSettings = makePublicSettings({
      crisp_enabled: false,
      channels: {
        sms: {
          public_label: 'iMessage / SMS',
          cookie_days: 30,
          numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' }],
        },
        whatsapp: {
          public_label: 'WhatsApp VIP',
          cookie_days: 45,
          greeting: 'Hello from header!',
          numbers: [
            { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' },
            { id: 'wa_2', phone: '+13105550122', display: '+1 (310) 555-0122' },
          ],
        },
        phone: { public_label: 'Call Us', phone: '+16173097891', display: '+1 (617) 309-7891' },
        email: { public_label: 'Concierge Email', address: 'concierge@365d4u.com' },
        instagram: { handle: '@365d4u', url: 'https://www.instagram.com/365d4u/' },
        tiktok: { handle: '@custom365d', url: 'https://www.tiktok.com/@custom365d' },
        facebook: { handle: 'p/Custom365d-100085503407078', url: 'https://www.facebook.com/p/Custom365d-100085503407078/' },
        youtube: { handle: '@custom365d', url: 'https://www.youtube.com/@custom365d' },
      },
      surfaces: {
        floating_enabled: true,
        quick: ['email', 'sms', 'whatsapp', 'phone'],
        header: ['whatsapp', 'phone', 'email', 'sms'],
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'],
        contact: ['sms', 'whatsapp', 'phone', 'email', 'instagram'],
        custom365d: ['email', 'sms', 'whatsapp', 'phone'],
      },
    })

    // 2a. Floating Contact us menu + Desktop header popover (whatsapp + phone coexisting)
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await installPreventOutboundNav()
    await page.getByTestId('floating-contact-trigger').click()
    await page.getByTestId('floating-contact-channel-email').waitFor({ state: 'visible' })
    const floatingQuickIds = await page
      .locator('[data-testid="floating-contact-panel"] [data-contact-channel-action="true"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(floatingQuickIds, ['email', 'sms', 'whatsapp', 'phone'])
    const floatingEmailLink = page.getByTestId('floating-contact-channel-email')
    assert.equal(await floatingEmailLink.getAttribute('href'), 'mailto:concierge@365d4u.com')
    assert.equal(await floatingEmailLink.getAttribute('target'), null)
    const floatingEmailText = (await floatingEmailLink.textContent()) ?? ''
    assert.ok(floatingEmailText.includes('Concierge Email'))
    assert.ok(floatingEmailText.includes('concierge@365d4u.com'))
    assert.equal(await floatingEmailLink.locator('svg.lucide-mail').count(), 1)
    await assertZeroBackdropBlur('floating-contact-optin', '[data-testid="floating-contact-panel"]')

    const beforeFloatEmail = contactPosts.length
    await floatingEmailLink.click()
    await page.waitForTimeout(120)
    const floatEmailEvents = contactPosts.slice(beforeFloatEmail)
    assert.equal(floatEmailEvents.length, 1)
    assert.equal((floatEmailEvents[0]!.metadata as Record<string, unknown>).channel, 'email')
    assert.equal((floatEmailEvents[0]!.metadata as Record<string, unknown>).placement, 'floating_contact_widget')
    assert.equal(JSON.stringify(floatEmailEvents[0]).includes('concierge@365d4u.com'), false)
    await page.keyboard.press('Escape')

    // Desktop header popover: whatsapp FIRST, phone SECOND, distinct hrefs, icons, aria-labels & tracking!
    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    await page.getByTestId('header-contact-popover').waitFor({ state: 'visible' })
    const desktopHeaderIds = await page
      .locator('[data-testid="header-contact-popover"] a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(desktopHeaderIds, ['whatsapp', 'phone', 'email', 'sms'])
    const desktopWaLink = page.locator('[data-testid="header-contact-popover"] a[data-contact-channel-id="whatsapp"]')
    const desktopPhoneLink = page.locator('[data-testid="header-contact-popover"] a[data-contact-channel-id="phone"]')
    assert.equal(await desktopWaLink.getAttribute('href'), expectedWaHref)
    assert.equal(await desktopWaLink.getAttribute('target'), '_blank')
    assert.equal(await desktopWaLink.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(await desktopWaLink.getAttribute('aria-label'), 'Chat on WhatsApp')
    assert.equal(await desktopWaLink.getAttribute('title'), 'WhatsApp VIP')
    assert.equal(await desktopPhoneLink.getAttribute('href'), 'tel:+16173097891')
    assert.equal(await desktopPhoneLink.getAttribute('aria-label'), 'Call support')
    // Verify WhatsApp icon SVG differs from Phone icon SVG (no fallthrough!)
    const desktopWaSvg = await desktopWaLink.locator('svg').innerHTML()
    const desktopPhoneSvg = await desktopPhoneLink.locator('svg').innerHTML()
    assert.notEqual(desktopWaSvg, desktopPhoneSvg)
    await assertZeroBackdropBlur('desktop-header-optin', '[data-testid="header-contact-popover"]')

    const beforeDeskWa = contactPosts.length
    await desktopWaLink.click()
    await page.waitForTimeout(120)
    const deskWaEvents = contactPosts.slice(beforeDeskWa)
    assert.equal(deskWaEvents.length, 1)
    assert.equal((deskWaEvents[0]!.metadata as Record<string, unknown>).channel, 'whatsapp')
    assert.equal((deskWaEvents[0]!.metadata as Record<string, unknown>).placement, 'header_footer')
    assert.equal(JSON.stringify(deskWaEvents[0]).includes('3105550122'), false)
    assert.equal(JSON.stringify(deskWaEvents[0]).includes('Hello from header!'), false)

    const beforeDeskPhone = contactPosts.length
    await desktopPhoneLink.click()
    await page.waitForTimeout(120)
    assert.equal(contactPosts.slice(beforeDeskPhone).length, 1)
    assert.equal((contactPosts[beforeDeskPhone]!.metadata as Record<string, unknown>).channel, 'phone')

    // 2b. PDP custom quote menu renders email in configured order with Mail glyph & PDP tracking
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'networkidle' })
    await installPreventOutboundNav()
    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await quoteBtn.waitFor({ state: 'visible' })
    await quoteBtn.click()
    await page.getByTestId('pdp-custom-quote-channel-email').waitFor({ state: 'visible' })
    const pdpQuickIds = await page
      .locator('[data-testid="pdp-custom-quote-panel"] [data-contact-channel-action="true"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(pdpQuickIds, ['email', 'sms', 'whatsapp', 'phone'])
    const pdpEmailLink = page.getByTestId('pdp-custom-quote-channel-email')
    assert.equal(await pdpEmailLink.getAttribute('href'), 'mailto:concierge@365d4u.com')
    assert.equal(await pdpEmailLink.locator('svg.lucide-mail').count(), 1)
    const beforePdpEmail = contactPosts.length
    await pdpEmailLink.click()
    await page.waitForTimeout(120)
    const pdpEmailEvents = contactPosts.slice(beforePdpEmail)
    assert.equal(pdpEmailEvents.length, 1)
    assert.deepEqual((pdpEmailEvents[0] as { metadata: Record<string, unknown> }).metadata, {
      channel: 'email',
      placement: 'pdp_custom_cta',
      page_type: 'product', pricing_mode: 'custom_quote',
      product_id: 'prod_item372_custom',
      product_handle: 'custom-diamond-pendant',
    })

    // 2c. /custom365d QuickContacts renders email in configured order with Mail glyph & tracking
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    await installPreventOutboundNav()
    await page.waitForSelector('main #contact a[data-contact-channel-id="email"]')
    const custom365dQuickIds = await page
      .locator('main #contact a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(custom365dQuickIds, ['email', 'sms', 'whatsapp', 'phone'])
    const custom365dEmailLink = page.locator('main #contact a[data-contact-channel-id="email"]')
    assert.equal(await custom365dEmailLink.getAttribute('href'), 'mailto:concierge@365d4u.com')
    assert.equal(await custom365dEmailLink.locator('svg.lucide-mail').count(), 1)
    // A correct href and textContent can still hide the address or phone digits behind an ellipsis.
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const destinations = page.locator('main #contact a[data-contact-channel-id]').getByText(/@|^\+1/)
      assert.equal(await destinations.count(), 4)
      const clipped = await destinations.evaluateAll(els =>
        els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent)
      )
      assert.deepEqual(clipped, [], `Quick contact destinations clipped at ${width}px`)
    }
    const before365Email = contactPosts.length
    await custom365dEmailLink.click()
    await page.waitForTimeout(120)
    assert.equal(contactPosts.slice(before365Email).length, 1)
    assert.equal((contactPosts[before365Email]!.metadata as Record<string, unknown>).channel, 'email')
    assert.equal((contactPosts[before365Email]!.metadata as Record<string, unknown>).placement, 'custom365d_notice')

    // 2d. Mobile 390px header drawer contact bar & /custom365d QuickContacts
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    await installPreventOutboundNav()
    await page.waitForSelector('main #contact a[data-contact-channel-id="email"]')
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
    assert.ok(mobileOverflow <= 2, `/custom365d 4-channel mobile overflowed by ${mobileOverflow}px`)

    await page.locator('header button[aria-label="Menu"]').click()
    await page.getByTestId('mobile-header-contact-bar').waitFor({ state: 'visible' })
    const mobileHeaderIds = await page
      .locator('[data-testid="mobile-header-contact-bar"] a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(mobileHeaderIds, ['whatsapp', 'phone', 'email', 'sms'])
    const mobileWaLink = page.locator('[data-testid="mobile-header-contact-bar"] a[data-contact-channel-id="whatsapp"]')
    const mobilePhoneLink = page.locator('[data-testid="mobile-header-contact-bar"] a[data-contact-channel-id="phone"]')
    assert.equal(await mobileWaLink.getAttribute('href'), expectedWaHref)
    assert.equal(await mobileWaLink.getAttribute('target'), '_blank')
    assert.equal(await mobileWaLink.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(await mobileWaLink.getAttribute('aria-label'), 'WhatsApp')
    assert.equal(await mobilePhoneLink.getAttribute('href'), 'tel:+16173097891')
    assert.notEqual(
      await mobileWaLink.locator('svg').innerHTML(),
      await mobilePhoneLink.locator('svg').innerHTML()
    )
    await assertZeroBackdropBlur('mobile-header-optin', '[data-testid="mobile-header-contact-bar"]')

    const beforeMobWa = contactPosts.length
    await mobileWaLink.click()
    await page.waitForTimeout(120)
    const mobWaEvents = contactPosts.slice(beforeMobWa)
    assert.equal(mobWaEvents.length, 1)
    assert.equal((mobWaEvents[0]!.metadata as Record<string, unknown>).channel, 'whatsapp')
    assert.equal((mobWaEvents[0]!.metadata as Record<string, unknown>).placement, 'header_footer')
    assert.equal(JSON.stringify(mobWaEvents[0]).includes('3105550122'), false)

    // 2e. Reverse header coexistence order ['phone', 'whatsapp'] on desktop & mobile
    currentPublicSettings = {
      ...currentPublicSettings,
      surfaces: {
        ...currentPublicSettings.surfaces,
        header: ['phone', 'whatsapp'],
      },
    }
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(() => {
      const ids = Array.from(
        document.querySelectorAll('[data-testid="mobile-header-contact-bar"] a[data-contact-channel-id]')
      ).map((e) => e.getAttribute('data-contact-channel-id'))
      return ids.length === 2 && ids[0] === 'phone' && ids[1] === 'whatsapp'
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('header button[aria-label="Contact 365D4U"]').hover()
    await page.getByTestId('header-contact-popover').waitFor({ state: 'visible' })
    const reverseDesktopHeaderIds = await page
      .locator('[data-testid="header-contact-popover"] a[data-contact-channel-id]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-contact-channel-id')))
    assert.deepEqual(reverseDesktopHeaderIds, ['phone', 'whatsapp'])

    assert.deepEqual(errors, [], `Expected 0 console/hydration errors, got: ${errors.join('; ')}`)
  })
})
