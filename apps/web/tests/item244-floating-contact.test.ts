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
  CONTACT_CHANNELS,
  FLOATING_CONTACT_CHANNELS,
  SITE_CONTACT_CONFIG,
  getFloatingContactLayoutMode,
  isFloatingContactListingPath,
  isFloatingContactProductPath,
  resolveFloatingContactLayoutMode,
  shouldShowFloatingContact,
} from '../src/content/pages/brand.ts'
import {
  DAILY_SHIPMENTS_API_PATH,
  DAILY_SHIPMENTS_UPSTREAM_PATH,
} from '../src/lib/daily-shipments.ts'
import {
  CONTACT_MENU_OPENED_EVENT,
  FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS,
  FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX,
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  FLOATING_CONTACT_OPEN_EVENT,
  isFloatingContactExternalTriggerTarget,
  notifyContactMenuOpened,
  openFloatingContactWidget,
  resolveAnchoredContactPopoverPlacement,
  shouldSuppressAccidentalChannelClick,
  subscribeContactMenuOpened,
} from '../src/lib/floating-contact-bus.ts'
import { SITE_BRAND_ASSETS } from '../src/lib/site-assets.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

interface RectBox {
  x: number
  y: number
  width: number
  height: number
}

function boxesIntersect(a: RectBox, b: RectBox): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  )
}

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

function collectFilesByBasename(dir: string, targetBasename: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      results.push(...collectFilesByBasename(full, targetBasename))
    } else if (entry === targetBasename) {
      results.push(full)
    }
  }
  return results
}

