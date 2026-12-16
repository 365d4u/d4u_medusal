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
  FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS,
  FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX,
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  FLOATING_CONTACT_OPEN_EVENT,
  isFloatingContactExternalTriggerTarget,
  openFloatingContactWidget,
  shouldSuppressAccidentalChannelClick,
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
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.displayValue, '+1 (213) 929-9329')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.href, 'sms:+12139299329')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.e164, '+12139299329')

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

    assert.equal(SITE_CONTACT_CONFIG.email.displayValue, 'support@custom365d.com')
    assert.equal(SITE_CONTACT_CONFIG.email.href, 'mailto:support@custom365d.com')

    assert.equal(SITE_CONTACT_CONFIG.instagram.displayValue, '@custom365d')
    assert.equal(SITE_CONTACT_CONFIG.instagram.href, 'https://instagram.com/custom365d')

    // Floating widget channels ordered: iMessage/SMS, WhatsApp, Call Us
    assert.deepEqual(
      FLOATING_CONTACT_CHANNELS.map((c) => c.href),
      ['sms:+12139299329', 'https://wa.me/16173097363', 'tel:+16173097891']
    )

    // brand.ts CONTACT_CHANNELS derived from the same single source of truth
    const byId = new Map(CONTACT_CHANNELS.map((c) => [c.id, c]))
    assert.equal(byId.get('sms')?.href, 'sms:+12139299329')
    assert.equal(byId.get('sms')?.value, '+1 (213) 929-9329')
    assert.equal(byId.get('whatsapp')?.href, 'https://wa.me/16173097363')
    assert.equal(byId.get('whatsapp')?.value, '+1 (617) 309-7363')
    assert.equal(byId.get('phone')?.href, 'tel:+16173097891')
    assert.equal(byId.get('phone')?.value, '+1 (617) 309-7891')
    assert.equal(byId.get('email')?.href, 'mailto:support@custom365d.com')
    assert.equal(byId.get('instagram')?.href, 'https://instagram.com/custom365d')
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

  it('enforces zero backdrop-blur and zero legacy sms:+16173097363 across all apps/web/src files', () => {
    const guardedWidgetFiles = [
      'src/content/pages/contact-config.ts',
      'src/lib/floating-contact-bus.ts',
      'src/components/storefront/FloatingContactWidget.tsx',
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

    // 5. Source guards for FloatingContactWidget, ProductDetailClient, and ProductStickyActionBar
    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.ok(widgetSrc.includes('FLOATING_CONTACT_OPEN_EVENT'))
    assert.ok(widgetSrc.includes('isFloatingContactExternalTriggerTarget'))
    assert.ok(widgetSrc.includes('shouldSuppressAccidentalChannelClick'))
    assert.ok(widgetSrc.includes('onClickCapture={handlePanelClickCapture}'))
    assert.ok(widgetSrc.includes('bodyRef.current.scrollTop = 0'))
    assert.ok(widgetSrc.includes('data-testid="floating-contact-more-options"'))
    assert.ok(widgetSrc.includes('mx-5 border-t border-[#EFECE6]'))
    assert.ok(widgetSrc.includes('More contact options'))

    const detailSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    assert.ok(detailSrc.includes('openFloatingContactWidget'))
    assert.ok(detailSrc.includes('data-testid="pdp-custom-quote-cta"'))
    assert.ok(detailSrc.includes('data-floating-contact-external-trigger="true"'))
    assert.ok(detailSrc.includes('if (handled)'))

    const stickySrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/ProductStickyActionBar.tsx'),
      'utf8'
    )
    assert.ok(stickySrc.includes('openFloatingContactWidget'))
    assert.ok(stickySrc.includes('data-floating-contact-external-trigger="true"'))
    assert.ok(stickySrc.includes('href="/contact"'))
    assert.ok(stickySrc.includes('if (handled)'))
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
    assert.ok(toastBox && collapsedTriggerBox)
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

    assert.equal(await smsLink.getAttribute('href'), 'sms:+12139299329')
    assert.match((await smsLink.textContent()) ?? '', /iMessage \/ SMS/)
    assert.match((await smsLink.textContent()) ?? '', /\+1 \(213\) 929-9329/)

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

    // Zero coordinate overlap between expanded contact card & bottom-left DailyShipmentsToast
    const panelBox = await panel.boundingBox()
    assert.ok(panelBox)
    assert.equal(
      boxesIntersect(toastBox, panelBox),
      false,
      `Expanded contact panel ${JSON.stringify(panelBox)} must not overlap DailyShipmentsToast ${JSON.stringify(toastBox)}`
    )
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
    const headerSmsLink = page.locator('header a[href="sms:+12139299329"]')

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

  it('P2-2: lifts mobile default-mode widget cleanly above DailyShipmentsToast on 320x568, 360x640, and 390x844 with zero overlap', async (t) => {
    for (const vp of [
      { width: 320, height: 568 },
      { width: 360, height: 640 },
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
      const shipmentsResp = page.waitForResponse(
        origin + DAILY_SHIPMENTS_API_PATH
      )
      await page.goto('/')
      await shipmentsResp
      await page.clock.fastForward(2600)

      const toastCard = page.getByTestId('daily-shipments-toast-card')
      const trigger = page.getByTestId('floating-contact-trigger')
      await toastCard.waitFor()
      await trigger.waitFor()
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} / collapsed`, {
        open: false,
      })

      const toastBox = await toastCard.boundingBox()
      const triggerBox = await trigger.boundingBox()
      assert.ok(toastBox && triggerBox)
      // Mobile trigger (<640px) is a compact 48x48 white circle
      assert.equal(Math.round(triggerBox.width), 48)
      assert.equal(Math.round(triggerBox.height), 48)
      assert.equal(
        boxesIntersect(triggerBox, toastBox),
        false,
        `Mobile ${vp.width}x${vp.height} collapsed trigger ${JSON.stringify(triggerBox)} overlapped toast ${JSON.stringify(toastBox)}`
      )
      assert.ok(
        triggerBox.y + triggerBox.height <= toastBox.y,
        `Mobile ${vp.width}x${vp.height} trigger bottom (${triggerBox.y + triggerBox.height}) must clear toast top (${toastBox.y})`
      )

      await trigger.click()
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor()
      await assertMobileS2Trigger(page, `mobile ${vp.width}x${vp.height} / expanded`, {
        open: true,
      })
      const panelBox = await panel.boundingBox()
      assert.ok(panelBox)
      assert.equal(
        boxesIntersect(panelBox, toastBox),
        false,
        `Mobile ${vp.width}x${vp.height} expanded panel ${JSON.stringify(panelBox)} overlapped toast ${JSON.stringify(toastBox)}`
      )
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
          JSON.stringify({ toastBox, triggerBox, panelBox })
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

    const stickyBox = await stickyBar.boundingBox()
    const triggerBox = await trigger.boundingBox()
    assert.ok(stickyBox && triggerBox)

    assert.equal(
      boxesIntersect(triggerBox, stickyBox),
      false,
      `Mobile PDP trigger ${JSON.stringify(triggerBox)} overlapped sticky bar ${JSON.stringify(stickyBox)}`
    )
    assert.ok(
      triggerBox.y + triggerBox.height <= stickyBox.y,
      `Mobile PDP trigger bottom (${triggerBox.y + triggerBox.height}) must sit above sticky bar top (${stickyBox.y})`
    )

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

  it('displays unified numbers on /contact and updates SiteHeader SMS/Phone links to single source of truth', async (t) => {
    const page = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await page.goto('/contact')

    const bodyText = (await page.locator('main').textContent()) ?? ''
    assert.match(bodyText, /\+1 \(213\) 929-9329/)
    assert.match(bodyText, /\+1 \(617\) 309-7363/)
    assert.match(bodyText, /\+1 \(617\) 309-7891/)
    assert.match(bodyText, /support@custom365d\.com/)
    assert.match(bodyText, /@custom365d/)

    assert.ok((await page.locator('a[href="sms:+12139299329"]').count()) >= 1)
    assert.ok((await page.locator('a[href="https://wa.me/16173097363"]').count()) >= 1)
    assert.ok((await page.locator('a[href="tel:+16173097891"]').count()) >= 1)
    assert.ok((await page.locator('a[href="/sms-consent"]').count()) >= 1)
    assert.equal(await page.locator('a[href="sms:+16173097363"]').count(), 0)

    // Open SiteHeader contact dropdown via hover and verify unified SMS & Call links
    const headerContactBtn = page.locator('header button[aria-label="Contact 365D4U"]')
    await headerContactBtn.hover()
    await page.locator('header a[href="sms:+12139299329"]').waitFor()
    assert.equal(
      await page.locator('header a[href="sms:+12139299329"]').count(),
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
      assert.equal(
        await page.evaluate(() => performance.timeOrigin),
        checkoutOriginTime,
        `Expected true client-side <Link> transition from /checkout to /shop at ${vp.width}x${vp.height}`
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

  it('Item 255: custom PDP Request a Custom Quote (desktop) & sticky Request Quote (mobile) reuse FloatingContactWidget and route More contact options to /contact', async (t) => {
    // 1. Desktop 1440x900 custom PDP
    const desktopPage = await openPage(
      t,
      { width: 1440, height: 900 },
      {
        mobile: false,
        deviceScaleFactor: process.env.ITEM255_DESKTOP_SCREENSHOT_PATH ? 2 : undefined,
      }
    )
    await desktopPage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(desktopPage)

    const desktopQuoteBtn = desktopPage.locator(
      'main [data-testid="pdp-custom-quote-cta"]:visible'
    )
    const desktopWidget = desktopPage.getByTestId('floating-contact-widget')
    const desktopTrigger = desktopPage.getByTestId('floating-contact-trigger')
    await desktopQuoteBtn.waitFor({ state: 'visible' })
    assert.equal(await desktopQuoteBtn.count(), 1)
    assert.equal(await desktopQuoteBtn.getAttribute('href'), '/contact')
    await assertOfficialTriggerBrandLogo(
      desktopPage,
      'desktop /product/custom-diamond-pendant collapsed'
    )

    assert.equal(await desktopWidget.getAttribute('data-open'), 'false')
    assert.equal(await desktopPage.getByTestId('floating-contact-panel').count(), 0)

    // Click primary Request a Custom Quote -> stays on PDP, opens FloatingContactWidget panel
    const desktopOriginTime = await desktopPage.evaluate(() => performance.timeOrigin)
    await desktopQuoteBtn.click()
    const desktopPanel = desktopPage.getByTestId('floating-contact-panel')
    await desktopPanel.waitFor()
    assert.equal(
      new URL(desktopPage.url()).pathname,
      '/product/custom-diamond-pendant',
      'Clicking Request a Custom Quote must not navigate away from custom PDP'
    )
    assert.equal(await desktopWidget.getAttribute('data-open'), 'true')
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )

    // Verify all 3 channels + More contact options + SMS Opt-in & Consent inside the single shared panel
    assert.equal(await desktopPage.getByTestId('floating-contact-channel-sms').count(), 1)
    assert.equal(await desktopPage.getByTestId('floating-contact-channel-whatsapp').count(), 1)
    assert.equal(await desktopPage.getByTestId('floating-contact-channel-phone').count(), 1)
    const desktopMoreLink = desktopPage.getByTestId('floating-contact-more-options')
    assert.equal(await desktopMoreLink.getAttribute('href'), '/contact')
    assert.match((await desktopMoreLink.textContent()) ?? '', /More contact options/)
    assert.equal(
      await desktopPage.getByTestId('floating-contact-sms-consent').getAttribute('href'),
      '/sms-consent'
    )
    await assertZeroOverflow(desktopPage, 'desktop custom PDP quote panel expanded')

    if (process.env.ITEM255_DESKTOP_SCREENSHOT_PATH) {
      await desktopPage.waitForFunction(() => {
        const el = document.querySelector('[data-testid="floating-contact-trigger-chevron"]')
        return Boolean(el && getComputedStyle(el).rotate === '180deg')
      })
      await mkdir(path.dirname(process.env.ITEM255_DESKTOP_SCREENSHOT_PATH), {
        recursive: true,
      })
      await desktopPage.screenshot({
        path: process.env.ITEM255_DESKTOP_SCREENSHOT_PATH,
        fullPage: false,
      })
    }

    // Re-clicking Request a Custom Quote while panel is open keeps panel open (no outside-click dismissal) and focuses SMS channel
    await desktopQuoteBtn.click()
    await desktopPage.waitForTimeout(120)
    assert.equal(await desktopWidget.getAttribute('data-open'), 'true')
    assert.equal(await desktopPanel.count(), 1)
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )

    // Scroll down to activate desktop sticky bar, close with Escape, then open via sticky Request a Custom Quote
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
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
    await desktopPanel.waitFor()
    const desktopStickyBox = await desktopStickyBar.boundingBox()
    const desktopPanelBox = await desktopPanel.boundingBox()
    const desktopTriggerBox = await desktopTrigger.boundingBox()
    assert.ok(desktopStickyBox && desktopPanelBox && desktopTriggerBox)
    assert.equal(boxesIntersect(desktopPanelBox, desktopStickyBox), false)
    assert.equal(boxesIntersect(desktopTriggerBox, desktopStickyBox), false)

    // Clicking "More contact options" closes panel and SPA-navigates to /contact
    await Promise.all([
      desktopPage.waitForURL((url) => url.pathname === '/contact'),
      desktopMoreLink.click(),
    ])
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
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
      const mobilePage = await openPage(t, vp, {
        mobile: true,
        deviceScaleFactor:
          process.env.ITEM255_MOBILE_SCREENSHOT_PATH && vp.width === 390 ? 2 : undefined,
      })
      await mobilePage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
      await waitForHydratedStreamingSettle(mobilePage)

      const mobileQuoteBtn = mobilePage.locator(
        'main [data-testid="pdp-custom-quote-cta"]:visible'
      )
      const mobileTrigger = mobilePage.getByTestId('floating-contact-trigger')
      const mobilePanel = mobilePage.getByTestId('floating-contact-panel')
      await mobileQuoteBtn.waitFor({ state: 'visible' })
      assert.equal(await mobileQuoteBtn.count(), 1)
      await assertMobileS2Trigger(
        mobilePage,
        `mobile ${vp.width}x${vp.height} custom PDP collapsed`,
        { open: false }
      )

      // Click main Request a Custom Quote button on mobile
      await mobileQuoteBtn.click()
      await mobilePanel.waitFor()
      assert.equal(new URL(mobilePage.url()).pathname, '/product/custom-diamond-pendant')
      await assertMobileS2Trigger(
        mobilePage,
        `mobile ${vp.width}x${vp.height} custom PDP main CTA expanded`,
        { open: true }
      )
      await assertZeroOverflow(mobilePage, `mobile ${vp.width}x${vp.height} main CTA expanded`)

      // Dismiss panel, scroll to reveal mobile sticky bar, and click sticky Request Quote
      await mobileTrigger.click()
      await mobilePage.waitForFunction(
        () => document.querySelector('[data-testid="floating-contact-panel"]') === null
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
      assert.equal((await mobileStickyCta.textContent())?.trim(), 'Request Quote')
      await mobileStickyCta.click()
      await mobilePanel.waitFor()
      assert.equal(new URL(mobilePage.url()).pathname, '/product/custom-diamond-pendant')
      await assertMobileS2Trigger(
        mobilePage,
        `mobile ${vp.width}x${vp.height} custom PDP sticky CTA expanded`,
        { open: true }
      )

      const stickyBox = await mobileStickyBar.boundingBox()
      const triggerBox = await mobileTrigger.boundingBox()
      const panelBox = await mobilePanel.boundingBox()
      assert.ok(stickyBox && triggerBox && panelBox)
      assert.equal(
        boxesIntersect(panelBox, stickyBox),
        false,
        `Mobile ${vp.width}x${vp.height} expanded panel ${JSON.stringify(panelBox)} overlapped sticky bar ${JSON.stringify(stickyBox)}`
      )
      assert.equal(
        boxesIntersect(triggerBox, stickyBox),
        false,
        `Mobile ${vp.width}x${vp.height} trigger ${JSON.stringify(triggerBox)} overlapped sticky bar ${JSON.stringify(stickyBox)}`
      )
      assert.ok(
        panelBox.y >= 0 && panelBox.y + panelBox.height <= triggerBox.y,
        `Mobile ${vp.width}x${vp.height} panel must sit inside viewport strictly above trigger`
      )
      assert.ok(
        triggerBox.y + triggerBox.height <= stickyBox.y,
        `Mobile ${vp.width}x${vp.height} trigger must sit strictly above sticky bar`
      )
      await assertZeroOverflow(
        mobilePage,
        `mobile ${vp.width}x${vp.height} custom PDP sticky CTA expanded`
      )

      if (process.env.ITEM255_MOBILE_SCREENSHOT_PATH && vp.width === 390) {
        await mkdir(path.dirname(process.env.ITEM255_MOBILE_SCREENSHOT_PATH), {
          recursive: true,
        })
        await mobilePage.screenshot({
          path: process.env.ITEM255_MOBILE_SCREENSHOT_PATH,
          fullPage: false,
        })
      }

      // Clicking sticky Request Quote again while open keeps panel open (no accidental outside-click dismiss)
      await mobileStickyCta.click()
      await mobilePage.waitForTimeout(120)
      assert.equal(await mobilePanel.count(), 1)

      // Clicking More contact options closes panel and navigates to /contact
      const mobileMoreLink = mobilePage.getByTestId('floating-contact-more-options')
      await Promise.all([
        mobilePage.waitForURL((url) => url.pathname === '/contact'),
        mobileMoreLink.click(),
      ])
      await mobilePage.waitForFunction(
        () => document.querySelector('[data-testid="floating-contact-panel"]') === null
      )
    }
  })

  it('Item 255 R2 (P1-1): suppresses accidental in-place double-click / double-tap on overlapped panel links while preserving keyboard Enter & post-window clicks', async (t) => {
    // 1. Desktop 1280x720 & 1366x768: rapid 100ms in-place double-click on primary CTA center (overlaps WhatsApp)
    for (const vp of [
      { width: 1280, height: 720 },
      { width: 1366, height: 768 },
    ]) {
      const page = await openPage(t, vp, { mobile: false })
      let popupCount = 0
      page.on('popup', () => {
        popupCount += 1
      })
      await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
      await waitForHydratedStreamingSettle(page)

      const quoteCta = page.locator('main [data-testid="pdp-custom-quote-cta"]:visible')
      assert.equal(await quoteCta.count(), 1)
      const box = await quoteCta.boundingBox()
      assert.ok(box)
      const cx = Math.round(box.x + box.width / 2)
      const cy = Math.round(box.y + box.height / 2)

      // Track any non-prevented anchor activation inside the floating panel
      await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null; defaultPrevented: boolean }>
        }
        w.__panelAnchorActivations = []
        document.addEventListener(
          'click',
          (evt) => {
            const target = evt.target as HTMLElement | null
            const anchor = target?.closest('[data-testid="floating-contact-panel"] a')
            if (!anchor) return
            w.__panelAnchorActivations!.push({
              href: anchor.getAttribute('href'),
              defaultPrevented: evt.defaultPrevented,
            })
            // Prevent real sms:/tel:/external navigation in test harness even if unguarded
            evt.preventDefault()
          },
          false
        )
      })

      // First click opens panel; second in-place click 100ms later hits overlapped WhatsApp row and MUST be suppressed
      await page.mouse.click(cx, cy)
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor({ state: 'visible' })
      await page.waitForTimeout(100)
      const hitTarget = await page.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x, y) as HTMLElement | null
          const anchor = el?.closest('[data-testid="floating-contact-panel"] a')
          return anchor?.getAttribute('data-testid') ?? null
        },
        [cx, cy] as const
      )
      assert.ok(
        hitTarget && hitTarget.startsWith('floating-contact-'),
        `Expected desktop ${vp.width}x${vp.height} CTA center (${cx},${cy}) to overlap a panel link before click #2, got ${hitTarget}`
      )
      await page.mouse.click(cx, cy)
      await page.waitForTimeout(60)

      const activationsAfterDoubleClick = await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null; defaultPrevented: boolean }>
        }
        return w.__panelAnchorActivations ?? []
      })
      assert.equal(
        popupCount,
        0,
        `Desktop ${vp.width}x${vp.height} in-place double-click must not open popup`
      )
      assert.equal(
        activationsAfterDoubleClick.length,
        0,
        `Desktop ${vp.width}x${vp.height} in-place double-click (over ${hitTarget}) must be intercepted in capture phase before bubbling`
      )
      assert.equal(new URL(page.url()).pathname, '/product/custom-diamond-pendant')
      assert.equal(await panel.count(), 1)

      // After waiting past the 350ms guard window, clicking at the same coordinate works normally
      await page.waitForTimeout(360)
      await page.mouse.click(cx, cy)
      const activationsAfterWindow = await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null; defaultPrevented: boolean }>
        }
        return w.__panelAnchorActivations ?? []
      })
      if (hitTarget) {
        assert.equal(
          activationsAfterWindow.length,
          1,
          `Desktop ${vp.width}x${vp.height} intentional click after 350ms guard must pass through`
        )
      }

      // Keyboard Enter immediately after external open (< 350ms) must NEVER be blocked
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="floating-contact-panel"]') === null
      )
      await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null; defaultPrevented: boolean }>
        }
        w.__panelAnchorActivations = []
      })
      await page.mouse.click(cx, cy)
      await panel.waitFor({ state: 'visible' })
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute('data-testid') ===
          'floating-contact-channel-sms'
      )
      await page.keyboard.press('Enter')
      const keyboardActivations = await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null; defaultPrevented: boolean }>
        }
        return w.__panelAnchorActivations ?? []
      })
      assert.equal(
        keyboardActivations.length,
        1,
        `Desktop ${vp.width}x${vp.height} immediate keyboard Enter must not be suppressed by pointer guard`
      )
      assert.equal(keyboardActivations[0]?.href, 'sms:+12139299329')
    }

    // 2. Mobile 360x800 & 390x844: scroll primary CTA to mid-screen, rapid 100ms in-place double-tap (overlaps SMS)
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const page = await openPage(t, vp, { mobile: true })
      let popupCount = 0
      page.on('popup', () => {
        popupCount += 1
      })
      await page.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
      await waitForHydratedStreamingSettle(page)

      const quoteCta = page.locator('main [data-testid="pdp-custom-quote-cta"]:visible')
      assert.equal(await quoteCta.count(), 1)
      await quoteCta.evaluate((el) =>
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
      )
      const box = await quoteCta.boundingBox()
      assert.ok(box)
      const cx = Math.round(box.x + box.width / 2)
      const cy = Math.round(box.y + box.height / 2)

      await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null }>
        }
        w.__panelAnchorActivations = []
        document.addEventListener(
          'click',
          (evt) => {
            const target = evt.target as HTMLElement | null
            const anchor = target?.closest('[data-testid="floating-contact-panel"] a')
            if (!anchor) return
            w.__panelAnchorActivations!.push({ href: anchor.getAttribute('href') })
            evt.preventDefault()
          },
          false
        )
      })

      await page.mouse.click(cx, cy)
      const panel = page.getByTestId('floating-contact-panel')
      await panel.waitFor({ state: 'visible' })
      await page.waitForTimeout(100)
      const mobileBeforeClick2 = await page.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x, y) as HTMLElement | null
          const anchor = el?.closest('[data-testid="floating-contact-panel"] a')
          const panelEl = document.querySelector('[data-testid="floating-contact-panel"]')
          const pr = panelEl?.getBoundingClientRect()
          return {
            tag: el?.tagName ?? null,
            anchorTestId: anchor?.getAttribute('data-testid') ?? null,
            extTrigger: Boolean(el?.closest('[data-floating-contact-external-trigger="true"]')),
            panelRect: pr ? { x: pr.x, y: pr.y, w: pr.width, h: pr.height } : null,
            scrollY: window.scrollY,
          }
        },
        [cx, cy] as const
      )
      assert.ok(
        mobileBeforeClick2.anchorTestId &&
          mobileBeforeClick2.anchorTestId.startsWith('floating-contact-'),
        `Expected mobile ${vp.width}x${vp.height} centered CTA (${cx},${cy}) to overlap a panel link before click #2: ${JSON.stringify(mobileBeforeClick2)}`
      )
      await page.mouse.click(cx, cy)
      await page.waitForTimeout(60)

      const mobileActivations = await page.evaluate(() => {
        const w = window as unknown as {
          __panelAnchorActivations?: Array<{ href: string | null }>
        }
        return w.__panelAnchorActivations ?? []
      })
      assert.equal(popupCount, 0)
      assert.equal(
        mobileActivations.length,
        0,
        `Mobile ${vp.width}x${vp.height} in-place double-tap must not activate overlapped panel channel`
      )
      assert.equal(new URL(page.url()).pathname, '/product/custom-diamond-pendant')
      assert.equal(
        await panel.count(),
        1,
        `Mobile ${vp.width}x${vp.height} panel closed unexpectedly at (${cx},${cy}): ${JSON.stringify(mobileBeforeClick2)}`
      )
    }
  })

  it('Item 255 R2 (P2-1 & P2-2 & P2-3): restores Esc focus to initiating CTA, resets landscape scrollTop on refocus, and degrades to /contact before hydration', async (t) => {
    // P2-1: Esc restores focus to initiating CTA (primary & sticky) and falls back to trigger when sticky hides
    const desktopPage = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    await desktopPage.goto('/product/custom-diamond-pendant', { waitUntil: 'load' })
    await waitForHydratedStreamingSettle(desktopPage)

    const primaryCta = desktopPage.locator('main [data-testid="pdp-custom-quote-cta"]:visible')
    assert.equal(await primaryCta.count(), 1)
    await primaryCta.focus()
    await desktopPage.keyboard.press('Enter')
    const desktopPanel = desktopPage.getByTestId('floating-contact-panel')
    await desktopPanel.waitFor({ state: 'visible' })
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-channel-sms'
    )
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'pdp-custom-quote-cta'
    )
    // Next Tab advances naturally inside the buy box (NOT jumping into footer)
    await desktopPage.keyboard.press('Tab')
    const afterTabInsideFooter = await desktopPage.evaluate(() =>
      Boolean(document.activeElement?.closest('footer'))
    )
    assert.equal(
      afterTabInsideFooter,
      false,
      'Tab after Esc from primary CTA must stay in buy box, not jump to footer'
    )

    // Open via desktop sticky CTA -> Esc returns focus to sticky CTA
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
    await desktopPanel.waitFor({ state: 'visible' })
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () => document.activeElement?.getAttribute('data-pdp-sticky-cta') === 'true'
    )

    // Open via sticky CTA, then scroll back to y=0 so sticky bar hides -> Esc safely falls back to floating-contact-trigger
    await desktopPage.keyboard.press('Enter')
    await desktopPanel.waitFor({ state: 'visible' })
    await desktopPage.evaluate(() => {
      window.scrollTo(0, 0)
      window.dispatchEvent(new Event('scroll'))
    })
    await desktopPage.waitForFunction(
      () =>
        document
          .querySelector('[data-pdp-sticky-bar="true"]')
          ?.getAttribute('data-pdp-sticky-visible') === 'false'
    )
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )

    // Open via primary CTA, scroll 740px so primary CTA leaves viewport completely -> Esc falls back to floating-contact-trigger without jumping scroll back to top
    await primaryCta.click()
    await desktopPanel.waitFor({ state: 'visible' })
    const scrollAfterOffscreen = await desktopPage.evaluate(() => {
      window.scrollTo({ top: 740, behavior: 'instant' })
      window.dispatchEvent(new Event('scroll'))
      const cta = document.querySelector<HTMLElement>(
        'main [data-testid="pdp-custom-quote-cta"]'
      )
      return {
        scrollY: window.scrollY,
        ctaBottom: cta ? cta.getBoundingClientRect().bottom : null,
      }
    })
    assert.ok(
      scrollAfterOffscreen.scrollY >= 700 &&
        scrollAfterOffscreen.ctaBottom !== null &&
        scrollAfterOffscreen.ctaBottom <= 0,
      `Expected primary CTA scrolled completely offscreen at scrollY=740: ${JSON.stringify(scrollAfterOffscreen)}`
    )
    await desktopPage.keyboard.press('Escape')
    await desktopPage.waitForFunction(
      () => document.querySelector('[data-testid="floating-contact-panel"]') === null
    )
    await desktopPage.waitForFunction(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'floating-contact-trigger'
    )
    const scrollAfterEsc = await desktopPage.evaluate(() => window.scrollY)
    assert.ok(
      scrollAfterEsc >= 700,
      `Esc with offscreen primary CTA must not jump scroll back to top (got scrollY=${scrollAfterEsc})`
    )

    // P2-2: 640x360 landscape scrolled to bottom -> clicking sticky Request Quote resets body scrollTop to 0 so focused SMS is visible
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
    const landscapeStickyCta = landscapeStickyBar.locator('[data-pdp-sticky-cta-mobile="true"]')
    await landscapeStickyCta.click()
    const landscapePanel = landscapePage.getByTestId('floating-contact-panel')
    const landscapeBody = landscapePage.getByTestId('floating-contact-body')
    await landscapePanel.waitFor({ state: 'visible' })

    const scrolledDownTop = await landscapeBody.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop
    })
    assert.ok(scrolledDownTop > 0, 'Expected landscape panel body to scroll before refocus test')

    // Re-activate sticky Request Quote while panel is scrolled down
    await landscapeStickyCta.click()
    await landscapePage.waitForFunction(() => {
      const body = document.querySelector('[data-testid="floating-contact-body"]')
      return (
        body !== null &&
        body.scrollTop === 0 &&
        document.activeElement?.getAttribute('data-testid') ===
          'floating-contact-channel-sms'
      )
    })
    const landscapeVisibility = await landscapePage.evaluate(() => {
      const body = document.querySelector('[data-testid="floating-contact-body"]')
      const sms = document.querySelector('[data-testid="floating-contact-channel-sms"]')
      if (!body || !sms) return null
      const br = body.getBoundingClientRect()
      const sr = sms.getBoundingClientRect()
      return {
        scrollTop: body.scrollTop,
        smsTop: sr.top,
        smsBottom: sr.bottom,
        bodyTop: br.top,
        bodyBottom: br.bottom,
      }
    })
    assert.ok(landscapeVisibility)
    assert.equal(landscapeVisibility.scrollTop, 0)
    assert.ok(
      landscapeVisibility.smsTop >= landscapeVisibility.bodyTop - 1 &&
        landscapeVisibility.smsBottom <= landscapeVisibility.bodyBottom + 1 &&
        landscapeVisibility.smsTop >= 0,
      `Focused SMS row must sit inside landscape panel body viewport: ${JSON.stringify(landscapeVisibility)}`
    )

    // P2-3: Slow hydration pre-hydration click falls back natively to /contact (zero dead click)
    const slowPage = await openPage(t, { width: 1440, height: 900 }, { mobile: false })
    let releaseScripts!: () => void
    const scriptsHold = new Promise<void>((resolve) => {
      releaseScripts = resolve
    })
    await slowPage.route('**/_next/static/**/*.js', async (route) => {
      await scriptsHold
      await route.continue()
    })
    await slowPage.goto('/product/custom-diamond-pendant', {
      waitUntil: 'domcontentloaded',
    })
    const preHydrationCta = slowPage
      .locator('main [data-testid="pdp-custom-quote-cta"]:visible')
      .first()
    await preHydrationCta.waitFor({ state: 'visible' })
    assert.equal(await preHydrationCta.getAttribute('href'), '/contact')
    assert.equal(
      await slowPage.getByTestId('floating-contact-trigger').count(),
      0,
      'FloatingContactWidget must not be hydrated yet while JS chunks are held'
    )
    const navPromise = slowPage.waitForURL((url) => url.pathname === '/contact')
    await preHydrationCta.click()
    releaseScripts()
    await navPromise
    assert.equal(new URL(slowPage.url()).pathname, '/contact')
  })
})