describe('Item 244: Static single contact config, routing silence matrix & source guards', () => {
  it('exposes exact authoritative channel numbers, hrefs, and TCPA opt-in config', () => {
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.displayValue, '+1 (929) 872-7151')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.href, 'sms:+19298727151')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.e164, '+19298727151')

    assert.equal(SITE_CONTACT_CONFIG.whatsapp.displayValue, '+1 (617) 309-7363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.href, 'https://wa.me/16173097363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.e164, '+16173097363')
    assert.equal(SITE_CONTACT_CONFIG.whatsapp.external, true)

    assert.equal(SITE_CONTACT_CONFIG.call.displayValue, '+1 (617) 309-7891')
    assert.equal(SITE_CONTACT_CONFIG.call.href, 'tel:+16173097891')
    assert.equal(SITE_CONTACT_CONFIG.call.e164, '+16173097891')

    assert.equal(SITE_CONTACT_CONFIG.smsConsent.href, '/sms-consent')
    assert.equal(SITE_CONTACT_CONFIG.smsConsent.label, 'SMS Opt-In & Consent')
    assert.equal(
      SITE_CONTACT_CONFIG.smsConsent.tcpaNotice,
      'Message & data rates may apply. Reply STOP to opt out, HELP for help.'
    )

    assert.equal(SITE_CONTACT_CONFIG.email.displayValue, 'support@365d4u.com')
    assert.equal(SITE_CONTACT_CONFIG.email.href, 'mailto:support@365d4u.com')

    assert.equal(SITE_CONTACT_CONFIG.instagram.displayValue, '@365d4u')
    assert.equal(SITE_CONTACT_CONFIG.instagram.href, 'https://www.instagram.com/365d4u/')

    // Floating widget channels ordered: iMessage/SMS, WhatsApp, Call Us
    assert.deepEqual(
      FLOATING_CONTACT_CHANNELS.map((c) => c.href),
      ['sms:+19298727151', 'https://wa.me/16173097363', 'tel:+16173097891']
    )

    // brand.ts CONTACT_CHANNELS derived from the same single source of truth
    const byId = new Map(CONTACT_CHANNELS.map((c) => [c.id, c]))
    assert.equal(byId.get('sms')?.href, 'sms:+19298727151')
    assert.equal(byId.get('sms')?.value, '+1 (929) 872-7151')
    assert.equal(byId.get('whatsapp')?.href, 'https://wa.me/16173097363')
    assert.equal(byId.get('whatsapp')?.value, '+1 (617) 309-7363')
    assert.equal(byId.get('phone')?.href, 'tel:+16173097891')
    assert.equal(byId.get('phone')?.value, '+1 (617) 309-7891')
    assert.equal(byId.get('email')?.href, 'mailto:support@365d4u.com')
    assert.equal(byId.get('instagram')?.href, 'https://www.instagram.com/365d4u/')
  })

  it('enforces silent route hiding and layout mode classification across storefront routes', () => {
    const silentRoutes = [
      '/checkout',
      '/checkout/order-pay/123',
      '/checkout/return?session=abc',
      '/pay',
      '/pay/tok_1',
      '/pay/a/b/?test=1',
      '/pay/inv_abc.def',
      '/payit/legacy-token',
      '/payit/legacy-token/?q=1',
      '/account',
      '/account/login',
      '/account/custom-orders',
      '/account/missing',
      '/cart',
      '/cart?step=1',
      '/_not-found',
      '',
    ]
    for (const route of silentRoutes) {
      assert.equal(
        shouldShowFloatingContact(route),
        false,
        `Floating contact must be hidden on ${route || '(empty)'}`
      )
      assert.equal(getFloatingContactLayoutMode(route), 'hidden')
    }
    assert.equal(shouldShowFloatingContact(null), false)
    assert.equal(shouldShowFloatingContact(undefined), false)

    // Dual-source resolver hides whenever either router or browser pathname is silent
    assert.equal(resolveFloatingContactLayoutMode('/_not-found', '/payit/legacy-token/'), 'hidden')
    assert.equal(resolveFloatingContactLayoutMode('/', '/pay/a/b/'), 'hidden')
    assert.equal(resolveFloatingContactLayoutMode('/checkout', '/'), 'hidden')
    assert.equal(resolveFloatingContactLayoutMode('/_not-found', '/account/missing'), 'hidden')
    assert.equal(resolveFloatingContactLayoutMode('/shop', '/shop'), 'listing')
    assert.equal(resolveFloatingContactLayoutMode('/product/test-chain', '/product/test-chain'), 'pdp')
    assert.equal(resolveFloatingContactLayoutMode('/', '/'), 'default')

    const listingRoutes = [
      '/shop',
      '/shop?sort=newest',
      '/product-category/chain',
      '/product-category/ready-to-ship/chains',
      '/ready-to-ship',
      '/full-custom',
      '/semi-custom',
      '/search',
      '/search?q=cuban',
    ]
    for (const route of listingRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(isFloatingContactListingPath(route), true)
      assert.equal(isFloatingContactProductPath(route), false)
      assert.equal(getFloatingContactLayoutMode(route), 'listing')
    }

    const pdpRoutes = [
      '/product/test-chain',
      '/product/2mm-custom-name-tennis-chain?color=gold',
    ]
    for (const route of pdpRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(isFloatingContactProductPath(route), true)
      assert.equal(isFloatingContactListingPath(route), false)
      assert.equal(getFloatingContactLayoutMode(route), 'pdp')
    }

    const defaultRoutes = [
      '/',
      '/timeline',
      '/customer-says',
      '/about',
      '/faqs',
      '/contact',
      '/blog',
      '/sms-consent',
    ]
    for (const route of defaultRoutes) {
      assert.equal(shouldShowFloatingContact(route), true, `Should show on ${route}`)
      assert.equal(getFloatingContactLayoutMode(route), 'default')
    }
  })

  it('forbids the former support@custom365d.com address across all apps/web/src files', () => {
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const source = readFileSync(file, 'utf8')
      assert.doesNotMatch(source, /support@custom365d\.com/i, path.relative(WEB_ROOT, file))
    }
  })

  it('enforces zero backdrop-blur and zero legacy sms:+16173097363 across all apps/web/src files', () => {
    const guardedWidgetFiles = [
      'src/content/pages/contact-config.ts',
      'src/lib/floating-contact-bus.ts',
      'src/components/storefront/ContactChannelMenuPanel.tsx',
      'src/components/storefront/FloatingContactWidget.tsx',
      'src/components/storefront/OrderHelp.tsx',
      'src/components/storefront/OrderHelp.module.css',
      'src/components/storefront/DailyShipmentsToast.tsx',
      'src/components/storefront/StatementVideo.tsx',
      'src/components/pdp/ProductDetailClient.tsx',
      'src/components/pdp/ProductStickyActionBar.tsx',
    ]
    for (const rel of guardedWidgetFiles) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must never introduce backdrop-blur or backdrop-filter`
      )
    }

    const allSrcFiles = collectSourceFiles(SRC_ROOT)
    assert.ok(allSrcFiles.length > 50)
    for (const file of allSrcFiles) {
      const src = readFileSync(file, 'utf8')
      const rel = path.relative(WEB_ROOT, file)
      assert.equal(
        src.includes('sms:+16173097363'),
        false,
        `Legacy SMS href sms:+16173097363 found in ${rel}`
      )
      assert.equal(
        /WhatsApp\s*\/\s*SMS\s*(?:at\s*)?\(?(\+1[\s-]?)?617-309-7363/i.test(src),
        false,
        `Stale combined WhatsApp / SMS 617-309-7363 copy found in ${rel}`
      )
    }
  })

  it('Item 249: renders official c365/brand/ CDN white logo from site-assets.ts with zero handwritten SVG text', () => {
    assert.match(
      SITE_BRAND_ASSETS.logoLight,
      /^https:\/\/img\.365(?:4u\.top|d4u\.com)\/c365\/brand\/logo-365d4u-light\.png$/
    )
    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.match(
      widgetSrc,
      /import\s+\{\s*SITE_BRAND_ASSETS\s*\}\s+from\s+['"]@\/lib\/site-assets['"]/
    )
    assert.ok(
      widgetSrc.includes('SITE_BRAND_ASSETS.logoLight'),
      'FloatingContactWidget.tsx must load SITE_BRAND_ASSETS.logoLight'
    )
    assert.equal(
      /<text[\s>]/i.test(widgetSrc),
      false,
      'FloatingContactWidget.tsx must not contain handwritten SVG <text> brand markup'
    )
    assert.match(widgetSrc, /object-contain/)
    assert.match(widgetSrc, /select-none/)
    assert.match(widgetSrc, /pointer-events-none/)
    assert.match(widgetSrc, /alt=""/)
    assert.match(widgetSrc, /draggable=\{false\}/)
  })

  it('Item 251: defines S2 mobile medallion (48x48 white ring + 38x38 #111111 circle + chat bubble SVG) with CSS-only responsive switching', () => {
    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.ok(
      widgetSrc.includes('floating-contact-mobile-badge'),
      'FloatingContactWidget.tsx must tag the mobile inner medallion badge'
    )
    assert.ok(
      widgetSrc.includes('floating-contact-mobile-chat-icon'),
      'FloatingContactWidget.tsx must expose data-testid="floating-contact-mobile-chat-icon"'
    )
    assert.match(widgetSrc, /hidden sm:inline-flex/)
    assert.match(widgetSrc, /inline-flex sm:hidden/)
    assert.match(widgetSrc, /h-\[38px\] w-\[38px\]/)
    assert.match(widgetSrc, /shadow-\[0_6px_20px_rgba\(0,0,0,0\.16\)\]/)
  })

  it('Item 255: floating-contact-bus dispatches cancelable open event, guards external triggers & accidental double-tap, and wires PDP quote CTAs + More contact options', () => {
    // 1. Safe SSR guard when window is undefined
    assert.equal(openFloatingContactWidget({ source: 'ssr_check' }), false)

    // 2. Dispatches cancelable CustomEvent on window; returns false when unhandled, true when claimed via preventDefault()
    const dispatched: Array<{ type: string; cancelable: boolean; detail: unknown }> = []
    const prevWindow = (globalThis as { window?: unknown }).window
    try {
      let claimEvent = false
      ;(globalThis as { window?: unknown }).window = {
        dispatchEvent(evt: CustomEvent) {
          dispatched.push({
            type: evt.type,
            cancelable: evt.cancelable,
            detail: evt.detail,
          })
          if (claimEvent) {
            evt.preventDefault()
          }
          return !evt.defaultPrevented
        },
      }
      assert.equal(
        openFloatingContactWidget({ source: 'unclaimed_silent_or_prehydration' }),
        false
      )
      claimEvent = true
      assert.equal(
        openFloatingContactWidget({
          source: 'pdp_custom_quote_cta',
          clientX: 980,
          clientY: 400,
        }),
        true
      )
      assert.deepEqual(dispatched, [
        {
          type: FLOATING_CONTACT_OPEN_EVENT,
          cancelable: true,
          detail: { source: 'unclaimed_silent_or_prehydration' },
        },
        {
          type: FLOATING_CONTACT_OPEN_EVENT,
          cancelable: true,
          detail: {
            source: 'pdp_custom_quote_cta',
            clientX: 980,
            clientY: 400,
          },
        },
      ])
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }

    // 3. Accidental in-place double-click / double-tap guard (P1-1)
    const guard = { openedAt: 1000, x: 980, y: 400 }
    // Same-spot pointer click within 350ms -> suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(guard, {
        now: 1100,
        detail: 1,
        clientX: 980,
        clientY: 400,
        pointerType: 'mouse',
      }),
      true
    )
    // Boundary 24px radius within 350ms -> suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(guard, {
        now: 1200,
        detail: 1,
        clientX: 980 + FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX,
        clientY: 400,
        pointerType: 'touch',
      }),
      true
    )
    // Keyboard Enter activation (detail=0, pointerType='') -> NEVER suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(guard, {
        now: 1050,
        detail: 0,
        clientX: 980,
        clientY: 400,
        pointerType: '',
      }),
      false
    )
    // Cursor moved outside 24px radius -> NOT suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(guard, {
        now: 1100,
        detail: 1,
        clientX: 980 + FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX + 1,
        clientY: 400,
        pointerType: 'mouse',
      }),
      false
    )
    // Elapsed >= 350ms -> NOT suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(guard, {
        now: 1000 + FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS,
        detail: 1,
        clientX: 980,
        clientY: 400,
        pointerType: 'mouse',
      }),
      false
    )
    // Null guard -> NOT suppressed
    assert.equal(
      shouldSuppressAccidentalChannelClick(null, {
        now: 1100,
        detail: 1,
        clientX: 980,
        clientY: 400,
        pointerType: 'mouse',
      }),
      false
    )

    // 4. External trigger outside-click exemption handles elements, nested text nodes, and non-triggers
    assert.equal(isFloatingContactExternalTriggerTarget(null), false)
    const matchingEl = {
      closest: (sel: string) =>
        sel === `[${FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR}="true"]`
          ? { tagName: 'A' }
          : null,
    }
    const nonMatchingEl = {
      closest: () => null,
    }
    assert.equal(
      isFloatingContactExternalTriggerTarget(matchingEl as unknown as EventTarget),
      true
    )
    assert.equal(
      isFloatingContactExternalTriggerTarget(
        { parentElement: matchingEl } as unknown as EventTarget
      ),
      true
    )
    assert.equal(
      isFloatingContactExternalTriggerTarget(nonMatchingEl as unknown as EventTarget),
      false
    )

    // 5. Item 257: Mutual-exclusion bus (notifyContactMenuOpened / subscribeContactMenuOpened) & viewport placement math
    // Safe SSR no-op when window is undefined
    notifyContactMenuOpened('pdp_custom_quote_cta')
    const ssrUnsub = subscribeContactMenuOpened('floating_contact_widget', () => {
      throw new Error('Must not fire in SSR')
    })
    ssrUnsub()

    // In-browser mutual exclusion ignores self-owner events and notifies other owners
    const listeners = new Map<string, Set<(evt: Event) => void>>()
    const prevWinBus = (globalThis as { window?: unknown }).window
    try {
      ;(globalThis as { window?: unknown }).window = {
        addEventListener(type: string, fn: (evt: Event) => void) {
          if (!listeners.has(type)) listeners.set(type, new Set())
          listeners.get(type)!.add(fn)
        },
        removeEventListener(type: string, fn: (evt: Event) => void) {
          listeners.get(type)?.delete(fn)
        },
        dispatchEvent(evt: CustomEvent) {
          for (const fn of listeners.get(evt.type) ?? []) {
            fn(evt)
          }
          return true
        },
      }
      const receivedByFloating: string[] = []
      const receivedByPdp: string[] = []
      const unsubFloating = subscribeContactMenuOpened(
        'floating_contact_widget',
        (owner) => receivedByFloating.push(owner)
      )
      const unsubPdp = subscribeContactMenuOpened(
        'pdp_custom_quote_cta',
        (owner) => receivedByPdp.push(owner)
      )

      notifyContactMenuOpened('pdp_custom_quote_cta')
      assert.deepEqual(receivedByFloating, ['pdp_custom_quote_cta'])
      assert.deepEqual(receivedByPdp, [])

      notifyContactMenuOpened('floating_contact_widget')
      assert.deepEqual(receivedByFloating, ['pdp_custom_quote_cta'])
      assert.deepEqual(receivedByPdp, ['floating_contact_widget'])

      notifyContactMenuOpened('pdp_sticky_custom_quote_cta')
      assert.deepEqual(receivedByFloating, [
        'pdp_custom_quote_cta',
        'pdp_sticky_custom_quote_cta',
      ])
      assert.deepEqual(receivedByPdp, [
        'floating_contact_widget',
        'pdp_sticky_custom_quote_cta',
      ])

      unsubFloating()
      unsubPdp()
      assert.equal(listeners.get(CONTACT_MENU_OPENED_EVENT)?.size ?? 0, 0)
    } finally {
      if (prevWinBus === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWinBus
      }
    }

    // Anchored placement opens below when space allows, flips above when below is tight, respects sticky header
    const belowPlacement = resolveAnchoredContactPopoverPlacement({
      anchorTop: 320,
      anchorBottom: 368,
      viewportHeight: 900,
      headerBottom: 120,
      panelHeight: 352,
    })
    assert.equal(belowPlacement.placement, 'bottom')
    assert.equal(belowPlacement.maxHeightPx, 510)

    const flippedTopPlacement = resolveAnchoredContactPopoverPlacement({
      anchorTop: 720,
      anchorBottom: 768,
      viewportHeight: 844,
      headerBottom: 96,
      panelHeight: 352,
    })
    assert.equal(flippedTopPlacement.placement, 'top')
    assert.equal(flippedTopPlacement.maxHeightPx, 602)

    // 6. Source guards: FloatingContactWidget, ProductDetailClient & ProductStickyActionBar 100% share ContactChannelMenuPanel & unified ContactChannelsProvider
    const sharedPanelSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/ContactChannelMenuPanel.tsx'),
      'utf8'
    )
    assert.ok(sharedPanelSrc.includes('useContactChannels'))
    assert.ok(sharedPanelSrc.includes('PROTECTED_CONTACT_CONFIG'))
    assert.ok(sharedPanelSrc.includes('TrackedContactLink'))
    assert.ok(sharedPanelSrc.includes('data-contact-channel-menu="true"'))
    assert.ok(sharedPanelSrc.includes('mx-5 border-t border-[#EFECE6]'))
    assert.ok(sharedPanelSrc.includes('More contact options'))
    assert.ok(sharedPanelSrc.includes('SMS Opt-in &amp; Consent'))

    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.ok(widgetSrc.includes('ContactChannelMenuPanel'))
    assert.ok(widgetSrc.includes('notifyContactMenuOpened'))
    assert.ok(widgetSrc.includes('subscribeContactMenuOpened'))
    assert.ok(widgetSrc.includes('FLOATING_CONTACT_OPEN_EVENT'))
    assert.ok(widgetSrc.includes('isFloatingContactExternalTriggerTarget'))
    assert.ok(widgetSrc.includes('shouldSuppressAccidentalChannelClick'))
    assert.ok(widgetSrc.includes('onClickCapture={handlePanelClickCapture}'))
    assert.ok(widgetSrc.includes('bodyRef.current.scrollTop = 0'))

    const detailSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    assert.equal(detailSrc.includes('openFloatingContactWidget'), false)
    assert.equal(detailSrc.includes('data-floating-contact-external-trigger'), false)
    assert.ok(detailSrc.includes('ContactChannelMenuPanel'))
    assert.ok(detailSrc.includes('data-testid="pdp-custom-quote-cta"'))
    assert.ok(detailSrc.includes('notifyContactMenuOpened'))
    assert.ok(detailSrc.includes('subscribeContactMenuOpened'))
    assert.ok(detailSrc.includes('resolveAnchoredContactPopoverPlacement'))

    const stickySrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductStickyActionBar.tsx'),
      'utf8'
    )
    assert.equal(stickySrc.includes('openFloatingContactWidget'), false)
    assert.equal(stickySrc.includes('data-floating-contact-external-trigger'), false)
    assert.ok(stickySrc.includes('ContactChannelMenuPanel'))
    assert.ok(stickySrc.includes('notifyContactMenuOpened'))
    assert.ok(stickySrc.includes('subscribeContactMenuOpened'))
  })
})

describe('Item 244: Production Next.js & Playwright Chromium floating contact regression', () => {
  const host = '127.0.0.1'
  const baseNowMs = Date.UTC(2026, 11, 15, 16, 0, 0)
  const validImgBase = 'https://media.example.invalid/item244'

  const syntheticShipments = Array.from({ length: 5 }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0')
    return {
      record_id: `rec_item244_${num}`,
      fields: {
        产品编号: [{ text: `ORDER-${num}` }],
        邮箱: { value: [{ text: `client${num}@example.test` }] },
        时间: baseNowMs - (idx + 1) * 1_800_000,
        每日出货素材: [
          { type: 'image', media_url: `${validImgBase}/order-${num}.jpg` },
        ],
      },
    }
  })

  const canonicalProductDetail = {
    product: {
      id: 'prod_item244_1',
      handle: 'test-chain',
      title: '2mm Custom Name Tennis Chain',
      subtitle: 'Hand-set VVS Moissanite',
      description: [
        'Hand-set VVS moissanite custom name tennis chain crafted in solid sterling silver or 14K gold with precision box clasp and insured worldwide shipping.',
        'Each link is individually inspected under studio magnification and paired with GRA-verified VVS moissanite stones for continuous light dispersion.',
        'Every commission includes 2D design sketches, 3D CAD wax rendering confirmation, weekly studio production updates, and diamond tester verification video prior to insured dispatch.',
        'Backed by our 1.5-year free atelier warranty covering stone tightness, clasp alignment, and professional ultrasonic refinishing.',
      ].join('\n\n'),
      from_price: '290.00',
      requires_quote: false,
      sales_channel_id: 'sc_item244',
      region_id: 'reg_item244_usd',
      currency_code: 'usd',
      is_ready_to_ship: true,
      thumbnail: `${validImgBase}/pdp-1.jpg`,
      images: [`${validImgBase}/pdp-1.jpg`, `${validImgBase}/pdp-2.jpg`],
      categories: [{ id: 'cat_chains', handle: 'chain', name: 'Chains' }],
      tags: [],
      options: [
        { id: 'opt_mat', title: 'Material', values: ['S925 Silver'] },
        { id: 'opt_len', title: 'Length', values: ['18 inch'] },
      ],
      variants: [
        {
          id: 'var_item244_1',
          title: 'S925 Silver / 18 inch',
          sku: 'WP-244001',
          price: '290.00',
          compare_at_price: '340.00',
          in_stock: true,
          options: [
            { option_id: 'opt_mat', value: 'S925 Silver' },
            { option_id: 'opt_len', value: '18 inch' },
          ],
        },
      ],
    },
    region: {
      id: 'reg_item244_usd',
      currency_code: 'usd',
    },
  }

  const customQuoteProductDetail = {
    product: {
      id: 'prod_item255_custom',
      handle: 'custom-diamond-pendant',
      title: 'Bespoke Diamond Lion Medallion',
      subtitle: 'Custom 14K Gold & VVS Moissanite',
      description: [
        'Individually sculpted custom medallion handcrafted in solid 14K gold with hand-set VVS stones tailored to your reference artwork and proportions.',
        'Every commission begins with a 2D studio sketch, followed by interactive 3D CAD rendering approval before casting and stone setting.',
        'Weekly bench photo and video updates keep you connected with your jeweler through polishing, diamond-tester verification, and insured worldwide delivery.',
      ].join('\n\n'),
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
      sales_channel_id: 'sc_item244',
      region_id: 'reg_item244_usd',
      currency_code: 'usd',
      is_ready_to_ship: false,
      thumbnail: `${validImgBase}/custom-pdp-1.jpg`,
      images: [`${validImgBase}/custom-pdp-1.jpg`, `${validImgBase}/custom-pdp-2.jpg`],
      categories: [{ id: 'cat_hc', handle: 'high-custom', name: 'Custom' }],
      tags: [],
      options: [],
      variants: [],
    },
    region: {
      id: 'reg_item244_usd',
      currency_code: 'usd',
    },
  }

  const medusa = createServer((req, res) => {
    const url = req.url ?? '/'
    const pathname = url.split('?', 1)[0] ?? '/'
    if (url === DAILY_SHIPMENTS_UPSTREAM_PATH || pathname === DAILY_SHIPMENTS_UPSTREAM_PATH) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: { data: { items: syntheticShipments } } }))
      return
    }
    if (pathname === '/store/catalog/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          region_id: 'reg_item244_usd',
          sales_channel_id: 'sc_item244',
          currency_code: 'usd',
        })
      )
      return
    }
    if (pathname === '/store/catalog/products/test-chain') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(canonicalProductDetail))
      return
    }
    if (pathname === '/store/catalog/products/custom-diamond-pendant') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(customQuoteProductDetail))
      return
    }
    if (pathname === '/store/catalog/products' || pathname.startsWith('/store/products')) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({
            products: [canonicalProductDetail.product],
            count: 1,
            region: canonicalProductDetail.region,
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
          card_no: 'CARD-TEST-244',
          status: 'pending',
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
  let workspace: string | undefined
  let serverCwd: string
  let nextProc: ChildProcess | undefined
  let origin: string

  before(async () => {
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const backend = `http://${host}:${addr.port}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: `http://${host}`,
      NEXT_PUBLIC_SITE_URL: `http://${host}`,
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item244',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item244',
      STOREFRONT_COOKIE_SECRET: 'local-item244-browser-tests-cookie-secret-only',
      GOOGLE_OAUTH_CLIENT_ID: '',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '',
    }

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM244_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item244-'))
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
    serverCwd = cwd

    nextProc = spawn(process.execPath, [cli, 'start', '-H', host, '-p', '0'], {
      cwd,
      env,
    })
    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(log))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (url && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(url)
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

  async function openPage(
    t: TestContext,
    viewport: { width: number; height: number },
    options: {
      mobile?: boolean
      useFakeClock?: boolean
      allowExpected404ConsoleError?: boolean
      deviceScaleFactor?: number
    } = {}
  ): Promise<Page> {
    const mobile = options.mobile ?? viewport.width < 768
    const page = await browser.newPage({
      baseURL: origin,
      viewport,
      deviceScaleFactor: options.deviceScaleFactor,
      isMobile: mobile,
      hasTouch: mobile,
    })
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (
          options.allowExpected404ConsoleError &&
          text.includes('status of 404')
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
            json: { authenticated: false, customer: null, addresses: [], items: [] },
          })
        }
        if (
          url.pathname.startsWith('/api/tracking') ||
          url.pathname.startsWith('/account/api/tracking')
        ) {
          return route.fulfill({ json: { ok: true, accepted: 0 } })
        }
        if (url.pathname.startsWith('/account/api/checkout/payment-methods')) {
          return route.fulfill({
            json: {
              methods: [],
              ocean: { threshold: 1000, enabled: true },
              applepay_enabled: false,
            },
          })
        }
        if (url.pathname.startsWith('/account/api/checkout')) {
          return route.fulfill({ json: { ok: true, cart: null, providers: [] } })
        }
        return route.continue()
      }
      if (
        url.href === SITE_BRAND_ASSETS.logoLight ||
        url.href === SITE_BRAND_ASSETS.logoDark
      ) {
        return route.continue()
      }
      if (url.pathname.startsWith('/store/payment-cards/')) {
        return route.fulfill({
          json: {
            card_no: 'CARD-TEST-244',
            status: 'pending',
            currency_code: 'usd',
            total_amount_cents: 10000,
            remaining_amount_cents: 10000,
            orders: [],
            payment_methods: [],
          },
        })
      }
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f3f2ee"/></svg>',
      })
    })
    if (options.useFakeClock) {
      await page.clock.install({ time: new Date(baseNowMs) })
    }
    return page
  }

  async function assertZeroOverflow(page: Page, label: string) {
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      overflow.scrollWidth <= overflow.innerWidth + 1,
      `Horizontal overflow on ${label}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
    )
  }

  async function assertOfficialTriggerBrandLogo(page: Page, label: string) {
    const trigger = page.getByTestId('floating-contact-trigger')
    const logo = trigger.getByTestId('floating-contact-brand-logo')
    await logo.waitFor()

    assert.equal(
      await trigger.locator('svg text').count(),
      0,
      `[${label}] Trigger must not contain handwritten SVG <text> markup`
    )
    assert.equal(
      await logo.count(),
      1,
      `[${label}] Trigger must render exactly one official brand logo <img>`
    )

    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="floating-contact-trigger"] [data-testid="floating-contact-brand-logo"]'
      )
      return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0)
    })

    const metrics = await page.evaluate(() => {
      const badge = document.querySelector<HTMLElement>(
        '[data-testid="floating-contact-brand-badge"]'
      )
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="floating-contact-brand-logo"]'
      )
      if (!badge || !img) return null
      const badgeRect = badge.getBoundingClientRect()
      const imgRect = img.getBoundingClientRect()
      const badgeStyle = getComputedStyle(badge)
      const imgStyle = getComputedStyle(img)
      return {
        src: img.getAttribute('src'),
        currentSrc: img.currentSrc,
        alt: img.getAttribute('alt'),
        ariaHidden: img.getAttribute('aria-hidden'),
        draggable: img.draggable,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        objectFit: imgStyle.objectFit,
        pointerEvents: imgStyle.pointerEvents,
        userSelect: imgStyle.userSelect,
        badgeBg: badgeStyle.backgroundColor,
        badgeRect: {
          x: badgeRect.x,
          y: badgeRect.y,
          width: badgeRect.width,
          height: badgeRect.height,
        },
        imgRect: {
          x: imgRect.x,
          y: imgRect.y,
          width: imgRect.width,
          height: imgRect.height,
        },
      }
    })

    assert.ok(metrics, `[${label}] Missing brand badge or logo element`)
    assert.equal(metrics.src, SITE_BRAND_ASSETS.logoLight)
    assert.ok(
      metrics.currentSrc.includes('/c365/brand/'),
      `[${label}] Expected official /c365/brand/ CDN asset, got ${metrics.currentSrc}`
    )
    assert.equal(metrics.alt, '')
    assert.equal(metrics.ariaHidden, 'true')
    assert.equal(metrics.draggable, false)
    assert.equal(metrics.complete, true)
    assert.ok(
      metrics.naturalWidth > 0 && metrics.naturalHeight > 0,
      `[${label}] Official CDN brand logo failed to decode: ${metrics.naturalWidth}x${metrics.naturalHeight}`
    )
    assert.equal(metrics.objectFit, 'contain')
    assert.equal(metrics.pointerEvents, 'none')
    assert.equal(metrics.badgeBg, 'rgb(17, 17, 17)')

    // Logo must stay cleanly inset and optically centered inside the #111111 badge circle
    const badgeCx = metrics.badgeRect.x + metrics.badgeRect.width / 2
    const badgeCy = metrics.badgeRect.y + metrics.badgeRect.height / 2
    const imgCx = metrics.imgRect.x + metrics.imgRect.width / 2
    const imgCy = metrics.imgRect.y + metrics.imgRect.height / 2
    assert.ok(
      Math.abs(badgeCx - imgCx) <= 1.5 && Math.abs(badgeCy - imgCy) <= 1.5,
      `[${label}] Official brand logo is off-center inside badge: badge=(${badgeCx},${badgeCy}), img=(${imgCx},${imgCy})`
    )
    assert.ok(
      metrics.imgRect.x > metrics.badgeRect.x &&
        metrics.imgRect.y > metrics.badgeRect.y &&
        metrics.imgRect.x + metrics.imgRect.width < metrics.badgeRect.x + metrics.badgeRect.width &&
        metrics.imgRect.y + metrics.imgRect.height < metrics.badgeRect.y + metrics.badgeRect.height,
      `[${label}] Official brand logo must stay cleanly inside the badge bounds`
    )

    // On desktop (>=640px), the mobile S2 medallion must remain hidden via CSS
    const mobileHiddenCheck = await page.evaluate(() => {
      const mobileBadge = document.querySelector<HTMLElement>(
        '[data-testid="floating-contact-mobile-badge"]'
      )
      const mobileIcon = document.querySelector<SVGElement>(
        '[data-testid="floating-contact-mobile-chat-icon"]'
      )
      return {
        badgeDisplay: mobileBadge ? getComputedStyle(mobileBadge).display : 'missing',
        iconRectWidth: mobileIcon ? mobileIcon.getBoundingClientRect().width : 0,
      }
    })
    assert.equal(
      mobileHiddenCheck.badgeDisplay,
      'none',
      `[${label}] Mobile S2 medallion badge must be hidden on desktop (>=640px)`
    )
    assert.equal(
      mobileHiddenCheck.iconRectWidth,
      0,
      `[${label}] Mobile S2 chat icon must have 0 rendered width on desktop (>=640px)`
    )
  }

  async function assertMobileS2Trigger(
    page: Page,
    label: string,
    options: { open?: boolean } = {}
  ) {
    const isOpen = options.open ?? false
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor()

    assert.equal(
      await trigger.locator('svg text').count(),
      0,
      `[${label}] Trigger must not contain handwritten SVG <text> markup`
    )

    const metrics = await page.evaluate((openState) => {
      const triggerEl = document.querySelector<HTMLElement>(
        '[data-testid="floating-contact-trigger"]'
      )
      const desktopBadge = document.querySelector<HTMLElement>(
        '[data-testid="floating-contact-brand-badge"]'
      )
      const desktopLogo = document.querySelector<HTMLImageElement>(
        '[data-testid="floating-contact-brand-logo"]'
      )
      const desktopChevron = document.querySelector<SVGElement>(
        '[data-testid="floating-contact-trigger-chevron"]'
      )
      const mobileBadge = document.querySelector<HTMLElement>(
        '[data-testid="floating-contact-mobile-badge"]'
      )
      const chatIcon = document.querySelector<SVGElement>(
        '[data-testid="floating-contact-mobile-chat-icon"]'
      )
      const closeIcon = document.querySelector<SVGElement>(
        '[data-testid="floating-contact-mobile-close-icon"]'
      )
      if (!triggerEl || !mobileBadge) return null
      const activeIcon = openState ? closeIcon : chatIcon
      const triggerRect = triggerEl.getBoundingClientRect()
      const badgeRect = mobileBadge.getBoundingClientRect()
      const iconRect = activeIcon ? activeIcon.getBoundingClientRect() : null
      const triggerStyle = getComputedStyle(triggerEl)
      const badgeStyle = getComputedStyle(mobileBadge)
      return {
        ariaExpanded: triggerEl.getAttribute('aria-expanded'),
        triggerBg: triggerStyle.backgroundColor,
        triggerBackdrop: triggerStyle.backdropFilter,
        triggerBorderColor: triggerStyle.borderTopColor,
        triggerRect: {
          x: triggerRect.x,
          y: triggerRect.y,
          width: triggerRect.width,
          height: triggerRect.height,
        },
        desktopBadgeDisplay: desktopBadge
          ? getComputedStyle(desktopBadge).display
          : 'missing',
        desktopLogoWidth: desktopLogo ? desktopLogo.getBoundingClientRect().width : 0,
        desktopChevronDisplay: desktopChevron
          ? getComputedStyle(desktopChevron).display
          : 'missing',
        mobileBadgeDisplay: badgeStyle.display,
        mobileBadgeBg: badgeStyle.backgroundColor,
        badgeRect: {
          x: badgeRect.x,
          y: badgeRect.y,
          width: badgeRect.width,
          height: badgeRect.height,
        },
        hasChatIcon: Boolean(chatIcon),
        hasCloseIcon: Boolean(closeIcon),
        iconTag: activeIcon ? activeIcon.tagName.toLowerCase() : null,
        iconRect: iconRect
          ? {
              x: iconRect.x,
              y: iconRect.y,
              width: iconRect.width,
              height: iconRect.height,
            }
          : null,
      }
    }, isOpen)

    assert.ok(metrics, `[${label}] Missing mobile trigger or medallion badge`)
    assert.equal(metrics.ariaExpanded, isOpen ? 'true' : 'false')
    assert.equal(Math.round(metrics.triggerRect.width), 48)
    assert.equal(Math.round(metrics.triggerRect.height), 48)
    assert.equal(metrics.triggerBg, 'rgb(255, 255, 255)')
    assert.equal(metrics.triggerBackdrop, 'none')
    assert.equal(metrics.triggerBorderColor, 'rgb(229, 226, 220)')

    // Desktop R2 brand logo & chevron must be hidden below 640px
    assert.equal(
      metrics.desktopBadgeDisplay,
      'none',
      `[${label}] Desktop brand badge must be hidden on mobile (<640px)`
    )
    assert.equal(
      metrics.desktopLogoWidth,
      0,
      `[${label}] Desktop brand logo must have 0 rendered width on mobile (<640px)`
    )
    assert.equal(
      metrics.desktopChevronDisplay,
      'none',
      `[${label}] Desktop chevron must be hidden on mobile (<640px)`
    )

    // Inner 38x38 obsidian black medallion centered inside 48x48 white ring
    assert.notEqual(metrics.mobileBadgeDisplay, 'none')
    assert.equal(metrics.mobileBadgeBg, 'rgb(17, 17, 17)')
    assert.equal(Math.round(metrics.badgeRect.width), 38)
    assert.equal(Math.round(metrics.badgeRect.height), 38)
    const triggerCx = metrics.triggerRect.x + metrics.triggerRect.width / 2
    const triggerCy = metrics.triggerRect.y + metrics.triggerRect.height / 2
    const badgeCx = metrics.badgeRect.x + metrics.badgeRect.width / 2
    const badgeCy = metrics.badgeRect.y + metrics.badgeRect.height / 2
    assert.ok(
      Math.abs(triggerCx - badgeCx) <= 1.5 && Math.abs(triggerCy - badgeCy) <= 1.5,
      `[${label}] Mobile black medallion off-center inside 48x48 white circle`
    )

    // Active icon centered and strictly inset inside 38x38 black medallion
    assert.equal(metrics.hasChatIcon, !isOpen)
    assert.equal(metrics.hasCloseIcon, isOpen)
    assert.equal(metrics.iconTag, 'svg')
    assert.ok(metrics.iconRect, `[${label}] Missing active mobile icon rect`)
    assert.ok(
      metrics.iconRect.width >= 18 &&
        metrics.iconRect.width <= 21 &&
        metrics.iconRect.height >= 18 &&
        metrics.iconRect.height <= 21,
      `[${label}] Expected 19-20px mobile icon, got ${metrics.iconRect.width}x${metrics.iconRect.height}`
    )
    const iconCx = metrics.iconRect.x + metrics.iconRect.width / 2
    const iconCy = metrics.iconRect.y + metrics.iconRect.height / 2
    assert.ok(
      Math.abs(badgeCx - iconCx) <= 1.5 && Math.abs(badgeCy - iconCy) <= 1.5,
      `[${label}] Mobile icon off-center inside 38x38 medallion: badge=(${badgeCx},${badgeCy}), icon=(${iconCx},${iconCy})`
    )
    assert.ok(
      metrics.iconRect.x > metrics.badgeRect.x &&
        metrics.iconRect.y > metrics.badgeRect.y &&
        metrics.iconRect.x + metrics.iconRect.width < metrics.badgeRect.x + metrics.badgeRect.width &&
        metrics.iconRect.y + metrics.iconRect.height < metrics.badgeRect.y + metrics.badgeRect.height,
      `[${label}] Mobile icon must remain cleanly inset inside 38x38 medallion`
    )
  }

  it('Item 401: defaults order help expanded on desktop until explicitly closed (x), keeps Contact us visible, and persists dismissal', async (t) => {
    const page = await openPage(t, { width: 1440, height: 900 })
    await page.goto('/custom365d')
    const help = page.getByTestId('order-help')
    const trigger = help.getByRole('button', { name: 'Find my order' })
    const close = help.getByRole('button', { name: 'Minimize order help' })
    const contactTrigger = page.getByTestId('floating-contact-trigger')
    await close.waitFor()
    await contactTrigger.waitFor({ state: 'visible' })
    assert.equal(await help.getAttribute('data-expanded'), 'true')
    assert.match(await help.innerText(), /the email on your order/)
    assert.match(await help.innerText(), /any linked chats/)
    assert.equal(await help.evaluate(el => el.contains(document.activeElement)), false)

    // Contact us trigger stays visible and strictly below expanded OrderHelp
    const helpBox = await help.boundingBox()
    const contactBox = await contactTrigger.boundingBox()
    assert.ok(helpBox && contactBox)
    assert.equal(boxesIntersect(helpBox, contactBox), false)
    assert.ok(helpBox.y + helpBox.height <= contactBox.y)

    // Reloading BEFORE clicking close (×) keeps OrderHelp expanded
    await page.reload()
    await close.waitFor()
    assert.equal(await help.getAttribute('data-expanded'), 'true')
    assert.equal(await contactTrigger.isVisible(), true)

    // Navigating BEFORE clicking close (×) keeps OrderHelp expanded
    await page.goto('/shop')
    await close.waitFor()
    assert.equal(await help.getAttribute('data-expanded'), 'true')

    // Explicit close (×) collapses into pill and persists across reload & navigation
    await close.click()
    await trigger.waitFor()
    assert.equal(await help.getAttribute('data-expanded'), 'false')
    await page.reload()
    await trigger.waitFor()
    assert.equal(await help.getAttribute('data-expanded'), 'false')
    await page.goto('/custom365d')
    await trigger.waitFor()
    assert.equal(await help.getAttribute('data-expanded'), 'false')

    // Clicking pill re-opens expanded card; clicking "Contact us" inside opens contact menu and returns focus on Esc
    await trigger.click()
    await close.waitFor()
    await help.getByRole('link', { name: 'Contact us' }).click()
    await page.getByTestId('floating-contact-panel').waitFor()
    assert.equal(await close.count(), 0)
    await page.keyboard.press('Escape')
    await trigger.waitFor()
    await page.waitForFunction(() =>
      document.activeElement?.closest('[data-testid="order-help"]') != null
    )
    await trigger.click()
    await page.keyboard.press('Escape')
    await trigger.waitFor()
    await trigger.click()
    await page.mouse.click(4, 180)
    await trigger.waitFor()
  })

  it('Item 401: defaults order help expanded on mobile (390x844 & 375x667), hides daily toast, keeps Contact us + Livestream visible, and persists close (x)', async (t) => {
    for (const vp of [
      { width: 390, height: 844 },
      { width: 375, height: 667 },
    ]) {
      const page = await openPage(t, vp, { mobile: true, useFakeClock: true })
      await page.route('**/shop/api/livestream', (route) =>
        route.fulfill({
          json: { link: { url: 'https://www.tiktok.com/@studio', label: 'Livestream' } },
        })
      )
      await page.goto('/custom365d')
      await page.clock.fastForward(2600)

      const help = page.getByTestId('order-help')
      const trigger = help.getByRole('button', { name: 'Find my order' })
      const close = help.getByRole('button', { name: 'Minimize order help' })
      const contactTrigger = page.getByTestId('floating-contact-trigger')
      const livestreamLink = page.getByRole('link', { name: 'Livestream', exact: true })

      await close.waitFor({ state: 'visible' })
      await contactTrigger.waitFor({ state: 'visible' })
      await livestreamLink.waitFor({ state: 'visible' })
      assert.equal(await help.getAttribute('data-expanded'), 'true')

      // Daily shipment toast MUST NOT be displayed on narrow/mobile viewports
      assert.equal(await page.getByTestId('daily-shipments-toast-root').count(), 0)
      assert.equal(await page.getByTestId('daily-shipments-toast-card').count(), 0)

      // Expanded OrderHelp sits cleanly above bottom bar (Livestream + Contact us FAB), zero overlap, zero overflow
      const helpBox = await help.boundingBox()
      const contactBox = await contactTrigger.boundingBox()
      const liveBox = await livestreamLink.boundingBox()
      assert.ok(helpBox && contactBox && liveBox)
      assert.ok(
        helpBox.x >= 0 && helpBox.x + helpBox.width <= vp.width,
        `Mobile ${vp.width}x${vp.height} OrderHelp must stay inside viewport: ${JSON.stringify(helpBox)}`
      )
      assert.ok(
        helpBox.y + helpBox.height <= contactBox.y,
        `Mobile ${vp.width}x${vp.height} OrderHelp bottom (${helpBox.y + helpBox.height}) must stay above Contact us top (${contactBox.y})`
      )
      assert.ok(
        helpBox.y + helpBox.height <= liveBox.y,
        `Mobile ${vp.width}x${vp.height} OrderHelp bottom (${helpBox.y + helpBox.height}) must stay above Livestream top (${liveBox.y})`
      )
      assert.equal(boxesIntersect(helpBox, contactBox), false)
      assert.equal(boxesIntersect(helpBox, liveBox), false)
      await assertZeroOverflow(page, `mobile ${vp.width}x${vp.height} /custom365d initial expanded`)

      // Reloading BEFORE clicking close (×) keeps OrderHelp expanded
      await page.reload()
      await page.clock.fastForward(2600)
      await close.waitFor({ state: 'visible' })
      assert.equal(await help.getAttribute('data-expanded'), 'true')
      assert.equal(await page.getByTestId('daily-shipments-toast-root').count(), 0)

      // Tapping bottom-right Contact us FAB while OrderHelp is expanded opens Contact menu cleanly
      await contactTrigger.click()
      await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
      assert.equal(await close.count(), 0)
      await contactTrigger.click()
      await page.waitForFunction(
        () => document.querySelector('[data-testid="floating-contact-panel"]') === null
      )

      // Reloading still keeps OrderHelp expanded because user has not clicked close (×) yet
      await page.reload()
      await close.waitFor({ state: 'visible' })

      // Clicking close (×) collapses into Find my order pill and persists across reload
      await close.click()
      await trigger.waitFor({ state: 'visible' })
      assert.equal(await help.getAttribute('data-expanded'), 'false')
      assert.equal(await contactTrigger.isVisible(), true)
      const pillBox = await trigger.boundingBox()
      const contactAfterClose = await contactTrigger.boundingBox()
      assert.ok(pillBox && contactAfterClose)
      assert.equal(boxesIntersect(pillBox, contactAfterClose), false)
      await page.reload()
      await trigger.waitFor({ state: 'visible' })
      assert.equal(await help.getAttribute('data-expanded'), 'false')

      // Clicking Find my order pill re-opens; clicking close (×) collapses again
      await trigger.click()
      await close.waitFor({ state: 'visible' })
      await close.click()
      await trigger.waitFor({ state: 'visible' })
    }

    // Signed-out visitors clicking View orders / Chat history from default-expanded card land on login?next=...
    const navPage = await openPage(t, { width: 390, height: 844 }, { mobile: true })
    for (const [label, destination] of [
      ['View orders', '/account/orders'],
      ['Chat history', '/account/chat-history'],
    ]) {
      await navPage.goto('/custom365d')
      const help = navPage.getByTestId('order-help')
      const link = help.getByRole('link', { name: label })
      await link.waitFor({ state: 'visible' })
      assert.equal(await link.getAttribute('href'), destination)
      assert.equal(await navPage.getByTestId('floating-contact-trigger').isVisible(), true)
      await link.click()
      await navPage.waitForURL((url) => url.pathname === '/account/login')
      assert.equal(new URL(navPage.url()).searchParams.get('next'), destination)
      assert.equal(await help.count(), 0)
    }
  })

  it('renders collapsed on desktop home, expands with all 3 channels + Opt-in link, never overlaps DailyShipmentsToast, and supports Esc & outside-click focus return', async (t) => {
    const page = await openPage(
      t,
      { width: 1440, height: 900 },
      {
        mobile: false,
        useFakeClock: true,
        deviceScaleFactor: process.env.ITEM244_SCREENSHOT_PATH ? 2 : undefined,
      }
    )

    const shipmentsResp = page.waitForResponse(origin + DAILY_SHIPMENTS_API_PATH)
    await page.goto('/')
    await shipmentsResp
    await page.clock.fastForward(2600)

    const toastCard = page.getByTestId('daily-shipments-toast-card')
    await toastCard.waitFor()

    const widget = page.getByTestId('floating-contact-widget')
    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor()

    // Collapsed by default — M1 white monochrome pill with official CDN white logo in #111111 badge, "Contact us", and upward chevron
    assert.equal(await widget.getAttribute('data-open'), 'false')
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)
    assert.match((await trigger.textContent()) ?? '', /Contact us/)
    await assertOfficialTriggerBrandLogo(page, 'desktop / collapsed')
    const triggerChevron = page.getByTestId('floating-contact-trigger-chevron')
    assert.match((await triggerChevron.getAttribute('class')) ?? '', /\brotate-0\b/)

    const toastBox = await toastCard.boundingBox()
    const collapsedTriggerBox = await trigger.boundingBox()
    const reminder = await page.getByTestId('order-help').boundingBox()
    assert.ok(reminder && toastBox && collapsedTriggerBox)
    assert.equal(await page.getByTestId('order-help').getAttribute('data-expanded'), 'true')
    assert.equal(boxesIntersect(reminder, toastBox), false)
    assert.equal(boxesIntersect(reminder, collapsedTriggerBox), false)
    assert.ok(
      reminder.y + reminder.height <= toastBox.y,
      'Expanded desktop OrderHelp must sit cleanly above DailyShipmentsToast'
    )
    assert.ok(
      toastBox.y + toastBox.height <= collapsedTriggerBox.y,
      'DailyShipmentsToast must sit cleanly above Contact us pill'
    )
    assert.equal(
      boxesIntersect(toastBox, collapsedTriggerBox),
      false,
      'Collapsed floating contact trigger must not overlap DailyShipmentsToast'
    )

    // Expand panel
    await trigger.click()
    const panel = page.getByTestId('floating-contact-panel')
    await panel.waitFor()
    assert.equal(await widget.getAttribute('data-open'), 'true')
    assert.match((await triggerChevron.getAttribute('class')) ?? '', /\brotate-180\b/)
    // Wait for 180deg chevron rotation transition to complete (up ^ -> down v)
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="floating-contact-trigger-chevron"]')
      if (!el) return false
      const style = getComputedStyle(el)
      return style.rotate === '180deg'
    })

    // Auto-focus moved to first channel row inside panel
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )

    // M1 minimalism guards: bold prompt title, zero top-right X button, zero TCPA disclaimer bar
    assert.match(
      (await panel.locator('h2').textContent()) ?? '',
      /How would you like to reach us\?/
    )
    assert.equal(await page.getByTestId('floating-contact-close').count(), 0)
    assert.equal(await page.getByTestId('floating-contact-tcpa-notice').count(), 0)

    // Verify all 3 channels + More contact options + minimal centered Opt-in link
    const smsLink = page.getByTestId('floating-contact-channel-sms')
    const waLink = page.getByTestId('floating-contact-channel-whatsapp')
    const callLink = page.getByTestId('floating-contact-channel-phone')
    const moreOptionsLink = page.getByTestId('floating-contact-more-options')
    const consentLink = page.getByTestId('floating-contact-sms-consent')

    assert.equal(await smsLink.getAttribute('href'), 'sms:+19298727151')
    assert.match((await smsLink.textContent()) ?? '', /iMessage \/ SMS/)
    assert.match((await smsLink.textContent()) ?? '', /\+1 \(929\) 872-7151/)

    assert.equal(await waLink.getAttribute('href'), 'https://wa.me/16173097363')
    assert.equal(await waLink.getAttribute('target'), '_blank')
    assert.match((await waLink.textContent()) ?? '', /WhatsApp/)
    assert.match((await waLink.textContent()) ?? '', /\+1 \(617\) 309-7363/)

    assert.equal(await callLink.getAttribute('href'), 'tel:+16173097891')
    assert.match((await callLink.textContent()) ?? '', /Call us/)
    assert.match((await callLink.textContent()) ?? '', /\+1 \(617\) 309-7891/)

    assert.equal(await moreOptionsLink.getAttribute('href'), '/contact')
    assert.match((await moreOptionsLink.textContent()) ?? '', /More contact options/)

    assert.equal(await consentLink.getAttribute('href'), '/sms-consent')
    assert.equal((await consentLink.textContent())?.trim(), 'SMS Opt-in & Consent')

    // Zero backdrop-blur & solid white surfaces verified in live computed styles
    const computedVisuals = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="floating-contact-panel"]')
      const b = document.querySelector('[data-testid="floating-contact-trigger"]')
      const m = document.querySelector('[data-testid="floating-contact-more-options"]')
      return {
        panelBackdrop: p ? getComputedStyle(p).backdropFilter : 'missing',
        triggerBackdrop: b ? getComputedStyle(b).backdropFilter : 'missing',
        moreBackdrop: m ? getComputedStyle(m).backdropFilter : 'missing',
        panelBg: p ? getComputedStyle(p).backgroundColor : 'missing',
        triggerBg: b ? getComputedStyle(b).backgroundColor : 'missing',
        moreBg: m ? getComputedStyle(m).backgroundColor : 'missing',
      }
    })
    assert.equal(computedVisuals.panelBackdrop, 'none')
    assert.equal(computedVisuals.triggerBackdrop, 'none')
    assert.equal(computedVisuals.moreBackdrop, 'none')
    assert.equal(computedVisuals.panelBg, 'rgb(255, 255, 255)')
    assert.equal(computedVisuals.triggerBg, 'rgb(255, 255, 255)')
    assert.equal(computedVisuals.moreBg, 'rgb(255, 255, 255)')

    // Leave the contact panel unobstructed while open.
    const panelBox = await panel.boundingBox()
    assert.ok(panelBox)
    assert.equal(await toastCard.isVisible(), false)
    await assertZeroOverflow(page, 'desktop / expanded')

    if (process.env.ITEM244_LOG_COORDS === '1') {
      console.log(
        '[ITEM244_COORDS] desktop /',
        JSON.stringify({ toastBox, collapsedTriggerBox, panelBox })
      )
    }

    // Optional visual verification screenshot when ITEM244_SCREENSHOT_PATH is provided
    if (process.env.ITEM244_SCREENSHOT_PATH) {
      await mkdir(path.dirname(process.env.ITEM244_SCREENSHOT_PATH), {
        recursive: true,
      })
      const useBottomRightClip = process.env.ITEM244_DESKTOP_CLIP === '1'
      await page.screenshot({
        path: process.env.ITEM244_SCREENSHOT_PATH,
        fullPage: false,
        clip: useBottomRightClip
          ? { x: 920, y: 420, width: 520, height: 480 }
          : undefined,
      })
    }

    // Esc closes contact panel, keeps DailyShipmentsToast open, and restores focus to trigger
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    assert.equal(await toastCard.isVisible(), true)
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Click outside closes panel and restores focus to trigger
    await trigger.click()
    await panel.waitFor()
    await page.mouse.click(120, 260)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Clicking trigger pill while expanded closes panel and restores focus
    await trigger.click()
    await panel.waitFor()
    await trigger.click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Clicking SMS Opt-in & Consent navigates to /sms-consent and collapses widget
    await trigger.click()
    await panel.waitFor()
    await Promise.all([
      page.waitForURL('**/sms-consent'),
      consentLink.click(),
    ])
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
  })

  it('P2-1: single Escape closes only the SiteHeader Contact menu when both header menu and floating panel are open', async (t) => {
    const page = await openPage(
      t,
      { width: 1440, height: 900 },
      { mobile: false }
    )
    await page.goto('/')

    const trigger = page.getByTestId('floating-contact-trigger')
    const panel = page.getByTestId('floating-contact-panel')
    const headerContactBtn = page.locator(
      'header button[aria-label="Contact 365D4U"]'
    )
    const headerSmsLink = page.locator('header a[href="sms:+19298727151"]')

    // Scenario A: open floating card, hover header Contact popover, press Escape once
    await trigger.click()
    await panel.waitFor()
    await headerContactBtn.hover()
    await headerSmsLink.waitFor()
    assert.equal(await headerContactBtn.getAttribute('aria-expanded'), 'true')

    await page.keyboard.press('Escape')
    assert.equal(await headerContactBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(await headerSmsLink.count(), 0)
    assert.equal(
      await panel.count(),
      1,
      'First Escape must close only header Contact menu and keep floating panel open'
    )

    // Second Escape closes the floating contact panel and restores focus to trigger
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Scenario B: open floating card, open header Contact via keyboard Enter, press Escape once
    await trigger.click()
    await panel.waitFor()
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )
    await headerContactBtn.focus()
    await page.keyboard.press('Enter')
    await headerSmsLink.waitFor()
    assert.equal(await headerContactBtn.getAttribute('aria-expanded'), 'true')

    await page.keyboard.press('Escape')
    assert.equal(await headerContactBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(
      await panel.count(),
      1,
      'Keyboard Escape on header Contact menu must not close floating panel'
    )
    const activeTestId = await page.evaluate(
      () => document.activeElement?.getAttribute('data-testid') ?? null
    )
    assert.notEqual(
      activeTestId,
      'floating-contact-trigger',
      'Focus must not jump to bottom-right trigger when closing header Contact menu'
    )
  })

  it('P2-2 / Item 401: hides DailyShipmentsToast on mobile (320x568, 360x640, 375x667, 390x844), shows expanded OrderHelp above bottom bar, and keeps S2 Contact FAB always visible', async (t) => {
    for (const vp of [
      { width: 320, height: 568 },
      { width: 360, height: 640 },
      { width: 375, height: 667 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, {
        mobile: true,
        useFakeClock: true,
        deviceScaleFactor:
          process.env.ITEM244_MOBILE_SCREENSHOT_PATH && vp.width === 390
            ? 2
            : undefined,
      })
      await page.goto('/')
      await page.clock.fastForward(2600)

      const toastRoot = page.getByTestId('daily-shipments-toast-root')
      const toastCard = page.getByTestId('daily-shipments-toast-card')
      const trigger = page.getByTestId('floating-contact-trigger')
      const orderHelpEl = page.getByTestId('order-help')
      const closeOrderHelp = orderHelpEl.getByRole('button', {
        name: 'Minimize order help',
      })
      await closeOrderHelp.waitFor({ state: 'visible' })
      await trigger.waitFor({ state: 'visible' })
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} / collapsed`, {
        open: false,
      })

      // Daily shipment toast MUST NOT appear on narrow/mobile viewports
      assert.equal(await toastRoot.count(), 0)
      assert.equal(await toastCard.count(), 0)
      assert.equal(await orderHelpEl.getAttribute('data-expanded'), 'true')

      const triggerBox = await trigger.boundingBox()
      const orderHelpBox = await orderHelpEl.boundingBox()
      const videoPill = page.getByRole('button', { name: 'Restore official update' })
      await videoPill.waitFor({ state: 'visible' })
      const videoPillBox = await videoPill.boundingBox()
      assert.ok(triggerBox && orderHelpBox && videoPillBox)
      // Mobile trigger (<640px) is a compact 48x48 white circle
      assert.equal(Math.round(triggerBox.width), 48)
      assert.equal(Math.round(triggerBox.height), 48)
      assert.equal(boxesIntersect(orderHelpBox, videoPillBox), false)
      assert.equal(boxesIntersect(orderHelpBox, triggerBox), false)
      assert.ok(
        orderHelpBox.y + orderHelpBox.height <= triggerBox.y,
        `Mobile ${vp.width}x${vp.height} expanded OrderHelp bottom (${orderHelpBox.y + orderHelpBox.height}) must sit strictly above Contact FAB top (${triggerBox.y})`
      )
      assert.ok(
        orderHelpBox.y + orderHelpBox.height <= videoPillBox.y,
        `Mobile ${vp.width}x${vp.height} expanded OrderHelp bottom (${orderHelpBox.y + orderHelpBox.height}) must sit strictly above left update pill top (${videoPillBox.y})`
      )
      await assertZeroOverflow(page, `mobile ${vp.width}x${vp.height} / expanded`)

      // Closing OrderHelp (×) collapses into Find my order pill, restores full video left, zero overlap
      await closeOrderHelp.click()
      await orderHelpEl.getByRole('button', { name: 'Find my order' }).waitFor({
        state: 'visible',
      })
      const video = page.getByRole('button', { name: 'Watch official update with sound' })
      await video.waitFor({ state: 'visible' })
      const collapsedOrderHelpBox = await orderHelpEl.boundingBox()
      const videoBox = await video.boundingBox()
      assert.ok(collapsedOrderHelpBox && videoBox)
      assert.equal(boxesIntersect(collapsedOrderHelpBox, videoBox), false)
      assert.equal(boxesIntersect(collapsedOrderHelpBox, triggerBox), false)
      assert.equal(await toastRoot.count(), 0)

      await trigger.click()
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor()
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} / expanded`, {
        open: true,
      })
      const panelBox = await panel.boundingBox()
      assert.ok(panelBox)
      assert.equal(await toastCard.count(), 0)
      assert.ok(
        panelBox.y >= 0,
        `Mobile ${vp.width}x${vp.height} expanded panel top (${panelBox.y}) must remain inside viewport`
      )
      if (process.env.ITEM244_MOBILE_SCREENSHOT_PATH && vp.width === 390) {
        await mkdir(path.dirname(process.env.ITEM244_MOBILE_SCREENSHOT_PATH), {
          recursive: true,
        })
        await page.screenshot({
          path: process.env.ITEM244_MOBILE_SCREENSHOT_PATH,
          fullPage: false,
        })
      }
      if (process.env.ITEM244_LOG_COORDS === '1') {
        console.log(
          `[ITEM244_COORDS] mobile ${vp.width}x${vp.height} /`,
          JSON.stringify({ orderHelpBox, triggerBox, panelBox })
        )
      }
      await assertZeroOverflow(page, `mobile ${vp.width}x${vp.height} /`)
    }
  })

  it('P1-1: keeps trigger close control, panel header, and all 3 channels + Opt-in reachable & scrollable on 640x360 landscape /shop', async (t) => {
    const page = await openPage(t, { width: 640, height: 360 }, { mobile: true })
    await page.goto('/shop')

    const filterBtn = page.locator('[data-waterfall-floating-filter="true"]')
    const trigger = page.getByTestId('floating-contact-trigger')
    await filterBtn.waitFor()
    await trigger.waitFor()

    await trigger.click()
    const panel = page.getByTestId('floating-contact-panel')
    const smsLink = page.getByTestId('floating-contact-channel-sms')
    const callLink = page.getByTestId('floating-contact-channel-phone')
    const moreOptionsLink = page.getByTestId('floating-contact-more-options')
    const consentLink = page.getByTestId('floating-contact-sms-consent')
    const scrollBody = page.getByTestId('floating-contact-body')
    await panel.waitFor()

    // Focus lands on visible SMS channel inside viewport
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )

    const panelBox = await panel.boundingBox()
    const triggerBox = await trigger.boundingBox()
    const smsBox = await smsLink.boundingBox()
    const filterBox = await filterBtn.boundingBox()
    assert.ok(panelBox && triggerBox && smsBox && filterBox)

    assert.ok(panelBox.y >= 0, `Landscape panel top (${panelBox.y}) must be >= 0`)
    assert.ok(
      panelBox.y + panelBox.height <= 360,
      `Landscape panel bottom (${panelBox.y + panelBox.height}) must be <= 360`
    )
    assert.ok(
      triggerBox.y >= 0 && triggerBox.y + triggerBox.height <= 360,
      `Landscape trigger close control ${JSON.stringify(triggerBox)} must be fully within 640x360 viewport`
    )
    assert.ok(
      smsBox.y >= 0 && smsBox.y + smsBox.height <= 360,
      `Landscape SMS channel ${JSON.stringify(smsBox)} must be fully within 640x360 viewport`
    )
    assert.equal(
      boxesIntersect(panelBox, filterBox),
      false,
      'Landscape /shop expanded panel must not overlap Filter & Sort pill'
    )
    assert.equal(
      boxesIntersect(triggerBox, filterBox),
      false,
      'Landscape /shop trigger close control must not overlap Filter & Sort pill'
    )

    // Verify center of Trigger (close entry) and SMS are genuinely hittable by touch/pointer (not clipped offscreen)
    const hitCheck = await page.evaluate(() => {
      const triggerEl = document.querySelector('[data-testid="floating-contact-trigger"]')
      const smsEl = document.querySelector('[data-testid="floating-contact-channel-sms"]')
      if (!triggerEl || !smsEl) return null
      const tr = triggerEl.getBoundingClientRect()
      const sr = smsEl.getBoundingClientRect()
      const triggerHit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2)
      const smsHit = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2)
      return {
        triggerHittable: Boolean(triggerHit && triggerEl.contains(triggerHit)),
        smsHittable: Boolean(smsHit && smsEl.contains(smsHit)),
      }
    })
    assert.deepEqual(hitCheck, { triggerHittable: true, smsHittable: true })

    // Verify keyboard Tab moves focus from SMS link to WhatsApp link inside viewport
    await page.keyboard.press('Tab')
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-whatsapp'
    )

    // Verify internal vertical scrolling reaches Call us + Opt-in link cleanly while keeping trigger close control reachable
    const scrollMetrics = await scrollBody.evaluate((el) => {
      const canScroll = el.scrollHeight > el.clientHeight
      el.scrollTop = el.scrollHeight
      return { canScroll, scrollTop: el.scrollTop }
    })
    assert.equal(scrollMetrics.canScroll, true)
    assert.ok(scrollMetrics.scrollTop > 0)

    const callBox = await callLink.boundingBox()
    const moreOptionsBox = await moreOptionsLink.boundingBox()
    const consentBox = await consentLink.boundingBox()
    const pinnedTriggerBox = await trigger.boundingBox()
    assert.ok(callBox && moreOptionsBox && consentBox && pinnedTriggerBox)
    assert.ok(
      callBox.y >= 0 && callBox.y + callBox.height <= 360,
      `Scrolled Call us channel ${JSON.stringify(callBox)} must fit inside 640x360 viewport`
    )
    assert.ok(
      moreOptionsBox.y >= 0 && moreOptionsBox.y + moreOptionsBox.height <= 360,
      `Scrolled More contact options row ${JSON.stringify(moreOptionsBox)} must fit inside 640x360 viewport`
    )
    assert.ok(
      consentBox.y >= 0 && consentBox.y + consentBox.height <= 360,
      `Scrolled Opt-in link ${JSON.stringify(consentBox)} must fit inside 640x360 viewport`
    )
    const scrolledHitCheck = await page.evaluate(() => {
      const moreEl = document.querySelector('[data-testid="floating-contact-more-options"]')
      const consentEl = document.querySelector('[data-testid="floating-contact-sms-consent"]')
      if (!moreEl || !consentEl) return null
      const mr = moreEl.getBoundingClientRect()
      const cr = consentEl.getBoundingClientRect()
      const moreHit = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2)
      const consentHit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2)
      return {
        moreHittable: Boolean(moreHit && moreEl.contains(moreHit)),
        consentHittable: Boolean(consentHit && consentEl.contains(consentHit)),
      }
    })
    assert.deepEqual(scrolledHitCheck, {
      moreHittable: true,
      consentHittable: true,
    })
    assert.ok(
      pinnedTriggerBox.y >= 0 && pinnedTriggerBox.y + pinnedTriggerBox.height <= 360,
      'Bottom trigger close control must remain visible after scrolling panel body'
    )

    // Clicking trigger closes panel immediately on short landscape viewport
    await trigger.click()
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="floating-contact-panel"]') === null
    )

    if (process.env.ITEM244_LOG_COORDS === '1') {
      console.log(
        '[ITEM244_COORDS] landscape 640x360 /shop',
        JSON.stringify({ panelBox, triggerBox, smsBox, callBox, consentBox, filterBox })
      )
    }
    await assertZeroOverflow(page, 'landscape 640x360 /shop')
  })

  it('maintains zero overlap with bottom-center Filter & Sort pill on mobile /shop at 360x800 and 390x844', async (t) => {
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, {
        mobile: true,
        deviceScaleFactor:
          process.env.ITEM244_MOBILE_SHOP_SCREENSHOT_PATH && vp.width === 390
            ? 2
            : undefined,
      })
      await page.goto('/shop')

      const filterBtn = page.locator('[data-waterfall-floating-filter="true"]')
      const trigger = page.getByTestId('floating-contact-trigger')
      await filterBtn.waitFor()
      await trigger.waitFor()
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} /shop collapsed`, {
        open: false,
      })

      const filterBox = await filterBtn.boundingBox()
      const triggerBox = await trigger.boundingBox()
      assert.ok(filterBox && triggerBox)

      assert.equal(
        boxesIntersect(triggerBox, filterBox),
        false,
        `Mobile ${vp.width}x${vp.height} /shop trigger ${JSON.stringify(triggerBox)} overlapped Filter & Sort ${JSON.stringify(filterBox)}`
      )
      assert.ok(
        triggerBox.y + triggerBox.height <= filterBox.y,
        `Mobile ${vp.width}x${vp.height} /shop trigger bottom (${triggerBox.y + triggerBox.height}) should clear Filter & Sort top (${filterBox.y})`
      )

      if (process.env.ITEM244_MOBILE_SHOP_SCREENSHOT_PATH && vp.width === 390) {
        await mkdir(path.dirname(process.env.ITEM244_MOBILE_SHOP_SCREENSHOT_PATH), {
          recursive: true,
        })
        await page.screenshot({
          path: process.env.ITEM244_MOBILE_SHOP_SCREENSHOT_PATH,
          fullPage: false,
        })
      }

      // Expanded panel also clears Filter & Sort pill and fits viewport with zero overflow
      await trigger.click()
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor()
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} /shop expanded`, {
        open: true,
      })
      const panelBox = await panel.boundingBox()
      assert.ok(panelBox)
      assert.equal(
        boxesIntersect(panelBox, filterBox),
        false,
        `Mobile ${vp.width}x${vp.height} /shop expanded panel overlapped Filter & Sort`
      )
      if (process.env.ITEM244_LOG_COORDS === '1') {
        console.log(
          `[ITEM244_COORDS] mobile ${vp.width}x${vp.height} /shop`,
          JSON.stringify({ filterBox, triggerBox, panelBox })
        )
      }
      await assertZeroOverflow(page, `mobile ${vp.width}x${vp.height} /shop`)
    }
  })

  it('lifts cleanly above the mobile PDP sticky bar on /product/test-chain at 390x844 with zero overlap', async (t) => {
    const page = await openPage(t, { width: 390, height: 844 }, { mobile: true })
    await page.goto('/product/test-chain')

    const trigger = page.getByTestId('floating-contact-trigger')
    await trigger.waitFor()
    await assertMobileS2Trigger(page, 'mobile 390x844 /product/test-chain collapsed', {
      open: false,
    })

    // Ensure enough scroll room below the buy box so scrolling past the primary CTA
    // activates the mobile sticky purchase bar before reaching the footer
    await page.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      const addToBagBtn = Array.from(document.querySelectorAll('button')).find(
        (btn) => /add to bag/i.test(btn.textContent ?? '')
      )
      const targetY = addToBagBtn
        ? Math.ceil(addToBagBtn.getBoundingClientRect().bottom + window.scrollY + 120)
        : 900
      window.scrollTo(0, targetY)
      window.dispatchEvent(new Event('scroll'))
    })
    const stickyBar = page.locator(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    await stickyBar.waitFor()
    // Wait for slide transition to settle
    await page.waitForTimeout(350)

    // DailyShipmentsToast is hidden on mobile (<768px); expanded OrderHelp sits cleanly above bottom bar & sticky bar
    assert.equal(await page.getByTestId('daily-shipments-toast-root').count(), 0)
    const orderHelpEl = page.getByTestId('order-help')
    const closeOrderHelp = orderHelpEl.getByRole('button', { name: 'Minimize order help' })
    const videoPill = page.getByRole('button', { name: 'Restore official update' })
    await closeOrderHelp.waitFor({ state: 'visible' })
    await videoPill.waitFor({ state: 'visible' })
    const orderHelpBox = await orderHelpEl.boundingBox()
    const videoPillBox = await videoPill.boundingBox()
    const stickyBox = await stickyBar.boundingBox()
    const triggerBox = await trigger.boundingBox()
    assert.ok(stickyBox && triggerBox && videoPillBox && orderHelpBox)
    assert.ok(videoPillBox.y + videoPillBox.height <= stickyBox.y)
    assert.ok(orderHelpBox.y + orderHelpBox.height <= triggerBox.y)
    assert.ok(orderHelpBox.y + orderHelpBox.height <= videoPillBox.y)

    assert.equal(
      boxesIntersect(triggerBox, stickyBox),
      false,
      `Mobile PDP trigger ${JSON.stringify(triggerBox)} overlapped sticky bar ${JSON.stringify(stickyBox)}`
    )
    assert.ok(
      triggerBox.y + triggerBox.height <= stickyBox.y,
      `Mobile PDP trigger bottom (${triggerBox.y + triggerBox.height}) must sit above sticky bar top (${stickyBox.y})`
    )

    // Closing OrderHelp restores full video left cleanly above sticky bar without touching Find my order or Contact FAB
    await closeOrderHelp.click()
    const video = page.getByRole('button', { name: 'Watch official update with sound' })
    await video.waitFor({ state: 'visible' })
    const videoBox = await video.boundingBox()
    const collapsedOrderHelpBox = await orderHelpEl.boundingBox()
    assert.ok(videoBox && collapsedOrderHelpBox)
    assert.ok(videoBox.y + videoBox.height < stickyBox.y)
    assert.equal(boxesIntersect(videoBox, collapsedOrderHelpBox), false)
    assert.equal(boxesIntersect(collapsedOrderHelpBox, triggerBox), false)

    if (process.env.ITEM244_LOG_COORDS === '1') {
      console.log(
        '[ITEM244_COORDS] mobile 390x844 /product/test-chain',
        JSON.stringify({ stickyBox, triggerBox })
      )
    }

    await assertZeroOverflow(page, 'mobile 390x844 /product/test-chain')
  })

  it('P1-2: strictly omits the floating contact widget on silent routes and static 404 fallback HTML/DOM', async (t) => {
    // 1. Prerendered static _not-found.html artifact must never embed the floating contact trigger/widget
    const staticNotFoundFiles = collectFilesByBasename(
      path.join(serverCwd, '.next/server'),
      '_not-found.html'
    )
    assert.ok(
      staticNotFoundFiles.length >= 1,
      'Expected prerendered _not-found.html artifact in .next/server'
    )
    for (const staticNotFoundPath of staticNotFoundFiles) {
      const staticNotFoundHtml = readFileSync(staticNotFoundPath, 'utf8')
      assert.equal(
        staticNotFoundHtml.includes('floating-contact-widget'),
        false,
        `${staticNotFoundPath} must not contain floating-contact-widget`
      )
      assert.equal(
        staticNotFoundHtml.includes('floating-contact-trigger'),
        false,
        `${staticNotFoundPath} must not contain floating-contact-trigger`
      )
    }

    // 2. Initial HTTP HTML for silent 404 routes must contain zero floating contact markup
    const silent404Routes = [
      '/payit/legacy-token/?q=1',
      '/payit/legacy-token?q=1',
      '/pay/a/b/?test=1',
      '/account/missing',
    ]
    for (const route of silent404Routes) {
      const resp = await fetch(`${origin}${route}`, { redirect: 'follow' })
      const html = await resp.text()
      assert.equal(
        html.includes('floating-contact-widget'),
        false,
        `Initial HTML for ${route} must not contain floating-contact-widget`
      )
      assert.equal(
        html.includes('floating-contact-trigger'),
        false,
        `Initial HTML for ${route} must not contain floating-contact-trigger`
      )
    }

    // 3. Hydrated real Chromium DOM on both active silent routes and silent 404 routes must render 0 widgets
    const silentRoutes = [
      '/checkout',
      '/cart',
      '/account/login',
      '/pay/test-token',
      ...silent404Routes,
    ]

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, {
        mobile: vp.width < 768,
        allowExpected404ConsoleError: true,
      })
      for (const route of silentRoutes) {
        await page.goto(route, { waitUntil: 'load' })
        await page.waitForTimeout(250)
        assert.equal(await page.getByTestId('order-help').count(), 0, route)
        assert.equal(
          await page.getByTestId('floating-contact-widget').count(),
          0,
          `Floating contact widget must not render on ${route} at ${vp.width}x${vp.height}`
        )
        assert.equal(
          await page.getByTestId('floating-contact-trigger').count(),
          0,
          `Floating contact trigger must not render on ${route} at ${vp.width}x${vp.height}`
        )
      }
    }
  })

  it('Item 455 counts visible opens and floating More only, never refocus, dismissal or shared PDP links', async t => {
    const page = await openPage(t, { width: 1440, height: 900 })
    const events: {event_name:string; event_id:string; metadata:Record<string,string>}[] = []
    await page.route('**/api/tracking/events', async route => {
      const body = route.request().postDataJSON()
      if (['open_contact_widget','contact','lead'].includes(body.event_name)) events.push(body)
      await route.fulfill({ json: { event_id:body.event_id, queued:true } })
    })
    const trigger = page.getByTestId('floating-contact-trigger')
    const panel = page.getByTestId('floating-contact-panel')
    const clickOpen = async () => {
      const sent = page.waitForResponse(r => r.url().endsWith('/api/tracking/events') &&
        r.request().postDataJSON().metadata?.action === 'widget_open')
      await trigger.click()
      await panel.waitFor({ state:'visible' })
      await sent
    }
    await page.goto('/product/custom-diamond-pendant', { waitUntil:'load' })
    await waitForHydratedStreamingSettle(page)
    await page.getByTestId('pdp-custom-quote-cta').first().click()
    await page.getByTestId('pdp-custom-quote-more-options').click()
    await page.waitForURL('**/contact')
    await page.goto('/custom365d', { waitUntil:'load' })
    await waitForHydratedStreamingSettle(page)
    await page.evaluate(name => window.dispatchEvent(new CustomEvent(name)), FLOATING_CONTACT_OPEN_EVENT)
    await panel.waitFor({ state:'visible' })
    await page.evaluate(name => window.dispatchEvent(new CustomEvent(name, {
      detail:{owner:'pdp_custom_quote_cta'},
    })), CONTACT_MENU_OPENED_EVENT)
    await panel.waitFor({ state:'detached' })
    await clickOpen()
    await page.evaluate(name => window.dispatchEvent(new CustomEvent(name)), FLOATING_CONTACT_OPEN_EVENT)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state:'detached' })
    await clickOpen()
    await trigger.click()
    await panel.waitFor({ state:'detached' })
    await clickOpen()
    await page.locator('main h1').first().click()
    await panel.waitFor({ state:'detached' })
    await clickOpen()
    const more = page.waitForResponse(r => r.url().endsWith('/api/tracking/events') &&
      r.request().postDataJSON().metadata?.action === 'more_options')
    await page.getByTestId('floating-contact-more-options').click()
    await more
    await page.waitForURL('**/contact')
    await panel.waitFor({ state:'detached' })
    assert.deepEqual(events.map(e => e.metadata.action),
      ['widget_open','widget_open','widget_open','widget_open','widget_open','more_options'])
    assert.equal(new Set(events.map(e => e.event_id)).size, 6)
    for (const e of events) {
      assert.equal(e.event_name, 'open_contact_widget')
      assert.equal(e.metadata.placement, 'floating_contact_widget')
    }
  })

  it('fires one Contact per external channel click and keeps newsletters out of the conversion stream', async (t) => {
    const page = await openPage(t, { width: 390, height: 844 }, { mobile: true })
    const conversions: {event_name:string;metadata:Record<string,string>}[] = []
    await page.route('**/shop/api/livestream', route => route.fulfill({
      json: { link: { url: 'https://www.tiktok.com/@studio', label: 'Studio live' } },
    }))
    await page.route('**/shop/api/newsletter', route => route.fulfill({ json: { success: true } }))
    await page.route('**/api/tracking/events', route => {
      const body = route.request().postDataJSON()
      if (['lead', 'contact'].includes(body.event_name)) conversions.push(body)
      return route.fulfill({ json: { queued: true, event_id: body.event_id } })
    })
    const hosts: string[] = []
    page.on('request', req => { if (req.url().includes('connect.facebook.net')) hosts.push(req.url()) })
    async function contact(selector: string, channel: string, placement: string) {
      const anchor = page.locator(selector).first()
      const sent = page.waitForResponse(r => r.url().includes('/api/tracking/events') &&
        r.request().postDataJSON().event_name === 'contact')
      const count = conversions.length
      await anchor.evaluate(el => {
        el.addEventListener('click', event => event.preventDefault(), { once: true })
        ;(el as HTMLAnchorElement).click()
      })
      await sent
      assert.equal(conversions.length, count + 1)
      assert.equal(conversions[count].metadata.channel, channel)
      assert.equal(conversions[count].metadata.placement, placement)
    }
    await page.goto('/custom365d', { waitUntil: 'networkidle' })
    assert.equal(await page.locator('main details').count(), 0)
    await contact('main a[href^="sms:"]', 'sms', 'custom365d_notice')
    await contact('main a[href*="wa.me"]', 'whatsapp', 'custom365d_notice')
    await contact('main a[href^="tel:"]', 'phone', 'custom365d_notice')
    await contact('footer a[href*="instagram.com"]', 'instagram', 'footer_social')
    await contact('footer a[href^="mailto:"]', 'email', 'footer_contact')
    await contact('aside a[href*="tiktok.com"]', 'tiktok', 'livestream_widget')
    await page.locator('header button[aria-label="Menu"]').click()
    await contact('a[aria-label="Mail"]', 'email', 'mobile_header_contact')
    await page.goto('/contact', { waitUntil: 'networkidle' })
    await contact('main a[href^="sms:"]', 'sms', 'contact_page')
    await page.getByTestId('floating-contact-trigger').click()
    await contact('[data-testid="floating-contact-channel-whatsapp"]', 'whatsapp', 'floating_contact_widget')
    const beforeSignup = conversions.length
    await page.locator('footer input[type="email"]').first().fill('test@example.test')
    await page.locator('footer input[type="email"]').first().press('Enter')
    await page.getByText('Thanks for subscribing!', { exact: true }).first().waitFor()
    assert.equal(conversions.length, beforeSignup)
    assert.deepEqual(hosts, [])
    assert.equal(await page.locator('script[src*="connect.facebook.net"]').count(), 0)
  })

  it('displays unified numbers on /contact and updates SiteHeader SMS/Phone links to single source of truth', async (t) => {
    const page = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await page.goto('/contact')

    const bodyText = (await page.locator('main').textContent()) ?? ''
    assert.match(bodyText, /\+1 \(929\) 872-7151/)
    assert.match(bodyText, /\+1 \(617\) 309-7363/)
    assert.match(bodyText, /\+1 \(617\) 309-7891/)
    assert.match(bodyText, /support@365d4u\.com/)
    assert.equal(await page.locator('main a[href="https://www.instagram.com/365d4u/"]').getByText('@365d4u', { exact: true }).count(), 1)
    assert.equal(await page.locator('footer a[href="https://www.instagram.com/365d4u/"]').count(), 1)
    assert.equal(await page.locator('main a[href="mailto:support@365d4u.com"]').count(), 1)
    assert.equal(await page.locator('footer a[href="mailto:support@365d4u.com"]').innerText(), 'support@365d4u.com')

    assert.ok((await page.locator('a[href="sms:+19298727151"]').count()) >= 1)
    assert.ok((await page.locator('a[href="https://wa.me/16173097363"]').count()) >= 1)
    assert.ok((await page.locator('a[href="tel:+16173097891"]').count()) >= 1)
    assert.ok((await page.locator('a[href="/sms-consent"]').count()) >= 1)
    assert.equal(await page.locator('a[href="sms:+16173097363"]').count(), 0)

    // Open SiteHeader contact dropdown via hover and verify unified SMS & Call links
    const headerContactBtn = page.locator('header button[aria-label="Contact 365D4U"]')
    await headerContactBtn.hover()
    await page.locator('header a[href="sms:+19298727151"]').waitFor()
    assert.equal(
      await page.locator('header a[href="sms:+19298727151"]').count(),
      1
    )
    assert.equal(
      await page.locator('header a[href="tel:+16173097891"]').count(),
      1
    )
    assert.equal(
      await page.locator('header a[href="sms:+16173097363"]').count(),
      0
    )

    await assertZeroOverflow(page, 'desktop /contact')
  })

  it('R3: re-renders widget immediately on client-side <Link> navigation from /cart and /checkout to / and /shop without page reload', async (t) => {
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, { mobile: vp.width < 768 })

      // 1. /cart -> / via header brand logo <Link>
      await page.goto('/cart', { waitUntil: 'load' })
      await page.waitForTimeout(200)
      assert.equal(
        await page.getByTestId('floating-contact-widget').count(),
        0,
        `Widget must be hidden on /cart at ${vp.width}x${vp.height}`
      )
      const cartOriginTime = await page.evaluate(() => performance.timeOrigin)
      await Promise.all([
        page.waitForURL((url) => url.pathname === '/'),
        page.locator('header a[href="/"]').first().click(),
      ])
      await page.getByTestId('floating-contact-trigger').waitFor()
      assert.equal(
        await page.evaluate(() => performance.timeOrigin),
        cartOriginTime,
        `Expected true client-side <Link> transition from /cart to / at ${vp.width}x${vp.height}`
      )
      assert.equal(
        await page.getByTestId('floating-contact-widget').getAttribute('data-layout-mode'),
        'default'
      )

      // 2. /cart -> /shop via empty-cart "Explore Collection" <Link>
      await page.goto('/cart', { waitUntil: 'load' })
      await page.waitForTimeout(200)
      assert.equal(await page.getByTestId('floating-contact-widget').count(), 0)
      const cartShopOriginTime = await page.evaluate(() => performance.timeOrigin)
      await Promise.all([
        page.waitForURL((url) => url.pathname === '/shop'),
        page.getByRole('link', { name: 'Explore Collection' }).click(),
      ])
      await page.getByTestId('floating-contact-trigger').waitFor()
      assert.equal(
        await page.evaluate(() => performance.timeOrigin),
        cartShopOriginTime,
        `Expected true client-side <Link> transition from /cart to /shop at ${vp.width}x${vp.height}`
      )
      assert.equal(
        await page.getByTestId('floating-contact-widget').getAttribute('data-layout-mode'),
        'listing'
      )

      // 3. /checkout -> /shop via empty-checkout "Browse Jewelry" <Link>
      // Item 372 hard-isolates /checkout* so leaving /checkout crosses a clean full-document boundary!
      await page.goto('/checkout', { waitUntil: 'load' })
      await page.waitForTimeout(200)
      assert.equal(
        await page.getByTestId('floating-contact-widget').count(),
        0,
        `Widget must be hidden on /checkout at ${vp.width}x${vp.height}`
      )
      const checkoutOriginTime = await page.evaluate(() => performance.timeOrigin)
      await Promise.all([
        page.waitForURL((url) => url.pathname === '/shop'),
        page.getByRole('link', { name: 'Browse Jewelry' }).click(),
      ])
      await page.getByTestId('floating-contact-trigger').waitFor()
      assert.notEqual(
        await page.evaluate(() => performance.timeOrigin),
        checkoutOriginTime,
        `Leaving hard-isolated /checkout to /shop must cross a full-document boundary at ${vp.width}x${vp.height}`
      )
      assert.equal(
        await page.getByTestId('floating-contact-widget').getAttribute('data-layout-mode'),
        'listing'
      )

      // 4. /cart -> /contact via footer <Link>, then /contact -> /account/custom-orders hides immediately
      await page.goto('/cart', { waitUntil: 'load' })
      await page.waitForTimeout(150)
      const cartContactOriginTime = await page.evaluate(() => performance.timeOrigin)
      await Promise.all([
        page.waitForURL((url) => url.pathname === '/contact'),
        page.locator('footer a[href="/contact"]').first().click(),
      ])
      await page.getByTestId('floating-contact-trigger').waitFor()
      assert.equal(
        await page.evaluate(() => performance.timeOrigin),
        cartContactOriginTime
      )
      await Promise.all([
        page.waitForURL((url) => url.pathname.startsWith('/account')),
        page.locator('main a[href="/account/custom-orders"]').first().click(),
      ])
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="floating-contact-widget"]') === null
      )
      assert.equal(
        await page.evaluate(() => performance.timeOrigin),
        cartContactOriginTime
      )
    }
  })

  async function waitForHydratedStreamingSettle(page: Page) {
    await page.getByTestId('floating-contact-trigger').waitFor({ state: 'visible' })
    await page.waitForFunction(
      () => document.querySelectorAll('div[hidden][id^="S:"]').length === 0
    )
  }

  it('Item 257: custom PDP Request a Custom Quote (desktop) & sticky Request Quote (desktop + mobile) anchor shared ContactChannelMenuPanel in place without opening FloatingContactWidget', async (t) => {
    // 1. Desktop 1440x900 custom PDP
    const desktopPage = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    const conversions: Array<{
      event_name?: string
      properties?: Record<string, unknown>
      metadata?: Record<string, unknown>
    }> = []
    await desktopPage.route('**/api/tracking/events', async (route) => {
      try {
        const body = route.request().postDataJSON() as {
          events?: Array<{
            event_name?: string
            properties?: Record<string, unknown>
            metadata?: Record<string, unknown>
          }>
          event_name?: string
          properties?: Record<string, unknown>
          metadata?: Record<string, unknown>
        }
        const batch = Array.isArray(body?.events) ? body.events : [body]
        for (const ev of batch) {
          if (ev?.event_name === 'lead' || ev?.event_name === 'contact') {
            conversions.push(ev)
          }
        }
      } catch {
        // Ignore malformed test body
      }
      await route.fulfill({ json: { ok: true, accepted: 1 } })
    })

    await desktopPage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(desktopPage)

    const desktopQuoteBtn = desktopPage.locator(
      'main button[data-testid="pdp-custom-quote-cta"]:visible'
    )
    const desktopWidget = desktopPage.getByTestId('floating-contact-widget')
    await desktopQuoteBtn.waitFor({ state: 'visible' })
    assert.equal(await desktopQuoteBtn.count(), 1)
    assert.equal(await desktopQuoteBtn.getAttribute('href'), null)
    assert.equal(await desktopQuoteBtn.getAttribute('aria-haspopup'), 'dialog')
    assert.equal(await desktopQuoteBtn.getAttribute('aria-expanded'), 'false')
    await assertOfficialTriggerBrandLogo(
      desktopPage,
      'desktop /product/custom-diamond-pendant collapsed'
    )

    assert.equal(await desktopWidget.getAttribute('data-open'), 'false')
    assert.equal(await desktopPage.getByTestId('floating-contact-panel').count(), 0)
    assert.equal(await desktopPage.getByTestId('pdp-custom-quote-panel').count(), 0)

    // Click primary Request a Custom Quote -> opens in-place anchored panel below button, NEVER opens FloatingContactWidget
    const desktopOriginTime = await desktopPage.evaluate(() => performance.timeOrigin)
    await desktopQuoteBtn.click()
    const anchoredPanel = desktopPage.getByTestId('pdp-custom-quote-panel')
    await anchoredPanel.waitFor({ state: 'visible' })
    assert.equal(
      new URL(desktopPage.url()).pathname,
      '/product/custom-diamond-pendant'
    )
    assert.equal(await desktopWidget.getAttribute('data-open'), 'false')
    assert.equal(
      await desktopPage.getByTestId('floating-contact-panel').count(),
      0,
      'Primary Request a Custom Quote must NOT open bottom-right FloatingContactWidget'
    )
    assert.equal(await desktopQuoteBtn.getAttribute('aria-expanded'), 'true')
    const panelId = await anchoredPanel.getAttribute('id')
    assert.ok(panelId)
    assert.equal(await desktopQuoteBtn.getAttribute('aria-controls'), panelId)
    assert.equal(await anchoredPanel.getAttribute('data-contact-channel-menu'), 'true')

    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-channel-sms'
    )

    // Verify anchored geometry: flush left and immediately above or below Get Price button (auto-flip safe)
    const btnBox = await desktopQuoteBtn.boundingBox()
    const panelBox = await anchoredPanel.boundingBox()
    assert.ok(btnBox && panelBox)
    const placement = await anchoredPanel.getAttribute('data-contact-channel-placement')
    if (placement === 'top') {
      assert.ok(
        panelBox.y + panelBox.height <= btnBox.y + 1 &&
          btnBox.y - (panelBox.y + panelBox.height) <= 20,
        `Expected panel immediately above CTA button: btn=${JSON.stringify(btnBox)}, panel=${JSON.stringify(panelBox)}`
      )
    } else {
      assert.ok(
        panelBox.y >= btnBox.y + btnBox.height &&
          panelBox.y - (btnBox.y + btnBox.height) <= 20,
        `Expected panel immediately below CTA button: btn=${JSON.stringify(btnBox)}, panel=${JSON.stringify(panelBox)}`
      )
    }
    assert.ok(
      Math.abs(panelBox.x - btnBox.x) <= 2,
      `Expected panel left-aligned with CTA button: btn=${JSON.stringify(btnBox)}, panel=${JSON.stringify(panelBox)}`
    )
    assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= 1440)

    // Verify 100% shared channels + More contact options + SMS Opt-in & Consent from SITE_CONTACT_CONFIG
    assert.equal(
      await desktopPage.getByTestId('pdp-custom-quote-channel-sms').getAttribute('href'),
      SITE_CONTACT_CONFIG.imessageSms.href
    )
    assert.equal(
      await desktopPage.getByTestId('pdp-custom-quote-channel-whatsapp').getAttribute('href'),
      SITE_CONTACT_CONFIG.whatsapp.href
    )
    assert.equal(
      await desktopPage.getByTestId('pdp-custom-quote-channel-phone').getAttribute('href'),
      SITE_CONTACT_CONFIG.call.href
    )
    assert.equal(
      await desktopPage.getByTestId('pdp-custom-quote-more-options').getAttribute('href'),
      '/contact'
    )
    assert.equal(
      await desktopPage.getByTestId('pdp-custom-quote-sms-consent').getAttribute('href'),
      '/sms-consent'
    )
    await assertZeroOverflow(desktopPage, 'desktop custom PDP anchored quote panel expanded')

    // Toggle: clicking Request a Custom Quote again (after 350ms same-point double-tap guard) collapses the anchored panel
    await desktopPage.waitForTimeout(380)
    await desktopQuoteBtn.click()
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )
    assert.equal(await desktopQuoteBtn.getAttribute('aria-expanded'), 'false')

    // Outside click dismisses the anchored panel
    await desktopQuoteBtn.click()
    await anchoredPanel.waitFor({ state: 'visible' })
    await desktopPage.locator('main h1').first().click()
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )

    // Clicking a channel link preserves contact tracking (with product_id) and auto-closes panel
    await desktopPage.evaluate(() => {
      document.addEventListener(
        'click',
        (evt) => {
          const anchor = (evt.target as HTMLElement | null)?.closest(
            '[data-testid="pdp-custom-quote-channel-sms"]'
          )
          if (anchor) evt.preventDefault()
        },
        false
      )
    })
    await desktopPage.waitForTimeout(150)
    assert.equal(conversions.length, 0, 'opening and closing the menu never converts')
    await desktopQuoteBtn.click()
    await anchoredPanel.waitFor({ state: 'visible' })
    await desktopPage.getByTestId('pdp-custom-quote-channel-sms').click()
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )
    await desktopPage.waitForTimeout(150)
    assert.equal(conversions.length, 1)
    assert.equal(conversions[0].event_name, 'contact')
    assert.equal(conversions[0].metadata?.channel, 'sms')
    assert.equal(conversions[0].metadata?.placement, 'pdp_custom_quote')
    assert.equal(conversions[0].metadata?.product_id, 'prod_item255_custom')
    assert.equal(conversions[0].metadata?.page_type, 'pdp_custom')

    // Scroll down to activate desktop sticky bar -> clicking sticky Request a Custom Quote opens upward sticky panel (NOT floating widget)
    await desktopPage.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    const desktopStickyBar = desktopPage.locator(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    await desktopStickyBar.waitFor()
    await desktopPage.waitForTimeout(350)
    const desktopStickyCta = desktopStickyBar.locator('[data-pdp-sticky-cta="true"]')
    await desktopStickyCta.click()
    const stickyPanel = desktopPage.getByTestId('pdp-sticky-quote-panel')
    await stickyPanel.waitFor({ state: 'visible' })
    assert.equal(await desktopWidget.getAttribute('data-open'), 'false')
    assert.equal(await desktopPage.getByTestId('floating-contact-panel').count(), 0)
    const desktopStickyBox = await desktopStickyBar.boundingBox()
    const stickyPanelBox = await stickyPanel.boundingBox()
    assert.ok(desktopStickyBox && stickyPanelBox)
    assert.ok(
      stickyPanelBox.y >= 0 &&
        stickyPanelBox.y + stickyPanelBox.height <= desktopStickyBox.y + 1,
      `Desktop sticky quote panel must open strictly above sticky bar: panel=${JSON.stringify(stickyPanelBox)}, sticky=${JSON.stringify(desktopStickyBox)}`
    )

    // Clicking "More contact options" closes sticky panel and SPA-navigates to /contact
    const desktopMoreLink = desktopPage.getByTestId('pdp-sticky-quote-more-options')
    await Promise.all([
      desktopPage.waitForURL((url) => url.pathname === '/contact'),
      desktopMoreLink.click(),
    ])
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
    )
    assert.equal(
      await desktopPage.evaluate(() => performance.timeOrigin),
      desktopOriginTime,
      'More contact options should navigate client-side to /contact'
    )

    // 2. Mobile 390x844 & 360x800 custom PDP (both main CTA & sticky Request Quote)
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 800 },
    ]) {
      const mobilePage = await openPage(t, vp, { mobile: true })
      await mobilePage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
      await waitForHydratedStreamingSettle(mobilePage)

      const mobileQuoteBtn = mobilePage.locator(
        'main button[data-testid="pdp-custom-quote-cta"]:visible'
      )
      const mobileWidget = mobilePage.getByTestId('floating-contact-widget')
      const mobileAnchoredPanel = mobilePage.getByTestId('pdp-custom-quote-panel')
      await mobileQuoteBtn.waitFor({ state: 'visible' })
      assert.equal(await mobileQuoteBtn.count(), 1)
      await assertMobileS2Trigger(
        mobilePage,
        `mobile ${vp.width}x${vp.height} custom PDP collapsed`,
        { open: false }
      )

      // Click main Request a Custom Quote button on mobile (even after scrolling past hero stage) -> opens in place, floating widget stays collapsed
      await mobileQuoteBtn.evaluate((el) => {
        const r = el.getBoundingClientRect()
        window.scrollBy({ top: r.top - 230, behavior: 'instant' })
      })
      await mobilePage.waitForTimeout(120)
      await mobileQuoteBtn.click()
      await mobileAnchoredPanel.waitFor({ state: 'visible' })
      await mobilePage.waitForTimeout(150)
      assert.equal(await mobileAnchoredPanel.isVisible(), true)
      assert.equal(new URL(mobilePage.url()).pathname, '/product/custom-diamond-pendant')
      assert.equal(await mobileWidget.getAttribute('data-open'), 'false')
      assert.equal(await mobilePage.getByTestId('floating-contact-panel').count(), 0)
      const mobilePanelBox = await mobileAnchoredPanel.boundingBox()
      assert.ok(mobilePanelBox)
      assert.ok(
        mobilePanelBox.x >= 0 && mobilePanelBox.x + mobilePanelBox.width <= vp.width,
        `Mobile ${vp.width}x${vp.height} anchored panel must stay within viewport width: ${JSON.stringify(mobilePanelBox)}`
      )
      await assertZeroOverflow(
        mobilePage,
        `mobile ${vp.width}x${vp.height} main CTA anchored panel expanded`
      )

      // Dismiss panel via outside click, scroll to reveal mobile sticky bar, click sticky Request Quote
      await mobilePage.locator('main [data-testid="pdp-price"]').first().click()
      await mobilePage.waitForFunction(
        () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
      )
      await mobilePage.evaluate(() => {
        const footer = document.querySelector('footer')
        if (footer) {
          const spacer = document.createElement('div')
          spacer.style.height = '1400px'
          footer.parentElement?.insertBefore(spacer, footer)
        }
        window.scrollTo(0, 950)
        window.dispatchEvent(new Event('scroll'))
      })
      const mobileStickyBar = mobilePage.locator(
        '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
      )
      await mobileStickyBar.waitFor()
      await mobilePage.waitForTimeout(350)

      const mobileStickyCta = mobileStickyBar.locator('[data-pdp-sticky-cta-mobile="true"]')
      assert.equal((await mobileStickyCta.textContent())?.trim(), 'Get Price')
      await mobileStickyCta.click()
      const mobileStickyPanel = mobilePage.getByTestId('pdp-sticky-quote-panel')
      await mobileStickyPanel.waitFor({ state: 'visible' })
      assert.equal(await mobileWidget.getAttribute('data-open'), 'false')
      assert.equal(await mobilePage.getByTestId('floating-contact-panel').count(), 0)

      const stickyBox = await mobileStickyBar.boundingBox()
      const stickyPanelRect = await mobileStickyPanel.boundingBox()
      assert.ok(stickyBox && stickyPanelRect)
      assert.ok(
        stickyPanelRect.y >= 0 &&
          stickyPanelRect.y + stickyPanelRect.height <= stickyBox.y + 1,
        `Mobile ${vp.width}x${vp.height} sticky quote panel must open strictly above sticky bar: panel=${JSON.stringify(stickyPanelRect)}, sticky=${JSON.stringify(stickyBox)}`
      )
      assert.ok(
        stickyPanelRect.x >= 0 && stickyPanelRect.x + stickyPanelRect.width <= vp.width,
        `Mobile ${vp.width}x${vp.height} sticky quote panel must not clip horizontally: ${JSON.stringify(stickyPanelRect)}`
      )
      await assertZeroOverflow(
        mobilePage,
        `mobile ${vp.width}x${vp.height} sticky CTA anchored panel expanded`
      )

      // Clicking More contact options closes sticky panel and navigates to /contact
      const mobileMoreLink = mobilePage.getByTestId('pdp-sticky-quote-more-options')
      await Promise.all([
        mobilePage.waitForURL((url) => url.pathname === '/contact'),
        mobileMoreLink.click(),
      ])
      await mobilePage.waitForFunction(
        () => document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
      )
    }
  })

  it('Item 257: enforces mutual exclusion between FloatingContactWidget and PDP anchored quote menus + flips upward when bottom space is tight', async (t) => {
    const page = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(page)

    const quoteBtn = page.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    const floatingTrigger = page.getByTestId('floating-contact-trigger')
    const floatingWidget = page.getByTestId('floating-contact-widget')

    // 1. Floating open -> clicking PDP quote CTA closes floating widget and opens anchored panel
    await floatingTrigger.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await floatingWidget.getAttribute('data-open'), 'true')

    // Click unobscured left area of Get Price CTA while FloatingContactWidget panel is open on right
    await quoteBtn.click({ position: { x: 24, y: 22 } })
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await floatingWidget.getAttribute('data-open'), 'false')
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)

    // 2. PDP anchored panel open -> clicking floating trigger closes PDP panel and opens floating panel
    await floatingTrigger.click()
    await page.getByTestId('floating-contact-panel').waitFor({ state: 'visible' })
    assert.equal(await floatingWidget.getAttribute('data-open'), 'true')
    assert.equal(await page.getByTestId('pdp-custom-quote-panel').count(), 0)

    // 3. Keyboard mutual exclusion (no pointerdown): floating open -> Tab/Enter on PDP CTA closes floating panel
    await quoteBtn.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    assert.equal(await floatingWidget.getAttribute('data-open'), 'false')
    assert.equal(await page.getByTestId('floating-contact-panel').count(), 0)
    await page.keyboard.press('Escape')

    // 4. Viewport bottom tight-space flip: position CTA near bottom of mobile viewport so space below < panel height
    const flipPage = await openPage(t, { width: 390, height: 680 }, { mobile: true })
    await flipPage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(flipPage)

    const flipBtn = flipPage.locator('main button[data-testid="pdp-custom-quote-cta"]:visible')
    await flipBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const desiredBottom = window.innerHeight - 60
      const delta = rect.bottom - desiredBottom
      window.scrollBy({ top: delta, behavior: 'instant' })
    })
    await flipPage.waitForTimeout(80)

    await flipBtn.click()
    const flippedPanel = flipPage.getByTestId('pdp-custom-quote-panel')
    await flippedPanel.waitFor({ state: 'visible' })
    assert.equal(
      await flippedPanel.getAttribute('data-contact-channel-placement'),
      'top',
      'When bottom viewport space is tight, anchored panel must automatically flip upward'
    )
    const flipBtnBox = await flipBtn.boundingBox()
    const flippedPanelBox = await flippedPanel.boundingBox()
    assert.ok(flipBtnBox && flippedPanelBox)
    assert.ok(
      flippedPanelBox.y + flippedPanelBox.height <= flipBtnBox.y + 1,
      `Flipped panel must render strictly above button: panel=${JSON.stringify(flippedPanelBox)}, btn=${JSON.stringify(flipBtnBox)}`
    )
  })

  it('Item 257: Escape restores focus to initiating primary & sticky buttons and landscape sticky quote panel stays inside viewport', async (t) => {
    const desktopPage = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await desktopPage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(desktopPage)

    // Primary CTA keyboard open -> Escape restores focus to primary CTA
    const primaryCta = desktopPage.locator(
      'main button[data-testid="pdp-custom-quote-cta"]:visible'
    )
    await primaryCta.focus()
    await desktopPage.keyboard.press('Enter')
    await desktopPage.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-channel-sms'
    )
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-cta'
    )
    await desktopPage.keyboard.press('Tab')
    const afterTabInsideFooter = await desktopPage.evaluate(() =>
      Boolean(document.activeElement?.closest('footer'))
    )
    assert.equal(
      afterTabInsideFooter,
      false,
      'Tab after Esc from primary CTA must stay in buy box, not jump to footer'
    )

    // Desktop sticky CTA keyboard open -> Escape restores focus to sticky CTA
    await desktopPage.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    const desktopStickyBar = desktopPage.locator(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    await desktopStickyBar.waitFor({ state: 'visible' })
    const stickyCta = desktopStickyBar.locator('[data-pdp-sticky-cta="true"]')
    await stickyCta.focus()
    await desktopPage.keyboard.press('Enter')
    await desktopPage.getByTestId('pdp-sticky-quote-panel').waitFor({ state: 'visible' })
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-sticky-quote-channel-sms'
    )
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () => document.activeElement?.getAttribute('data-pdp-sticky-cta') === 'true'
    )

    // Open sticky quote menu then scroll back to y=0 -> sticky bar hides and auto-closes sticky quote panel
    await desktopPage.keyboard.press('Enter')
    await desktopPage.getByTestId('pdp-sticky-quote-panel').waitFor({ state: 'visible' })
    await desktopPage.evaluate(() => {
      window.scrollTo(0, 0)
      window.dispatchEvent(new Event('scroll'))
    })
    await desktopPage.waitForFunction(
      () =>
        document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
    )

    // Landscape 640x360 mobile sticky bar quote panel fits cleanly inside viewport & resets scrollTop
    const landscapePage = await openPage(t, { width: 640, height: 360 }, { mobile: true })
    await landscapePage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(landscapePage)

    await landscapePage.evaluate(() => {
      const footer = document.querySelector('footer')
      if (footer) {
        const spacer = document.createElement('div')
        spacer.style.height = '1400px'
        footer.parentElement?.insertBefore(spacer, footer)
      }
      window.scrollTo(0, 950)
      window.dispatchEvent(new Event('scroll'))
    })
    const landscapeStickyBar = landscapePage.locator(
      '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
    )
    await landscapeStickyBar.waitFor({ state: 'visible' })
    await landscapePage.waitForTimeout(350)
    const landscapeStickyCta = landscapeStickyBar.locator(
      '[data-pdp-sticky-cta-mobile="true"]'
    )
    await landscapeStickyCta.click()
    const landscapePanel = landscapePage.getByTestId('pdp-sticky-quote-panel')
    const landscapeBody = landscapePage.getByTestId('pdp-sticky-quote-body')
    await landscapePanel.waitFor({ state: 'visible' })
    assert.equal(
      await landscapePage.getByTestId('floating-contact-widget').getAttribute('data-open'),
      'false'
    )
    const landscapePanelBox = await landscapePanel.boundingBox()
    const landscapeStickyBox = await landscapeStickyBar.boundingBox()
    assert.ok(landscapePanelBox && landscapeStickyBox)
    assert.ok(
      landscapePanelBox.y >= 0 &&
        landscapePanelBox.y + landscapePanelBox.height <= landscapeStickyBox.y + 1,
      `Landscape sticky panel must sit inside viewport above sticky bar: panel=${JSON.stringify(landscapePanelBox)}, sticky=${JSON.stringify(landscapeStickyBox)}`
    )
    const scrolledDownTop = await landscapeBody.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    assert.ok(scrolledDownTop > 0, 'Expected landscape panel body to scroll')
    await landscapePage.keyboard.press('Escape')
    await landscapePage.waitForFunction(
      () => document.querySelector('[data-testid="pdp-sticky-quote-panel"]') === null
    )
    await landscapeStickyCta.click()
    await landscapePanel.waitFor({ state: 'visible' })
    await landscapePage.waitForFunction(() => {
      const body = document.querySelector('[data-testid="pdp-sticky-quote-body"]')
      return (
        body !== null &&
        body.scrollTop === 0 &&
        document.activeElement?.getAttribute('data-testid') ===
          'pdp-sticky-quote-channel-sms'
      )
    })
  })
})
